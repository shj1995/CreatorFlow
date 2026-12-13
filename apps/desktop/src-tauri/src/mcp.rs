use std::collections::HashSet;
use std::str::FromStr;
use std::sync::atomic::Ordering;

use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::{json, Value};

use crate::error::{AppError, AppResult};
use crate::external_sync::sync_from_external_api;
use crate::media::{extract_frame, probe_video, reveal_in_finder};
use crate::media_library::{
    auto_import_work_assets_if_needed, cleanup_work_media, compute_media_stats,
    import_and_bind_work_asset, resolve_root_dir,
};
use crate::models::{
    deep_merge_json, CreateTemplateRequest, CreateWorkRequest, ExternalApiConfig, HealthResponse,
    MediaStorageMode, PatchWorkRequest, PlatformId, PublishStatus, UpdatePublishStateRequest, Work,
};
use crate::state::AppState;

mod bilibili;

pub const MCP_PROTOCOL_LATEST: &str = "2025-03-26";
pub const MCP_PROTOCOL_FALLBACK: &str = "2024-11-05";

#[derive(Debug, Clone)]
pub enum McpDispatchOutcome {
    /// JSON-RPC notification — no response body should be emitted (HTTP 202 / stdio silent).
    Accepted,
    /// JSON-RPC response object or batch array.
    Response(Value),
}

fn jsonrpc_ok(id: Value, result: Value) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": result
    })
}

pub fn jsonrpc_error(id: Value, code: i32, message: impl Into<String>, data: Option<Value>) -> Value {
    let mut err = json!({
        "code": code,
        "message": message.into(),
    });
    if let Some(d) = data {
        err["data"] = d;
    }
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": err
    })
}

pub async fn handle_mcp_payload(state: &AppState, payload: Value) -> McpDispatchOutcome {
    match payload {
        Value::Array(items) => {
            if items.is_empty() {
                return McpDispatchOutcome::Response(jsonrpc_error(
                    Value::Null,
                    -32600,
                    "Invalid Request: empty JSON-RPC batch",
                    None,
                ));
            }
            let mut responses = Vec::new();
            for item in items {
                if let Some(resp) = handle_single_message(state, item).await {
                    responses.push(resp);
                }
            }
            if responses.is_empty() {
                McpDispatchOutcome::Accepted
            } else {
                McpDispatchOutcome::Response(Value::Array(responses))
            }
        }
        single => match handle_single_message(state, single).await {
            Some(resp) => McpDispatchOutcome::Response(resp),
            None => McpDispatchOutcome::Accepted,
        },
    }
}

async fn handle_single_message(state: &AppState, msg: Value) -> Option<Value> {
    let Some(obj) = msg.as_object() else {
        return Some(jsonrpc_error(
            Value::Null,
            -32600,
            "Invalid Request: expected JSON object",
            None,
        ));
    };

    let id = obj.get("id").cloned();
    let Some(method) = obj.get("method").and_then(|v| v.as_str()) else {
        return id.map(|req_id| {
            jsonrpc_error(req_id, -32600, "Invalid Request: missing method", None)
        });
    };

    // Notifications (no `id`) receive no response per JSON-RPC 2.0 & MCP spec.
    if id.is_none() || method.starts_with("notifications/") {
        return None;
    }
    let req_id = id.unwrap_or(Value::Null);
    let params = obj.get("params").cloned().unwrap_or_else(|| json!({}));

    let result = match method {
        "initialize" => Ok(handle_initialize(&params)),
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({ "tools": mcp_tools_catalog() })),
        "tools/call" => handle_tools_call(state, params).await,
        "resources/list" => Ok(json!({ "resources": mcp_resources_catalog() })),
        "resources/templates/list" => Ok(json!({ "resourceTemplates": mcp_resource_templates() })),
        "resources/read" => handle_resources_read(state, params).await,
        "prompts/list" => Ok(json!({ "prompts": mcp_prompts_catalog() })),
        "prompts/get" => handle_prompts_get(&params),
        other => Err((
            -32601,
            format!("Method not found: {other}"),
            None,
        )),
    };

    match result {
        Ok(val) => Some(jsonrpc_ok(req_id, val)),
        Err((code, message, data)) => Some(jsonrpc_error(req_id, code, message, data)),
    }
}

fn handle_initialize(params: &Value) -> Value {
    let requested = params
        .get("protocolVersion")
        .and_then(|v| v.as_str())
        .unwrap_or(MCP_PROTOCOL_LATEST);

    let negotiated = if requested == MCP_PROTOCOL_FALLBACK {
        MCP_PROTOCOL_FALLBACK
    } else {
        MCP_PROTOCOL_LATEST
    };

    json!({
        "protocolVersion": negotiated,
        "capabilities": {
            "tools": { "listChanged": false },
            "resources": { "subscribe": false, "listChanged": false },
            "prompts": { "listChanged": false }
        },
        "serverInfo": {
            "name": "creatorflow",
            "version": env!("CARGO_PKG_VERSION")
        },
        "instructions": "CreatorFlow (创流) local video publishing studio for Bilibili, Douyin, Xiaohongshu, WeChat Channels, and Kuaishou. Use these tools to inspect media with ffprobe, extract 16:9 / 3:4 covers, create/edit multi-platform works, import assets into the managed media library, validate 5-platform rules (including Xiaohongshu chapters), apply reusable templates, and track publish status."
    })
}

// ---------------- MCP Validation Engine (1:1 Parity with @creatorflow/shared) ----------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidationIssue {
    pub code: String,
    pub field: String,
    pub severity: &'static str,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidationResult {
    pub platform: PlatformId,
    pub valid: bool,
    pub errors: Vec<ValidationIssue>,
    pub warnings: Vec<ValidationIssue>,
    pub infos: Vec<ValidationIssue>,
    pub issues: Vec<ValidationIssue>,
}

fn count_chars(s: &str) -> usize {
    s.chars().count()
}

fn normalize_tags(tags: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for raw in tags {
        let cleaned = raw.trim().trim_start_matches('#').trim();
        if cleaned.is_empty() {
            continue;
        }
        let key = cleaned.to_lowercase();
        if seen.insert(key) {
            out.push(cleaned.to_string());
        }
    }
    out
}

fn parse_timestamp_to_secs(ts: &str) -> Option<u64> {
    let parts: Vec<&str> = ts.trim().split(':').collect();
    if parts.len() != 2 && parts.len() != 3 {
        return None;
    }
    let mut nums = Vec::with_capacity(parts.len());
    for p in parts {
        if p.is_empty() || !p.chars().all(|c| c.is_ascii_digit()) {
            return None;
        }
        nums.push(p.parse::<u64>().ok()?);
    }
    if nums.len() == 2 {
        let (m, s) = (nums[0], nums[1]);
        if s >= 60 {
            return None;
        }
        Some(m * 60 + s)
    } else {
        let (h, m, s) = (nums[0], nums[1], nums[2]);
        if m >= 60 || s >= 60 {
            return None;
        }
        Some(h * 3600 + m * 60 + s)
    }
}

pub fn validate_work_for_platform(work: &Work, platform: PlatformId) -> ValidationResult {
    let now = Utc::now();
    let common = &work.common;
    let platforms = &work.platforms;

    let mut errors = Vec::new();
    let mut warnings = Vec::new();
    let mut infos = Vec::new();

    let mut push = |code: &str, field: &str, severity: &'static str, message: String| {
        let issue = ValidationIssue {
            code: code.to_string(),
            field: field.to_string(),
            severity,
            message,
        };
        match severity {
            "error" => errors.push(issue),
            "warning" => warnings.push(issue),
            _ => infos.push(issue),
        }
    };

    struct Rule {
        short_name: &'static str,
        title_max: Option<usize>,
        short_title_min: Option<usize>,
        short_title_max: Option<usize>,
        description_max: usize,
        max_tags: usize,
        tag_max_len: usize,
        max_chapters: Option<usize>,
        supports_chapters: bool,
        supports_hashtags_in_desc: bool,
        preferred_cover: &'static str,
        cover_hint: &'static str,
        min_sched_mins: i64,
        max_sched_days: i64,
    }

    let rule = match platform {
        PlatformId::Bilibili => Rule {
            short_name: "B站",
            title_max: Some(80),
            short_title_min: None,
            short_title_max: None,
            description_max: 2000,
            max_tags: 10,
            tag_max_len: 20,
            max_chapters: Some(10),
            supports_chapters: true,
            supports_hashtags_in_desc: false,
            preferred_cover: "landscape",
            cover_hint: "支持双封面：16:9 横版主封面 (1920×1080) + 4:3 推荐封面 (1146×860)",
            min_sched_mins: 120,
            max_sched_days: 15,
        },
        PlatformId::Douyin => Rule {
            short_name: "抖音",
            title_max: Some(30),
            short_title_min: None,
            short_title_max: None,
            description_max: 1000,
            max_tags: 5,
            tag_max_len: 20,
            max_chapters: Some(20),
            supports_chapters: true,
            supports_hashtags_in_desc: true,
            preferred_cover: "portrait",
            cover_hint: "支持 4:3 横封面 + 3:4 竖封面双封面同步设置",
            min_sched_mins: 120,
            max_sched_days: 14,
        },
        PlatformId::Xiaohongshu => Rule {
            short_name: "小红书",
            title_max: Some(20),
            short_title_min: Some(1),
            short_title_max: Some(20),
            description_max: 1000,
            max_tags: 10,
            tag_max_len: 20,
            max_chapters: Some(15),
            supports_chapters: true,
            supports_hashtags_in_desc: true,
            preferred_cover: "portrait",
            cover_hint: "3:4 竖版 (推荐 1080×1440)",
            min_sched_mins: 60,
            max_sched_days: 14,
        },
        PlatformId::Channels => Rule {
            short_name: "视频号",
            title_max: None,
            short_title_min: Some(6),
            short_title_max: Some(16),
            description_max: 1000,
            max_tags: 10,
            tag_max_len: 20,
            max_chapters: None,
            supports_chapters: false,
            supports_hashtags_in_desc: true,
            preferred_cover: "portrait",
            cover_hint: "支持双封面：竖版 3:4 个人主页卡片 + 横版 4:3 分享卡片",
            min_sched_mins: 60,
            max_sched_days: 30,
        },
        PlatformId::Kuaishou => Rule {
            short_name: "快手",
            title_max: None,
            short_title_min: None,
            short_title_max: None,
            description_max: 500,
            max_tags: 4,
            tag_max_len: 20,
            max_chapters: None,
            supports_chapters: false,
            supports_hashtags_in_desc: true,
            preferred_cover: "portrait",
            cover_hint: "3:4 竖版 (1080×1440) 或 9:16",
            min_sched_mins: 60,
            max_sched_days: 14,
        },
    };

    // 1. Title / ShortTitle
    match platform {
        PlatformId::Bilibili => {
            let title = platforms
                .bilibili
                .title_override
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(common.title.trim());
            let len = count_chars(title);
            if len == 0 {
                push("TITLE_REQUIRED", "title", "error", "B站稿件标题不能为空".into());
            } else if let Some(max) = rule.title_max {
                if len > max {
                    push(
                        "TITLE_TOO_LONG",
                        "title",
                        "error",
                        format!("B站标题不能超过 {max} 字（当前 {len} 字）"),
                    );
                }
            }
        }
        PlatformId::Douyin => {
            let title = platforms
                .douyin
                .title_override
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(common.title.trim());
            let len = count_chars(title);
            if len == 0 {
                push("TITLE_REQUIRED", "title", "error", "抖音作品标题不能为空".into());
            } else if let Some(max) = rule.title_max {
                if len > max {
                    push(
                        "TITLE_TOO_LONG",
                        "title",
                        "error",
                        format!("抖音标题不能超过 {max} 字（当前 {len} 字）"),
                    );
                }
            }
        }
        PlatformId::Xiaohongshu => {
            let title = platforms
                .xiaohongshu
                .title_override
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .or_else(|| {
                    let s = common.short_title.trim();
                    if s.is_empty() { None } else { Some(s) }
                })
                .unwrap_or(common.title.trim());
            let len = count_chars(title);
            if len == 0 {
                push(
                    "TITLE_REQUIRED",
                    "shortTitle",
                    "error",
                    "小红书短标题不能为空".into(),
                );
            } else if let Some(max) = rule.title_max {
                if len > max {
                    push(
                        "XHS_TITLE_TOO_LONG",
                        "shortTitle",
                        "error",
                        format!("小红书标题严格限制 {max} 字以内（当前 {len} 字），请填写短标题或小红书专属标题"),
                    );
                }
            }
        }
        PlatformId::Channels => {
            let short_title = platforms
                .channels
                .short_title_override
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .or_else(|| {
                    let s = common.short_title.trim();
                    if s.is_empty() { None } else { Some(s) }
                })
                .unwrap_or(common.title.trim());
            let len = count_chars(short_title);
            let min = rule.short_title_min.unwrap_or(6);
            let max = rule.short_title_max.unwrap_or(16);
            if len == 0 {
                push(
                    "SHORT_TITLE_MISSING",
                    "shortTitle",
                    "warning",
                    format!("微信视频号建议填写 {min}-{max} 字短标题以展示在推荐卡片"),
                );
            } else if len < min {
                push(
                    "CHANNELS_SHORT_TITLE_TOO_SHORT",
                    "shortTitle",
                    "error",
                    format!("微信视频号短标题至少需要 {min} 个字（当前 {len} 字）"),
                );
            } else if len > max {
                push(
                    "CHANNELS_SHORT_TITLE_TOO_LONG",
                    "shortTitle",
                    "error",
                    format!("微信视频号短标题不能超过 {max} 个字（当前 {len} 字）"),
                );
            }
        }
        PlatformId::Kuaishou => {}
    }

    // 2. Description
    let desc_override = match platform {
        PlatformId::Bilibili => platforms.bilibili.description_override.as_deref(),
        PlatformId::Douyin => platforms.douyin.description_override.as_deref(),
        PlatformId::Xiaohongshu => platforms.xiaohongshu.description_override.as_deref(),
        PlatformId::Channels => platforms.channels.description_override.as_deref(),
        PlatformId::Kuaishou => platforms.kuaishou.description_override.as_deref(),
    };
    let description = desc_override
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(common.description.trim());
    let desc_len = count_chars(description);

    if desc_len == 0 {
        let sev = if platform == PlatformId::Kuaishou {
            "error"
        } else {
            "warning"
        };
        let msg = if platform == PlatformId::Kuaishou {
            "快手无独立标题栏，作品描述不能为空".to_string()
        } else {
            format!("{}作品简介为空，建议补充内容概要", rule.short_name)
        };
        push("DESCRIPTION_EMPTY", "description", sev, msg);
    } else if desc_len > rule.description_max {
        push(
            "DESCRIPTION_TOO_LONG",
            "description",
            "error",
            format!(
                "{}简介不能超过 {} 字（当前 {} 字）",
                rule.short_name, rule.description_max, desc_len
            ),
        );
    }

    // 3. Tags
    let tags_override = match platform {
        PlatformId::Bilibili => platforms.bilibili.tags_override.as_ref(),
        PlatformId::Douyin => platforms.douyin.tags_override.as_ref(),
        PlatformId::Xiaohongshu => platforms.xiaohongshu.tags_override.as_ref(),
        PlatformId::Channels => platforms.channels.tags_override.as_ref(),
        PlatformId::Kuaishou => platforms.kuaishou.tags_override.as_ref(),
    };
    let raw_tags = tags_override
        .filter(|v| !v.is_empty())
        .unwrap_or(&common.tags);
    let unique_tags = normalize_tags(raw_tags);

    if unique_tags.is_empty() {
        push(
            "TAGS_EMPTY",
            "tags",
            "warning",
            format!("未设置话题标签，建议添加 3-{} 个精准标签", rule.max_tags.min(5)),
        );
    } else if unique_tags.len() > rule.max_tags {
        push(
            "TAGS_OVER_LIMIT",
            "tags",
            "warning",
            format!(
                "{}最多支持 {} 个标签（当前 {} 个），填充时将自动截取前 {} 个",
                rule.short_name,
                rule.max_tags,
                unique_tags.len(),
                rule.max_tags
            ),
        );
    }

    for tag in &unique_tags {
        let t_len = count_chars(tag);
        if t_len > rule.tag_max_len {
            push(
                "TAG_TOO_LONG",
                "tags",
                "warning",
                format!("标签「{tag}」超过 {} 字限制（当前 {t_len} 字）", rule.tag_max_len),
            );
        }
    }

    if rule.supports_hashtags_in_desc && desc_len <= rule.description_max && !unique_tags.is_empty() {
        let hashtags: String = unique_tags
            .iter()
            .take(rule.max_tags)
            .map(|t| format!("#{t}"))
            .collect::<Vec<_>>()
            .join(" ");
        let combined = if description.is_empty() {
            hashtags
        } else {
            format!("{description}\n{hashtags}")
        };
        let combined_len = count_chars(&combined);
        if combined_len > rule.description_max {
            push(
                "DESCRIPTION_WITH_HASHTAGS_TOO_LONG",
                "description",
                "warning",
                format!(
                    "{}正文附加 #话题 后共 {combined_len} 字，超出 {} 字上限",
                    rule.short_name, rule.description_max
                ),
            );
        }
    }

    // 4. Video path
    if common.video.local_path.trim().is_empty() {
        push(
            "VIDEO_PATH_MISSING",
            "video",
            "warning",
            "尚未绑定本地视频文件路径".into(),
        );
    }

    // 5. Covers (3-cover system: 4:3, 16:9, 3:4)
    let has_four_by_three = common
        .covers
        .four_by_three_path
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty())
        || common
            .covers
            .four_by_three_url
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty());
    let has_landscape = common
        .covers
        .landscape_path
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty())
        || common
            .covers
            .landscape_url
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty());
    let has_portrait = common
        .covers
        .portrait_path
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty())
        || common
            .covers
            .portrait_url
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty());

    if !has_four_by_three && !has_landscape && !has_portrait {
        push(
            "COVER_MISSING",
            "covers",
            "warning",
            format!("尚未配置封面图（{}推荐：{}）", rule.short_name, rule.cover_hint),
        );
    } else if platform == PlatformId::Bilibili && (!has_four_by_three || !has_landscape) {
        push(
            "BILIBILI_DUAL_COVER_HINT",
            "covers",
            "info",
            if !has_landscape {
                "B站推荐同时配置 16:9 主封面与 4:3 推荐封面，当前缺少 16:9 主封面".into()
            } else {
                "B站支持同时配置 16:9 主封面与 4:3 推荐封面，建议补全 4:3 封面".into()
            },
        );
    } else if platform == PlatformId::Douyin && (!has_four_by_three || !has_portrait) {
        push(
            "DOUYIN_DUAL_COVER_HINT",
            "covers",
            "info",
            if !has_four_by_three {
                "抖音横封面为 4:3 比例，建议补充 4:3 封面（避免 16:9 封面两侧文字被裁切）".into()
            } else {
                "抖音支持同时上传 4:3 横封面与 3:4 竖封面，建议补全 3:4 竖封面".into()
            },
        );
    } else if rule.preferred_cover == "landscape" && !has_landscape && (has_portrait || has_four_by_three) {
        push(
            "COVER_PREFERRED_MISSING",
            "covers",
            "info",
            format!(
                "{}推荐 16:9 横版封面，当前将回退使用已有封面",
                rule.short_name
            ),
        );
    } else if rule.preferred_cover == "portrait" && !has_portrait && (has_landscape || has_four_by_three) {
        push(
            "COVER_PREFERRED_MISSING",
            "covers",
            "info",
            format!(
                "{}推荐 3:4 竖版封面，当前仅配置横版封面，填充时将回退使用",
                rule.short_name
            ),
        );
    } else if platform == PlatformId::Channels && (!has_landscape || !has_portrait) {
        push(
            "CHANNELS_DUAL_COVER_HINT",
            "covers",
            "info",
            "微信视频号支持同时上传 3:4 竖版与 16:9 横版双封面，建议补全另一比例".into(),
        );
    }

    // 6. Platform-specific checks
    if platform == PlatformId::Bilibili {
        let cfg = &platforms.bilibili;
        if cfg.copyright == "reprint"
            && cfg
                .reprint_source
                .as_deref()
                .map(str::trim)
                .unwrap_or("")
                .is_empty()
        {
            push(
                "BILIBILI_REPRINT_SOURCE_REQUIRED",
                "reprintSource",
                "error",
                "B站选择「转载」类型时必须填写转载来源".into(),
            );
        }
        if cfg.category.first().map_or(true, |p| p.trim().is_empty()) {
            push(
                "BILIBILI_CATEGORY_INCOMPLETE",
                "category",
                "warning",
                "B站投稿需要选择分区（如：知识）".into(),
            );
        }
    } else if platform == PlatformId::Channels {
        let cfg = &platforms.channels;
        let is_orig = cfg.is_original.unwrap_or(common.is_original);
        if is_orig
            && cfg
                .original_category
                .as_deref()
                .map(str::trim)
                .unwrap_or("")
                .is_empty()
        {
            push(
                "CHANNELS_ORIGINAL_CATEGORY_MISSING",
                "originalCategory",
                "warning",
                "微信视频号开启原创声明后建议选择原创内容类型".into(),
            );
        }
        if let Some(link) = cfg.ext_link.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            if !link.to_lowercase().starts_with("https://mp.weixin.qq.com/") {
                push(
                    "CHANNELS_EXT_LINK_FORMAT",
                    "extLink",
                    "warning",
                    "视频号扩展链接通常仅支持微信公众号文章链接 (https://mp.weixin.qq.com/...)".into(),
                );
            }
        }
    }

    // 7. Chapters validation (including Xiaohongshu V2!)
    if !common.chapters.is_empty() {
        let chapters_enabled = match platform {
            PlatformId::Bilibili => platforms.bilibili.enable_chapters.unwrap_or(true),
            PlatformId::Douyin => platforms.douyin.enable_chapters.unwrap_or(true),
            PlatformId::Xiaohongshu => platforms.xiaohongshu.enable_chapters.unwrap_or(true),
            _ => true,
        };

        if rule.supports_chapters && !chapters_enabled {
            push(
                "CHAPTERS_DISABLED",
                "chapters",
                "info",
                format!("{}已关闭视频章节同步，填充时将跳过章节写入", rule.short_name),
            );
        } else {
            let mut prev_secs: Option<u64> = None;
            for (idx, ch) in common.chapters.iter().enumerate() {
                match parse_timestamp_to_secs(&ch.time) {
                    None => push(
                        "CHAPTER_INVALID_TIME",
                        "chapters",
                        "error",
                        format!(
                            "第 {} 个章节时间戳「{}」格式无效（应为 MM:SS 或 HH:MM:SS）",
                            idx + 1,
                            ch.time
                        ),
                    ),
                    Some(secs) => {
                        if let Some(prev) = prev_secs {
                            if secs <= prev {
                                push(
                                    "CHAPTER_ORDER_INVALID",
                                    "chapters",
                                    "error",
                                    format!(
                                        "第 {} 个章节时间戳「{}」必须严格大于上一章节",
                                        idx + 1,
                                        ch.time
                                    ),
                                );
                            }
                        }
                        if let Some(dur) = common.video.duration_secs {
                            if dur > 0.0 && (secs as f64) > dur {
                                push(
                                    "CHAPTER_EXCEEDS_DURATION",
                                    "chapters",
                                    "error",
                                    format!(
                                        "第 {} 个章节时间戳「{}」超出视频总时长",
                                        idx + 1,
                                        ch.time
                                    ),
                                );
                            }
                        }
                        prev_secs = Some(secs);
                    }
                }
                if ch.title.trim().is_empty() {
                    push(
                        "CHAPTER_TITLE_EMPTY",
                        "chapters",
                        "error",
                        format!("第 {} 个章节名称不能为空", idx + 1),
                    );
                } else if matches!(platform, PlatformId::Xiaohongshu) {
                    let title_len = ch.title.trim().chars().count();
                    if title_len > 11 {
                        push(
                            "CHAPTER_TITLE_TOO_LONG",
                            "chapters",
                            "warning",
                            format!(
                                "第 {} 个章节名称为 {title_len} 字，超出小红书 11 字上限（建议精简名称并将详情写入章节简介）",
                                idx + 1
                            ),
                        );
                    }
                    if let Some(desc) = ch.description.as_deref() {
                        let desc_len = desc.trim().chars().count();
                        if desc_len > 100 {
                            push(
                                "CHAPTER_DESCRIPTION_TOO_LONG",
                                "chapters",
                                "warning",
                                format!(
                                    "第 {} 个章节简介为 {desc_len} 字，超出小红书 100 字上限",
                                    idx + 1
                                ),
                            );
                        }
                    }
                }
            }

            if let Some(max_ch) = rule.max_chapters {
                if common.chapters.len() > max_ch {
                    push(
                        "CHAPTERS_OVER_LIMIT",
                        "chapters",
                        "warning",
                        format!(
                            "{}最多支持 {max_ch} 个章节（当前 {} 个）",
                            rule.short_name,
                            common.chapters.len()
                        ),
                    );
                }
            }

            if !rule.supports_chapters {
                push(
                    "CHAPTERS_NOT_NATIVE",
                    "chapters",
                    "info",
                    format!(
                        "{}暂不支持原生分段看点，可在简介中一键附加时间轴文本",
                        rule.short_name
                    ),
                );
            }
        }
    }

    // 8. Schedule validation
    let platform_sched = match platform {
        PlatformId::Bilibili => platforms.bilibili.scheduled_at.as_deref(),
        PlatformId::Douyin => platforms.douyin.scheduled_at.as_deref(),
        PlatformId::Xiaohongshu => platforms.xiaohongshu.scheduled_at.as_deref(),
        PlatformId::Channels => platforms.channels.scheduled_at.as_deref(),
        PlatformId::Kuaishou => platforms.kuaishou.scheduled_at.as_deref(),
    };
    let sched_opt = platform_sched.or(common.scheduled_at.as_deref());
    if let Some(sched) = sched_opt.map(str::trim).filter(|s| !s.is_empty()) {
        match DateTime::parse_from_rfc3339(sched) {
            Err(_) => push(
                "SCHEDULE_INVALID_DATE",
                "scheduledAt",
                "error",
                format!("定时发布时间「{sched}」格式无效"),
            ),
            Ok(dt) => {
                let diff = dt.with_timezone(&Utc).signed_duration_since(now);
                let diff_ms = diff.num_milliseconds();
                if diff_ms <= 0 {
                    push(
                        "SCHEDULE_IN_PAST",
                        "scheduledAt",
                        "error",
                        "定时发布时间早于当前时间，请重新调整".into(),
                    );
                } else if diff.num_minutes() < rule.min_sched_mins {
                    push(
                        "SCHEDULE_TOO_SOON",
                        "scheduledAt",
                        "warning",
                        format!(
                            "{}定时发布通常需提前至少 {} 分钟",
                            rule.short_name, rule.min_sched_mins
                        ),
                    );
                } else if diff.num_days() > rule.max_sched_days {
                    push(
                        "SCHEDULE_TOO_FAR",
                        "scheduledAt",
                        "warning",
                        format!(
                            "{}定时发布最多支持未来 {} 天内",
                            rule.short_name, rule.max_sched_days
                        ),
                    );
                }
            }
        }
    }

    let mut issues = Vec::with_capacity(errors.len() + warnings.len() + infos.len());
    issues.extend(errors.iter().cloned());
    issues.extend(warnings.iter().cloned());
    issues.extend(infos.iter().cloned());

    ValidationResult {
        platform,
        valid: errors.is_empty(),
        errors,
        warnings,
        infos,
        issues,
    }
}

pub fn validate_work_all_platforms(work: &Work) -> Value {
    let mut map = serde_json::Map::new();
    for p in PlatformId::ALL {
        let res = validate_work_for_platform(work, p);
        map.insert(p.as_str().to_string(), json!(res));
    }
    Value::Object(map)
}

// ---------------- Tool Execution ----------------

fn tool_ok(payload: Value) -> Value {
    let pretty = serde_json::to_string_pretty(&payload).unwrap_or_else(|_| payload.to_string());
    json!({
        "content": [
            {
                "type": "text",
                "text": pretty
            }
        ],
        "structuredContent": payload,
        "isError": false
    })
}

fn tool_err(message: impl Into<String>) -> Value {
    let msg = message.into();
    json!({
        "content": [
            {
                "type": "text",
                "text": msg
            }
        ],
        "isError": true
    })
}

fn req_str<'a>(args: &'a Value, keys: &[&str]) -> Result<&'a str, String> {
    for k in keys {
        if let Some(s) = args.get(*k).and_then(|v| v.as_str()) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Ok(trimmed);
            }
        }
    }
    Err(format!("Missing required string parameter: {}", keys[0]))
}

async fn handle_tools_call(
    state: &AppState,
    params: Value,
) -> Result<Value, (i32, String, Option<Value>)> {
    let name = params
        .get("name")
        .and_then(|v| v.as_str())
        .ok_or_else(|| (-32602, "Missing tool name".to_string(), None))?;
    let args = params
        .get("arguments")
        .cloned()
        .unwrap_or_else(|| json!({}));

    let outcome: AppResult<Value> = match name {
        bilibili::SEARCH | bilibili::TAGS => {
            return Ok(match bilibili::query(state, name, args).await {
                Ok(data) => tool_ok(data),
                Err(error) => {
                    let mut result = tool_err(error.to_string());
                    result["structuredContent"] = error;
                    result
                }
            });
        }
        "get_health" => exec_get_health(state).await,
        "list_works" => exec_list_works(state, &args).await,
        "get_work" => exec_get_work(state, &args).await,
        "create_work" => exec_create_work(state, args).await,
        "update_work" => exec_update_work(state, args).await,
        "delete_work" => exec_delete_work(state, &args).await,
        "duplicate_work" => exec_duplicate_work(state, &args).await,
        "import_work_asset" => exec_import_work_asset(state, &args).await,
        "probe_video" => exec_probe_video(state, &args).await,
        "extract_cover_frame" => exec_extract_cover_frame(state, &args).await,
        "validate_work" => exec_validate_work(state, &args).await,
        "update_publish_status" => exec_update_publish_status(state, &args).await,
        "list_templates" => exec_list_templates(state, &args).await,
        "create_template" => exec_create_template(state, args).await,
        "apply_template_to_work" => exec_apply_template_to_work(state, &args).await,
        "delete_template" => exec_delete_template(state, &args).await,
        "list_fill_logs" => exec_list_fill_logs(state, &args).await,
        "list_accounts" => exec_list_accounts(state).await,
        "create_account" => exec_create_account(state, args).await,
        "list_publish_jobs" => exec_list_publish_jobs(state, &args).await,
        "enqueue_publish_jobs" => exec_enqueue_publish_jobs(state, args).await,
        "get_settings" => exec_get_settings(state).await,
        "update_settings" => exec_update_settings(state, args).await,
        "get_media_stats" => exec_get_media_stats(state).await,
        "sync_external_works" => exec_sync_external_works(state, &args).await,
        "reveal_file_in_finder" => exec_reveal_file_in_finder(&args).await,
        other => {
            return Err((-32602, format!("Unknown MCP tool: {other}"), None));
        }
    };

    match outcome {
        Ok(data) => Ok(tool_ok(data)),
        Err(err) => Ok(tool_err(err.to_string())),
    }
}

async fn exec_get_health(state: &AppState) -> AppResult<Value> {
    let db = state.db.clone();
    let works_count = tokio::task::spawn_blocking(move || db.count_works())
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;

    let health = HealthResponse {
        status: "ok".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        app_name: "CreatorFlow".to_string(),
        uptime_secs: state.started_at.elapsed().as_secs(),
        ffmpeg_available: state.ffmpeg_path.is_some(),
        ffprobe_available: state.ffprobe_path.is_some(),
        works_count,
        ws_clients: state.ws_clients.load(Ordering::Relaxed),
    };
    Ok(json!(health))
}

async fn exec_list_works(state: &AppState, args: &Value) -> AppResult<Value> {
    let account_id = args
        .get("accountId")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let q = args.get("q").and_then(|v| v.as_str()).map(|s| s.to_string());
    let status = args
        .get("status")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let platform = args
        .get("platform")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let limit = args
        .get("limit")
        .and_then(|v| v.as_u64())
        .map(|n| n as usize);
    let offset = args
        .get("offset")
        .and_then(|v| v.as_u64())
        .map(|n| n as usize);

    let db = state.db.clone();
    let res = tokio::task::spawn_blocking(move || {
        db.list_works_scoped(account_id, q, status, platform, limit, offset)
    })
    .await
    .map_err(|e| AppError::Internal(e.to_string()))??;
    Ok(json!(res))
}

async fn exec_get_work(state: &AppState, args: &Value) -> AppResult<Value> {
    let id = req_str(args, &["id", "workId"]).map_err(AppError::BadRequest)?.to_string();
    let include_validation = args
        .get("includeValidation")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    let db = state.db.clone();
    let work = tokio::task::spawn_blocking(move || db.get_work(&id))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;

    if include_validation {
        let validation = validate_work_all_platforms(&work);
        Ok(json!({
            "work": work,
            "validation": validation
        }))
    } else {
        Ok(json!(work))
    }
}

async fn exec_create_work(state: &AppState, args: Value) -> AppResult<Value> {
    let req: CreateWorkRequest = serde_json::from_value(args)
        .map_err(|e| AppError::BadRequest(format!("Invalid create_work payload: {e}")))?;

    let db = state.db.clone();
    let work = tokio::task::spawn_blocking(move || db.create_work(req))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;

    let work = auto_import_work_assets_if_needed(state, work).await?;
    state.broadcast("work.created", json!({ "work": work }));
    Ok(json!(work))
}

async fn exec_update_work(state: &AppState, mut args: Value) -> AppResult<Value> {
    let id = req_str(&args, &["id", "workId"])
        .map_err(AppError::BadRequest)?
        .to_string();

    if let Some(map) = args.as_object_mut() {
        map.remove("id");
        map.remove("workId");
    }

    let req: PatchWorkRequest = serde_json::from_value(args)
        .map_err(|e| AppError::BadRequest(format!("Invalid update_work payload: {e}")))?;

    let db = state.db.clone();
    let wid = id.clone();
    let work = tokio::task::spawn_blocking(move || db.patch_work(&wid, req))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;

    let work = auto_import_work_assets_if_needed(state, work).await?;
    state.broadcast("work.updated", json!({ "work": work }));
    Ok(json!(work))
}

async fn exec_delete_work(state: &AppState, args: &Value) -> AppResult<Value> {
    let id = req_str(args, &["id", "workId"])
        .map_err(AppError::BadRequest)?
        .to_string();
    let cleanup_override = args.get("cleanupMedia").and_then(|v| v.as_bool());

    let db = state.db.clone();
    let wid = id.clone();
    let (work, settings) = tokio::task::spawn_blocking(move || {
        let work = db.get_work(&wid)?;
        let settings = db.get_settings()?;
        db.delete_work(&wid)?;
        Ok::<_, AppError>((work, settings))
    })
    .await
    .map_err(|e| AppError::Internal(e.to_string()))??;

    let should_cleanup = cleanup_override.unwrap_or(settings.media_library.cleanup_on_delete);
    let cleaned_entries = if should_cleanup {
        let root_dir = resolve_root_dir(&settings, &state.current_media_dir());
        cleanup_work_media(&root_dir, &work).await.unwrap_or(0)
    } else {
        0
    };

    state.broadcast("work.deleted", json!({ "id": id }));
    Ok(json!({
        "deleted": true,
        "id": id,
        "cleanupMedia": should_cleanup,
        "cleanedEntries": cleaned_entries
    }))
}

async fn exec_duplicate_work(state: &AppState, args: &Value) -> AppResult<Value> {
    let id = req_str(args, &["id", "workId"])
        .map_err(AppError::BadRequest)?
        .to_string();
    let db = state.db.clone();
    let work = tokio::task::spawn_blocking(move || db.duplicate_work(&id))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;
    state.broadcast("work.created", json!({ "work": work }));
    Ok(json!(work))
}

async fn exec_import_work_asset(state: &AppState, args: &Value) -> AppResult<Value> {
    let work_id = req_str(args, &["workId", "id"]).map_err(AppError::BadRequest)?;
    let kind = req_str(args, &["kind"]).map_err(AppError::BadRequest)?;
    let local_path = req_str(args, &["localPath", "path"]).map_err(AppError::BadRequest)?;

    let mode_override = match args.get("storageMode") {
        Some(v) if !v.is_null() => Some(
            serde_json::from_value::<MediaStorageMode>(v.clone())
                .map_err(|e| AppError::BadRequest(format!("Invalid storageMode: {e}")))?,
        ),
        _ => None,
    };
    let auto_probe = args.get("autoProbe").and_then(|v| v.as_bool());

    let res = import_and_bind_work_asset(
        state,
        work_id,
        kind,
        local_path,
        mode_override,
        auto_probe,
    )
    .await?;
    Ok(json!(res))
}

async fn exec_probe_video(state: &AppState, args: &Value) -> AppResult<Value> {
    let path = req_str(args, &["path", "videoPath", "localPath"]).map_err(AppError::BadRequest)?;
    let info = probe_video(state.ffprobe_path.as_deref(), path).await?;
    Ok(json!(info))
}

async fn exec_extract_cover_frame(state: &AppState, args: &Value) -> AppResult<Value> {
    let video_path = req_str(args, &["videoPath", "path"]).map_err(AppError::BadRequest)?;
    let timestamp_secs = args
        .get("timestampSecs")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let orientation = args.get("orientation").and_then(|v| v.as_str());
    let bind_to_work_id = args
        .get("bindToWorkId")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let explicit_kind = args
        .get("bindKind")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let media_dir = state.current_media_dir();
    let frame = extract_frame(
        state.ffmpeg_path.as_deref(),
        state.ffprobe_path.as_deref(),
        video_path,
        timestamp_secs,
        orientation,
        &media_dir,
    )
    .await?;

    if let Some(work_id) = bind_to_work_id {
        let kind = explicit_kind.unwrap_or_else(|| {
            match orientation.map(|s| s.trim().to_lowercase()).as_deref() {
                Some("four_by_three") | Some("4:3") | Some("4x3") => "cover_4x3",
                Some("portrait") | Some("3:4") | Some("vertical") | Some("9:16") => {
                    "cover_portrait"
                }
                _ => "cover_landscape",
            }
        });

        let bound = import_and_bind_work_asset(
            state,
            work_id,
            kind,
            &frame.cover_path,
            Some(MediaStorageMode::Move),
            Some(false),
        )
        .await?;

        Ok(json!({
            "coverPath": bound.stored_path,
            "width": frame.width,
            "height": frame.height,
            "boundWorkId": work_id,
            "boundKind": kind,
            "work": bound.work
        }))
    } else {
        Ok(json!(frame))
    }
}

async fn exec_validate_work(state: &AppState, args: &Value) -> AppResult<Value> {
    let work_id = req_str(args, &["workId", "id"])
        .map_err(AppError::BadRequest)?
        .to_string();
    let platform_opt = match args.get("platform").and_then(|v| v.as_str()) {
        Some(p) if !p.trim().is_empty() && p.trim() != "all" => {
            Some(PlatformId::from_str(p).map_err(AppError::BadRequest)?)
        }
        _ => None,
    };

    let db = state.db.clone();
    let work = tokio::task::spawn_blocking(move || db.get_work(&work_id))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;

    if let Some(platform) = platform_opt {
        let res = validate_work_for_platform(&work, platform);
        Ok(json!(res))
    } else {
        let all = validate_work_all_platforms(&work);
        let all_valid = PlatformId::ALL
            .iter()
            .all(|p| all[p.as_str()]["valid"].as_bool().unwrap_or(false));
        Ok(json!({
            "workId": work.id,
            "allValid": all_valid,
            "platforms": all
        }))
    }
}

async fn exec_update_publish_status(state: &AppState, args: &Value) -> AppResult<Value> {
    let work_id = req_str(args, &["workId", "id"])
        .map_err(AppError::BadRequest)?
        .to_string();
    let platform_s = req_str(args, &["platform"]).map_err(AppError::BadRequest)?;
    let platform = PlatformId::from_str(platform_s).map_err(AppError::BadRequest)?;

    let status = match args.get("status").and_then(|v| v.as_str()) {
        Some(s) => Some(
            serde_json::from_value::<PublishStatus>(json!(s))
                .map_err(|e| AppError::BadRequest(format!("Invalid publish status '{s}': {e}")))?,
        ),
        None => None,
    };

    let parse_double_opt = |key: &str| -> Option<Option<String>> {
        args.get(key)
            .map(|v| v.as_str().map(|s| s.to_string()))
    };

    let req = UpdatePublishStateRequest {
        status,
        published_url: parse_double_opt("publishedUrl"),
        published_at: parse_double_opt("publishedAt"),
        last_filled_at: parse_double_opt("lastFilledAt"),
        last_error: parse_double_opt("lastError"),
        fill_report: None,
    };

    let db = state.db.clone();
    let wid = work_id.clone();
    let (work, saved_report) =
        tokio::task::spawn_blocking(move || db.update_publish_state(&wid, platform, req))
            .await
            .map_err(|e| AppError::Internal(e.to_string()))??;

    let plat_state = work.publish_states.get(platform).clone();
    state.broadcast(
        "publish.updated",
        json!({
            "workId": work.id,
            "platform": platform,
            "state": plat_state,
            "workStatus": work.status,
        }),
    );
    if let Some(report) = saved_report {
        state.broadcast("log.created", json!({ "report": report }));
    }

    Ok(json!(work))
}

async fn exec_list_templates(state: &AppState, args: &Value) -> AppResult<Value> {
    let account_id = args
        .get("accountId")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let db = state.db.clone();
    let items = tokio::task::spawn_blocking(move || db.list_templates_scoped(account_id))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;
    Ok(json!({ "items": items, "total": items.len() }))
}

async fn exec_list_accounts(state: &AppState) -> AppResult<Value> {
    let db = state.db.clone();
    let items = tokio::task::spawn_blocking(move || db.list_accounts())
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;
    let sessions = state.list_extension_sessions();
    Ok(json!({ "items": items, "sessions": sessions }))
}

async fn exec_create_account(state: &AppState, args: Value) -> AppResult<Value> {
    let req: crate::models::CreateAccountRequest = serde_json::from_value(args)
        .map_err(|e| AppError::BadRequest(format!("Invalid create_account arguments: {e}")))?;
    let db = state.db.clone();
    let acc = tokio::task::spawn_blocking(move || db.create_account(req))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;
    state.broadcast("account.created", json!({ "account": acc }));
    Ok(json!(acc))
}

async fn exec_list_publish_jobs(state: &AppState, args: &Value) -> AppResult<Value> {
    let account_id = args
        .get("accountId")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let work_id = args
        .get("workId")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let status = args
        .get("status")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let limit = args
        .get("limit")
        .and_then(|v| v.as_u64())
        .map(|n| n as usize);
    let db = state.db.clone();
    let items = tokio::task::spawn_blocking(move || {
        db.list_publish_jobs(account_id, work_id, status, limit)
    })
    .await
    .map_err(|e| AppError::Internal(e.to_string()))??;
    Ok(json!({ "items": items, "total": items.len() }))
}

async fn exec_enqueue_publish_jobs(state: &AppState, args: Value) -> AppResult<Value> {
    let req: crate::models::EnqueuePublishJobsRequest = serde_json::from_value(args)
        .map_err(|e| AppError::BadRequest(format!("Invalid enqueue_publish_jobs arguments: {e}")))?;
    let db = state.db.clone();
    let res = tokio::task::spawn_blocking(move || db.enqueue_publish_jobs(req))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;
    for job in &res.jobs {
        state.broadcast("job.created", json!({ "job": job }));
    }
    if !res.jobs.is_empty() {
        state.scheduler_notify.notify_one();
    }
    Ok(json!(res))
}

async fn exec_create_template(state: &AppState, args: Value) -> AppResult<Value> {
    let req: CreateTemplateRequest = serde_json::from_value(args)
        .map_err(|e| AppError::BadRequest(format!("Invalid create_template payload: {e}")))?;
    let db = state.db.clone();
    let tpl = tokio::task::spawn_blocking(move || db.create_template(req))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;
    Ok(json!(tpl))
}

async fn exec_apply_template_to_work(state: &AppState, args: &Value) -> AppResult<Value> {
    let work_id = req_str(args, &["workId", "id"])
        .map_err(AppError::BadRequest)?
        .to_string();
    let template_id = req_str(args, &["templateId"])
        .map_err(AppError::BadRequest)?
        .to_string();
    let overwrite_platforms = args
        .get("overwritePlatforms")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);

    let db = state.db.clone();
    let wid = work_id.clone();
    let tid = template_id.clone();
    let updated = tokio::task::spawn_blocking(move || {
        let work = db.get_work(&wid)?;
        let tpl = db.get_template(&tid)?;

        // Merge tags without duplicates (preserve work's tags first, append template tags)
        let mut merged_tags = work.common.tags.clone();
        let mut seen: HashSet<String> = merged_tags.iter().map(|t| t.to_lowercase()).collect();
        for t in &tpl.tags {
            let trimmed = t.trim().trim_start_matches('#').trim();
            if !trimmed.is_empty() && seen.insert(trimmed.to_lowercase()) {
                merged_tags.push(trimmed.to_string());
            }
        }

        // Append descriptionFooter if non-empty and not already present
        let mut new_desc = work.common.description.clone();
        if let Some(footer) = tpl
            .description_footer
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            if !new_desc.contains(footer) {
                if new_desc.trim().is_empty() {
                    new_desc = footer.to_string();
                } else {
                    new_desc = format!("{}\n{}", new_desc.trim_end(), footer);
                }
            }
        }

        let platforms_patch = if tpl.default_platforms.is_object()
            && !tpl
                .default_platforms
                .as_object()
                .map(|m| m.is_empty())
                .unwrap_or(true)
        {
            if overwrite_platforms {
                Some(tpl.default_platforms.clone())
            } else {
                // Keep existing overrides on top of template defaults
                let mut base = tpl.default_platforms.clone();
                let current_val = serde_json::to_value(&work.platforms)
                    .map_err(|e| AppError::Internal(e.to_string()))?;
                deep_merge_json(&mut base, current_val);
                Some(base)
            }
        } else {
            None
        };

        db.patch_work(
            &wid,
            PatchWorkRequest {
                common: Some(json!({
                    "tags": merged_tags,
                    "description": new_desc,
                })),
                platforms: platforms_patch,
                ..PatchWorkRequest::default()
            },
        )
    })
    .await
    .map_err(|e| AppError::Internal(e.to_string()))??;

    state.broadcast("work.updated", json!({ "work": updated }));
    Ok(json!(updated))
}

async fn exec_delete_template(state: &AppState, args: &Value) -> AppResult<Value> {
    let id = req_str(args, &["id", "templateId"])
        .map_err(AppError::BadRequest)?
        .to_string();
    let db = state.db.clone();
    let tid = id.clone();
    tokio::task::spawn_blocking(move || db.delete_template(&tid))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;
    Ok(json!({ "deleted": true, "id": id }))
}

async fn exec_list_fill_logs(state: &AppState, args: &Value) -> AppResult<Value> {
    let work_id = args
        .get("workId")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let platform = args
        .get("platform")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let limit = args
        .get("limit")
        .and_then(|v| v.as_u64())
        .map(|n| n as usize);

    let db = state.db.clone();
    let logs = tokio::task::spawn_blocking(move || db.list_logs(work_id, platform, limit))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;
    Ok(json!({ "items": logs, "total": logs.len() }))
}

async fn exec_get_settings(state: &AppState) -> AppResult<Value> {
    let db = state.db.clone();
    let settings = tokio::task::spawn_blocking(move || db.get_settings())
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;
    Ok(json!(settings))
}

async fn exec_update_settings(state: &AppState, args: Value) -> AppResult<Value> {
    let patch = if let Some(inner) = args.get("settings").filter(|v| v.is_object()) {
        inner.clone()
    } else {
        args
    };

    let db = state.db.clone();
    let updated = tokio::task::spawn_blocking(move || db.patch_settings(patch))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;

    state.set_api_key(updated.api_key.clone());
    let resolved_dir = resolve_root_dir(&updated, &state.current_media_dir());
    state.set_media_dir(resolved_dir);
    Ok(json!(updated))
}

async fn exec_get_media_stats(state: &AppState) -> AppResult<Value> {
    let stats = compute_media_stats(state).await?;
    Ok(json!(stats))
}

async fn exec_sync_external_works(state: &AppState, args: &Value) -> AppResult<Value> {
    let config: ExternalApiConfig = match args.get("config").filter(|v| v.is_object()) {
        Some(v) => serde_json::from_value(v.clone())
            .map_err(|e| AppError::BadRequest(format!("Invalid external API config: {e}")))?,
        None => {
            let db = state.db.clone();
            let settings = tokio::task::spawn_blocking(move || db.get_settings())
                .await
                .map_err(|e| AppError::Internal(e.to_string()))??;
            settings.external_api
        }
    };

    let (summary, touched) =
        sync_from_external_api(&state.http_client, &state.db, &config).await?;
    for (work, created) in touched {
        if created {
            state.broadcast("work.created", json!({ "work": work }));
        } else {
            state.broadcast("work.updated", json!({ "work": work }));
        }
    }
    Ok(json!(summary))
}

async fn exec_reveal_file_in_finder(args: &Value) -> AppResult<Value> {
    let path = req_str(args, &["path"]).map_err(AppError::BadRequest)?;
    let resolved = reveal_in_finder(path).await?;
    Ok(json!({ "ok": true, "path": resolved }))
}

// ---------------- MCP Resources ----------------

async fn handle_resources_read(
    state: &AppState,
    params: Value,
) -> Result<Value, (i32, String, Option<Value>)> {
    let uri = params
        .get("uri")
        .and_then(|v| v.as_str())
        .ok_or_else(|| (-32602, "Missing resource uri".to_string(), None))?;

    let data: AppResult<Value> = if uri == "creatorflow://health" {
        exec_get_health(state).await
    } else if uri == "creatorflow://works" {
        let db = state.db.clone();
        tokio::task::spawn_blocking(move || db.list_works(None, None, None, Some(200), Some(0)))
            .await
            .map_err(|e| AppError::Internal(e.to_string()))
            .and_then(|r| r.map(|list| json!(list)))
    } else if let Some(work_id) = uri.strip_prefix("creatorflow://works/") {
        if work_id.trim().is_empty() {
            Err(AppError::BadRequest("Work ID is required in resource URI".into()))
        } else {
            let wid = work_id.to_string();
            let db = state.db.clone();
            tokio::task::spawn_blocking(move || db.get_work(&wid))
                .await
                .map_err(|e| AppError::Internal(e.to_string()))
                .and_then(|r| r.map(|w| json!(w)))
        }
    } else if uri == "creatorflow://templates" {
        let db = state.db.clone();
        tokio::task::spawn_blocking(move || db.list_templates())
            .await
            .map_err(|e| AppError::Internal(e.to_string()))
            .and_then(|r| r.map(|t| json!(t)))
    } else if uri == "creatorflow://settings" {
        exec_get_settings(state).await
    } else if uri == "creatorflow://media-stats" {
        exec_get_media_stats(state).await
    } else {
        return Err((-32002, format!("Resource not found: {uri}"), None));
    };

    match data {
        Ok(val) => {
            let text = serde_json::to_string_pretty(&val).unwrap_or_else(|_| val.to_string());
            Ok(json!({
                "contents": [
                    {
                        "uri": uri,
                        "mimeType": "application/json",
                        "text": text
                    }
                ]
            }))
        }
        Err(AppError::NotFound(msg)) => Err((-32002, msg, None)),
        Err(e) => Err((-32603, e.to_string(), None)),
    }
}

// ---------------- MCP Prompts ----------------

fn handle_prompts_get(params: &Value) -> Result<Value, (i32, String, Option<Value>)> {
    let name = params
        .get("name")
        .and_then(|v| v.as_str())
        .ok_or_else(|| (-32602, "Missing prompt name".to_string(), None))?;

    if name != "prepare_multi_platform_work" {
        return Err((-32602, format!("Unknown prompt: {name}"), None));
    }

    let args = params
        .get("arguments")
        .cloned()
        .unwrap_or_else(|| json!({}));
    let topic = args
        .get("topic")
        .and_then(|v| v.as_str())
        .unwrap_or("待发布视频主题");
    let video_path = args
        .get("videoPath")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let style = args
        .get("style")
        .and_then(|v| v.as_str())
        .unwrap_or("专业干货、清晰实用、不过度标题党");
    let work_id = args.get("workId").and_then(|v| v.as_str()).unwrap_or("");

    let mut prompt_text = format!(
        "请为 CreatorFlow（创流）准备一条面向中国五大视频平台（B站、抖音、小红书、微信视频号、快手）的高转化多平台发布作品。\n\n\
         - **视频主题 / 概要**: {topic}\n\
         - **文案风格**: {style}\n"
    );
    if !video_path.is_empty() {
        prompt_text.push_str(&format!("- **本地视频路径**: `{video_path}`\n"));
    }
    if !work_id.is_empty() {
        prompt_text.push_str(&format!("- **已有作品 ID（更新模式）**: `{work_id}`\n"));
    }

    prompt_text.push_str(
        "\n### 平台合规硬约束（必须 100% 满足 `validate_work` 零错误）：\n\
         1. **B站 (`bilibili`)**：标题 ≤ 80 字，简介 ≤ 2000 字，标签 ≤ 10 个，必选分区（如 `[\"知识\"]`，投稿页只有一级分区），支持原生章节（`enableChapters: true`），推荐 16:9 横版封面，填写动态文案 `dynamicText`。\n\
         2. **抖音 (`douyin`)**：标题 ≤ 30 字（写入 `platforms.douyin.titleOverride`），简介 ≤ 1000 字，精准标签 ≤ 5 个，支持原生章节（`enableChapters: true`）。\n\
         3. **小红书 (`xiaohongshu`)**：短标题严格 ≤ 20 字（写入 `platforms.xiaohongshu.titleOverride`），正文 ≤ 1000 字，标签 ≤ 10 个，**支持原生视频章节（`enableChapters: true`）**，推荐 3:4 竖版封面。\n\
         4. **微信视频号 (`channels`)**：短标题必须 **6-16 字**（写入 `platforms.channels.shortTitleOverride`），正文 ≤ 1000 字，标签 ≤ 10 个，原创时设置 `originalCategory`（如 `科技数码`、`知识`），支持 3:4 + 16:9 双封面。\n\
         5. **快手 (`kuaishou`)**：无独立标题栏，简介必填且 ≤ 500 字，标签 ≤ 4 个，设置二级分类 `category`，支持原生视频章节（`enableChapters: true`，最多 10 个章节、单条 ≤ 12 字、相邻间隔 > 5 秒）。\n\
         6. **通用章节 (`common.chapters`)**：按 `MM:SS` 严格递增，首章从 `00:00` 开始，覆盖核心看点。\n\n\
         ### 推荐工具调用流程：\n\
         1. 若提供了本地视频路径，先调用 `probe_video` 读取时长与分辨率，再调用 `extract_cover_frame` 分别截取 `landscape` (16:9) 与 `portrait` (3:4) 封面。\n\
         2. 调用 `create_work`（或 `update_work`）写入完整 5 平台文案、标签、章节与本地资产路径（系统会自动按媒体库策略归档资产）。\n\
         3. 调用 `validate_work` 验证全部 5 个平台均达到 `valid: true`，如有错误立即修正并重新验证。\n\
         4. 向创作者汇报作品 ID、各平台适配亮点及封面/视频托管路径。"
    );

    Ok(json!({
        "description": "引导 AI Agent 将一个视频主题/本地素材适配为符合 B站、抖音、小红书、微信视频号、快手 5 大平台规范的完整 CreatorFlow 作品。",
        "messages": [
            {
                "role": "user",
                "content": {
                    "type": "text",
                    "text": prompt_text
                }
            }
        ]
    }))
}

// ---------------- Catalog Definitions ----------------

pub fn mcp_resources_catalog() -> Value {
    json!([
        {
            "uri": "creatorflow://health",
            "name": "CreatorFlow Server Health",
            "description": "Server status, version, ffmpeg/ffprobe availability, works count, and active WebSocket clients.",
            "mimeType": "application/json"
        },
        {
            "uri": "creatorflow://works",
            "name": "All Works",
            "description": "List of all multi-platform video works stored in CreatorFlow.",
            "mimeType": "application/json"
        },
        {
            "uri": "creatorflow://templates",
            "name": "Metadata Templates",
            "description": "Reusable publishing templates (default tags, description footers, platform presets).",
            "mimeType": "application/json"
        },
        {
            "uri": "creatorflow://settings",
            "name": "Application Settings",
            "description": "Current CreatorFlow settings including managed media library policy, publishing defaults, MCP config, and custom selectors.",
            "mimeType": "application/json"
        },
        {
            "uri": "creatorflow://media-stats",
            "name": "Managed Media Library Statistics",
            "description": "Real-time disk usage, video/cover/work folder counts, SQLite DB size, and MCP endpoints.",
            "mimeType": "application/json"
        }
    ])
}

pub fn mcp_resource_templates() -> Value {
    json!([
        {
            "uriTemplate": "creatorflow://works/{id}",
            "name": "Work Detail by ID",
            "description": "Full metadata, 5-platform overrides, chapters, assets, and publish states for a specific work.",
            "mimeType": "application/json"
        }
    ])
}

pub fn mcp_prompts_catalog() -> Value {
    json!([
        {
            "name": "prepare_multi_platform_work",
            "description": "Adapt one video topic or local video file into compliant 5-platform copy, short titles, hashtags, covers, and chapters (including Xiaohongshu chapters) in CreatorFlow.",
            "arguments": [
                {
                    "name": "topic",
                    "description": "Video topic, outline, or raw script summary",
                    "required": false
                },
                {
                    "name": "videoPath",
                    "description": "Optional absolute local path to the rendered video file",
                    "required": false
                },
                {
                    "name": "style",
                    "description": "Desired copywriting tone/style",
                    "required": false
                },
                {
                    "name": "workId",
                    "description": "Optional existing CreatorFlow work ID to update instead of creating a new work",
                    "required": false
                }
            ]
        }
    ])
}

pub fn mcp_tools_catalog() -> Value {
    let bilibili_fields = "Set bilibili.activityTag to an exact name from bilibili_search_topics. \
        With a topic, include at most 9 ordinary tags in tagsOverride. Set creationStatement to \
        ai_generated or none, omit to keep the current choice, or clear with null. allowReprint=false adds the \
        self-made 禁止转载 declaration (original works only; it can be combined with any creation statement). \
        allowRemix controls 允许二创 and falls back to allowReprint when omitted.";
    json!([
        bilibili::search_tool(),
        bilibili::tags_tool(),
        {
            "name": "get_health",
            "description": "Get CreatorFlow server health, version, ffmpeg/ffprobe availability, works count, and active WebSocket clients.",
            "inputSchema": {
                "type": "object",
                "properties": {}
            }
        },
        {
            "name": "list_works",
            "description": "Search and filter works in CreatorFlow by keyword, work/publish status, platform, and pagination.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "q": { "type": "string", "description": "Full-text search keyword across title, shortTitle, description, tags, and notes" },
                    "status": { "type": "string", "description": "Filter by work status (draft|ready|partial|published) or publish status when platform is set (pending|filled|published|failed)" },
                    "platform": { "type": "string", "enum": ["bilibili", "douyin", "xiaohongshu", "channels", "kuaishou"] },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 500 },
                    "offset": { "type": "integer", "minimum": 0 }
                }
            }
        },
        {
            "name": "get_work",
            "description": "Fetch a single work by ID, optionally including its 5-platform compliance validation report.",
            "inputSchema": {
                "type": "object",
                "required": ["id"],
                "properties": {
                    "id": { "type": "string", "description": "Work ID (e.g. work-...)" },
                    "includeValidation": { "type": "boolean", "description": "If true, also returns 5-platform validation results" }
                }
            }
        },
        {
            "name": "create_work",
            "description": "Create a new multi-platform video work with common metadata, 5-platform overrides (including xiaohongshu.enableChapters), chapters, and automatic managed media library archiving for existing local paths.",
            "inputSchema": {
                "type": "object",
                "required": ["common"],
                "properties": {
                    "externalId": { "type": "string" },
                    "status": { "type": "string", "enum": ["draft", "ready", "partial", "published"] },
                    "common": {
                        "type": "object",
                        "description": "Common work metadata: title, shortTitle, description, tags[], isOriginal, video{localPath,...}, covers{fourByThreePath,landscapePath,portraitPath}, chapters[{time,title,description?}], scheduledAt, location"
                    },
                    "platforms": {
                        "type": "object",
                        "description": format!("Per-platform overrides for bilibili (noWatermark defaults to false), douyin, xiaohongshu (supports enableChapters), channels, kuaishou (max 4 tags). {bilibili_fields}")
                    },
                    "notes": { "type": "string" }
                }
            }
        },
        {
            "name": "update_work",
            "description": "Incrementally patch any fields of an existing work (common metadata, platform overrides, chapters, tags, notes, or status) without overwriting omitted nested fields.",
            "inputSchema": {
                "type": "object",
                "required": ["id"],
                "properties": {
                    "id": { "type": "string", "description": "Work ID to update" },
                    "externalId": { "type": ["string", "null"] },
                    "status": { "type": "string", "enum": ["draft", "ready", "partial", "published"] },
                    "common": { "type": "object" },
                    "platforms": { "type": "object", "description": bilibili_fields },
                    "publishStates": { "type": "object" },
                    "notes": { "type": ["string", "null"] }
                }
            }
        },
        {
            "name": "delete_work",
            "description": "Delete a work by ID, optionally cleaning up its managed media folder inside the media library rootDir.",
            "inputSchema": {
                "type": "object",
                "required": ["id"],
                "properties": {
                    "id": { "type": "string" },
                    "cleanupMedia": { "type": "boolean", "description": "Override settings.mediaLibrary.cleanupOnDelete for this deletion" }
                }
            }
        },
        {
            "name": "duplicate_work",
            "description": "Clone an existing work into a new draft/ready copy with all 5 platform publish states reset to pending.",
            "inputSchema": {
                "type": "object",
                "required": ["id"],
                "properties": {
                    "id": { "type": "string" }
                }
            }
        },
        {
            "name": "import_work_asset",
            "description": "Attach and import a local video or cover file into a work using the managed media library policy (APFS CoW copy, move, or reference) with optional ffprobe auto-probing.",
            "inputSchema": {
                "type": "object",
                "required": ["workId", "kind", "localPath"],
                "properties": {
                    "workId": { "type": "string" },
                    "kind": { "type": "string", "enum": ["video", "cover_4x3", "cover_landscape", "cover_portrait"] },
                    "localPath": { "type": "string", "description": "Absolute local file path" },
                    "storageMode": { "type": "string", "enum": ["copy", "move", "reference"] },
                    "autoProbe": { "type": "boolean", "description": "Whether to run ffprobe on imported videos (defaults to settings.mediaLibrary.autoProbeVideo)" }
                }
            }
        },
        {
            "name": "probe_video",
            "description": "Inspect a local video file using ffprobe to read durationSecs, width, height, fps, sizeBytes, codec, and aspectRatio.",
            "inputSchema": {
                "type": "object",
                "required": ["path"],
                "properties": {
                    "path": { "type": "string", "description": "Absolute local video file path" }
                }
            }
        },
        {
            "name": "extract_cover_frame",
            "description": "Extract a JPG cover frame from a local video at a timestamp using ffmpeg with optional 4:3, 16:9 landscape, or 3:4 portrait crop, and optionally bind it directly to a work.",
            "inputSchema": {
                "type": "object",
                "required": ["videoPath", "timestampSecs"],
                "properties": {
                    "videoPath": { "type": "string" },
                    "timestampSecs": { "type": "number", "minimum": 0 },
                    "orientation": { "type": "string", "enum": ["four_by_three", "landscape", "portrait", "vertical", "original"] },
                    "bindToWorkId": { "type": "string", "description": "If set, immediately archives and attaches the extracted cover to this work" },
                    "bindKind": { "type": "string", "enum": ["cover_4x3", "cover_landscape", "cover_portrait"] }
                }
            }
        },
        {
            "name": "validate_work",
            "description": "Validate a work against Chinese video platform constraints (title/shortTitle lengths, description, tags, covers, chapters including Xiaohongshu chapters, original flags, and schedule window) for one or all 5 platforms.",
            "inputSchema": {
                "type": "object",
                "required": ["workId"],
                "properties": {
                    "workId": { "type": "string" },
                    "platform": { "type": "string", "enum": ["bilibili", "douyin", "xiaohongshu", "channels", "kuaishou"] }
                }
            }
        },
        {
            "name": "update_publish_status",
            "description": "Update a work's publish status (pending/filled/published/failed), publishedUrl, or lastError for a specific platform and automatically recompute top-level work status.",
            "inputSchema": {
                "type": "object",
                "required": ["workId", "platform", "status"],
                "properties": {
                    "workId": { "type": "string" },
                    "platform": { "type": "string", "enum": ["bilibili", "douyin", "xiaohongshu", "channels", "kuaishou"] },
                    "status": { "type": "string", "enum": ["pending", "filled", "published", "failed"] },
                    "publishedUrl": { "type": ["string", "null"] },
                    "publishedAt": { "type": ["string", "null"] },
                    "lastFilledAt": { "type": ["string", "null"] },
                    "lastError": { "type": ["string", "null"] }
                }
            }
        },
        {
            "name": "list_templates",
            "description": "List all reusable publishing metadata template presets.",
            "inputSchema": {
                "type": "object",
                "properties": {}
            }
        },
        {
            "name": "create_template",
            "description": "Create a reusable publishing metadata template preset (default tags, descriptionFooter, defaultPlatforms).",
            "inputSchema": {
                "type": "object",
                "required": ["name"],
                "properties": {
                    "name": { "type": "string" },
                    "description": { "type": "string" },
                    "tags": { "type": "array", "items": { "type": "string" } },
                    "descriptionFooter": { "type": "string" },
                    "defaultPlatforms": { "type": "object" }
                }
            }
        },
        {
            "name": "apply_template_to_work",
            "description": "Apply a template preset to an existing work (merges tags without duplicates, appends descriptionFooter, and merges defaultPlatforms).",
            "inputSchema": {
                "type": "object",
                "required": ["workId", "templateId"],
                "properties": {
                    "workId": { "type": "string" },
                    "templateId": { "type": "string" },
                    "overwritePlatforms": { "type": "boolean", "description": "If true (default), template platform defaults override matching fields; if false, existing work overrides take precedence" }
                }
            }
        },
        {
            "name": "delete_template",
            "description": "Delete a template preset by ID.",
            "inputSchema": {
                "type": "object",
                "required": ["id"],
                "properties": {
                    "id": { "type": "string" }
                }
            }
        },
        {
            "name": "list_fill_logs",
            "description": "List Chrome extension autofill execution reports, optionally filtered by workId and platform.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "workId": { "type": "string" },
                    "platform": { "type": "string", "enum": ["bilibili", "douyin", "xiaohongshu", "channels", "kuaishou"] },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 500 }
                }
            }
        },
        {
            "name": "get_settings",
            "description": "Read full CreatorFlow settings including managed media library policy, publishing defaults, MCP config, external API sync, and custom selectors.",
            "inputSchema": {
                "type": "object",
                "properties": {}
            }
        },
        {
            "name": "update_settings",
            "description": "Patch CreatorFlow settings (supports deep partial updates to theme, mediaLibrary, publishingDefaults, mcp, externalApi, customSelectors, etc.).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "settings": { "type": "object", "description": "Partial AppSettings patch object (or pass AppSettings fields directly at top level)" }
                }
            }
        },
        {
            "name": "get_media_stats",
            "description": "Inspect managed media library disk statistics (totalBytes, videoCount, coverCount, workFolderCount, dbBytes, dbPath, mcpBinaryPath, mcpHttpUrl).",
            "inputSchema": {
                "type": "object",
                "properties": {}
            }
        },
        {
            "name": "sync_external_works",
            "description": "Trigger synchronization from a configured external Web API / CMS source to create/update works.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "config": { "type": "object", "description": "Optional one-off ExternalApiConfig override" }
                }
            }
        },
        {
            "name": "reveal_file_in_finder",
            "description": "Reveal a local media file or directory in macOS Finder (open -R).",
            "inputSchema": {
                "type": "object",
                "required": ["path"],
                "properties": {
                    "path": { "type": "string" }
                }
            }
        },
        {
            "name": "list_accounts",
            "description": "List all isolated CreatorFlow multi-account workspaces and currently connected Chrome extension sessions.",
            "inputSchema": {
                "type": "object",
                "properties": {}
            }
        },
        {
            "name": "create_account",
            "description": "Create a new isolated multi-account workspace backed by its own dedicated Chrome Profile.",
            "inputSchema": {
                "type": "object",
                "required": ["name"],
                "properties": {
                    "name": { "type": "string" },
                    "color": { "type": "string" },
                    "notes": { "type": "string" },
                    "chromeProfileMode": { "type": "string", "enum": ["isolated_dir", "chrome_profile"] },
                    "chromeUserDataDir": { "type": "string" },
                    "chromeProfileDirectory": { "type": "string" }
                }
            }
        },
        {
            "name": "list_publish_jobs",
            "description": "List multi-platform auto-publish queue jobs filtered by accountId, workId, or status.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "accountId": { "type": "string" },
                    "workId": { "type": "string" },
                    "status": { "type": "string" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 500 }
                }
            }
        },
        {
            "name": "enqueue_publish_jobs",
            "description": "Enqueue works into the per-account publish queue. Defaults to dispatchMode='concurrent' (different platforms of the same account run in parallel while same account+platform serializes); pass dispatchMode='staggered' (or legacy staggerSeconds > 0) for serial staggered execution. Review mode is default, or opt-in auto_publish.",
            "inputSchema": {
                "type": "object",
                "required": ["workIds"],
                "properties": {
                    "accountId": { "type": "string" },
                    "workIds": { "type": "array", "items": { "type": "string" } },
                    "platforms": { "type": "array", "items": { "type": "string", "enum": ["bilibili", "douyin", "xiaohongshu", "channels", "kuaishou"] } },
                    "mode": { "type": "string", "enum": ["review", "auto_publish"] },
                    "dispatchMode": { "type": "string", "enum": ["concurrent", "staggered"], "description": "Default 'concurrent' runs different platforms of the same account concurrently; 'staggered' serializes all platforms per account with staggerSeconds delay." },
                    "staggerSeconds": { "type": "integer", "minimum": 0, "maximum": 3600, "description": "Used when dispatchMode is 'staggered' (clamped 5..3600, default 30). Passing > 0 without dispatchMode infers 'staggered' for backwards compatibility." }
                }
            }
        }
    ])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{WorkCommon, WorkPlatforms, WorkPublishStates, WorkStatus, DEFAULT_ACCOUNT_ID};

    #[test]
    fn test_bilibili_validation_accepts_a_single_partition() {
        let mut work = Work {
            id: "w-bili-partition".to_string(),
            account_id: DEFAULT_ACCOUNT_ID.to_string(),
            external_id: None,
            status: WorkStatus::Ready,
            common: WorkCommon::default(),
            platforms: WorkPlatforms::default(),
            publish_states: WorkPublishStates::default(),
            notes: None,
            created_at: String::new(),
            updated_at: String::new(),
        };
        let incomplete = |work: &Work| {
            validate_work_for_platform(work, PlatformId::Bilibili)
                .warnings
                .iter()
                .any(|w| w.code == "BILIBILI_CATEGORY_INCOMPLETE")
        };
        work.platforms.bilibili.category = vec!["知识".to_string()];
        assert!(!incomplete(&work));
        work.platforms.bilibili.category = vec![];
        assert!(incomplete(&work));
    }

    #[test]
    fn test_kuaishou_validation_enforces_max_4_tags() {
        let mut work = Work {
            id: "w-ks-tags".to_string(),
            account_id: DEFAULT_ACCOUNT_ID.to_string(),
            external_id: None,
            status: WorkStatus::Ready,
            common: WorkCommon {
                title: "测试作品".to_string(),
                short_title: "测试短标题".to_string(),
                description: "快手简介正文内容".to_string(),
                tags: vec![
                    "高中地理".to_string(),
                    "必修一".to_string(),
                    "大气的组成和垂直分层".to_string(),
                    "地理知识讲解".to_string(),
                ],
                ..Default::default()
            },
            platforms: WorkPlatforms::default(),
            publish_states: WorkPublishStates::default(),
            notes: None,
            created_at: String::new(),
            updated_at: String::new(),
        };

        let four_res = validate_work_for_platform(&work, PlatformId::Kuaishou);
        assert!(
            !four_res.warnings.iter().any(|w| w.code == "TAGS_OVER_LIMIT"),
            "4 tags should be within Kuaishou limit"
        );

        work.common.tags.push("人教版".to_string());
        let five_res = validate_work_for_platform(&work, PlatformId::Kuaishou);
        let over = five_res
            .warnings
            .iter()
            .find(|w| w.code == "TAGS_OVER_LIMIT")
            .expect("5 tags should trigger TAGS_OVER_LIMIT warning for Kuaishou");
        assert!(over.message.contains("最多支持 4 个标签"));
    }
}
