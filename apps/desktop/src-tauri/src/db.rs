use std::path::Path;
use std::str::FromStr;
use std::sync::{Arc, Mutex};

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::chrome::default_account_profile_dir;
use crate::error::{AppError, AppResult};
use crate::models::{
    deep_merge_json, default_account_color, default_enabled_platforms, Account, AppSettings,
    BilibiliConfig, Chapter, ChannelsConfig, ChromeProfileMode, CoverAssets, CreateAccountRequest,
    CreateTemplateRequest, CreateWorkRequest, DouyinConfig, EnqueuePublishJobsRequest,
    EnqueuePublishJobsResponse, FillReport, JobProgressUpdate, KuaishouConfig, PatchAccountRequest,
    PatchTemplateRequest, PatchWorkRequest, PlatformId, PlatformPublishState, PublishDispatchMode,
    PublishJob, PublishJobMode, PublishJobStatus, PublishStatus, SkippedPublishJobItem,
    TemplatePreset,
    UpdatePublishStateRequest, VideoMeta, Work, WorkCommon, WorkPlatforms, WorkPublishStates,
    WorkStatus, WorksListResponse, XiaohongshuConfig, DEFAULT_ACCOUNT_ID,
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

            if current_version < 2 {
                conn.execute_batch(
                    "
                    CREATE TABLE IF NOT EXISTS accounts (
                        id TEXT PRIMARY KEY,
                        name TEXT NOT NULL,
                        color TEXT NOT NULL DEFAULT '#6366F1',
                        notes TEXT,
                        is_default INTEGER NOT NULL DEFAULT 0,
                        chrome_profile_mode TEXT NOT NULL DEFAULT 'isolated_dir',
                        chrome_user_data_dir TEXT NOT NULL,
                        chrome_profile_directory TEXT,
                        enabled_platforms_json TEXT NOT NULL,
                        created_at TEXT NOT NULL,
                        updated_at TEXT NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS publish_jobs (
                        id TEXT PRIMARY KEY,
                        account_id TEXT NOT NULL,
                        work_id TEXT NOT NULL,
                        work_title TEXT NOT NULL,
                        platform TEXT NOT NULL,
                        mode TEXT NOT NULL DEFAULT 'review',
                        status TEXT NOT NULL,
                        stage_message TEXT NOT NULL DEFAULT '',
                        attention_reason TEXT,
                        error_message TEXT,
                        tab_id INTEGER,
                        published_url TEXT,
                        fill_report_json TEXT,
                        run_after TEXT,
                        stagger_seconds INTEGER NOT NULL DEFAULT 20,
                        started_at TEXT,
                        finished_at TEXT,
                        created_at TEXT NOT NULL,
                        updated_at TEXT NOT NULL
                    );

                    CREATE INDEX IF NOT EXISTS idx_publish_jobs_account_status
                        ON publish_jobs(account_id, status, created_at ASC);
                    ",
                )?;

                for table in ["works", "templates", "fill_logs"] {
                    if !Self::column_exists(conn, table, "account_id")? {
                        conn.execute(
                            &format!(
                                "ALTER TABLE {table} ADD COLUMN account_id TEXT NOT NULL DEFAULT '{DEFAULT_ACCOUNT_ID}'"
                            ),
                            [],
                        )?;
                    }
                }

                conn.execute_batch(
                    "
                    CREATE INDEX IF NOT EXISTS idx_works_account_id ON works(account_id);
                    CREATE INDEX IF NOT EXISTS idx_templates_account_id ON templates(account_id);
                    CREATE INDEX IF NOT EXISTS idx_fill_logs_account_id ON fill_logs(account_id);
                    ",
                )?;

                let now = Utc::now().to_rfc3339();
                let default_profile_dir = default_account_profile_dir(DEFAULT_ACCOUNT_ID)
                    .to_string_lossy()
                    .to_string();
                let enabled_json = serde_json::to_string(&default_enabled_platforms())
                    .map_err(|e| AppError::Internal(e.to_string()))?;

                conn.execute(
                    "INSERT OR IGNORE INTO accounts (
                        id, name, color, notes, is_default, chrome_profile_mode,
                        chrome_user_data_dir, chrome_profile_directory, enabled_platforms_json,
                        created_at, updated_at
                     ) VALUES (?1, ?2, ?3, ?4, 1, 'isolated_dir', ?5, NULL, ?6, ?7, ?8)",
                    params![
                        DEFAULT_ACCOUNT_ID,
                        "默认账号",
                        default_account_color(),
                        "默认主创作者工作区（兼容历史所有作品与模板）",
                        default_profile_dir,
                        enabled_json,
                        now,
                        now,
                    ],
                )?;

                conn.execute(
                    "INSERT INTO schema_migrations (version, applied_at) VALUES (2, ?1)",
                    params![Utc::now().to_rfc3339()],
                )?;
            }

            if current_version < 3 {
                let added_dispatch_mode =
                    !Self::column_exists(conn, "publish_jobs", "dispatch_mode")?;
                if added_dispatch_mode {
                    conn.execute(
                        "ALTER TABLE publish_jobs ADD COLUMN dispatch_mode TEXT NOT NULL DEFAULT 'concurrent'",
                        [],
                    )?;
                    // Backfill pre-v3 rows created under the legacy staggered serial queue
                    conn.execute(
                        "UPDATE publish_jobs SET dispatch_mode = 'staggered' WHERE stagger_seconds > 0",
                        [],
                    )?;
                }

                conn.execute_batch(
                    "
                    CREATE INDEX IF NOT EXISTS idx_publish_jobs_account_platform_status
                        ON publish_jobs(account_id, platform, status, created_at ASC);
                    ",
                )?;

                conn.execute(
                    "INSERT INTO schema_migrations (version, applied_at) VALUES (3, ?1)",
                    params![Utc::now().to_rfc3339()],
                )?;
            }

            Ok(())
        })
    }

    fn column_exists(conn: &Connection, table: &str, column: &str) -> AppResult<bool> {
        let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let name: String = row.get(1)?;
            if name == column {
                return Ok(true);
            }
        }
        Ok(false)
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
                account_id: DEFAULT_ACCOUNT_ID.to_string(),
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
                        creation_statement: None,
                        reprint_source: None,
                        category: vec!["科技".to_string(), "数码".to_string()],
                        dynamic_text: Some("新片上线！把 Mac mini M4 剪辑 + 五平台自动填充的全流程完整录了一遍，记得点赞收藏防走丢～".to_string()),
                        collection: Some("创作者效率工具箱".to_string()),
                        allow_reprint: Some(false),
                        allow_remix: Some(false),
                        no_watermark: Some(false),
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
                        enable_chapters: Some(true),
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
                account_id: DEFAULT_ACCOUNT_ID.to_string(),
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
                        creation_statement: None,
                        reprint_source: None,
                        category: vec!["科技".to_string(), "软件应用".to_string()],
                        dynamic_text: Some("发片不再机械复制粘贴！分享我的本地多平台发布工作流～".to_string()),
                        collection: Some("创作者效率工具箱".to_string()),
                        allow_reprint: Some(false),
                        allow_remix: Some(false),
                        no_watermark: Some(false),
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
                        enable_chapters: Some(true),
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
                account_id: DEFAULT_ACCOUNT_ID.to_string(),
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
                        "allowRemix": false,
                        "noWatermark": false,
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
                account_id: DEFAULT_ACCOUNT_ID.to_string(),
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
        let account_id = if work.account_id.trim().is_empty() {
            DEFAULT_ACCOUNT_ID
        } else {
            work.account_id.trim()
        };

        conn.execute(
            "INSERT INTO works (
                id, account_id, external_id, status, title, common_json, platforms_json,
                publish_states_json, notes, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                work.id,
                account_id,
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
        let account_id = if work.account_id.trim().is_empty() {
            DEFAULT_ACCOUNT_ID
        } else {
            work.account_id.trim()
        };

        conn.execute(
            "UPDATE works SET
                account_id = ?2,
                external_id = ?3,
                status = ?4,
                title = ?5,
                common_json = ?6,
                platforms_json = ?7,
                publish_states_json = ?8,
                notes = ?9,
                updated_at = ?10
             WHERE id = ?1",
            params![
                work.id,
                account_id,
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
        let account_id: String = row
            .get::<_, Option<String>>(1)?
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_ACCOUNT_ID.to_string());
        let external_id: Option<String> = row.get(2)?;
        let status_str: String = row.get(3)?;
        let common_json: String = row.get(4)?;
        let platforms_json: String = row.get(5)?;
        let publish_states_json: String = row.get(6)?;
        let notes: Option<String> = row.get(7)?;
        let created_at: String = row.get(8)?;
        let updated_at: String = row.get(9)?;

        let status = WorkStatus::from_str(&status_str).unwrap_or(WorkStatus::Draft);
        let common: WorkCommon = serde_json::from_str(&common_json).unwrap_or_default();
        let platforms: WorkPlatforms = serde_json::from_str(&platforms_json).unwrap_or_default();
        let publish_states: WorkPublishStates =
            serde_json::from_str(&publish_states_json).unwrap_or_default();

        Ok(Work {
            id,
            account_id,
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
                "SELECT id, account_id, external_id, status, common_json, platforms_json,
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
        self.list_works_scoped(None, q, status, platform, limit, offset)
    }

    pub fn list_works_scoped(
        &self,
        account_id: Option<String>,
        q: Option<String>,
        status: Option<String>,
        platform: Option<String>,
        limit: Option<usize>,
        offset: Option<usize>,
    ) -> AppResult<WorksListResponse> {
        let account_filter = account_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty() && s != "all");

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
                "SELECT id, account_id, external_id, status, common_json, platforms_json,
                        publish_states_json, notes, created_at, updated_at
                 FROM works
                 WHERE (?1 IS NULL OR account_id = ?1)
                 ORDER BY updated_at DESC, created_at DESC",
            )?;

            let mut all_works = Vec::new();
            let rows = stmt.query_map(params![account_filter], Self::row_to_work)?;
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
                    "SELECT id, account_id, external_id, status, common_json, platforms_json,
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
        let account_id = req
            .account_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| DEFAULT_ACCOUNT_ID.to_string());

        let initial_status = req.status.unwrap_or_else(|| {
            if common.title.trim().is_empty() {
                WorkStatus::Draft
            } else {
                WorkStatus::Ready
            }
        });

        let mut work = Work {
            id: format!("work-{}", Uuid::new_v4().simple()),
            account_id,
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
                    "SELECT id, account_id, external_id, status, common_json, platforms_json,
                            publish_states_json, notes, created_at, updated_at
                     FROM works WHERE id = ?1",
                    params![id],
                    Self::row_to_work,
                )
                .optional()?
                .ok_or_else(|| AppError::NotFound(format!("Work not found: {id}")))?;

            if let Some(account_id) = req.account_id {
                let trimmed = account_id.trim();
                if !trimmed.is_empty() && trimmed != work.account_id {
                    let exists: Option<i64> = conn
                        .query_row(
                            "SELECT 1 FROM accounts WHERE id = ?1",
                            params![trimmed],
                            |row| row.get(0),
                        )
                        .optional()?;
                    if exists.is_none() {
                        return Err(AppError::NotFound(format!("Account not found: {trimmed}")));
                    }
                    work.account_id = trimmed.to_string();
                }
            }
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
                    "SELECT id, account_id, external_id, status, common_json, platforms_json,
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
                Self::insert_log_conn(conn, &report, &work.account_id)?;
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
                    "SELECT id, account_id, external_id, status, common_json, platforms_json,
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
                    account_id: DEFAULT_ACCOUNT_ID.to_string(),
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
        let account_id = if tpl.account_id.trim().is_empty() {
            DEFAULT_ACCOUNT_ID
        } else {
            tpl.account_id.trim()
        };

        conn.execute(
            "INSERT INTO templates (
                id, account_id, name, description, tags_json, description_footer,
                default_platforms_json, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                tpl.id,
                account_id,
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
        let account_id: String = row
            .get::<_, Option<String>>(1)?
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_ACCOUNT_ID.to_string());
        let name: String = row.get(2)?;
        let description: Option<String> = row.get(3)?;
        let tags_json: String = row.get(4)?;
        let description_footer: Option<String> = row.get(5)?;
        let platforms_json: String = row.get(6)?;
        let created_at: String = row.get(7)?;
        let updated_at: String = row.get(8)?;

        let tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();
        let default_platforms: Value =
            serde_json::from_str(&platforms_json).unwrap_or_else(|_| json!({}));

        Ok(TemplatePreset {
            id,
            account_id,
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
        self.list_templates_scoped(None)
    }

    pub fn list_templates_scoped(&self, account_id: Option<String>) -> AppResult<Vec<TemplatePreset>> {
        let account_filter = account_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty() && s != "all");
        self.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, account_id, name, description, tags_json, description_footer,
                        default_platforms_json, created_at, updated_at
                 FROM templates
                 WHERE (?1 IS NULL OR account_id = ?1)
                 ORDER BY updated_at DESC, created_at DESC",
            )?;
            let mut items = Vec::new();
            for row in stmt.query_map(params![account_filter], Self::row_to_template)? {
                items.push(row?);
            }
            Ok(items)
        })
    }

    pub fn get_template(&self, id: &str) -> AppResult<TemplatePreset> {
        self.with_conn(|conn| {
            conn.query_row(
                "SELECT id, account_id, name, description, tags_json, description_footer,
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
        let account_id = if tpl.account_id.trim().is_empty() {
            DEFAULT_ACCOUNT_ID
        } else {
            tpl.account_id.trim()
        };

        self.with_conn(|conn| {
            conn.execute(
                "INSERT OR REPLACE INTO templates (
                    id, account_id, name, description, tags_json, description_footer,
                    default_platforms_json, created_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                params![
                    tpl.id,
                    account_id,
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
        let account_id = req
            .account_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| DEFAULT_ACCOUNT_ID.to_string());

        let tpl = TemplatePreset {
            id: format!("tpl-{}", Uuid::new_v4().simple()),
            account_id,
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
                    "SELECT id, account_id, name, description, tags_json, description_footer,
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

    fn insert_log_conn(conn: &Connection, report: &FillReport, account_id: &str) -> AppResult<()> {
        let id = report
            .id
            .clone()
            .unwrap_or_else(|| format!("log-{}", Uuid::new_v4().simple()));
        let steps_json =
            serde_json::to_string(&report.steps).map_err(|e| AppError::Internal(e.to_string()))?;
        let created_at = Utc::now().to_rfc3339();
        let resolved_account = if account_id.trim().is_empty() {
            DEFAULT_ACCOUNT_ID
        } else {
            account_id.trim()
        };

        conn.execute(
            "INSERT INTO fill_logs (
                id, account_id, work_id, platform, started_at, finished_at,
                success_count, warning_count, error_count, steps_json, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                id,
                resolved_account,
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
            let acc_id: String = conn
                .query_row(
                    "SELECT account_id FROM works WHERE id = ?1",
                    params![report.work_id],
                    |row| row.get(0),
                )
                .optional()?
                .unwrap_or_else(|| DEFAULT_ACCOUNT_ID.to_string());
            Self::insert_log_conn(conn, &report, &acc_id)?;
            Ok(report)
        })
    }

    pub fn list_logs(
        &self,
        work_id: Option<String>,
        platform: Option<String>,
        limit: Option<usize>,
    ) -> AppResult<Vec<FillReport>> {
        self.list_logs_scoped(None, work_id, platform, limit)
    }

    pub fn list_logs_scoped(
        &self,
        account_id: Option<String>,
        work_id: Option<String>,
        platform: Option<String>,
        limit: Option<usize>,
    ) -> AppResult<Vec<FillReport>> {
        let account_filter = account_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty() && s != "all");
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
                 WHERE (?1 IS NULL OR account_id = ?1)
                   AND (?2 IS NULL OR work_id = ?2)
                   AND (?3 IS NULL OR platform = ?3)
                 ORDER BY created_at DESC
                 LIMIT ?4",
            )?;

            let mut logs = Vec::new();
            let rows = stmt.query_map(
                params![account_filter, work_id_clean, platform_str, max_rows],
                |row| {
                    let id: String = row.get(0)?;
                    let work_id: String = row.get(1)?;
                    let platform_s: String = row.get(2)?;
                    let started_at: String = row.get(3)?;
                    let finished_at: String = row.get(4)?;
                    let success_count: u32 = row.get(5)?;
                    let warning_count: u32 = row.get(6)?;
                    let error_count: u32 = row.get(7)?;
                    let steps_json: String = row.get(8)?;

                    let platform =
                        PlatformId::from_str(&platform_s).unwrap_or(PlatformId::Bilibili);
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
                },
            )?;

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

    // ---------------- Multi-Account Workspaces ----------------

    fn row_to_account(row: &rusqlite::Row<'_>) -> rusqlite::Result<Account> {
        let id: String = row.get(0)?;
        let name: String = row.get(1)?;
        let color: String = row.get(2)?;
        let notes: Option<String> = row.get(3)?;
        let is_default_int: i64 = row.get(4)?;
        let mode_str: String = row.get(5)?;
        let chrome_user_data_dir: String = row.get(6)?;
        let chrome_profile_directory: Option<String> = row.get(7)?;
        let enabled_json: String = row.get(8)?;
        let created_at: String = row.get(9)?;
        let updated_at: String = row.get(10)?;

        let chrome_profile_mode =
            ChromeProfileMode::from_str(&mode_str).unwrap_or(ChromeProfileMode::IsolatedDir);
        let enabled_platforms: Vec<PlatformId> =
            serde_json::from_str(&enabled_json).unwrap_or_else(|_| default_enabled_platforms());

        Ok(Account {
            id,
            name,
            color,
            notes,
            is_default: is_default_int != 0,
            chrome_profile_mode,
            chrome_user_data_dir,
            chrome_profile_directory,
            enabled_platforms,
            created_at,
            updated_at,
        })
    }

    pub fn list_accounts(&self) -> AppResult<Vec<Account>> {
        self.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, name, color, notes, is_default, chrome_profile_mode,
                        chrome_user_data_dir, chrome_profile_directory, enabled_platforms_json,
                        created_at, updated_at
                 FROM accounts
                 ORDER BY is_default DESC, created_at ASC",
            )?;
            let mut items = Vec::new();
            for row in stmt.query_map([], Self::row_to_account)? {
                items.push(row?);
            }
            Ok(items)
        })
    }

    pub fn get_account(&self, id: &str) -> AppResult<Account> {
        self.with_conn(|conn| {
            conn.query_row(
                "SELECT id, name, color, notes, is_default, chrome_profile_mode,
                        chrome_user_data_dir, chrome_profile_directory, enabled_platforms_json,
                        created_at, updated_at
                 FROM accounts WHERE id = ?1",
                params![id],
                Self::row_to_account,
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound(format!("Account not found: {id}")))
        })
    }

    pub fn create_account(&self, req: CreateAccountRequest) -> AppResult<Account> {
        let name = req.name.trim().to_string();
        if name.is_empty() {
            return Err(AppError::BadRequest("账号名称不能为空".to_string()));
        }

        let id = format!("acc-{}", &Uuid::new_v4().simple().to_string()[..12]);
        let now = Utc::now().to_rfc3339();
        let color = req
            .color
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(default_account_color);
        let notes = req
            .notes
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let mode = req.chrome_profile_mode.unwrap_or_default();
        let chrome_user_data_dir = req
            .chrome_user_data_dir
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| {
                default_account_profile_dir(&id)
                    .to_string_lossy()
                    .to_string()
            });
        let chrome_profile_directory = req
            .chrome_profile_directory
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let enabled_platforms = req
            .enabled_platforms
            .filter(|list| !list.is_empty())
            .unwrap_or_else(default_enabled_platforms);
        let is_default = req.is_default.unwrap_or(false);

        let enabled_json = serde_json::to_string(&enabled_platforms)
            .map_err(|e| AppError::Internal(e.to_string()))?;

        let acc = Account {
            id: id.clone(),
            name,
            color,
            notes,
            is_default,
            chrome_profile_mode: mode,
            chrome_user_data_dir,
            chrome_profile_directory,
            enabled_platforms,
            created_at: now.clone(),
            updated_at: now,
        };

        self.with_conn(|conn| {
            if acc.is_default {
                conn.execute("UPDATE accounts SET is_default = 0", [])?;
            }
            conn.execute(
                "INSERT INTO accounts (
                    id, name, color, notes, is_default, chrome_profile_mode,
                    chrome_user_data_dir, chrome_profile_directory, enabled_platforms_json,
                    created_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                params![
                    acc.id,
                    acc.name,
                    acc.color,
                    acc.notes,
                    if acc.is_default { 1 } else { 0 },
                    acc.chrome_profile_mode.as_str(),
                    acc.chrome_user_data_dir,
                    acc.chrome_profile_directory,
                    enabled_json,
                    acc.created_at,
                    acc.updated_at,
                ],
            )?;
            Ok(acc)
        })
    }

    pub fn patch_account(&self, id: &str, req: PatchAccountRequest) -> AppResult<Account> {
        self.with_conn(|conn| {
            let mut acc = conn
                .query_row(
                    "SELECT id, name, color, notes, is_default, chrome_profile_mode,
                            chrome_user_data_dir, chrome_profile_directory, enabled_platforms_json,
                            created_at, updated_at
                     FROM accounts WHERE id = ?1",
                    params![id],
                    Self::row_to_account,
                )
                .optional()?
                .ok_or_else(|| AppError::NotFound(format!("Account not found: {id}")))?;

            if let Some(name) = req.name {
                let trimmed = name.trim();
                if trimmed.is_empty() {
                    return Err(AppError::BadRequest("账号名称不能为空".to_string()));
                }
                acc.name = trimmed.to_string();
            }
            if let Some(color) = req.color {
                let trimmed = color.trim();
                if !trimmed.is_empty() {
                    acc.color = trimmed.to_string();
                }
            }
            if let Some(notes) = req.notes {
                acc.notes = notes
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty());
            }
            if let Some(mode) = req.chrome_profile_mode {
                acc.chrome_profile_mode = mode;
            }
            if let Some(dir) = req.chrome_user_data_dir {
                let trimmed = dir.trim();
                if !trimmed.is_empty() {
                    acc.chrome_user_data_dir = trimmed.to_string();
                }
            }
            if let Some(profile_dir) = req.chrome_profile_directory {
                acc.chrome_profile_directory = profile_dir
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty());
            }
            if let Some(enabled) = req.enabled_platforms {
                if !enabled.is_empty() {
                    acc.enabled_platforms = enabled;
                }
            }
            if let Some(true) = req.is_default {
                conn.execute("UPDATE accounts SET is_default = 0", [])?;
                acc.is_default = true;
            }

            acc.updated_at = Utc::now().to_rfc3339();
            let enabled_json = serde_json::to_string(&acc.enabled_platforms)
                .map_err(|e| AppError::Internal(e.to_string()))?;

            conn.execute(
                "UPDATE accounts SET
                    name = ?2,
                    color = ?3,
                    notes = ?4,
                    is_default = ?5,
                    chrome_profile_mode = ?6,
                    chrome_user_data_dir = ?7,
                    chrome_profile_directory = ?8,
                    enabled_platforms_json = ?9,
                    updated_at = ?10
                 WHERE id = ?1",
                params![
                    acc.id,
                    acc.name,
                    acc.color,
                    acc.notes,
                    if acc.is_default { 1 } else { 0 },
                    acc.chrome_profile_mode.as_str(),
                    acc.chrome_user_data_dir,
                    acc.chrome_profile_directory,
                    enabled_json,
                    acc.updated_at,
                ],
            )?;
            Ok(acc)
        })
    }

    pub fn delete_account(&self, id: &str) -> AppResult<bool> {
        self.with_conn(|conn| {
            let total: i64 = conn.query_row("SELECT COUNT(*) FROM accounts", [], |r| r.get(0))?;
            if total <= 1 {
                return Err(AppError::BadRequest(
                    "至少需要保留一个创作者账号工作区".to_string(),
                ));
            }
            let target = conn
                .query_row(
                    "SELECT id, name, color, notes, is_default, chrome_profile_mode,
                            chrome_user_data_dir, chrome_profile_directory, enabled_platforms_json,
                            created_at, updated_at
                     FROM accounts WHERE id = ?1",
                    params![id],
                    Self::row_to_account,
                )
                .optional()?
                .ok_or_else(|| AppError::NotFound(format!("Account not found: {id}")))?;

            let fallback_id: String = conn.query_row(
                "SELECT id FROM accounts WHERE id != ?1 ORDER BY is_default DESC, created_at ASC LIMIT 1",
                params![id],
                |r| r.get(0),
            )?;

            // Reassign any remaining works/templates/logs to fallback account so data is never silently lost
            conn.execute(
                "UPDATE works SET account_id = ?2 WHERE account_id = ?1",
                params![id, fallback_id],
            )?;
            conn.execute(
                "UPDATE templates SET account_id = ?2 WHERE account_id = ?1",
                params![id, fallback_id],
            )?;
            conn.execute(
                "UPDATE fill_logs SET account_id = ?2 WHERE account_id = ?1",
                params![id, fallback_id],
            )?;
            conn.execute("DELETE FROM publish_jobs WHERE account_id = ?1", params![id])?;
            conn.execute("DELETE FROM accounts WHERE id = ?1", params![id])?;

            if target.is_default {
                conn.execute(
                    "UPDATE accounts SET is_default = 1 WHERE id = ?1",
                    params![fallback_id],
                )?;
            }

            Ok(true)
        })
    }

    // ---------------- Multi-Platform Auto-Publish Queue ----------------

    fn row_to_publish_job(row: &rusqlite::Row<'_>) -> rusqlite::Result<PublishJob> {
        let id: String = row.get(0)?;
        let account_id: String = row.get(1)?;
        let work_id: String = row.get(2)?;
        let work_title: String = row.get(3)?;
        let platform_str: String = row.get(4)?;
        let mode_str: String = row.get(5)?;
        let dispatch_mode_str: String = row.get(6)?;
        let status_str: String = row.get(7)?;
        let stage_message: String = row.get(8)?;
        let attention_reason: Option<String> = row.get(9)?;
        let error_message: Option<String> = row.get(10)?;
        let tab_id: Option<i64> = row.get(11)?;
        let published_url: Option<String> = row.get(12)?;
        let fill_report_json: Option<String> = row.get(13)?;
        let run_after: Option<String> = row.get(14)?;
        let stagger_seconds: u32 = row.get(15)?;
        let started_at: Option<String> = row.get(16)?;
        let finished_at: Option<String> = row.get(17)?;
        let created_at: String = row.get(18)?;
        let updated_at: String = row.get(19)?;

        let platform = PlatformId::from_str(&platform_str).unwrap_or(PlatformId::Bilibili);
        let mode = PublishJobMode::from_str(&mode_str).unwrap_or(PublishJobMode::Review);
        let dispatch_mode = PublishDispatchMode::from_str(&dispatch_mode_str)
            .unwrap_or(PublishDispatchMode::Concurrent);
        let status = PublishJobStatus::from_str(&status_str).unwrap_or(PublishJobStatus::Queued);
        let fill_report = fill_report_json
            .as_deref()
            .and_then(|s| serde_json::from_str::<FillReport>(s).ok());

        Ok(PublishJob {
            id,
            account_id,
            work_id,
            work_title,
            platform,
            mode,
            dispatch_mode,
            status,
            stage_message,
            attention_reason,
            error_message,
            tab_id,
            published_url,
            fill_report,
            run_after,
            stagger_seconds,
            started_at,
            finished_at,
            created_at,
            updated_at,
        })
    }

    const PUBLISH_JOB_SELECT: &'static str = "
        SELECT id, account_id, work_id, work_title, platform, mode, dispatch_mode, status,
               stage_message, attention_reason, error_message, tab_id, published_url,
               fill_report_json, run_after, stagger_seconds, started_at, finished_at,
               created_at, updated_at
        FROM publish_jobs
    ";

    pub fn list_publish_jobs(
        &self,
        account_id: Option<String>,
        work_id: Option<String>,
        status: Option<String>,
        limit: Option<usize>,
    ) -> AppResult<Vec<PublishJob>> {
        let account_filter = account_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty() && s != "all");
        let work_filter = work_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let status_filter = match status {
            Some(s) if !s.trim().is_empty() && s.trim() != "all" => Some(
                PublishJobStatus::from_str(&s)
                    .map_err(AppError::BadRequest)?
                    .as_str()
                    .to_string(),
            ),
            _ => None,
        };
        let max_rows = limit.unwrap_or(200).clamp(1, 500) as i64;

        self.with_conn(|conn| {
            let mut stmt = conn.prepare(&format!(
                "{} WHERE (?1 IS NULL OR account_id = ?1)
                   AND (?2 IS NULL OR work_id = ?2)
                   AND (?3 IS NULL OR status = ?3)
                 ORDER BY created_at DESC
                 LIMIT ?4",
                Self::PUBLISH_JOB_SELECT
            ))?;
            let mut items = Vec::new();
            for row in stmt.query_map(
                params![account_filter, work_filter, status_filter, max_rows],
                Self::row_to_publish_job,
            )? {
                items.push(row?);
            }
            Ok(items)
        })
    }

    pub fn get_publish_job(&self, id: &str) -> AppResult<PublishJob> {
        self.with_conn(|conn| {
            conn.query_row(
                &format!("{} WHERE id = ?1", Self::PUBLISH_JOB_SELECT),
                params![id],
                Self::row_to_publish_job,
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound(format!("Publish job not found: {id}")))
        })
    }

    pub fn enqueue_publish_jobs(
        &self,
        req: EnqueuePublishJobsRequest,
    ) -> AppResult<EnqueuePublishJobsResponse> {
        if req.work_ids.is_empty() {
            return Err(AppError::BadRequest("请至少选择一个作品加入发布队列".to_string()));
        }

        let mode = req.mode.unwrap_or(PublishJobMode::Review);
        let dispatch_mode = match req.dispatch_mode {
            Some(m) => m,
            None => match req.stagger_seconds {
                Some(s) if s > 0 => PublishDispatchMode::Staggered,
                _ => PublishDispatchMode::Concurrent,
            },
        };
        let stagger_seconds = match dispatch_mode {
            PublishDispatchMode::Concurrent => 0,
            PublishDispatchMode::Staggered => req.stagger_seconds.unwrap_or(30).clamp(5, 3600),
        };
        let initial_stage_message = match dispatch_mode {
            PublishDispatchMode::Concurrent => "已加入并发队列，等待调度…".to_string(),
            PublishDispatchMode::Staggered => "已加入错峰串行队列，等待调度…".to_string(),
        };
        let explicit_account = req
            .account_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let start_after = req
            .start_after
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        self.with_conn(|conn| {
            let mut created_jobs = Vec::new();
            let mut skipped = Vec::new();

            for work_id in &req.work_ids {
                let work = match conn
                    .query_row(
                        "SELECT id, account_id, external_id, status, common_json, platforms_json,
                                publish_states_json, notes, created_at, updated_at
                         FROM works WHERE id = ?1",
                        params![work_id],
                        Self::row_to_work,
                    )
                    .optional()?
                {
                    Some(w) => w,
                    None => {
                        for p in req
                            .platforms
                            .as_deref()
                            .unwrap_or(&PlatformId::ALL)
                        {
                            skipped.push(SkippedPublishJobItem {
                                work_id: work_id.clone(),
                                platform: *p,
                                reason: "作品不存在".to_string(),
                            });
                        }
                        continue;
                    }
                };

                let target_account_id = explicit_account
                    .clone()
                    .unwrap_or_else(|| work.account_id.clone());

                let platforms_to_run: Vec<PlatformId> = match &req.platforms {
                    Some(list) if !list.is_empty() => list.clone(),
                    _ => PlatformId::ALL
                        .iter()
                        .copied()
                        .filter(|p| work.publish_states.get(*p).status != PublishStatus::Published)
                        .collect(),
                };

                if platforms_to_run.is_empty() {
                    skipped.push(SkippedPublishJobItem {
                        work_id: work.id.clone(),
                        platform: PlatformId::Bilibili,
                        reason: "该作品全部平台已发布".to_string(),
                    });
                    continue;
                }

                for platform in platforms_to_run {
                    let existing_active: Option<String> = conn
                        .query_row(
                            "SELECT id FROM publish_jobs
                             WHERE account_id = ?1 AND work_id = ?2 AND platform = ?3
                               AND status IN ('queued','launching','uploading','waiting_parse','filling','publishing')
                             LIMIT 1",
                            params![target_account_id, work.id, platform.as_str()],
                            |r| r.get(0),
                        )
                        .optional()?;

                    if existing_active.is_some() {
                        skipped.push(SkippedPublishJobItem {
                            work_id: work.id.clone(),
                            platform,
                            reason: "队列中已存在该作品的同平台执行任务".to_string(),
                        });
                        continue;
                    }

                    let now = Utc::now().to_rfc3339();
                    let job = PublishJob {
                        id: format!("job-{}", &Uuid::new_v4().simple().to_string()[..12]),
                        account_id: target_account_id.clone(),
                        work_id: work.id.clone(),
                        work_title: if work.common.title.trim().is_empty() {
                            "未命名作品".to_string()
                        } else {
                            work.common.title.clone()
                        },
                        platform,
                        mode,
                        dispatch_mode,
                        status: PublishJobStatus::Queued,
                        stage_message: initial_stage_message.clone(),
                        attention_reason: None,
                        error_message: None,
                        tab_id: None,
                        published_url: None,
                        fill_report: None,
                        run_after: start_after.clone(),
                        stagger_seconds,
                        started_at: None,
                        finished_at: None,
                        created_at: now.clone(),
                        updated_at: now,
                    };

                    conn.execute(
                        "INSERT INTO publish_jobs (
                            id, account_id, work_id, work_title, platform, mode, dispatch_mode, status,
                            stage_message, attention_reason, error_message, tab_id, published_url,
                            fill_report_json, run_after, stagger_seconds, started_at, finished_at,
                            created_at, updated_at
                         ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20)",
                        params![
                            job.id,
                            job.account_id,
                            job.work_id,
                            job.work_title,
                            job.platform.as_str(),
                            job.mode.as_str(),
                            job.dispatch_mode.as_str(),
                            job.status.as_str(),
                            job.stage_message,
                            job.attention_reason,
                            job.error_message,
                            job.tab_id,
                            job.published_url,
                            Option::<String>::None,
                            job.run_after,
                            job.stagger_seconds,
                            job.started_at,
                            job.finished_at,
                            job.created_at,
                            job.updated_at,
                        ],
                    )?;

                    created_jobs.push(job);
                }
            }

            Ok(EnqueuePublishJobsResponse {
                jobs: created_jobs,
                skipped,
            })
        })
    }

    pub fn update_publish_job_progress(&self, update: JobProgressUpdate) -> AppResult<PublishJob> {
        self.with_conn(|conn| {
            let mut job = conn
                .query_row(
                    &format!("{} WHERE id = ?1", Self::PUBLISH_JOB_SELECT),
                    params![update.job_id],
                    Self::row_to_publish_job,
                )
                .optional()?
                .ok_or_else(|| AppError::NotFound(format!("Publish job not found: {}", update.job_id)))?;

            // Never let a stale extension progress frame revive an already-cancelled job
            if job.status == PublishJobStatus::Cancelled
                && update.status != PublishJobStatus::Cancelled
            {
                return Ok(job);
            }

            let now = Utc::now().to_rfc3339();
            job.status = update.status;
            if let Some(msg) = update.stage_message {
                job.stage_message = msg;
            }
            if update.attention_reason.is_some() || !matches!(job.status, PublishJobStatus::NeedsAttention) {
                job.attention_reason = if matches!(job.status, PublishJobStatus::NeedsAttention) {
                    update.attention_reason
                } else {
                    None
                };
            }
            if update.error_message.is_some() || !matches!(job.status, PublishJobStatus::Failed) {
                job.error_message = if matches!(job.status, PublishJobStatus::Failed) {
                    update.error_message
                } else {
                    None
                };
            }
            if let Some(tid) = update.tab_id {
                job.tab_id = Some(tid);
            }
            if let Some(url) = update.published_url {
                if !url.trim().is_empty() {
                    job.published_url = Some(url);
                }
            }
            if let Some(report) = update.fill_report {
                job.fill_report = Some(report);
            }
            if job.status.is_active() && job.started_at.is_none() {
                job.started_at = Some(now.clone());
            }
            if job.status.is_terminal() {
                job.finished_at = Some(now.clone());
            } else {
                job.finished_at = None;
            }
            job.updated_at = now;

            let fill_report_json = job
                .fill_report
                .as_ref()
                .map(serde_json::to_string)
                .transpose()
                .map_err(|e| AppError::Internal(e.to_string()))?;

            conn.execute(
                "UPDATE publish_jobs SET
                    status = ?2,
                    stage_message = ?3,
                    attention_reason = ?4,
                    error_message = ?5,
                    tab_id = ?6,
                    published_url = ?7,
                    fill_report_json = ?8,
                    started_at = ?9,
                    finished_at = ?10,
                    updated_at = ?11
                 WHERE id = ?1",
                params![
                    job.id,
                    job.status.as_str(),
                    job.stage_message,
                    job.attention_reason,
                    job.error_message,
                    job.tab_id,
                    job.published_url,
                    fill_report_json,
                    job.started_at,
                    job.finished_at,
                    job.updated_at,
                ],
            )?;

            Ok(job)
        })
    }

    pub fn set_next_queued_job_stagger(
        &self,
        account_id: &str,
        delay_secs: i64,
    ) -> AppResult<Option<PublishJob>> {
        if delay_secs <= 0 {
            return Ok(None);
        }
        self.with_conn(|conn| {
            let next = conn
                .query_row(
                    &format!(
                        "{} WHERE account_id = ?1 AND status = 'queued' AND dispatch_mode = 'staggered'
                         ORDER BY created_at ASC LIMIT 1",
                        Self::PUBLISH_JOB_SELECT
                    ),
                    params![account_id],
                    Self::row_to_publish_job,
                )
                .optional()?;

            let Some(mut job) = next else {
                return Ok(None);
            };
            let target_time = (Utc::now() + chrono::Duration::seconds(delay_secs)).to_rfc3339();
            let should_update = job
                .run_after
                .as_deref()
                .map(|existing| existing < target_time.as_str())
                .unwrap_or(true);
            if should_update {
                let now = Utc::now().to_rfc3339();
                job.run_after = Some(target_time.clone());
                job.stage_message = format!("错峰等待中（约 {delay_secs} 秒后自动执行）…");
                job.updated_at = now.clone();
                conn.execute(
                    "UPDATE publish_jobs SET run_after = ?2, stage_message = ?3, updated_at = ?4 WHERE id = ?1",
                    params![job.id, job.run_after, job.stage_message, now],
                )?;
                return Ok(Some(job));
            }
            Ok(None)
        })
    }

    pub fn cancel_publish_job(&self, id: &str) -> AppResult<PublishJob> {
        self.update_publish_job_progress(JobProgressUpdate {
            job_id: id.to_string(),
            status: PublishJobStatus::Cancelled,
            stage_message: Some("用户已取消任务".to_string()),
            ..Default::default()
        })
    }

    pub fn retry_or_resume_publish_job(&self, id: &str, is_resume: bool) -> AppResult<PublishJob> {
        self.with_conn(|conn| {
            let mut job = conn
                .query_row(
                    &format!("{} WHERE id = ?1", Self::PUBLISH_JOB_SELECT),
                    params![id],
                    Self::row_to_publish_job,
                )
                .optional()?
                .ok_or_else(|| AppError::NotFound(format!("Publish job not found: {id}")))?;

            let now = Utc::now().to_rfc3339();
            job.status = PublishJobStatus::Queued;
            job.stage_message = if is_resume {
                "人工处理完成，已重新进入队列继续执行…".to_string()
            } else {
                "已重新加入队列等待重试…".to_string()
            };
            if !is_resume {
                job.tab_id = None;
            }
            job.attention_reason = None;
            job.error_message = None;
            job.run_after = None;
            job.finished_at = None;
            job.updated_at = now.clone();

            conn.execute(
                "UPDATE publish_jobs SET
                    status = 'queued',
                    stage_message = ?2,
                    tab_id = ?3,
                    attention_reason = NULL,
                    error_message = NULL,
                    run_after = NULL,
                    finished_at = NULL,
                    updated_at = ?4
                 WHERE id = ?1",
                params![job.id, job.stage_message, job.tab_id, now],
            )?;
            Ok(job)
        })
    }

    pub fn delete_publish_job(&self, id: &str) -> AppResult<bool> {
        self.with_conn(|conn| {
            let changed = conn.execute("DELETE FROM publish_jobs WHERE id = ?1", params![id])?;
            if changed == 0 {
                return Err(AppError::NotFound(format!("Publish job not found: {id}")));
            }
            Ok(true)
        })
    }

    pub fn clear_finished_publish_jobs(&self, account_id: Option<String>) -> AppResult<usize> {
        let account_filter = account_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty() && s != "all");
        self.with_conn(|conn| {
            let deleted = conn.execute(
                "DELETE FROM publish_jobs
                 WHERE (?1 IS NULL OR account_id = ?1)
                   AND status IN ('ready_to_publish','published','failed','cancelled')",
                params![account_filter],
            )?;
            Ok(deleted)
        })
    }

    /// On backend boot, recover any previously in-flight jobs so nothing remains wedged forever.
    pub fn recover_inflight_jobs_on_startup(&self) -> AppResult<Vec<PublishJob>> {
        self.with_conn(|conn| {
            let mut stmt = conn.prepare(&format!(
                "{} WHERE status IN ('launching','uploading','waiting_parse','filling','publishing')",
                Self::PUBLISH_JOB_SELECT
            ))?;
            let mut jobs = Vec::new();
            for row in stmt.query_map([], Self::row_to_publish_job)? {
                jobs.push(row?);
            }
            let now = Utc::now().to_rfc3339();
            for job in &mut jobs {
                job.status = PublishJobStatus::NeedsAttention;
                job.stage_message = "桌面端已重启，任务已安全暂停".to_string();
                job.attention_reason =
                    Some("应用重启导致任务中断，请检查浏览器状态后点击「继续执行」或「重试」".to_string());
                job.finished_at = Some(now.clone());
                job.updated_at = now.clone();
                conn.execute(
                    "UPDATE publish_jobs SET
                        status = 'needs_attention',
                        stage_message = ?2,
                        attention_reason = ?3,
                        finished_at = ?4,
                        updated_at = ?4
                     WHERE id = ?1",
                    params![job.id, job.stage_message, job.attention_reason, now],
                )?;
            }
            Ok(jobs)
        })
    }

    /// Returns one runnable job per account that currently has NO active in-flight job.
    /// Includes both `queued` (whose `run_after` has elapsed) and `launching` (waiting for extension connect).
    pub fn list_pending_scheduler_jobs(&self) -> AppResult<Vec<PublishJob>> {
        self.with_conn(|conn| {
            let mut stmt = conn.prepare(&format!(
                "{} WHERE status IN ('queued','launching','uploading','waiting_parse','filling','publishing')
                 ORDER BY created_at ASC",
                Self::PUBLISH_JOB_SELECT
            ))?;
            let mut jobs = Vec::new();
            for row in stmt.query_map([], Self::row_to_publish_job)? {
                jobs.push(row?);
            }
            Ok(jobs)
        })
    }
}
