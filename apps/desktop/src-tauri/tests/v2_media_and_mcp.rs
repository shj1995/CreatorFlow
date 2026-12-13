use std::path::PathBuf;
use std::process::Stdio;

use axum::{
    body::Body,
    http::{header, Method, Request, StatusCode},
    Router,
};
use creatorflow_lib::{
    bind_and_start_server,
    media::find_binary,
    serve_with_listener,
    server::build_router,
    state::{AppConfig, AppState},
};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tempfile::TempDir;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tower::ServiceExt;

fn make_v2_test_state(allow_seed: bool) -> (TempDir, AppState, Router) {
    let dir = TempDir::new().expect("tempdir");
    let cfg = AppConfig {
        host: "127.0.0.1".to_string(),
        port: 28650,
        db_path: dir.path().join("v2_test.db"),
        media_dir: dir.path().join("media_lib"),
        allow_seed,
    };
    let state = AppState::initialize(&cfg).expect("init state");
    let router = build_router(state.clone());
    (dir, state, router)
}

async fn read_json(res: axum::response::Response) -> Value {
    let bytes = res
        .into_body()
        .collect()
        .await
        .expect("collect body")
        .to_bytes();
    serde_json::from_slice(&bytes).expect("valid json")
}

async fn post_json(app: &Router, uri: &str, body: Value) -> (StatusCode, Value) {
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(uri)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = res.status();
    let val = read_json(res).await;
    (status, val)
}

async fn patch_json(app: &Router, uri: &str, body: Value) -> (StatusCode, Value) {
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PATCH)
                .uri(uri)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = res.status();
    let val = read_json(res).await;
    (status, val)
}

async fn get_json(app: &Router, uri: &str) -> (StatusCode, Value) {
    let res = app
        .clone()
        .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
        .await
        .unwrap();
    let status = res.status();
    let val = read_json(res).await;
    (status, val)
}

async fn generate_tiny_mp4(dest: &std::path::Path) -> bool {
    let Some(ffmpeg) = find_binary("ffmpeg") else {
        return false;
    };
    let status = Command::new(ffmpeg)
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=blue:s=320x180:d=1:r=24",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
        ])
        .arg(dest)
        .status()
        .await;
    matches!(status, Ok(s) if s.success() && dest.is_file())
}

#[tokio::test]
async fn test_xiaohongshu_chapters_and_v2_settings_migration() {
    let (dir, state, app) = make_v2_test_state(true);

    // 1. Seeded demo works & templates have xiaohongshu.enableChapters == true
    let (st, list) = get_json(&app, "/api/v1/works").await;
    assert_eq!(st, StatusCode::OK);
    let items = list["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    for work in items {
        assert_eq!(work["platforms"]["xiaohongshu"]["enableChapters"], true);
    }

    let (st, tpls) = get_json(&app, "/api/v1/templates").await;
    assert_eq!(st, StatusCode::OK);
    for tpl in tpls.as_array().unwrap() {
        assert_eq!(tpl["defaultPlatforms"]["xiaohongshu"]["enableChapters"], true);
    }

    // 2. Default V2 settings fields & mediaDir <-> mediaLibrary.rootDir sync
    let (st, settings) = get_json(&app, "/api/v1/settings").await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(settings["theme"], "system");
    assert_eq!(settings["minimizeToTrayOnClose"], true);
    assert_eq!(settings["mediaLibrary"]["storageMode"], "copy");
    assert_eq!(settings["mediaLibrary"]["folderStructure"], "by_month_work");
    assert_eq!(settings["mediaLibrary"]["cleanupOnDelete"], false);
    assert_eq!(settings["mediaLibrary"]["autoProbeVideo"], true);
    assert_eq!(settings["mediaLibrary"]["saveMetadataSidecar"], true);
    assert_eq!(settings["publishingDefaults"]["tagPlacement"], "append_newline");
    assert_eq!(settings["publishingDefaults"]["defaultIsOriginal"], true);
    assert_eq!(
        settings["publishingDefaults"]["autoOpenPendingInBackground"],
        false
    );
    assert_eq!(settings["mcp"]["httpEnabled"], true);
    assert_eq!(settings["mediaDir"], settings["mediaLibrary"]["rootDir"]);

    // Patching mediaLibrary.rootDir mirrors into mediaDir
    let new_dir = dir.path().join("custom_root_a").to_string_lossy().to_string();
    let (st, updated) = patch_json(
        &app,
        "/api/v1/settings",
        json!({ "mediaLibrary": { "rootDir": new_dir } }),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(updated["mediaLibrary"]["rootDir"], new_dir);
    assert_eq!(updated["mediaDir"], new_dir);

    // Patching legacy mediaDir mirrors into mediaLibrary.rootDir
    let legacy_dir = dir.path().join("custom_root_b").to_string_lossy().to_string();
    let (st, updated2) = patch_json(&app, "/api/v1/settings", json!({ "mediaDir": legacy_dir })).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(updated2["mediaDir"], legacy_dir);
    assert_eq!(updated2["mediaLibrary"]["rootDir"], legacy_dir);

    // 3. Simulate legacy V1 SQLite settings row (missing all V2 fields) -> cleanly deserializes
    drop(state);
    let legacy_db = dir.path().join("legacy_v1.db");
    let legacy_media = dir.path().join("legacy_media");
    std::fs::create_dir_all(&legacy_media).unwrap();
    {
        let conn = rusqlite::Connection::open(&legacy_db).unwrap();
        conn.execute_batch(
            "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
             INSERT INTO schema_migrations VALUES (1, '2026-01-01T00:00:00Z');
             CREATE TABLE works (id TEXT PRIMARY KEY, external_id TEXT UNIQUE, status TEXT NOT NULL, title TEXT NOT NULL, common_json TEXT NOT NULL, platforms_json TEXT NOT NULL, publish_states_json TEXT NOT NULL, notes TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
             CREATE TABLE templates (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT, tags_json TEXT NOT NULL, description_footer TEXT, default_platforms_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
             CREATE TABLE fill_logs (id TEXT PRIMARY KEY, work_id TEXT NOT NULL, platform TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT NOT NULL, success_count INTEGER NOT NULL, warning_count INTEGER NOT NULL, error_count INTEGER NOT NULL, steps_json TEXT NOT NULL, created_at TEXT NOT NULL);
             CREATE TABLE settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL);",
        )
        .unwrap();
        let v1_settings = json!({
            "apiPort": 28650,
            "apiKey": "",
            "mediaDir": legacy_media.to_string_lossy(),
            "autoOpenTray": true,
            "externalApi": {},
            "customSelectors": {}
        });
        conn.execute(
            "INSERT INTO settings VALUES ('app_settings', ?1, '2026-01-01T00:00:00Z')",
            rusqlite::params![v1_settings.to_string()],
        )
        .unwrap();
    }
    let migrated_state = AppState::initialize(&AppConfig {
        host: "127.0.0.1".into(),
        port: 28650,
        db_path: legacy_db,
        media_dir: dir.path().join("ignored"),
        allow_seed: false,
    })
    .unwrap();
    let loaded = migrated_state.db.get_settings().unwrap();
    assert_eq!(loaded.media_dir, legacy_media.to_string_lossy());
    assert_eq!(loaded.media_library.root_dir, legacy_media.to_string_lossy());
    assert!(loaded.mcp.http_enabled);
}

#[tokio::test]
async fn test_managed_media_library_copy_move_reference_structures_and_cleanup() {
    let (dir, _state, app) = make_v2_test_state(false);
    let media_root = dir.path().join("media_lib");
    let external_dir = dir.path().join("external_inbox");
    std::fs::create_dir_all(&external_dir).unwrap();

    // Prepare real small mp4 (or deterministic bytes if ffmpeg absent) + jpg covers
    let ext_video = external_dir.join("shoot_4k.mp4");
    let has_real_mp4 = generate_tiny_mp4(&ext_video).await;
    if !has_real_mp4 {
        std::fs::write(&ext_video, vec![0x42u8; 4096]).unwrap();
    }
    let ext_cover_l = external_dir.join("thumb_16x9.jpg");
    let ext_cover_p = external_dir.join("thumb_3x4.jpg");
    std::fs::write(&ext_cover_l, b"\xff\xd8\xff\xe0LANDSCAPE_COVER").unwrap();
    std::fs::write(&ext_cover_p, b"\xff\xd8\xff\xe0PORTRAIT_COVER").unwrap();

    // 1. Auto-import on POST /api/v1/works (copy mode, by_month_work) + silent skip on nonexistent path
    let (st, created) = post_json(
        &app,
        "/api/v1/works",
        json!({
            "common": {
                "title": "2026 Mac mini/剪辑:实测*",
                "covers": {
                    "landscapePath": ext_cover_l.to_string_lossy(),
                    "portraitPath": "/nonexistent/placeholder_cover.jpg"
                }
            }
        }),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED);
    let work_id = created["id"].as_str().unwrap().to_string();

    let archived_landscape = PathBuf::from(
        created["common"]["covers"]["landscapePath"]
            .as_str()
            .unwrap(),
    );
    assert!(archived_landscape.is_file());
    let canonical_root = media_root.canonicalize().unwrap();
    assert!(archived_landscape
        .canonicalize().unwrap().starts_with(canonical_root.join("works")));
    assert!(archived_landscape.ends_with("cover_landscape.jpg"));
    assert!(ext_cover_l.is_file(), "Copy mode must preserve original file");
    assert_eq!(
        created["common"]["covers"]["portraitPath"],
        "/nonexistent/placeholder_cover.jpg",
        "Non-existent placeholder paths must not break creation"
    );

    // Verify work.meta.json sidecar exists in the structured work folder
    let work_dir = archived_landscape.parent().unwrap().to_path_buf();
    let sidecar_path = work_dir.join("work.meta.json");
    assert!(sidecar_path.is_file(), "work.meta.json sidecar should be written");
    let sidecar_json: Value =
        serde_json::from_str(&std::fs::read_to_string(&sidecar_path).unwrap()).unwrap();
    assert_eq!(sidecar_json["id"], work_id);

    // 2. Explicit upload-asset JSON (copy mode + autoProbeVideo)
    let (st, imported_video) = post_json(
        &app,
        &format!("/api/v1/works/{work_id}/upload-asset/video"),
        json!({ "localPath": ext_video.to_string_lossy() }),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(imported_video["storageMode"], "copy");
    assert_eq!(imported_video["work"]["id"], work_id);
    let stored_video = PathBuf::from(imported_video["storedPath"].as_str().unwrap());
    assert_eq!(stored_video.parent().unwrap(), work_dir.as_path());
    assert_eq!(stored_video.file_name().unwrap(), "video.mp4");
    assert!(ext_video.is_file(), "Copy mode preserves source video");
    if has_real_mp4 {
        assert_eq!(imported_video["work"]["common"]["video"]["width"], 320);
        assert_eq!(imported_video["work"]["common"]["video"]["height"], 180);
    }

    // Verify idempotency: re-importing the already-managed video keeps same path without error
    let (st, reimported) = post_json(
        &app,
        &format!("/api/v1/works/{work_id}/upload-asset/video"),
        json!({ "localPath": stored_video.to_string_lossy() }),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let reimported_path = PathBuf::from(reimported["storedPath"].as_str().unwrap());
    assert_eq!(reimported_path.canonicalize().unwrap(), stored_video.canonicalize().unwrap());

    // Verify HTTP Range (206 Partial Content) streaming from new structured managed folder
    let range_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/v1/works/{work_id}/asset/video"))
                .header(header::RANGE, "bytes=0-31")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(range_res.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(range_res.headers().get(header::CONTENT_LENGTH).unwrap(), "32");

    // 3. Move mode removes source file after archiving into work folder
    let (st, moved_cover) = post_json(
        &app,
        &format!("/api/v1/works/{work_id}/upload-asset/cover_portrait"),
        json!({
            "localPath": ext_cover_p.to_string_lossy(),
            "storageMode": "move"
        }),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(moved_cover["storageMode"], "move");
    assert!(!ext_cover_p.exists(), "Move mode must remove source file");
    assert!(PathBuf::from(moved_cover["storedPath"].as_str().unwrap()).is_file());

    // 4. Safe cleanupOnDelete via query ?cleanupMedia=true removes ONLY work's managed folder
    let del_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::DELETE)
                .uri(format!("/api/v1/works/{work_id}?cleanupMedia=true"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(del_res.status(), StatusCode::OK);
    assert!(!work_dir.exists(), "Managed work folder must be removed on cleanupMedia=true");
    assert!(media_root.exists(), "Media library root directory must stay intact");

    // 5. Reference mode: never copies and cleanupMedia=true NEVER deletes external file!
    let ext_ref_cover = external_dir.join("external_nas_cover.jpg");
    std::fs::write(&ext_ref_cover, b"\xff\xd8\xff\xe0NAS_IMAGE").unwrap();
    let (st, _) = patch_json(
        &app,
        "/api/v1/settings",
        json!({ "mediaLibrary": { "storageMode": "reference", "cleanupOnDelete": true } }),
    )
    .await;
    assert_eq!(st, StatusCode::OK);

    let (st, ref_work) = post_json(
        &app,
        "/api/v1/works",
        json!({ "common": { "title": "外接NAS素材引用测试" } }),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED);
    let ref_work_id = ref_work["id"].as_str().unwrap().to_string();

    let (st, ref_res) = post_json(
        &app,
        &format!("/api/v1/works/{ref_work_id}/upload-asset/cover_landscape"),
        json!({ "localPath": ext_ref_cover.to_string_lossy() }),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(ref_res["storageMode"], "reference");
    assert_eq!(
        PathBuf::from(ref_res["storedPath"].as_str().unwrap()),
        std::fs::canonicalize(&ext_ref_cover).unwrap()
    );

    // Delete referenced work with cleanupOnDelete=true -> external file outside rootDir MUST remain safe!
    let del_ref = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::DELETE)
                .uri(format!("/api/v1/works/{ref_work_id}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(del_ref.status(), StatusCode::OK);
    assert!(
        ext_ref_cover.is_file(),
        "cleanupOnDelete MUST NEVER delete files outside mediaLibrary.rootDir"
    );

    // 6. Flat mode folder structure + scoped cleanup
    let (st, _) = patch_json(
        &app,
        "/api/v1/settings",
        json!({ "mediaLibrary": { "storageMode": "copy", "folderStructure": "flat" } }),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let (st, flat_work) = post_json(
        &app,
        "/api/v1/works",
        json!({
            "common": {
                "title": "扁平模式测试",
                "covers": { "landscapePath": ext_ref_cover.to_string_lossy() }
            }
        }),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED);
    let flat_id = flat_work["id"].as_str().unwrap().to_string();
    let flat_path = PathBuf::from(flat_work["common"]["covers"]["landscapePath"].as_str().unwrap());
    assert!(flat_path
        .canonicalize().unwrap().starts_with(canonical_root.join("files")));
    assert!(flat_path
        .file_name()
        .unwrap()
        .to_string_lossy()
        .starts_with(&format!("{flat_id}_cover_landscape")));

    let del_flat = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::DELETE)
                .uri(format!("/api/v1/works/{flat_id}?cleanupMedia=true"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(del_flat.status(), StatusCode::OK);
    assert!(!flat_path.exists());
    assert!(media_root.join("files").is_dir());
}

#[tokio::test]
async fn test_media_stats_migrate_media_and_backup_roundtrip() {
    let (dir, _state, app) = make_v2_test_state(false);
    let external_dir = dir.path().join("external_raw");
    std::fs::create_dir_all(&external_dir).unwrap();

    let v1 = external_dir.join("ep1.mp4");
    let c1 = external_dir.join("ep1.jpg");
    std::fs::write(&v1, vec![1u8; 2048]).unwrap();
    std::fs::write(&c1, vec![2u8; 512]).unwrap();

    // Start in reference mode so files stay external before migration
    let (st, _) = patch_json(
        &app,
        "/api/v1/settings",
        json!({ "mediaLibrary": { "storageMode": "reference" } }),
    )
    .await;
    assert_eq!(st, StatusCode::OK);

    let (st, w1) = post_json(
        &app,
        "/api/v1/works",
        json!({
            "common": {
                "title": "迁移测试作品一",
                "video": { "localPath": v1.to_string_lossy() },
                "covers": { "landscapePath": c1.to_string_lossy() }
            }
        }),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED);
    let w1_id = w1["id"].as_str().unwrap().to_string();

    let (st, tpl) = post_json(
        &app,
        "/api/v1/templates",
        json!({
            "name": "备份测试模板",
            "tags": ["测试标签"],
            "descriptionFooter": "--- 备份页脚 ---"
        }),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED);
    let tpl_id = tpl["id"].as_str().unwrap().to_string();

    // Migrate into a fresh targetDir using copy mode
    let target_lib = dir.path().join("migrated_media_lib");
    let (st, mig) = post_json(
        &app,
        "/api/v1/system/migrate-media",
        json!({
            "targetDir": target_lib.to_string_lossy(),
            "storageMode": "copy"
        }),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(mig["migratedWorks"], 1);
    assert_eq!(mig["migratedFiles"], 2);
    assert_eq!(mig["errors"].as_array().unwrap().len(), 0);

    // Media stats reflects migrated video, cover, work folder, and DB bytes
    let (st, stats) = get_json(&app, "/api/v1/system/media-stats").await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(stats["exists"], true);
    assert_eq!(stats["videoCount"], 1);
    assert_eq!(stats["coverCount"], 1);
    assert_eq!(stats["workFolderCount"], 1);
    assert!(stats["totalBytes"].as_u64().unwrap() >= 2560);
    assert!(stats["dbBytes"].as_u64().unwrap() > 0);
    assert!(stats["mcpHttpUrl"].as_str().unwrap().ends_with("/mcp"));

    // Export full backup
    let (st, bundle) = get_json(&app, "/api/v1/system/backup").await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(bundle["version"], "2.0");
    assert_eq!(bundle["works"].as_array().unwrap().len(), 1);
    assert_eq!(bundle["templates"].as_array().unwrap().len(), 1);

    // Import into a brand-new empty CreatorFlow instance
    let (_dir2, _state2, app2) = make_v2_test_state(false);
    let (st, import_res) = post_json(&app2, "/api/v1/system/backup", bundle).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(import_res["worksImported"], 1);
    assert_eq!(import_res["templatesImported"], 1);
    assert_eq!(import_res["settingsUpdated"], true);

    let (st, restored_work) = get_json(&app2, &format!("/api/v1/works/{w1_id}")).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(restored_work["common"]["title"], "迁移测试作品一");

    let (st, restored_tpls) = get_json(&app2, "/api/v1/templates").await;
    assert_eq!(st, StatusCode::OK);
    assert!(restored_tpls
        .as_array()
        .unwrap()
        .iter()
        .any(|t| t["id"] == tpl_id));
}

#[tokio::test]
async fn test_mcp_streamable_http_full_toolset_resources_prompts_and_auth() {
    let (dir, state, app) = make_v2_test_state(false);
    let mut ws_rx = state.ws_tx.subscribe();

    // 1. initialize (2025-03-26)
    let init_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/mcp")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "jsonrpc": "2.0",
                        "id": 1,
                        "method": "initialize",
                        "params": {
                            "protocolVersion": "2025-03-26",
                            "capabilities": {},
                            "clientInfo": { "name": "test-client", "version": "1.0" }
                        }
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(init_res.status(), StatusCode::OK);
    assert!(init_res.headers().get("mcp-session-id").is_some());
    let init_json = read_json(init_res).await;
    assert_eq!(init_json["result"]["protocolVersion"], "2025-03-26");
    assert_eq!(init_json["result"]["serverInfo"]["name"], "creatorflow");

    // 2. notifications/initialized -> 202 Accepted
    let notif_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/mcp")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "jsonrpc": "2.0",
                        "method": "notifications/initialized"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(notif_res.status(), StatusCode::ACCEPTED);

    // 3. tools/list -> expected tools registered
    let (st, list_tools) = post_json(
        &app,
        "/mcp",
        json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {} }),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let tool_names: Vec<&str> = list_tools["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap())
        .collect();
    for expected in [
        "bilibili_search_topics",
        "bilibili_recommend_tags",
        "get_health",
        "list_works",
        "get_work",
        "create_work",
        "update_work",
        "delete_work",
        "duplicate_work",
        "import_work_asset",
        "probe_video",
        "extract_cover_frame",
        "validate_work",
        "update_publish_status",
        "list_templates",
        "create_template",
        "apply_template_to_work",
        "delete_template",
        "list_fill_logs",
        "get_settings",
        "update_settings",
        "get_media_stats",
        "sync_external_works",
        "reveal_file_in_finder",
    ] {
        assert!(tool_names.contains(&expected), "Missing MCP tool: {expected}");
    }

    // Invalid Bilibili input must fail locally, even on machines with a configured session.
    for name in ["bilibili_search_topics", "bilibili_recommend_tags"] {
        let (st, rpc) = post_json(
            &app,
            "/mcp",
            json!({"jsonrpc":"2.0","id":name,"method":"tools/call","params":{"name":name,"arguments":{}}}),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(rpc["result"]["isError"], true);
        assert_eq!(rpc["result"]["structuredContent"]["kind"], "invalidArguments");
    }

    // 4. tools/call -> create_work + verify live WS broadcast
    let (st, create_res) = post_json(
        &app,
        "/mcp",
        json!({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {
                "name": "create_work",
                "arguments": {
                    "common": {
                        "title": "MCP 全流程自动创建测试视频",
                        "shortTitle": "MCP自动发片实测",
                        "description": "由 AI Agent 通过 MCP 直接写入的多平台测试作品",
                        "tags": ["AI工作流", "MCP", "效率工具"],
                        "isOriginal": true,
                        "chapters": [
                            { "time": "00:00", "title": "开场" },
                            { "time": "00:30", "title": "MCP 演示" }
                        ]
                    },
                    "platforms": {
                        "xiaohongshu": {
                            "titleOverride": "AI直连创流MCP实测",
                            "enableChapters": true
                        },
                        "channels": {
                            "shortTitleOverride": "AI直连创流MCP实测"
                        }
                    }
                }
            }
        }),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(create_res["result"]["isError"], false);
    let created_work = &create_res["result"]["structuredContent"];
    let work_id = created_work["id"].as_str().unwrap().to_string();
    assert_eq!(created_work["platforms"]["xiaohongshu"]["enableChapters"], true);

    let ws_evt = ws_rx.try_recv().expect("MCP create_work should broadcast WS event");
    assert_eq!(ws_evt.event_type, "work.created");

    // 5. get_work with includeValidation=true + validate_work (including Xiaohongshu chapters)
    let (st, get_res) = post_json(
        &app,
        "/mcp",
        json!({
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": {
                "name": "get_work",
                "arguments": { "id": work_id, "includeValidation": true }
            }
        }),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(
        get_res["result"]["structuredContent"]["validation"]["xiaohongshu"]["valid"],
        true
    );

    // 5b. validate_work verifies Xiaohongshu chapters (errors when enabled, skipped with CHAPTERS_DISABLED when false)
    let (st, _) = post_json(
        &app,
        "/mcp",
        json!({
            "jsonrpc": "2.0",
            "id": 41,
            "method": "tools/call",
            "params": {
                "name": "update_work",
                "arguments": {
                    "id": work_id,
                    "common": {
                        "chapters": [
                            { "time": "bad-ts", "title": "无效时间" }
                        ]
                    }
                }
            }
        }),
    )
    .await;
    assert_eq!(st, StatusCode::OK);

    let (st, val_err) = post_json(
        &app,
        "/mcp",
        json!({
            "jsonrpc": "2.0",
            "id": 42,
            "method": "tools/call",
            "params": {
                "name": "validate_work",
                "arguments": { "workId": work_id, "platform": "xiaohongshu" }
            }
        }),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(val_err["result"]["structuredContent"]["valid"], false);
    assert_eq!(
        val_err["result"]["structuredContent"]["errors"][0]["code"],
        "CHAPTER_INVALID_TIME"
    );

    // Disable Xiaohongshu chapters -> error disappears and CHAPTERS_DISABLED info emitted
    let (st, _) = post_json(
        &app,
        "/mcp",
        json!({
            "jsonrpc": "2.0",
            "id": 43,
            "method": "tools/call",
            "params": {
                "name": "update_work",
                "arguments": {
                    "id": work_id,
                    "platforms": { "xiaohongshu": { "enableChapters": false } }
                }
            }
        }),
    )
    .await;
    assert_eq!(st, StatusCode::OK);

    let (st, val_disabled) = post_json(
        &app,
        "/mcp",
        json!({
            "jsonrpc": "2.0",
            "id": 44,
            "method": "tools/call",
            "params": {
                "name": "validate_work",
                "arguments": { "workId": work_id, "platform": "xiaohongshu" }
            }
        }),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(val_disabled["result"]["structuredContent"]["valid"], true);
    assert!(val_disabled["result"]["structuredContent"]["infos"]
        .as_array()
        .unwrap()
        .iter()
        .any(|i| i["code"] == "CHAPTERS_DISABLED"));

    // Restore valid chapters & enableChapters = true
    let (st, _) = post_json(
        &app,
        "/mcp",
        json!({
            "jsonrpc": "2.0",
            "id": 45,
            "method": "tools/call",
            "params": {
                "name": "update_work",
                "arguments": {
                    "id": work_id,
                    "common": {
                        "chapters": [
                            { "time": "00:00", "title": "开场" },
                            { "time": "00:30", "title": "MCP 演示" }
                        ]
                    },
                    "platforms": { "xiaohongshu": { "enableChapters": true } }
                }
            }
        }),
    )
    .await;
    assert_eq!(st, StatusCode::OK);

    // 6. import_work_asset + optional extract_cover_frame with bindToWorkId
    let tmp_media = dir.path().join("mcp_clip.mp4");
    let has_ffmpeg = generate_tiny_mp4(&tmp_media).await;
    if !has_ffmpeg {
        std::fs::write(&tmp_media, vec![9u8; 1024]).unwrap();
    }
    let (st, imp_res) = post_json(
        &app,
        "/mcp",
        json!({
            "jsonrpc": "2.0",
            "id": 5,
            "method": "tools/call",
            "params": {
                "name": "import_work_asset",
                "arguments": {
                    "workId": work_id,
                    "kind": "video",
                    "localPath": tmp_media.to_string_lossy()
                }
            }
        }),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(imp_res["result"]["isError"], false);
    let managed_video = imp_res["result"]["structuredContent"]["storedPath"]
        .as_str()
        .unwrap()
        .to_string();
    assert!(PathBuf::from(&managed_video).is_file());

    if has_ffmpeg {
        let (st, frame_res) = post_json(
            &app,
            "/mcp",
            json!({
                "jsonrpc": "2.0",
                "id": 6,
                "method": "tools/call",
                "params": {
                    "name": "extract_cover_frame",
                    "arguments": {
                        "videoPath": managed_video,
                        "timestampSecs": 0.2,
                        "orientation": "portrait",
                        "bindToWorkId": work_id
                    }
                }
            }),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(frame_res["result"]["isError"], false);
        assert_eq!(frame_res["result"]["structuredContent"]["boundKind"], "cover_portrait");
        assert!(PathBuf::from(
            frame_res["result"]["structuredContent"]["coverPath"]
                .as_str()
                .unwrap()
        )
        .is_file());
    }

    // 7. create_template + apply_template_to_work
    let (st, tpl_res) = post_json(
        &app,
        "/mcp",
        json!({
            "jsonrpc": "2.0",
            "id": 7,
            "method": "tools/call",
            "params": {
                "name": "create_template",
                "arguments": {
                    "name": "MCP 模板",
                    "tags": ["新标签", "MCP"],
                    "descriptionFooter": "--- 关注获取工具清单 ---",
                    "defaultPlatforms": {
                        "bilibili": { "dynamicText": "模板默认动态" }
                    }
                }
            }
        }),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let tpl_id = tpl_res["result"]["structuredContent"]["id"]
        .as_str()
        .unwrap()
        .to_string();

    let (st, apply_res) = post_json(
        &app,
        "/mcp",
        json!({
            "jsonrpc": "2.0",
            "id": 8,
            "method": "tools/call",
            "params": {
                "name": "apply_template_to_work",
                "arguments": { "workId": work_id, "templateId": tpl_id }
            }
        }),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let applied = &apply_res["result"]["structuredContent"];
    assert!(applied["common"]["description"]
        .as_str()
        .unwrap()
        .contains("--- 关注获取工具清单 ---"));
    assert_eq!(applied["platforms"]["bilibili"]["dynamicText"], "模板默认动态");

    // 8. update_publish_status + resources/read + prompts/get
    let (st, pub_res) = post_json(
        &app,
        "/mcp",
        json!({
            "jsonrpc": "2.0",
            "id": 9,
            "method": "tools/call",
            "params": {
                "name": "update_publish_status",
                "arguments": {
                    "workId": work_id,
                    "platform": "xiaohongshu",
                    "status": "published",
                    "publishedUrl": "https://www.xiaohongshu.com/explore/demo123"
                }
            }
        }),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(pub_res["result"]["structuredContent"]["status"], "partial");

    let (st, res_read) = post_json(
        &app,
        "/mcp",
        json!({
            "jsonrpc": "2.0",
            "id": 10,
            "method": "resources/read",
            "params": { "uri": format!("creatorflow://works/{work_id}") }
        }),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let res_text = res_read["result"]["contents"][0]["text"].as_str().unwrap();
    let parsed_res: Value = serde_json::from_str(res_text).unwrap();
    assert_eq!(parsed_res["id"], work_id);

    let (st, prompt_res) = post_json(
        &app,
        "/mcp",
        json!({
            "jsonrpc": "2.0",
            "id": 11,
            "method": "prompts/get",
            "params": {
                "name": "prepare_multi_platform_work",
                "arguments": { "topic": "Rust + MCP 工作流实战" }
            }
        }),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert!(prompt_res["result"]["messages"][0]["content"]["text"]
        .as_str()
        .unwrap()
        .contains("小红书"));

    // 9. delete_work via MCP with cleanupMedia=true
    let (st, del_res) = post_json(
        &app,
        "/mcp",
        json!({
            "jsonrpc": "2.0",
            "id": 12,
            "method": "tools/call",
            "params": {
                "name": "delete_work",
                "arguments": { "id": work_id, "cleanupMedia": true }
            }
        }),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(del_res["result"]["structuredContent"]["deleted"], true);
    assert!(!PathBuf::from(&managed_video).exists());

    // 10. Bearer auth enforcement on POST /mcp
    let (st, _) = patch_json(&app, "/api/v1/settings", json!({ "apiKey": "mcp-secret-key" })).await;
    assert_eq!(st, StatusCode::OK);
    let (st, _) = post_json(
        &app,
        "/mcp",
        json!({ "jsonrpc": "2.0", "id": 120, "method": "ping" }),
    )
    .await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);

    let authed_ping = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/mcp")
                .header(header::CONTENT_TYPE, "application/json")
                .header(header::AUTHORIZATION, "Bearer mcp-secret-key")
                .body(Body::from(
                    json!({ "jsonrpc": "2.0", "id": 121, "method": "ping" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(authed_ping.status(), StatusCode::OK);

    // Clear API key and test disabling mcp.httpEnabled -> 503
    let clear_key = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PATCH)
                .uri("/api/v1/settings")
                .header(header::CONTENT_TYPE, "application/json")
                .header(header::AUTHORIZATION, "Bearer mcp-secret-key")
                .body(Body::from(
                    json!({ "apiKey": "", "mcp": { "httpEnabled": false } }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(clear_key.status(), StatusCode::OK);

    let (st, _) = post_json(
        &app,
        "/mcp",
        json!({ "jsonrpc": "2.0", "id": 13, "method": "ping" }),
    )
    .await;
    assert_eq!(st, StatusCode::SERVICE_UNAVAILABLE);
}

#[tokio::test]
async fn test_mcp_stdio_binary_live_http_forwarding_and_offline_sqlite_fallback() {
    let bin_path = env!("CARGO_BIN_EXE_creatorflow-mcp");
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("stdio_mcp.db");
    let media_dir = dir.path().join("stdio_media");

    // Start live HTTP server on ephemeral port
    let cfg = AppConfig {
        host: "127.0.0.1".to_string(),
        port: 0,
        db_path: db_path.clone(),
        media_dir: media_dir.clone(),
        allow_seed: false,
    };
    let (bound_addr, live_state, listener) = bind_and_start_server(cfg).await.unwrap();
    let mut ws_rx = live_state.ws_tx.subscribe();
    let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel::<()>();
    let server_task = tokio::spawn(async move {
        let _ = serve_with_listener(listener, live_state, async {
            let _ = shutdown_rx.await;
        })
        .await;
    });

    let api_url = format!("http://{bound_addr}");

    // --- Mode A: Live HTTP Forwarding ---
    {
        let mut child = Command::new(bin_path)
            .env("CREATORFLOW_API_URL", &api_url)
            .env("CREATORFLOW_DB_PATH", &db_path)
            .env("CREATORFLOW_MEDIA_DIR", &media_dir)
            .env("CREATORFLOW_NO_SEED", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("spawn creatorflow-mcp");

        let mut stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let mut reader = BufReader::new(stdout).lines();

        let requests = [
            json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": { "protocolVersion": "2025-03-26", "capabilities": {}, "clientInfo": { "name": "stdio-test", "version": "1.0" } }
            }),
            json!({
                "jsonrpc": "2.0",
                "method": "notifications/initialized"
            }),
            json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {
                    "name": "create_work",
                    "arguments": { "common": { "title": "Stdio 实时转发作品" } }
                }
            }),
        ];

        for req in &requests {
            let line = format!("{req}\n");
            stdin.write_all(line.as_bytes()).await.unwrap();
        }
        stdin.flush().await.unwrap();
        drop(stdin);

        let line1 = reader.next_line().await.unwrap().expect("init response line");
        let resp1: Value = serde_json::from_str(&line1).expect("pure JSON stdout line 1");
        assert_eq!(resp1["id"], 1);
        assert_eq!(resp1["result"]["serverInfo"]["name"], "creatorflow");

        // notifications/initialized must NOT emit a stdout line -> next line MUST be id=2!
        let line2 = reader.next_line().await.unwrap().expect("create_work response line");
        let resp2: Value = serde_json::from_str(&line2).expect("pure JSON stdout line 2");
        assert_eq!(resp2["id"], 2);
        assert_eq!(resp2["result"]["isError"], false);
        assert_eq!(
            resp2["result"]["structuredContent"]["common"]["title"],
            "Stdio 实时转发作品"
        );

        assert!(reader.next_line().await.unwrap().is_none(), "no stray stdout lines");
        let status = child.wait().await.unwrap();
        assert!(status.success());

        // Live server's WS broadcast MUST have fired, proving HTTP forwarding happened!
        let evt = tokio::time::timeout(std::time::Duration::from_secs(2), ws_rx.recv())
            .await
            .expect("WS event timeout")
            .expect("WS event recv");
        assert_eq!(evt.event_type, "work.created");
    }

    // Stop the live HTTP server -> now Mode B must transparently fall back to local SQLite!
    let _ = shutdown_tx.send(());
    let _ = server_task.await;

    // --- Mode B: Offline SQLite Fallback ---
    {
        let mut child = Command::new(bin_path)
            .env("CREATORFLOW_API_URL", &api_url)
            .env("CREATORFLOW_DB_PATH", &db_path)
            .env("CREATORFLOW_MEDIA_DIR", &media_dir)
            .env("CREATORFLOW_NO_SEED", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("spawn creatorflow-mcp offline");

        let mut stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let mut reader = BufReader::new(stdout).lines();

        let requests = [
            json!({
                "jsonrpc": "2.0",
                "id": 10,
                "method": "initialize",
                "params": { "protocolVersion": "2024-11-05", "capabilities": {}, "clientInfo": { "name": "offline-test", "version": "1.0" } }
            }),
            json!({
                "jsonrpc": "2.0",
                "id": 11,
                "method": "tools/call",
                "params": { "name": "list_works", "arguments": {} }
            }),
            json!({
                "jsonrpc": "2.0",
                "id": 12,
                "method": "tools/call",
                "params": {
                    "name": "create_work",
                    "arguments": { "common": { "title": "Stdio 离线 SQLite 回退作品" } }
                }
            }),
        ];

        for req in &requests {
            let line = format!("{req}\n");
            stdin.write_all(line.as_bytes()).await.unwrap();
        }
        stdin.flush().await.unwrap();
        drop(stdin);

        let r1: Value = serde_json::from_str(&reader.next_line().await.unwrap().unwrap()).unwrap();
        assert_eq!(r1["id"], 10);
        assert_eq!(r1["result"]["protocolVersion"], "2024-11-05");

        let r2: Value = serde_json::from_str(&reader.next_line().await.unwrap().unwrap()).unwrap();
        assert_eq!(r2["id"], 11);
        assert_eq!(r2["result"]["structuredContent"]["total"], 1);
        assert_eq!(
            r2["result"]["structuredContent"]["items"][0]["common"]["title"],
            "Stdio 实时转发作品"
        );

        let r3: Value = serde_json::from_str(&reader.next_line().await.unwrap().unwrap()).unwrap();
        assert_eq!(r3["id"], 12);
        assert_eq!(r3["result"]["isError"], false);
        assert_eq!(
            r3["result"]["structuredContent"]["common"]["title"],
            "Stdio 离线 SQLite 回退作品"
        );

        assert!(reader.next_line().await.unwrap().is_none());
        let status = child.wait().await.unwrap();
        assert!(status.success());
    }
}
