use std::collections::HashSet;

use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use serde_json::{json, Map, Value};

use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::models::{
    Chapter, CoverAssets, ExternalApiConfig, ExternalFieldMapping, SyncExternalResponse, VideoMeta,
    Work, WorkCommon, WorkStatus,
};

/// Resolves dot-path / JSONPath-lite expressions such as:
/// - `"data.items"`
/// - `"$.data.items[0].title"`
/// - `"covers.0.url"`
pub fn resolve_dot_path<'a>(value: &'a Value, path: &str) -> Option<&'a Value> {
    let trimmed = path.trim();
    if trimmed.is_empty() || trimmed == "." || trimmed == "$" {
        return Some(value);
    }

    let cleaned = trimmed
        .strip_prefix("$.")
        .or_else(|| trimmed.strip_prefix('$'))
        .unwrap_or(trimmed);

    let segments = parse_path_segments(cleaned);
    let mut current = value;

    for segment in segments {
        match current {
            Value::Object(map) => {
                current = map.get(&segment)?;
            }
            Value::Array(arr) => {
                let idx: usize = segment.parse().ok()?;
                current = arr.get(idx)?;
            }
            _ => return None,
        }
    }

    Some(current)
}

fn parse_path_segments(path: &str) -> Vec<String> {
    let mut segments = Vec::new();
    let mut buf = String::new();
    let mut chars = path.chars().peekable();

    while let Some(c) = chars.next() {
        match c {
            '.' => {
                if !buf.is_empty() {
                    segments.push(std::mem::take(&mut buf));
                }
            }
            '[' => {
                if !buf.is_empty() {
                    segments.push(std::mem::take(&mut buf));
                }
                let mut bracket = String::new();
                for bc in chars.by_ref() {
                    if bc == ']' {
                        break;
                    }
                    bracket.push(bc);
                }
                let unquoted = bracket
                    .trim()
                    .trim_matches('"')
                    .trim_matches('\'')
                    .to_string();
                if !unquoted.is_empty() {
                    segments.push(unquoted);
                }
            }
            other => buf.push(other),
        }
    }

    if !buf.is_empty() {
        segments.push(buf);
    }

    segments
}

fn read_value<'a>(
    item: &'a Value,
    mapped_path: &Option<String>,
    fallback_keys: &[&str],
) -> Option<&'a Value> {
    if let Some(ref p) = mapped_path {
        if !p.trim().is_empty() {
            return resolve_dot_path(item, p);
        }
    }
    fallback_keys
        .iter()
        .find_map(|k| resolve_dot_path(item, k))
}

fn as_string(val: &Value) -> Option<String> {
    match val {
        Value::String(s) => {
            let t = s.trim();
            if t.is_empty() {
                None
            } else {
                Some(t.to_string())
            }
        }
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        _ => None,
    }
}

fn read_string(item: &Value, path: &Option<String>, fallback_keys: &[&str]) -> Option<String> {
    read_value(item, path, fallback_keys).and_then(as_string)
}

fn read_bool(item: &Value, path: &Option<String>, fallback_keys: &[&str]) -> Option<bool> {
    let val = read_value(item, path, fallback_keys)?;
    match val {
        Value::Bool(b) => Some(*b),
        Value::Number(n) => Some(n.as_i64().unwrap_or(0) != 0),
        Value::String(s) => match s.trim().to_lowercase().as_str() {
            "true" | "1" | "yes" | "original" | "原创" | "自制" => Some(true),
            "false" | "0" | "no" | "reprint" | "转载" => Some(false),
            _ => None,
        },
        _ => None,
    }
}

fn read_tags(item: &Value, path: &Option<String>, fallback_keys: &[&str]) -> Vec<String> {
    let Some(val) = read_value(item, path, fallback_keys) else {
        return Vec::new();
    };

    let raw_items: Vec<String> = match val {
        Value::Array(arr) => arr
            .iter()
            .filter_map(|v| match v {
                Value::String(s) => Some(s.trim().trim_start_matches('#').to_string()),
                Value::Number(n) => Some(n.to_string()),
                Value::Object(map) => ["name", "label", "tag", "title"]
                    .iter()
                    .find_map(|k| map.get(*k).and_then(as_string))
                    .map(|s| s.trim_start_matches('#').to_string()),
                _ => None,
            })
            .filter(|s| !s.is_empty())
            .collect(),
        Value::String(s) => s
            .split([',', '，', ';', '；', '\n', '\r'])
            .flat_map(|seg| seg.split_whitespace())
            .map(|part| part.trim().trim_start_matches('#').to_string())
            .filter(|part| !part.is_empty())
            .collect(),
        _ => Vec::new(),
    };

    let mut seen = HashSet::new();
    raw_items
        .into_iter()
        .filter(|t| seen.insert(t.clone()))
        .collect()
}

fn read_category(item: &Value, path: &Option<String>) -> Vec<String> {
    let Some(val) = read_value(item, path, &["platforms.bilibili.category", "bilibiliCategory"])
    else {
        return Vec::new();
    };

    match val {
        Value::Array(arr) => arr.iter().filter_map(as_string).collect(),
        Value::String(s) => s
            .split(['/', ',', '，', '>', '→', '|'])
            .map(|p| p.trim().to_string())
            .filter(|p| !p.is_empty())
            .collect(),
        _ => Vec::new(),
    }
}

fn parse_chapters_text(text: &str) -> Vec<Chapter> {
    let mut chapters = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut parts = trimmed.splitn(2, |c: char| c.is_whitespace());
        let Some(ts) = parts.next() else { continue };
        let Some(rest) = parts.next() else { continue };
        let rest = rest.trim();
        if ts.contains(':') && !rest.is_empty() {
            let (title, description) = if let Some((t, d)) = rest
                .split_once('|')
                .or_else(|| rest.split_once('｜'))
                .or_else(|| rest.split_once('\t'))
            {
                let d_trim = d.trim();
                (
                    t.trim().to_string(),
                    if d_trim.is_empty() {
                        None
                    } else {
                        Some(d_trim.to_string())
                    },
                )
            } else {
                (rest.to_string(), None)
            };
            if !title.is_empty() {
                chapters.push(Chapter {
                    time: ts.trim().to_string(),
                    title,
                    description,
                });
            }
        }
    }
    chapters
}

fn read_chapters(item: &Value, path: &Option<String>) -> Vec<Chapter> {
    let Some(val) = read_value(item, path, &["chapters", "common.chapters"]) else {
        return Vec::new();
    };

    match val {
        Value::Array(arr) => arr
            .iter()
            .filter_map(|entry| {
                let time = entry
                    .get("time")
                    .or_else(|| entry.get("timestamp"))
                    .or_else(|| entry.get("start"))
                    .and_then(as_string)?;
                let title = entry
                    .get("title")
                    .or_else(|| entry.get("label"))
                    .or_else(|| entry.get("name"))
                    .and_then(as_string)?;
                let description = entry
                    .get("description")
                    .or_else(|| entry.get("desc"))
                    .or_else(|| entry.get("summary"))
                    .and_then(as_string)
                    .filter(|s| !s.trim().is_empty());
                Some(Chapter {
                    time,
                    title,
                    description,
                })
            })
            .collect(),
        Value::String(s) => parse_chapters_text(s),
        _ => Vec::new(),
    }
}

fn is_http_url(s: &str) -> bool {
    let lower = s.to_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://")
}

pub struct MappedExternalWork {
    pub external_id: String,
    pub common: WorkCommon,
    pub platforms_patch: Option<Value>,
    pub notes: Option<String>,
    pub status: WorkStatus,
}

pub fn map_external_item(
    item: &Value,
    mapping: &ExternalFieldMapping,
    index: usize,
) -> Result<MappedExternalWork, String> {
    let ext_id = read_string(item, &mapping.id_field, &["externalId", "id", "workId", "slug"])
        .unwrap_or_else(|| format!("ext-item-{index}"));

    let title_path = if mapping.title_field.trim().is_empty() {
        None
    } else {
        Some(mapping.title_field.clone())
    };
    let title = read_string(item, &title_path, &["title", "common.title", "name"])
        .ok_or_else(|| format!("Item #{index} (id={ext_id}) missing required title field"))?;

    let short_title = read_string(
        item,
        &mapping.short_title_field,
        &["shortTitle", "common.shortTitle", "short_title"],
    )
    .unwrap_or_default();

    let description = read_string(
        item,
        &mapping.description_field,
        &["description", "common.description", "desc", "summary"],
    )
    .unwrap_or_default();

    let tags = read_tags(item, &mapping.tags_field, &["tags", "common.tags", "topics"]);
    let is_original = read_bool(
        item,
        &mapping.is_original_field,
        &["isOriginal", "common.isOriginal"],
    )
    .unwrap_or(true);

    let video_path = read_string(
        item,
        &mapping.video_path_field,
        &[
            "videoPath",
            "video.localPath",
            "common.video.localPath",
            "filePath",
        ],
    )
    .unwrap_or_default();

    let file_name = if !video_path.is_empty() {
        std::path::Path::new(&video_path)
            .file_name()
            .and_then(|n| n.to_str())
            .map(|s| s.to_string())
    } else {
        None
    };

    let mut covers = CoverAssets::default();
    if let Some(fv) = read_string(
        item,
        &mapping.cover_four_by_three_field,
        &[
            "coverFourByThree",
            "cover4x3",
            "coverFourByThreePath",
            "coverFourByThreeUrl",
            "covers.fourByThreePath",
            "covers.fourByThreeUrl",
        ],
    ) {
        if is_http_url(&fv) {
            covers.four_by_three_url = Some(fv);
        } else {
            covers.four_by_three_path = Some(fv);
        }
    }
    if let Some(lv) = read_string(
        item,
        &mapping.cover_landscape_field,
        &[
            "coverLandscape",
            "coverLandscapePath",
            "coverLandscapeUrl",
            "covers.landscapePath",
            "covers.landscapeUrl",
            "coverUrl",
        ],
    ) {
        if is_http_url(&lv) {
            covers.landscape_url = Some(lv);
        } else {
            covers.landscape_path = Some(lv);
        }
    }
    if let Some(pv) = read_string(
        item,
        &mapping.cover_portrait_field,
        &[
            "coverPortrait",
            "coverPortraitPath",
            "coverPortraitUrl",
            "covers.portraitPath",
            "covers.portraitUrl",
        ],
    ) {
        if is_http_url(&pv) {
            covers.portrait_url = Some(pv);
        } else {
            covers.portrait_path = Some(pv);
        }
    }

    let chapters = read_chapters(item, &mapping.chapters_field);
    let scheduled_at = read_string(
        item,
        &mapping.scheduled_at_field,
        &["scheduledAt", "common.scheduledAt", "publishAt"],
    );
    let location = read_string(
        item,
        &mapping.location_field,
        &["location", "common.location", "poi"],
    );
    let notes = read_string(item, &mapping.notes_field, &["notes", "remark"]);

    let bili_cat = read_category(item, &mapping.bilibili_category_field);
    let bili_dynamic = read_string(
        item,
        &mapping.bilibili_dynamic_field,
        &["platforms.bilibili.dynamicText", "bilibiliDynamic"],
    );
    let collection = read_string(item, &mapping.collection_field, &["collection", "series"]);
    let channels_orig_cat = read_string(
        item,
        &mapping.channels_original_category_field,
        &[
            "platforms.channels.originalCategory",
            "channelsOriginalCategory",
        ],
    );

    let mut platforms_map = Map::new();
    if !bili_cat.is_empty() || bili_dynamic.is_some() || collection.is_some() || !is_original {
        let mut bili = Map::new();
        bili.insert(
            "copyright".to_string(),
            json!(if is_original { "original" } else { "reprint" }),
        );
        if !bili_cat.is_empty() {
            bili.insert("category".to_string(), json!(bili_cat));
        }
        if let Some(ref d) = bili_dynamic {
            bili.insert("dynamicText".to_string(), json!(d));
        }
        if let Some(ref c) = collection {
            bili.insert("collection".to_string(), json!(c));
        }
        platforms_map.insert("bilibili".to_string(), Value::Object(bili));
    }

    if let Some(ref c) = collection {
        platforms_map.insert("douyin".to_string(), json!({ "collection": c }));
        platforms_map.insert("xiaohongshu".to_string(), json!({ "collection": c }));
        platforms_map.insert("kuaishou".to_string(), json!({ "collection": c }));
    }

    if channels_orig_cat.is_some() || collection.is_some() {
        let mut ch = Map::new();
        if let Some(ref cat) = channels_orig_cat {
            ch.insert("originalCategory".to_string(), json!(cat));
        }
        if let Some(ref c) = collection {
            ch.insert("collection".to_string(), json!(c));
        }
        platforms_map.insert("channels".to_string(), Value::Object(ch));
    }

    let platforms_patch = if platforms_map.is_empty() {
        None
    } else {
        Some(Value::Object(platforms_map))
    };

    let status = if title.trim().is_empty() {
        WorkStatus::Draft
    } else {
        WorkStatus::Ready
    };

    Ok(MappedExternalWork {
        external_id: ext_id,
        common: WorkCommon {
            title,
            short_title,
            description,
            tags,
            is_original,
            video: VideoMeta {
                local_path: video_path,
                file_name,
                ..VideoMeta::default()
            },
            covers,
            chapters,
            scheduled_at,
            location,
        },
        platforms_patch,
        notes,
        status,
    })
}

fn build_request_url(config: &ExternalApiConfig) -> AppResult<String> {
    let base = config.base_url.trim().trim_end_matches('/');
    if base.is_empty() {
        return Err(AppError::BadRequest(
            "External API baseUrl is empty".to_string(),
        ));
    }
    let endpoint = config.list_endpoint.trim();
    if endpoint.is_empty() || endpoint == "/" {
        return Ok(base.to_string());
    }
    if is_http_url(endpoint) {
        return Ok(endpoint.to_string());
    }
    if endpoint.starts_with('/') {
        Ok(format!("{base}{endpoint}"))
    } else {
        Ok(format!("{base}/{endpoint}"))
    }
}

fn extract_items<'a>(json: &'a Value, list_path: Option<&str>) -> Result<Vec<&'a Value>, AppError> {
    if let Some(lp) = list_path.map(|s| s.trim()).filter(|s| !s.is_empty()) {
        let extracted = resolve_dot_path(json, lp).ok_or_else(|| {
            AppError::External(format!("listPath '{lp}' not found in external response"))
        })?;
        return match extracted {
            Value::Array(arr) => Ok(arr.iter().collect()),
            Value::Object(_) => Ok(vec![extracted]),
            _ => Err(AppError::External(format!(
                "listPath '{lp}' did not resolve to an array or object"
            ))),
        };
    }

    if let Some(arr) = json.as_array() {
        return Ok(arr.iter().collect());
    }

    for candidate in [
        "items",
        "data.items",
        "data.list",
        "data.records",
        "data",
        "list",
        "records",
    ] {
        if let Some(Value::Array(arr)) = resolve_dot_path(json, candidate) {
            return Ok(arr.iter().collect());
        }
    }

    Err(AppError::External(
        "External API response is not an array and has no standard items/data array; configure mapping.listPath".to_string(),
    ))
}

pub async fn sync_from_external_api(
    http_client: &reqwest::Client,
    db: &Database,
    config: &ExternalApiConfig,
) -> AppResult<(SyncExternalResponse, Vec<(Work, bool)>)> {
    let url = build_request_url(config)?;

    let mut headers = HeaderMap::new();
    if let (Some(name), Some(val)) = (&config.auth_header_name, &config.auth_header_value) {
        let name_t = name.trim();
        let val_t = val.trim();
        if !name_t.is_empty() && !val_t.is_empty() {
            let hn = HeaderName::from_bytes(name_t.as_bytes()).map_err(|e| {
                AppError::BadRequest(format!("Invalid authHeaderName '{name_t}': {e}"))
            })?;
            let hv = HeaderValue::from_str(val_t)
                .map_err(|e| AppError::BadRequest(format!("Invalid authHeaderValue: {e}")))?;
            headers.insert(hn, hv);
        }
    }

    if let Some(ref extra_headers) = config.headers {
        for (k, v) in extra_headers {
            if k.trim().is_empty() {
                continue;
            }
            let hn = HeaderName::from_bytes(k.trim().as_bytes())
                .map_err(|e| AppError::BadRequest(format!("Invalid header name '{k}': {e}")))?;
            let hv = HeaderValue::from_str(v.trim()).map_err(|e| {
                AppError::BadRequest(format!("Invalid header value for '{k}': {e}"))
            })?;
            headers.insert(hn, hv);
        }
    }

    let method = config
        .method
        .as_deref()
        .unwrap_or("GET")
        .trim()
        .to_uppercase();

    let req_builder = match method.as_str() {
        "POST" => http_client.post(&url).json(&json!({})),
        _ => http_client.get(&url),
    };

    let response = req_builder
        .headers(headers)
        .timeout(std::time::Duration::from_secs(20))
        .send()
        .await
        .map_err(|e| AppError::External(format!("Failed to request external API: {e}")))?;

    if !response.status().is_success() {
        let code = response.status();
        let body = response.text().await.unwrap_or_default();
        return Err(AppError::External(format!(
            "External API returned HTTP {code}: {}",
            body.chars().take(200).collect::<String>()
        )));
    }

    let json: Value = response.json().await.map_err(|e| {
        AppError::External(format!("External API did not return valid JSON: {e}"))
    })?;

    let items = extract_items(&json, config.mapping.list_path.as_deref())?;

    let mut created = 0usize;
    let mut updated = 0usize;
    let mut errors = Vec::new();
    let mut touched_works = Vec::new();

    for (idx, item) in items.into_iter().enumerate() {
        if !item.is_object() {
            continue;
        }
        match map_external_item(item, &config.mapping, idx) {
            Ok(mapped) => match db.upsert_work_by_external_id(
                &mapped.external_id,
                mapped.common,
                mapped.platforms_patch,
                mapped.notes,
                Some(mapped.status),
            ) {
                Ok((work, is_created)) => {
                    if is_created {
                        created += 1;
                    } else {
                        updated += 1;
                    }
                    touched_works.push((work, is_created));
                }
                Err(err) => errors.push(format!("Item #{idx} ({}): {err}", mapped.external_id)),
            },
            Err(err) => errors.push(err),
        }
    }

    let summary = SyncExternalResponse {
        synced: created + updated,
        created,
        updated,
        errors,
    };

    Ok((summary, touched_works))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_resolve_dot_path_variants() {
        let data = json!({
            "data": {
                "items": [
                    { "meta": { "title": "Hello" }, "covers": [{ "url": "https://a.test/1.jpg" }] }
                ]
            }
        });
        assert_eq!(
            resolve_dot_path(&data, "$.data.items[0].meta.title"),
            Some(&json!("Hello"))
        );
        assert_eq!(
            resolve_dot_path(&data, "data.items.0.covers[0].url"),
            Some(&json!("https://a.test/1.jpg"))
        );
        assert_eq!(resolve_dot_path(&data, "data.missing"), None);
    }
}
