use std::path::Path;
use std::str::FromStr;
use std::sync::{Arc, Mutex};

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::models::{
    deep_merge_json, AppSettings, BilibiliConfig, Chapter, ChannelsConfig, CoverAssets,
    CreateTemplateRequest, CreateWorkRequest, DouyinConfig, FillReport, KuaishouConfig,
    PatchTemplateRequest, PatchWorkRequest, PlatformId, PlatformPublishState, PublishStatus,
    TemplatePreset, UpdatePublishStateRequest, VideoMeta, Work, WorkCommon, WorkPlatforms,
    WorkPublishStates, WorkStatus, WorksListResponse, XiaohongshuConfig,
};

#[derive(Clone)]
pub struct Database {
    conn: Arc<Mutex<Connection>>,
}

impl Database {
    pub fn open(path: &Path, default_media_dir: &Path, allow_seed: bool) -> AppResult<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }

        let conn = Connection::open(path)?;
        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA foreign_keys = ON;
            PRAGMA busy_timeout = 5000;
            PRAGMA cache_size = -2000;
            ",
        )?;

        let db = Self {
            conn: Arc::new(Mutex::new(conn)),
        };

        db.run_migrations()?;
        db.ensure_default_settings(default_media_dir)?;
        if allow_seed {
            db.seed_demo_data_if_needed()?;
        }

        Ok(db)
    }

    fn with_conn<F, T>(&self, f: F) -> AppResult<T>
    where
        F: FnOnce(&mut Connection) -> AppResult<T>,
    {
        let mut guard = self
            .conn
            .lock()
            .map_err(|_| AppError::Database("Database mutex poisoned".to_string()))?;
        f(&mut guard)
    }

    fn run_migrations(&self) -> AppResult<()> {
        self.with_conn(|conn| {
            conn.execute_batch(
                "
                CREATE TABLE IF NOT EXISTS schema_migrations (
                    version INTEGER PRIMARY KEY,
                    applied_at TEXT NOT NULL
                );
                ",
            )?;

            let current_version: i64 = conn
                .query_row(
                    "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
                    [],
                    |row| row.get(0),
                )
                .unwrap_or(0);

            if current_version < 1 {
                conn.execute_batch(
                    "
                    CREATE TABLE IF NOT EXISTS works (
                        id TEXT PRIMARY KEY,
                        external_id TEXT UNIQUE,
                        status TEXT NOT NULL,
                        title TEXT NOT NULL,
                        common_json TEXT NOT NULL,
                        platforms_json TEXT NOT NULL,
                        publish_states_json TEXT NOT NULL,
                        notes TEXT,
                        created_at TEXT NOT NULL,
                        updated_at TEXT NOT NULL
                    );

                    CREATE INDEX IF NOT EXISTS idx_works_status ON works(status);
                    CREATE INDEX IF NOT EXISTS idx_works_updated_at ON works(updated_at DESC);
                    CREATE INDEX IF NOT EXISTS idx_works_external_id ON works(external_id);

                    CREATE TABLE IF NOT EXISTS templates (
                        id TEXT PRIMARY KEY,
                        name TEXT NOT NULL,
                        description TEXT,
                        tags_json TEXT NOT NULL,
                        description_footer TEXT,
                        default_platforms_json TEXT NOT NULL,
                        created_at TEXT NOT NULL,
                        updated_at TEXT NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS fill_logs (
                        id TEXT PRIMARY KEY,
                        work_id TEXT NOT NULL,
                        platform TEXT NOT NULL,
                        started_at TEXT NOT NULL,
                        finished_at TEXT NOT NULL,
                        success_count INTEGER NOT NULL,
                        warning_count INTEGER NOT NULL,
                        error_count INTEGER NOT NULL,
                        steps_json TEXT NOT NULL,
                        created_at TEXT NOT NULL
                    );

                    CREATE INDEX IF NOT EXISTS idx_fill_logs_lookup
                        ON fill_logs(work_id, platform, created_at DESC);

                    CREATE TABLE IF NOT EXISTS settings (
                        key TEXT PRIMARY KEY,
                        value_json TEXT NOT NULL,
                        updated_at TEXT NOT NULL
                    );
                    ",
                )?;

                conn.execute(
                    "INSERT INTO schema_migrations (version, applied_at) VALUES (1, ?1)",
                    params![Utc::now().to_rfc3339()],
                )?;
            }

            Ok(())
        })
    }

    fn ensure_default_settings(&self, default_media_dir: &Path) -> AppResult<()> {
        self.with_conn(|conn| {
            let exists: Option<String> = conn
                .query_row(
                    "SELECT value_json FROM settings WHERE key = 'app_settings'",
                    [],
                    |row| row.get(0),
                )
                .optional()?;

            if exists.is_none() {
                let dir_str = default_media_dir.to_string_lossy().to_string();
                let settings = AppSettings {
                    media_dir: dir_str.clone(),
                    media_library: crate::models::MediaLibrarySettings {
                        root_dir: dir_str,
                        ..Default::default()
                    },
                    ..Default::default()
                };
                let json = serde_json::to_string(&settings)
                    .map_err(|e| AppError::Internal(e.to_string()))?;
                conn.execute(
                    "INSERT INTO settings (key, value_json, updated_at) VALUES ('app_settings', ?1, ?2)",
                    params![json, Utc::now().to_rfc3339()],
                )?;
            }
            Ok(())
        })
    }

    fn seed_demo_data_if_needed(&self) -> AppResult<()> {
        self.with_conn(|conn| {
            let seeded: Option<String> = conn
                .query_row(
                    "SELECT value_json FROM settings WHERE key = '__meta_seeded'",
                    [],
                    |row| row.get(0),
                )
                .optional()?;

            if seeded.is_some() {
                return Ok(());
            }

            let existing_count: i64 =
                conn.query_row("SELECT COUNT(*) FROM works", [], |row| row.get(0))?;
            if existing_count > 0 {
                conn.execute(
                    "INSERT OR REPLACE INTO settings (key, value_json, updated_at) VALUES ('__meta_seeded', 'true', ?1)",
                    params![Utc::now().to_rfc3339()],
                )?;
                return Ok(());
            }

            let now = Utc::now();
            let t1 = (now - chrono::Duration::hours(3)).to_rfc3339();
            let t2 = (now - chrono::Duration::hours(1)).to_rfc3339();

            let demo1 = Work {
                id: "work-demo-01".to_string(),
                external_id: Some("demo-mac-mini-m4-workflow".to_string()),
                status: WorkStatus::Ready,
                common: WorkCommon {
                    title: "2026 Mac mini M4 剪辑与多平台分发全流程实测：从达芬奇导出到五平台一键发布".to_string(),
                    short_title: "Mac mini M4 剪辑实测".to_string(),
                    description: "这期把我的 4K 视频后期与多平台分发工作流彻底拆解一遍：从达芬奇代理剪辑、自动生成章节时间戳，到本地桌面端管理元数据，再到 B站 / 抖音 / 小红书 / 微信视频号 / 快手 一键智能填充。\n\n如果你也在做全平台视频创作，欢迎评论区交流你的剪辑配置和分发痛点！".to_string(),
                    tags: vec![
                        "MacMini".to_string(),
                        "视频剪辑".to_string(),
                        "自媒体效率".to_string(),
                        "达芬奇".to_string(),
                        "多平台分发".to_string(),
                        "数码测评".to_string(),
                        "创作者工作流".to_string(),
                    ],
                    is_original: true,
                    video: VideoMeta {
                        local_path: String::new(),
                        file_name: Some("mac-mini-m4-creator-workflow-4k.mp4".to_string()),
                        duration_secs: Some(742.5),
                        width: Some(3840),
                        height: Some(2160),
                        fps: Some(60.0),
                        size_bytes: Some(1_684_000_000),
                        codec: Some("hevc".to_string()),
                        aspect_ratio: Some("16:9".to_string()),
                    },
                    covers: CoverAssets::default(),
                    chapters: vec![
                        Chapter { time: "00:00".to_string(), title: "开场与本机配置".to_string(), description: Some("介绍 Mac mini M4 硬件配置与本次实测流程".to_string()) },
                        Chapter { time: "01:18".to_string(), title: "达芬奇 4K 剪辑".to_string(), description: Some("4K 60fps 代理时间线流畅度与导出参数实测".to_string()) },
                        Chapter { time: "04:35".to_string(), title: "物料库与双封面".to_string(), description: Some("本地托管媒体库与横竖双封面管理方案".to_string()) },
                        Chapter { time: "08:20".to_string(), title: "五平台一键填充".to_string(), description: Some("B站、抖音、小红书、视频号、快手自动填充演示".to_string()) },
                        Chapter { time: "11:05".to_string(), title: "实测总结与避坑".to_string(), description: Some("效率对比总结与日常发片避坑建议".to_string()) },
                    ],
                    scheduled_at: Some((now + chrono::Duration::days(1)).to_rfc3339()),
                    location: Some("上海市".to_string()),
                },
                platforms: WorkPlatforms {
                    bilibili: BilibiliConfig {
                        title_override: None,
                        description_override: None,
                        tags_override: None,
                        copyright: "original".to_string(),
                        reprint_source: None,
                        category: vec!["科技".to_string(), "数码".to_string()],
                        dynamic_text: Some("新片上线！把 Mac mini M4 剪辑 + 五平台自动填充的全流程完整录了一遍，记得点赞收藏防走丢～".to_string()),
                        collection: Some("创作者效率工具箱".to_string()),
                        allow_reprint: Some(false),
                        no_watermark: Some(true),
                        open_subtitle: Some(true),
                        enable_chapters: Some(true),
                        activity_tag: Some("我的年度效率神器".to_string()),
                        scheduled_at: None,
                    },
                    douyin: DouyinConfig {
                        title_override: Some("Mac mini M4 剪辑+五平台分发全流程实测".to_string()),
                        description_override: None,
                        tags_override: Some(vec![
                            "MacMini".to_string(),
                            "视频剪辑".to_string(),
                            "自媒体干货".to_string(),
                            "效率工具".to_string(),
                            "数码测评".to_string(),
                        ]),
                        is_original: Some(true),
                        collection: Some("自媒体效率提升指南".to_string()),
                        location: Some("上海市".to_string()),
                        allow_download: Some(false),
                        visibility: Some("public".to_string()),
                        enable_chapters: Some(true),
                        scheduled_at: None,
                    },
                    xiaohongshu: XiaohongshuConfig {
                        title_override: Some("M4 Mac剪辑到5平台分发实测！".to_string()),
                        description_override: Some("熬夜整理的自媒体减负工作流！一台 M4 Mac mini 搞定 4K 剪辑，再用本地物料库 + 浏览器插件一次把 B站/抖音/小红书/视频号/快手 的标题、标签、封面、章节全填好，每天省下至少半小时机械复制粘贴。".to_string()),
                        tags_override: Some(vec![
                            "自媒体干货".to_string(),
                            "剪辑日常".to_string(),
                            "效率神器".to_string(),
                            "Mac好物".to_string(),
                            "博主分享".to_string(),
                        ]),
                        is_original: Some(true),
                        collection: Some("博主效率装备".to_string()),
                        location: Some("上海市".to_string()),
                        visibility: Some("public".to_string()),
                        enable_chapters: Some(true),
                        scheduled_at: None,
                    },
                    channels: ChannelsConfig {
                        short_title_override: Some("M4剪辑与五平台分发实测".to_string()),
                        description_override: None,
                        tags_override: Some(vec![
                            "视频剪辑".to_string(),
                            "自媒体效率".to_string(),
                            "数码测评".to_string(),
                            "创作者日常".to_string(),
                        ]),
                        is_original: Some(true),
                        original_category: Some("科技数码".to_string()),
                        collection: Some("效率工作流合集".to_string()),
                        location: Some("上海市".to_string()),
                        ext_link: None,
                        scheduled_at: None,
                    },
                    kuaishou: KuaishouConfig {
                        description_override: None,
                        tags_override: Some(vec![
                            "数码科技".to_string(),
                            "剪辑教程".to_string(),
                            "自媒体干货".to_string(),
                            "效率工具".to_string(),
                        ]),
                        is_original: Some(true),
                        category: Some(vec!["科技数码".to_string(), "数码评测".to_string()]),
                        collection: Some("数码与效率".to_string()),
                        location: Some("上海市".to_string()),
                        visibility: Some("public".to_string()),
                        allow_download: Some(false),
                        allow_duet: Some(true),
                        scheduled_at: None,
                    },
                },
                publish_states: WorkPublishStates::default(),
                notes: Some("示例作品 1：已配置全 5 平台字段与 5 个章节看点，可先绑定本地 MP4 测试 ffprobe 读取与封面抽帧。".to_string()),
                created_at: t1.clone(),
                updated_at: t1.clone(),
            };

            let demo2_states = WorkPublishStates {
                bilibili: PlatformPublishState {
                    status: PublishStatus::Published,
                    published_url: Some("https://www.bilibili.com/video/BV1CreatorFlowDemo".to_string()),
                    published_at: Some(t2.clone()),
                    last_filled_at: Some(t2.clone()),
                    last_error: None,
                },
                douyin: PlatformPublishState {
                    status: PublishStatus::Filled,
                    published_url: None,
                    published_at: None,
                    last_filled_at: Some(t2.clone()),
                    last_error: None,
                },
                ..Default::default()
            };

            let demo2 = Work {
                id: "work-demo-02".to_string(),
                external_id: Some("demo-local-workflow-2min".to_string()),
                status: WorkStatus::Partial,
                common: WorkCommon {
                    title: "独立创作者如何用本地工作流把 4K 视频发布时间从 40 分钟压缩到 2 分钟".to_string(),
                    short_title: "4K视频2分钟多平台发布".to_string(),
                    description: "每次发一条长视频，光是在五个创作后台重复粘贴标题、简介、改短标题、打话题标签、裁横竖封面、勾选原创声明就要花掉半小时。\n\n今天分享一套完全本地运行、不交账号密码、超低内存占用的发片工作流：视频物料一次录入，插件按各平台规则自动适配并保留人工最终复核发布！".to_string(),
                    tags: vec![
                        "独立创作者".to_string(),
                        "效率工具".to_string(),
                        "多平台运营".to_string(),
                        "自动化工作流".to_string(),
                        "自媒体工具".to_string(),
                    ],
                    is_original: true,
                    video: VideoMeta {
                        local_path: String::new(),
                        file_name: Some("creatorflow-2min-publish-workflow.mp4".to_string()),
                        duration_secs: Some(418.0),
                        width: Some(1920),
                        height: Some(1080),
                        fps: Some(30.0),
                        size_bytes: Some(524_288_000),
                        codec: Some("h264".to_string()),
                        aspect_ratio: Some("16:9".to_string()),
                    },
                    covers: CoverAssets::default(),
                    chapters: vec![
                        Chapter { time: "00:00".to_string(), title: "发片为何耗时".to_string(), description: Some("拆解多平台重复填写标题、标签、封面和章节的痛点".to_string()) },
                        Chapter { time: "01:25".to_string(), title: "一次录入与体检".to_string(), description: Some("在桌面端维护统一资料并自动完成五平台合规检查".to_string()) },
                        Chapter { time: "03:40".to_string(), title: "大视频安全填充".to_string(), description: Some("本地快速定位大文件与浏览器侧边栏半自动填充".to_string()) },
                        Chapter { time: "05:50".to_string(), title: "外部 API 与 MCP".to_string(), description: Some("接入外部作品源与 AI Agent 自动化协作扩展".to_string()) },
                    ],
                    scheduled_at: None,
                    location: Some("杭州市".to_string()),
                },
                platforms: WorkPlatforms {
                    bilibili: BilibiliConfig {
                        title_override: None,
                        description_override: None,
                        tags_override: None,
                        copyright: "original".to_string(),
                        reprint_source: None,
                        category: vec!["科技".to_string(), "软件应用".to_string()],
                        dynamic_text: Some("发片不再机械复制粘贴！分享我的本地多平台发布工作流～".to_string()),
                        collection: Some("创作者效率工具箱".to_string()),
                        allow_reprint: Some(false),
                        no_watermark: Some(true),
                        open_subtitle: Some(true),
                        enable_chapters: Some(true),
                        activity_tag: None,
                        scheduled_at: None,
                    },
                    douyin: DouyinConfig {
                        title_override: Some("把5平台发视频从40分钟压缩到2分钟".to_string()),
                        description_override: None,
                        tags_override: None,
                        is_original: Some(true),
                        collection: Some("自媒体效率提升指南".to_string()),
                        location: Some("杭州市".to_string()),
                        allow_download: Some(false),
                        visibility: Some("public".to_string()),
                        enable_chapters: Some(true),
                        scheduled_at: None,
                    },
                    xiaohongshu: XiaohongshuConfig {
                        title_override: Some("5平台发视频从40分缩到2分！".to_string()),
                        description_override: None,
                        tags_override: None,
                        is_original: Some(true),
                        collection: Some("博主效率装备".to_string()),
                        location: Some("杭州市".to_string()),
                        visibility: Some("public".to_string()),
                        enable_chapters: Some(true),
                        scheduled_at: None,
                    },
                    channels: ChannelsConfig {
                        short_title_override: Some("2分钟搞定五平台视频发布".to_string()),
                        description_override: None,
                        tags_override: None,
                        is_original: Some(true),
                        original_category: Some("科技数码".to_string()),
                        collection: Some("效率工作流合集".to_string()),
                        location: Some("杭州市".to_string()),
                        ext_link: None,
                        scheduled_at: None,
                    },
                    kuaishou: KuaishouConfig {
                        description_override: None,
                        tags_override: None,
                        is_original: Some(true),
                        category: Some(vec!["科技数码".to_string(), "软件教程".to_string()]),
                        collection: Some("效率工作流".to_string()),
                        location: Some("杭州市".to_string()),
                        visibility: Some("public".to_string()),
                        allow_download: Some(false),
                        allow_duet: Some(true),
                        scheduled_at: None,
                    },
                },
                publish_states: demo2_states,
                notes: Some("示例作品 2：演示部分已发布状态（B站已发布、抖音已填充、其余 3 平台待发布）。".to_string()),
                created_at: t2.clone(),
                updated_at: t2.clone(),
            };

            for work in [&demo1, &demo2] {
                Self::insert_work_conn(conn, work)?;
            }

            let tpl1 = TemplatePreset {
                id: "tpl-demo-tech".to_string(),
                name: "科技数码评测标准模板".to_string(),
                description: Some("适用于长视频深度测评与效率工具分享，自动带入 B站科技分区、原创声明及固定简介尾巴。".to_string()),
                tags: vec![
                    "科技测评".to_string(),
                    "效率工具".to_string(),
                    "数码好物".to_string(),
                    "创作者工具".to_string(),
                ],
                description_footer: Some("\n---\n欢迎点赞、投币、收藏、转发支持！\n商务合作与工具清单见主页置顶。".to_string()),
                default_platforms: json!({
                    "bilibili": {
                        "copyright": "original",
                        "category": ["科技", "数码"],
                        "allowReprint": false,
                        "noWatermark": true,
                        "openSubtitle": true,
                        "enableChapters": true
                    },
                    "douyin": {
                        "isOriginal": true,
                        "allowDownload": false,
                        "visibility": "public",
                        "enableChapters": true
                    },
                    "xiaohongshu": {
                        "isOriginal": true,
                        "visibility": "public",
                        "enableChapters": true
                    },
                    "channels": {
                        "isOriginal": true,
                        "originalCategory": "科技数码"
                    },
                    "kuaishou": {
                        "isOriginal": true,
                        "category": ["科技数码", "数码评测"],
                        "allowDownload": false,
                        "allowDuet": true,
                        "visibility": "public"
                    }
                }),
                created_at: t1.clone(),
                updated_at: t1.clone(),
            };

            let tpl2 = TemplatePreset {
                id: "tpl-demo-tutorial".to_string(),
                name: "AI 与效率教程模板".to_string(),
                description: Some("适用于软件教程、AI 实战演示类视频，预设软件应用分类与干货标签组。".to_string()),
                tags: vec![
                    "AI工具".to_string(),
                    "效率神器".to_string(),
                    "实用教程".to_string(),
                    "工作流".to_string(),
                ],
                description_footer: Some("\n---\n视频中提到的工具与操作步骤均整理在评论区置顶。".to_string()),
                default_platforms: json!({
                    "bilibili": {
                        "copyright": "original",
                        "category": ["科技", "软件应用"],
                        "enableChapters": true
                    },
                    "xiaohongshu": {
                        "isOriginal": true,
                        "enableChapters": true
                    },
                    "channels": {
                        "isOriginal": true,
                        "originalCategory": "知识"
                    }
                }),
                created_at: t2.clone(),
                updated_at: t2.clone(),
            };

            for tpl in [&tpl1, &tpl2] {
                Self::insert_template_conn(conn, tpl)?;
            }

            conn.execute(
                "INSERT OR REPLACE INTO settings (key, value_json, updated_at) VALUES ('__meta_seeded', 'true', ?1)",
                params![Utc::now().to_rfc3339()],
            )?;

            Ok(())
        })
    }

    fn insert_work_conn(conn: &Connection, work: &Work) -> AppResult<()> {
        let common_json =
            serde_json::to_string(&work.common).map_err(|e| AppError::Internal(e.to_string()))?;
        let platforms_json = serde_json::to_string(&work.platforms)
            .map_err(|e| AppError::Internal(e.to_string()))?;
        let publish_states_json = serde_json::to_string(&work.publish_states)
            .map_err(|e| AppError::Internal(e.to_string()))?;

        conn.execute(
            "INSERT INTO works (
                id, external_id, status, title, common_json, platforms_json,
                publish_states_json, notes, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                work.id,
                work.external_id,
                work.status.as_str(),
                work.common.title,
                common_json,
                platforms_json,
                publish_states_json,
                work.notes,
                work.created_at,
                work.updated_at,
            ],
        )?;
        Ok(())
    }

    fn update_work_conn(conn: &Connection, work: &Work) -> AppResult<()> {
        let common_json =
            serde_json::to_string(&work.common).map_err(|e| AppError::Internal(e.to_string()))?;
        let platforms_json = serde_json::to_string(&work.platforms)
            .map_err(|e| AppError::Internal(e.to_string()))?;
        let publish_states_json = serde_json::to_string(&work.publish_states)
            .map_err(|e| AppError::Internal(e.to_string()))?;

        conn.execute(
            "UPDATE works SET
                external_id = ?2,
                status = ?3,
                title = ?4,
                common_json = ?5,
                platforms_json = ?6,
                publish_states_json = ?7,
                notes = ?8,
                updated_at = ?9
             WHERE id = ?1",
            params![
                work.id,
                work.external_id,
                work.status.as_str(),
                work.common.title,
                common_json,
                platforms_json,
                publish_states_json,
                work.notes,
                work.updated_at,
            ],
        )?;
        Ok(())
    }

    fn row_to_work(row: &rusqlite::Row<'_>) -> rusqlite::Result<Work> {
        let id: String = row.get(0)?;
        let external_id: Option<String> = row.get(1)?;
        let status_str: String = row.get(2)?;
        let common_json: String = row.get(3)?;
        let platforms_json: String = row.get(4)?;
        let publish_states_json: String = row.get(5)?;
        let notes: Option<String> = row.get(6)?;
        let created_at: String = row.get(7)?;
        let updated_at: String = row.get(8)?;

        let status = WorkStatus::from_str(&status_str).unwrap_or(WorkStatus::Draft);
        let common: WorkCommon = serde_json::from_str(&common_json).unwrap_or_default();
        let platforms: WorkPlatforms = serde_json::from_str(&platforms_json).unwrap_or_default();
        let publish_states: WorkPublishStates =
            serde_json::from_str(&publish_states_json).unwrap_or_default();

        Ok(Work {
            id,
            external_id,
            status,
            common,
            platforms,
            publish_states,
            notes,
            created_at,
            updated_at,
        })
    }

    fn merge_struct<T>(base: &T, patch: Value, field_name: &str) -> AppResult<T>
    where
        T: serde::Serialize + serde::de::DeserializeOwned,
    {
        if patch.is_null() {
            let base_val = serde_json::to_value(base)
                .map_err(|e| AppError::Internal(e.to_string()))?;
            return serde_json::from_value(base_val)
                .map_err(|e| AppError::BadRequest(format!("Invalid {field_name}: {e}")));
        }
        let mut base_val =
            serde_json::to_value(base).map_err(|e| AppError::Internal(e.to_string()))?;
        deep_merge_json(&mut base_val, patch);
        serde_json::from_value(base_val)
            .map_err(|e| AppError::BadRequest(format!("Invalid {field_name}: {e}")))
    }

    pub fn count_works(&self) -> AppResult<usize> {
        self.with_conn(|conn| {
            let cnt: i64 = conn.query_row("SELECT COUNT(*) FROM works", [], |row| row.get(0))?;
            Ok(cnt.max(0) as usize)
        })
    }

    pub fn list_all_works(&self) -> AppResult<Vec<Work>> {
        self.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, external_id, status, common_json, platforms_json,
                        publish_states_json, notes, created_at, updated_at
                 FROM works
                 ORDER BY updated_at DESC, created_at DESC",
            )?;
            let mut all_works = Vec::new();
            let rows = stmt.query_map([], Self::row_to_work)?;
            for row in rows {
                all_works.push(row?);
            }
            Ok(all_works)
        })
    }

    pub fn upsert_work_exact(&self, work: &Work) -> AppResult<()> {
        self.with_conn(|conn| {
            // If another work holds the same external_id with a different id, clear its external_id so UNIQUE succeeds cleanly
            if let Some(ref ext_id) = work.external_id {
                conn.execute(
                    "UPDATE works SET external_id = NULL WHERE external_id = ?1 AND id != ?2",
                    params![ext_id, work.id],
                )?;
            }

            let exists: Option<String> = conn
                .query_row(
                    "SELECT id FROM works WHERE id = ?1",
                    params![work.id],
                    |row| row.get(0),
                )
                .optional()?;

            if exists.is_some() {
                Self::update_work_conn(conn, work)
            } else {
                Self::insert_work_conn(conn, work)
            }
        })
    }

    pub fn list_works(
        &self,
        q: Option<String>,
        status: Option<String>,
        platform: Option<String>,
        limit: Option<usize>,
        offset: Option<usize>,
    ) -> AppResult<WorksListResponse> {
        let platform_filter = match platform {
            Some(p) if !p.trim().is_empty() && p.trim() != "all" => {
                Some(PlatformId::from_str(&p).map_err(AppError::BadRequest)?)
            }
            _ => None,
        };

        let q_lower = q
            .map(|s| s.trim().to_lowercase())
            .filter(|s| !s.is_empty());

        let status_clean = status
            .map(|s| s.trim().to_lowercase())
            .filter(|s| !s.is_empty() && s != "all");

        self.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, external_id, status, common_json, platforms_json,
                        publish_states_json, notes, created_at, updated_at
                 FROM works
                 ORDER BY updated_at DESC, created_at DESC",
            )?;

            let mut all_works = Vec::new();
            let rows = stmt.query_map([], Self::row_to_work)?;
            for row in rows {
                all_works.push(row?);
            }

            let filtered: Vec<Work> = all_works
                .into_iter()
                .filter(|w| {
                    if let Some(ref query) = q_lower {
                        let matches_text = w.common.title.to_lowercase().contains(query)
                            || w.common.short_title.to_lowercase().contains(query)
                            || w.common.description.to_lowercase().contains(query)
                            || w.common
                                .tags
                                .iter()
                                .any(|t| t.to_lowercase().contains(query))
                            || w.notes
                                .as_deref()
                                .unwrap_or("")
                                .to_lowercase()
                                .contains(query)
                            || w.external_id
                                .as_deref()
                                .unwrap_or("")
                                .to_lowercase()
                                .contains(query);
                        if !matches_text {
                            return false;
                        }
                    }

                    match (platform_filter, status_clean.as_deref()) {
                        (Some(plat), Some("pending")) => {
                            w.publish_states.get(plat).status == PublishStatus::Pending
                        }
                        (Some(plat), Some("filled")) => {
                            w.publish_states.get(plat).status == PublishStatus::Filled
                        }
                        (Some(plat), Some("failed")) => {
                            w.publish_states.get(plat).status == PublishStatus::Failed
                        }
                        (Some(plat), Some("published")) => {
                            w.publish_states.get(plat).status == PublishStatus::Published
                        }
                        (Some(plat), Some(work_st)) => {
                            let st_ok = WorkStatus::from_str(work_st)
                                .map(|st| w.status == st)
                                .unwrap_or(true);
                            st_ok && w.publish_states.get(plat).status != PublishStatus::Published
                        }
                        (Some(plat), None) => {
                            w.publish_states.get(plat).status != PublishStatus::Published
                        }
                        (None, Some(st_str)) => {
                            if let Ok(st) = WorkStatus::from_str(st_str) {
                                w.status == st
                            } else if st_str == "pending" {
                                w.status != WorkStatus::Published
                            } else {
                                true
                            }
                        }
                        (None, None) => true,
                    }
                })
                .collect();

            let total = filtered.len();
            let start = offset.unwrap_or(0).min(total);
            let max_items = limit.unwrap_or(200).clamp(1, 500);
            let items = filtered.into_iter().skip(start).take(max_items).collect();

            Ok(WorksListResponse { items, total })
        })
    }

    pub fn get_work(&self, id: &str) -> AppResult<Work> {
        self.with_conn(|conn| {
            let work = conn
                .query_row(
                    "SELECT id, external_id, status, common_json, platforms_json,
                            publish_states_json, notes, created_at, updated_at
                     FROM works WHERE id = ?1",
                    params![id],
                    Self::row_to_work,
                )
                .optional()?
                .ok_or_else(|| AppError::NotFound(format!("Work not found: {id}")))?;
            Ok(work)
        })
    }

    pub fn create_work(&self, req: CreateWorkRequest) -> AppResult<Work> {
        let now = Utc::now().to_rfc3339();
        let common = Self::merge_struct(&WorkCommon::default(), req.common, "common")?;
        let platforms = match req.platforms {
            Some(p) => Self::merge_struct(&WorkPlatforms::default(), p, "platforms")?,
            None => WorkPlatforms::default(),
        };
        let publish_states = match req.publish_states {
            Some(ps) => Self::merge_struct(&WorkPublishStates::default(), ps, "publishStates")?,
            None => WorkPublishStates::default(),
        };

        let initial_status = req.status.unwrap_or_else(|| {
            if common.title.trim().is_empty() {
                WorkStatus::Draft
            } else {
                WorkStatus::Ready
            }
        });

        let mut work = Work {
            id: format!("work-{}", Uuid::new_v4().simple()),
            external_id: req.external_id.filter(|s| !s.trim().is_empty()),
            status: initial_status,
            common,
            platforms,
            publish_states,
            notes: req.notes,
            created_at: now.clone(),
            updated_at: now,
        };
        work.recompute_status();

        self.with_conn(|conn| {
            Self::insert_work_conn(conn, &work)?;
            Ok(work)
        })
    }

    pub fn patch_work(&self, id: &str, req: PatchWorkRequest) -> AppResult<Work> {
        self.with_conn(|conn| {
            let mut work = conn
                .query_row(
                    "SELECT id, external_id, status, common_json, platforms_json,
                            publish_states_json, notes, created_at, updated_at
                     FROM works WHERE id = ?1",
                    params![id],
                    Self::row_to_work,
                )
                .optional()?
                .ok_or_else(|| AppError::NotFound(format!("Work not found: {id}")))?;

            if let Some(ext_id) = req.external_id {
                work.external_id = ext_id.filter(|s| !s.trim().is_empty());
            }
            if let Some(common_patch) = req.common {
                work.common = Self::merge_struct(&work.common, common_patch, "common")?;
            }
            if let Some(platforms_patch) = req.platforms {
                work.platforms =
                    Self::merge_struct(&work.platforms, platforms_patch, "platforms")?;
            }
            let states_updated = req.publish_states.is_some();
            if let Some(states_patch) = req.publish_states {
                work.publish_states =
                    Self::merge_struct(&work.publish_states, states_patch, "publishStates")?;
            }
            if let Some(notes) = req.notes {
                work.notes = notes.filter(|s| !s.trim().is_empty());
            }

            if let Some(explicit_status) = req.status {
                work.status = explicit_status;
                if states_updated {
                    work.recompute_status();
                }
            } else {
                work.recompute_status();
            }

            work.updated_at = Utc::now().to_rfc3339();
            Self::update_work_conn(conn, &work)?;
            Ok(work)
        })
    }

    pub fn delete_work(&self, id: &str) -> AppResult<bool> {
        self.with_conn(|conn| {
            let changed = conn.execute("DELETE FROM works WHERE id = ?1", params![id])?;
            if changed == 0 {
                return Err(AppError::NotFound(format!("Work not found: {id}")));
            }
            Ok(true)
        })
    }

    pub fn duplicate_work(&self, id: &str) -> AppResult<Work> {
        let mut original = self.get_work(id)?;
        let now = Utc::now().to_rfc3339();

        original.id = format!("work-{}", Uuid::new_v4().simple());
        original.external_id = None;
        original.status = if original.common.title.trim().is_empty() {
            WorkStatus::Draft
        } else {
            WorkStatus::Ready
        };
        original.common.title = format!("{} (副本)", original.common.title);
        original.publish_states = WorkPublishStates::default();
        original.created_at = now.clone();
        original.updated_at = now;

        self.with_conn(|conn| {
            Self::insert_work_conn(conn, &original)?;
            Ok(original)
        })
    }

    pub fn update_publish_state(
        &self,
        id: &str,
        platform: PlatformId,
        req: UpdatePublishStateRequest,
    ) -> AppResult<(Work, Option<FillReport>)> {
        self.with_conn(|conn| {
            let mut work = conn
                .query_row(
                    "SELECT id, external_id, status, common_json, platforms_json,
                            publish_states_json, notes, created_at, updated_at
                     FROM works WHERE id = ?1",
                    params![id],
                    Self::row_to_work,
                )
                .optional()?
                .ok_or_else(|| AppError::NotFound(format!("Work not found: {id}")))?;

            let now = Utc::now().to_rfc3339();
            let state = work.publish_states.get_mut(platform);

            if let Some(status) = req.status {
                state.status = status;
                match status {
                    PublishStatus::Published => {
                        if state.published_at.is_none() && req.published_at.is_none() {
                            state.published_at = Some(now.clone());
                        }
                        if req.last_error.is_none() {
                            state.last_error = None;
                        }
                    }
                    PublishStatus::Filled => {
                        if req.last_filled_at.is_none() {
                            state.last_filled_at = Some(now.clone());
                        }
                        if req.last_error.is_none() {
                            state.last_error = None;
                        }
                    }
                    PublishStatus::Pending => {
                        state.last_error = None;
                    }
                    PublishStatus::Failed => {}
                }
            }

            if let Some(url_opt) = req.published_url {
                state.published_url = url_opt.filter(|s| !s.trim().is_empty());
            }
            if let Some(published_at_opt) = req.published_at {
                state.published_at = published_at_opt.filter(|s| !s.trim().is_empty());
            }
            if let Some(last_filled_at_opt) = req.last_filled_at {
                state.last_filled_at = last_filled_at_opt.filter(|s| !s.trim().is_empty());
            }
            if let Some(last_error_opt) = req.last_error {
                state.last_error = last_error_opt.filter(|s| !s.trim().is_empty());
            }

            let saved_report = if let Some(mut report) = req.fill_report {
                report.work_id = work.id.clone();
                report.platform = platform;
                if report.id.is_none() {
                    report.id = Some(format!("log-{}", Uuid::new_v4().simple()));
                }
                Self::insert_log_conn(conn, &report)?;
                Some(report)
            } else {
                None
            };

            work.recompute_status();
            work.updated_at = now;
            Self::update_work_conn(conn, &work)?;

            Ok((work, saved_report))
        })
    }

    pub fn upsert_work_by_external_id(
        &self,
        external_id: &str,
        common: WorkCommon,
        platforms_patch: Option<Value>,
        notes: Option<String>,
        status: Option<WorkStatus>,
    ) -> AppResult<(Work, bool)> {
        self.with_conn(|conn| {
            let existing = conn
                .query_row(
                    "SELECT id, external_id, status, common_json, platforms_json,
                            publish_states_json, notes, created_at, updated_at
                     FROM works WHERE external_id = ?1",
                    params![external_id],
                    Self::row_to_work,
                )
                .optional()?;

            let now = Utc::now().to_rfc3339();
            if let Some(mut work) = existing {
                work.common = common;
                if let Some(p_val) = platforms_patch {
                    work.platforms = Self::merge_struct(&work.platforms, p_val, "platforms")?;
                }
                if let Some(n) = notes {
                    work.notes = Some(n);
                }
                if let Some(st) = status {
                    work.status = st;
                }
                work.recompute_status();
                work.updated_at = now;
                Self::update_work_conn(conn, &work)?;
                Ok((work, false))
            } else {
                let platforms = match platforms_patch {
                    Some(p_val) => {
                        Self::merge_struct(&WorkPlatforms::default(), p_val, "platforms")?
                    }
                    None => WorkPlatforms::default(),
                };
                let mut work = Work {
                    id: format!("work-{}", Uuid::new_v4().simple()),
                    external_id: Some(external_id.to_string()),
                    status: status.unwrap_or_else(|| {
                        if common.title.trim().is_empty() {
                            WorkStatus::Draft
                        } else {
                            WorkStatus::Ready
                        }
                    }),
                    common,
                    platforms,
                    publish_states: WorkPublishStates::default(),
                    notes,
                    created_at: now.clone(),
                    updated_at: now,
                };
                work.recompute_status();
                Self::insert_work_conn(conn, &work)?;
                Ok((work, true))
            }
        })
    }

    // ---------------- Templates ----------------

    fn insert_template_conn(conn: &Connection, tpl: &TemplatePreset) -> AppResult<()> {
        let tags_json =
            serde_json::to_string(&tpl.tags).map_err(|e| AppError::Internal(e.to_string()))?;
        let platforms_json = serde_json::to_string(&tpl.default_platforms)
            .map_err(|e| AppError::Internal(e.to_string()))?;

        conn.execute(
            "INSERT INTO templates (
                id, name, description, tags_json, description_footer,
                default_platforms_json, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                tpl.id,
                tpl.name,
                tpl.description,
                tags_json,
                tpl.description_footer,
                platforms_json,
                tpl.created_at,
                tpl.updated_at,
            ],
        )?;
        Ok(())
    }

    fn row_to_template(row: &rusqlite::Row<'_>) -> rusqlite::Result<TemplatePreset> {
        let id: String = row.get(0)?;
        let name: String = row.get(1)?;
        let description: Option<String> = row.get(2)?;
        let tags_json: String = row.get(3)?;
        let description_footer: Option<String> = row.get(4)?;
        let platforms_json: String = row.get(5)?;
        let created_at: String = row.get(6)?;
        let updated_at: String = row.get(7)?;

        let tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();
        let default_platforms: Value =
            serde_json::from_str(&platforms_json).unwrap_or_else(|_| json!({}));

        Ok(TemplatePreset {
            id,
            name,
            description,
            tags,
            description_footer,
            default_platforms,
            created_at,
            updated_at,
        })
    }

    pub fn list_templates(&self) -> AppResult<Vec<TemplatePreset>> {
        self.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, name, description, tags_json, description_footer,
                        default_platforms_json, created_at, updated_at
                 FROM templates
                 ORDER BY updated_at DESC, created_at DESC",
            )?;
            let mut items = Vec::new();
            for row in stmt.query_map([], Self::row_to_template)? {
                items.push(row?);
            }
            Ok(items)
        })
    }

    pub fn get_template(&self, id: &str) -> AppResult<TemplatePreset> {
        self.with_conn(|conn| {
            conn.query_row(
                "SELECT id, name, description, tags_json, description_footer,
                        default_platforms_json, created_at, updated_at
                 FROM templates WHERE id = ?1",
                params![id],
                Self::row_to_template,
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound(format!("Template not found: {id}")))
        })
    }

    pub fn upsert_template_exact(&self, tpl: &TemplatePreset) -> AppResult<()> {
        let tags_json =
            serde_json::to_string(&tpl.tags).map_err(|e| AppError::Internal(e.to_string()))?;
        let platforms_json = serde_json::to_string(&tpl.default_platforms)
            .map_err(|e| AppError::Internal(e.to_string()))?;

        self.with_conn(|conn| {
            conn.execute(
                "INSERT OR REPLACE INTO templates (
                    id, name, description, tags_json, description_footer,
                    default_platforms_json, created_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    tpl.id,
                    tpl.name,
                    tpl.description,
                    tags_json,
                    tpl.description_footer,
                    platforms_json,
                    tpl.created_at,
                    tpl.updated_at,
                ],
            )?;
            Ok(())
        })
    }

    pub fn create_template(&self, req: CreateTemplateRequest) -> AppResult<TemplatePreset> {
        if req.name.trim().is_empty() {
            return Err(AppError::BadRequest(
                "Template name cannot be empty".to_string(),
            ));
        }
        let now = Utc::now().to_rfc3339();
        let default_platforms = match req.default_platforms {
            Some(v) if v.is_object() => v,
            Some(Value::Null) | None => json!({}),
            Some(_) => {
                return Err(AppError::BadRequest(
                    "defaultPlatforms must be a JSON object".to_string(),
                ))
            }
        };

        let tpl = TemplatePreset {
            id: format!("tpl-{}", Uuid::new_v4().simple()),
            name: req.name.trim().to_string(),
            description: req.description,
            tags: req.tags,
            description_footer: req.description_footer,
            default_platforms,
            created_at: now.clone(),
            updated_at: now,
        };

        self.with_conn(|conn| {
            Self::insert_template_conn(conn, &tpl)?;
            Ok(tpl)
        })
    }

    pub fn patch_template(
        &self,
        id: &str,
        req: PatchTemplateRequest,
    ) -> AppResult<TemplatePreset> {
        self.with_conn(|conn| {
            let mut tpl = conn
                .query_row(
                    "SELECT id, name, description, tags_json, description_footer,
                            default_platforms_json, created_at, updated_at
                     FROM templates WHERE id = ?1",
                    params![id],
                    Self::row_to_template,
                )
                .optional()?
                .ok_or_else(|| AppError::NotFound(format!("Template not found: {id}")))?;

            if let Some(name) = req.name {
                if name.trim().is_empty() {
                    return Err(AppError::BadRequest(
                        "Template name cannot be empty".to_string(),
                    ));
                }
                tpl.name = name.trim().to_string();
            }
            if let Some(description) = req.description {
                tpl.description = description.filter(|s| !s.trim().is_empty());
            }
            if let Some(tags) = req.tags {
                tpl.tags = tags;
            }
            if let Some(footer) = req.description_footer {
                tpl.description_footer = footer.filter(|s| !s.trim().is_empty());
            }
            if let Some(default_platforms) = req.default_platforms {
                if !default_platforms.is_object() {
                    return Err(AppError::BadRequest(
                        "defaultPlatforms must be a JSON object".to_string(),
                    ));
                }
                tpl.default_platforms = default_platforms;
            }
            tpl.updated_at = Utc::now().to_rfc3339();

            let tags_json =
                serde_json::to_string(&tpl.tags).map_err(|e| AppError::Internal(e.to_string()))?;
            let platforms_json = serde_json::to_string(&tpl.default_platforms)
                .map_err(|e| AppError::Internal(e.to_string()))?;

            conn.execute(
                "UPDATE templates SET
                    name = ?2,
                    description = ?3,
                    tags_json = ?4,
                    description_footer = ?5,
                    default_platforms_json = ?6,
                    updated_at = ?7
                 WHERE id = ?1",
                params![
                    tpl.id,
                    tpl.name,
                    tpl.description,
                    tags_json,
                    tpl.description_footer,
                    platforms_json,
                    tpl.updated_at,
                ],
            )?;
            Ok(tpl)
        })
    }

    pub fn delete_template(&self, id: &str) -> AppResult<bool> {
        self.with_conn(|conn| {
            let changed = conn.execute("DELETE FROM templates WHERE id = ?1", params![id])?;
            if changed == 0 {
                return Err(AppError::NotFound(format!("Template not found: {id}")));
            }
            Ok(true)
        })
    }

    // ---------------- Fill Logs ----------------

    fn insert_log_conn(conn: &Connection, report: &FillReport) -> AppResult<()> {
        let id = report
            .id
            .clone()
            .unwrap_or_else(|| format!("log-{}", Uuid::new_v4().simple()));
        let steps_json =
            serde_json::to_string(&report.steps).map_err(|e| AppError::Internal(e.to_string()))?;
        let created_at = Utc::now().to_rfc3339();

        conn.execute(
            "INSERT INTO fill_logs (
                id, work_id, platform, started_at, finished_at,
                success_count, warning_count, error_count, steps_json, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                id,
                report.work_id,
                report.platform.as_str(),
                report.started_at,
                report.finished_at,
                report.success_count,
                report.warning_count,
                report.error_count,
                steps_json,
                created_at,
            ],
        )?;
        Ok(())
    }

    pub fn create_log(&self, mut report: FillReport) -> AppResult<FillReport> {
        let id = report
            .id
            .clone()
            .unwrap_or_else(|| format!("log-{}", Uuid::new_v4().simple()));
        report.id = Some(id);
        if report.started_at.trim().is_empty() {
            report.started_at = Utc::now().to_rfc3339();
        }
        if report.finished_at.trim().is_empty() {
            report.finished_at = Utc::now().to_rfc3339();
        }

        self.with_conn(|conn| {
            Self::insert_log_conn(conn, &report)?;
            Ok(report)
        })
    }

    pub fn list_logs(
        &self,
        work_id: Option<String>,
        platform: Option<String>,
        limit: Option<usize>,
    ) -> AppResult<Vec<FillReport>> {
        let platform_str = match platform {
            Some(p) if !p.trim().is_empty() && p.trim() != "all" => Some(
                PlatformId::from_str(&p)
                    .map_err(AppError::BadRequest)?
                    .as_str()
                    .to_string(),
            ),
            _ => None,
        };
        let work_id_clean = work_id.filter(|s| !s.trim().is_empty());
        let max_rows = limit.unwrap_or(100).clamp(1, 500) as i64;

        self.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, work_id, platform, started_at, finished_at,
                        success_count, warning_count, error_count, steps_json
                 FROM fill_logs
                 WHERE (?1 IS NULL OR work_id = ?1)
                   AND (?2 IS NULL OR platform = ?2)
                 ORDER BY created_at DESC
                 LIMIT ?3",
            )?;

            let mut logs = Vec::new();
            let rows = stmt.query_map(params![work_id_clean, platform_str, max_rows], |row| {
                let id: String = row.get(0)?;
                let work_id: String = row.get(1)?;
                let platform_s: String = row.get(2)?;
                let started_at: String = row.get(3)?;
                let finished_at: String = row.get(4)?;
                let success_count: u32 = row.get(5)?;
                let warning_count: u32 = row.get(6)?;
                let error_count: u32 = row.get(7)?;
                let steps_json: String = row.get(8)?;

                let platform = PlatformId::from_str(&platform_s).unwrap_or(PlatformId::Bilibili);
                let steps = serde_json::from_str(&steps_json).unwrap_or_default();

                Ok(FillReport {
                    id: Some(id),
                    work_id,
                    platform,
                    started_at,
                    finished_at,
                    success_count,
                    warning_count,
                    error_count,
                    steps,
                })
            })?;

            for row in rows {
                logs.push(row?);
            }
            Ok(logs)
        })
    }

    // ---------------- Settings ----------------

    pub fn get_settings(&self) -> AppResult<AppSettings> {
        self.with_conn(|conn| {
            let raw: Option<String> = conn
                .query_row(
                    "SELECT value_json FROM settings WHERE key = 'app_settings'",
                    [],
                    |row| row.get(0),
                )
                .optional()?;

            match raw {
                Some(json_str) => {
                    let raw_val: Value =
                        serde_json::from_str(&json_str).unwrap_or_else(|_| json!({}));
                    let has_media_library = raw_val
                        .get("mediaLibrary")
                        .and_then(|v| v.as_object())
                        .and_then(|m| m.get("rootDir"))
                        .and_then(|v| v.as_str())
                        .is_some_and(|s| !s.trim().is_empty());

                    let mut settings: AppSettings =
                        serde_json::from_value(raw_val).unwrap_or_default();

                    // Synchronize legacy mediaDir <-> V2 mediaLibrary.rootDir
                    if !has_media_library && !settings.media_dir.trim().is_empty() {
                        settings.media_library.root_dir = settings.media_dir.clone();
                    } else if !settings.media_library.root_dir.trim().is_empty() {
                        settings.media_dir = settings.media_library.root_dir.clone();
                    } else if !settings.media_dir.trim().is_empty() {
                        settings.media_library.root_dir = settings.media_dir.clone();
                    }
                    Ok(settings)
                }
                None => Ok(AppSettings::default()),
            }
        })
    }

    pub fn patch_settings(&self, patch: Value) -> AppResult<AppSettings> {
        let patched_root_dir = patch
            .get("mediaLibrary")
            .and_then(|m| m.get("rootDir"))
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let patched_media_dir = patch
            .get("mediaDir")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let current = self.get_settings()?;
        let mut updated: AppSettings = Self::merge_struct(&current, patch, "settings")?;

        if let Some(dir) = patched_root_dir {
            updated.media_library.root_dir = dir.clone();
            updated.media_dir = dir;
        } else if let Some(dir) = patched_media_dir {
            updated.media_dir = dir.clone();
            updated.media_library.root_dir = dir;
        } else if !updated.media_library.root_dir.trim().is_empty() {
            updated.media_dir = updated.media_library.root_dir.clone();
        } else if !updated.media_dir.trim().is_empty() {
            updated.media_library.root_dir = updated.media_dir.clone();
        }

        if updated.api_port == 0 {
            return Err(AppError::BadRequest("apiPort must be > 0".to_string()));
        }

        let json =
            serde_json::to_string(&updated).map_err(|e| AppError::Internal(e.to_string()))?;
        self.with_conn(|conn| {
            conn.execute(
                "INSERT OR REPLACE INTO settings (key, value_json, updated_at) VALUES ('app_settings', ?1, ?2)",
                params![json, Utc::now().to_rfc3339()],
            )?;
            Ok(updated)
        })
    }
}
