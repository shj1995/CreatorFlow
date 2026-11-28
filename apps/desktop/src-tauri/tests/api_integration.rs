use std::path::PathBuf;

use axum::{
    body::Body,
    http::{header, HeaderMap, Method, Request, StatusCode},
    routing::get,
    Json, Router,
};
use creatorflow_lib::{
    bind_and_start_server,
    media::find_binary,
    serve_with_listener,
    server::build_router,
    state::{AppConfig, AppState},
};
use futures_util::{SinkExt, StreamExt};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tempfile::TempDir;
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::Message as WsMsg;
use tower::ServiceExt;

fn make_test_state(allow_seed: bool) -> (TempDir, AppState, Router) {
    let dir = TempDir::new().expect("tempdir");
    let cfg = AppConfig {
        host: "127.0.0.1".to_string(),
        port: 28650,
        db_path: dir.path().join("test.db"),
        media_dir: dir.path().join("media"),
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

async fn read_bytes(res: axum::response::Response) -> Vec<u8> {
    res.into_body()
        .collect()
        .await
        .expect("collect body")
        .to_bytes()
        .to_vec()
}

#[tokio::test]
async fn test_seed_and_no_seed_and_persistence() {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("seeded.db");
    let media_dir = dir.path().join("media");

    let cfg = AppConfig {
        host: "127.0.0.1".to_string(),
        port: 28650,
        db_path: db_path.clone(),
        media_dir: media_dir.clone(),
        allow_seed: true,
    };
    let state = AppState::initialize(&cfg).unwrap();
    let list = state.db.list_works(None, None, None, None, None).unwrap();
    assert_eq!(list.total, 2, "First boot should seed 2 demo works");

    let tpls = state.db.list_templates().unwrap();
    assert_eq!(tpls.len(), 2, "First boot should seed 2 templates");
    let tutorial_tpl = tpls.iter().find(|t| t.id == "tpl-demo-tutorial").unwrap();
    assert_eq!(
        tutorial_tpl.default_platforms["channels"]["originalCategory"],
        "知识"
    );

    // Delete all works and re-open DB: must NOT re-seed
    for w in &list.items {
        state.db.delete_work(&w.id).unwrap();
    }
    drop(state);

    let state2 = AppState::initialize(&cfg).unwrap();
    let list2 = state2.db.list_works(None, None, None, None, None).unwrap();
    assert_eq!(list2.total, 0, "Restarting after deleting works must not re-seed");

    // Separate DB with allow_seed = false starts empty
    let (_d2, state_empty, _r) = make_test_state(false);
    assert_eq!(state_empty.db.count_works().unwrap(), 0);
}

#[tokio::test]
async fn test_works_crud_partial_patch_duplicate_and_filters() {
    let (_dir, _state, app) = make_test_state(false);

    // Health & OpenAPI docs
    let res = app
        .clone()
        .oneshot(Request::builder().uri("/api/v1/health").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let health = read_json(res).await;
    assert_eq!(health["status"], "ok");
    assert_eq!(health["appName"], "CreatorFlow");
    assert_eq!(health["worksCount"], 0);

    let res = app
        .clone()
        .oneshot(Request::builder().uri("/api/v1/docs").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let docs = read_json(res).await;
    assert_eq!(docs["openapi"], "3.0.3");
    assert!(docs["paths"]["/api/v1/works"].is_object());

    // Create work (camelCase fields)
    let create_payload = json!({
        "common": {
            "title": "Rust 本地桌面端开发实战",
            "shortTitle": "Rust桌面端实战",
            "description": "使用 Tauri v2 和 Axum 打造低内存创作者工具",
            "tags": ["Rust", "Tauri", "效率工具"],
            "isOriginal": true,
            "chapters": [
                { "time": "00:00", "title": "开场" },
                { "time": "01:45", "title": "架构设计" }
            ]
        },
        "platforms": {
            "bilibili": {
                "category": ["科技", "软件应用"],
                "dynamicText": "新视频已发布！"
            },
            "channels": {
                "shortTitleOverride": "Rust低内存桌面工具"
            }
        }
    });

    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/works")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(create_payload.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::CREATED);
    let created = read_json(res).await;
    let work_id = created["id"].as_str().unwrap().to_string();
    assert_eq!(created["status"], "ready");
    assert_eq!(created["common"]["title"], "Rust 本地桌面端开发实战");
    assert_eq!(created["platforms"]["bilibili"]["dynamicText"], "新视频已发布！");
    assert_eq!(created["publishStates"]["bilibili"]["status"], "pending");

    // Partial PATCH must NOT wipe out omitted nested fields!
    let patch_payload = json!({
        "common": {
            "title": "Rust 本地桌面端开发实战 (修订版)"
        },
        "platforms": {
            "douyin": {
                "collection": "Rust系列"
            }
        }
    });

    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PATCH)
                .uri(format!("/api/v1/works/{work_id}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(patch_payload.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let updated = read_json(res).await;
    assert_eq!(updated["common"]["title"], "Rust 本地桌面端开发实战 (修订版)");
    assert_eq!(
        updated["common"]["description"],
        "使用 Tauri v2 和 Axum 打造低内存创作者工具"
    );
    assert_eq!(updated["common"]["tags"].as_array().unwrap().len(), 3);
    assert_eq!(updated["platforms"]["bilibili"]["dynamicText"], "新视频已发布！");
    assert_eq!(updated["platforms"]["douyin"]["collection"], "Rust系列");

    // Duplicate work
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v1/works/{work_id}/duplicate"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::CREATED);
    let dup = read_json(res).await;
    let dup_id = dup["id"].as_str().unwrap().to_string();
    assert_ne!(dup_id, work_id);
    assert!(dup["common"]["title"].as_str().unwrap().contains("(副本)"));

    // Search & pagination
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/works?q=Rust&status=ready&limit=1&offset=0")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let list = read_json(res).await;
    assert_eq!(list["total"], 2);
    assert_eq!(list["items"].as_array().unwrap().len(), 1);

    // Delete duplicate
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::DELETE)
                .uri(format!("/api/v1/works/{dup_id}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let del = read_json(res).await;
    assert_eq!(del["deleted"], true);
    assert_eq!(del["id"], dup_id);

    // Deleted item -> 404
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/v1/works/{dup_id}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn test_publish_states_status_recompute_and_fill_logs() {
    let (_dir, _state, app) = make_test_state(false);

    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/works")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "common": { "title": "发布状态测试" } }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let work_id = read_json(res).await["id"].as_str().unwrap().to_string();

    // Mark bilibili as filled with an attached FillReport
    let pub_body = json!({
        "status": "filled",
        "fillReport": {
            "workId": work_id,
            "platform": "bilibili",
            "startedAt": "2026-11-28T01:00:00Z",
            "finishedAt": "2026-11-28T01:00:03Z",
            "successCount": 5,
            "warningCount": 1,
            "errorCount": 0,
            "steps": [
                {
                    "step": "title",
                    "label": "填写标题",
                    "status": "success",
                    "message": "已填入标题",
                    "durationMs": 45,
                    "selectorUsed": "input.input-val"
                }
            ]
        }
    });

    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PATCH)
                .uri(format!("/api/v1/works/{work_id}/publish/bilibili"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(pub_body.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let updated = read_json(res).await;
    assert_eq!(updated["publishStates"]["bilibili"]["status"], "filled");
    assert!(updated["publishStates"]["bilibili"]["lastFilledAt"].is_string());
    assert_eq!(updated["status"], "partial");

    // Verify FillReport was automatically persisted to /api/v1/logs
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/v1/logs?workId={work_id}&platform=bilibili"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let logs = read_json(res).await;
    assert_eq!(logs.as_array().unwrap().len(), 1);
    assert_eq!(logs[0]["successCount"], 5);

    // Mark all 5 platforms published -> top-level status becomes "published"
    for plat in ["bilibili", "douyin", "xiaohongshu", "channels", "kuaishou"] {
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::PATCH)
                    .uri(format!("/api/v1/works/{work_id}/publish/{plat}"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "status": "published",
                            "publishedUrl": format!("https://example.com/{plat}/123")
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
    }

    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/v1/works/{work_id}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let final_work = read_json(res).await;
    assert_eq!(final_work["status"], "published");
}

#[tokio::test]
async fn test_asset_upload_bind_range_streaming_and_security() {
    let (dir, _state, app) = make_test_state(false);

    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/works")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "common": { "title": "流式媒体测试" } }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let work_id = read_json(res).await["id"].as_str().unwrap().to_string();

    // Multipart upload of a deterministic 200-byte binary file
    let payload_bytes: Vec<u8> = (0u8..200u8).collect();
    let boundary = "----CreatorFlowTestBoundary";
    let mut mp_body = Vec::new();
    mp_body.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"demo.mp4\"\r\nContent-Type: video/mp4\r\n\r\n"
        )
        .as_bytes(),
    );
    mp_body.extend_from_slice(&payload_bytes);
    mp_body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());

    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v1/works/{work_id}/upload-asset/video"))
                .header(
                    header::CONTENT_TYPE,
                    format!("multipart/form-data; boundary={boundary}"),
                )
                .body(Body::from(mp_body))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let up = read_json(res).await;
    assert_eq!(up["workId"], work_id);
    assert_eq!(up["kind"], "video");
    assert_eq!(up["sizeBytes"], 200);

    // 1. Full stream (200 OK)
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/v1/works/{work_id}/asset/video"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(res.headers().get(header::ACCEPT_RANGES).unwrap(), "bytes");
    assert_eq!(res.headers().get(header::CONTENT_TYPE).unwrap(), "video/mp4");
    assert_eq!(read_bytes(res).await, payload_bytes);

    // 2. Partial Range (206 Partial Content)
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/v1/works/{work_id}/asset/video"))
                .header(header::RANGE, "bytes=10-59")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(
        res.headers().get(header::CONTENT_RANGE).unwrap(),
        "bytes 10-59/200"
    );
    assert_eq!(res.headers().get(header::CONTENT_LENGTH).unwrap(), "50");
    assert_eq!(read_bytes(res).await, payload_bytes[10..=59].to_vec());

    // 3. Suffix Range (bytes=-16)
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/v1/works/{work_id}/asset/video"))
                .header(header::RANGE, "bytes=-16")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(
        res.headers().get(header::CONTENT_RANGE).unwrap(),
        "bytes 184-199/200"
    );
    assert_eq!(read_bytes(res).await, payload_bytes[184..200].to_vec());

    // 4. Out-of-bounds Range -> 416
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/v1/works/{work_id}/asset/video"))
                .header(header::RANGE, "bytes=500-600")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::RANGE_NOT_SATISFIABLE);
    assert_eq!(res.headers().get(header::CONTENT_RANGE).unwrap(), "bytes */200");

    // 5. Bind local file via JSON
    let cover_file = dir.path().join("cover-16x9.jpg");
    std::fs::write(&cover_file, b"\xff\xd8\xff\xe0TESTJPG").unwrap();
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v1/works/{work_id}/upload-asset/cover_landscape"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "localPath": cover_file.to_string_lossy() }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);

    // 6. Reject unknown asset kind (prevents path/kind abuse)
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/v1/works/{work_id}/asset/etc_passwd"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn test_bearer_auth_and_cors() {
    let (_dir, _state, app) = make_test_state(false);

    // Enable Bearer API key
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PATCH)
                .uri("/api/v1/settings")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "apiKey": "secret-token-2026" }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);

    // Health & Docs remain exempt
    let res = app
        .clone()
        .oneshot(Request::builder().uri("/api/v1/health").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);

    let res = app
        .clone()
        .oneshot(Request::builder().uri("/api/v1/docs").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);

    // Protected route rejects missing or wrong token
    let res = app
        .clone()
        .oneshot(Request::builder().uri("/api/v1/works").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);

    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/works")
                .header(header::AUTHORIZATION, "Bearer wrong-token")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);

    // Valid Bearer token succeeds + allowed CORS origin reflected
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/works")
                .header(header::AUTHORIZATION, "Bearer secret-token-2026")
                .header(header::ORIGIN, "chrome-extension://abcdefghijklmnop")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(
        res.headers()
            .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
            .unwrap(),
        "chrome-extension://abcdefghijklmnop"
    );

    // Disallowed origin gets no ACAO header
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/health")
                .header(header::ORIGIN, "https://evil.example.com")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert!(res
        .headers()
        .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
        .is_none());
}

#[tokio::test]
async fn test_templates_and_logs_crud() {
    let (_dir, _state, app) = make_test_state(false);

    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/templates")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "name": "开箱视频模板",
                        "tags": ["开箱", "数码"],
                        "descriptionFooter": "点赞关注！",
                        "defaultPlatforms": {
                            "bilibili": { "category": ["科技", "数码"] }
                        }
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::CREATED);
    let tpl = read_json(res).await;
    let tpl_id = tpl["id"].as_str().unwrap().to_string();

    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PATCH)
                .uri(format!("/api/v1/templates/{tpl_id}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "name": "开箱评测模板 v2" }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(read_json(res).await["name"], "开箱评测模板 v2");

    let res = app
        .clone()
        .oneshot(Request::builder().uri("/api/v1/templates").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(read_json(res).await.as_array().unwrap().len(), 1);

    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::DELETE)
                .uri(format!("/api/v1/templates/{tpl_id}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(read_json(res).await["deleted"], true);
}

#[tokio::test]
async fn test_external_api_sync_against_mock_server() {
    // Launch mock external CMS server on an ephemeral port
    let mock_router = Router::new().route(
        "/api/videos",
        get(|headers: HeaderMap| async move {
            let token = headers
                .get("x-studio-key")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("");
            if token != "studio-secret" {
                return (StatusCode::UNAUTHORIZED, Json(json!({ "error": "unauthorized" })));
            }
            (
                StatusCode::OK,
                Json(json!({
                    "data": {
                        "items": [
                            {
                                "videoId": "cms-1001",
                                "meta": {
                                    "title": "外部 CMS 同步测试视频 1",
                                    "shortTitle": "CMS同步测试1",
                                    "summary": "来自外部飞书/CMS服务的视频元数据",
                                    "tags": "AI工具, #效率工作流, 自媒体",
                                    "isOriginal": "原创",
                                    "timeline": "00:00 开场\n02:15 核心演示"
                                },
                                "assets": {
                                    "covers": [
                                        { "url": "https://cdn.example.com/16x9.jpg" },
                                        { "url": "https://cdn.example.com/3x4.jpg" }
                                    ]
                                },
                                "hints": {
                                    "biliCat": "科技/软件应用",
                                    "series": "效率工具合集"
                                }
                            },
                            {
                                "videoId": "cms-1002",
                                "meta": {
                                    "title": "外部 CMS 同步测试视频 2",
                                    "tags": [{ "name": "Rust" }, { "name": "Tauri" }]
                                }
                            }
                        ]
                    }
                })),
            )
        }),
    );

    let mock_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mock_addr = mock_listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(mock_listener, mock_router).await;
    });

    let (_dir, _state, app) = make_test_state(false);

    // Save externalApi config in settings
    let settings_patch = json!({
        "externalApi": {
            "enabled": true,
            "baseUrl": format!("http://{mock_addr}"),
            "listEndpoint": "/api/videos",
            "method": "GET",
            "authHeaderName": "X-Studio-Key",
            "authHeaderValue": "studio-secret",
            "mapping": {
                "listPath": "$.data.items",
                "idField": "videoId",
                "titleField": "meta.title",
                "shortTitleField": "meta.shortTitle",
                "descriptionField": "meta.summary",
                "tagsField": "meta.tags",
                "isOriginalField": "meta.isOriginal",
                "chaptersField": "meta.timeline",
                "coverLandscapeField": "assets.covers[0].url",
                "coverPortraitField": "assets.covers[1].url",
                "bilibiliCategoryField": "hints.biliCat",
                "collectionField": "hints.series"
            }
        }
    });

    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PATCH)
                .uri("/api/v1/settings")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(settings_patch.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);

    // First sync -> creates 2 works
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/system/sync-external")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let sync1 = read_json(res).await;
    assert_eq!(sync1["synced"], 2);
    assert_eq!(sync1["created"], 2);
    assert_eq!(sync1["updated"], 0);
    assert!(sync1["errors"].as_array().unwrap().is_empty());

    // Verify mapped fields
    let res = app
        .clone()
        .oneshot(Request::builder().uri("/api/v1/works").body(Body::empty()).unwrap())
        .await
        .unwrap();
    let works = read_json(res).await;
    let w1 = works["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|w| w["externalId"] == "cms-1001")
        .expect("cms-1001 exists");
    assert_eq!(w1["common"]["title"], "外部 CMS 同步测试视频 1");
    assert_eq!(w1["common"]["chapters"].as_array().unwrap().len(), 2);
    assert_eq!(
        w1["common"]["covers"]["landscapeUrl"],
        "https://cdn.example.com/16x9.jpg"
    );
    assert_eq!(
        w1["platforms"]["bilibili"]["category"],
        json!(["科技", "软件应用"])
    );
    assert_eq!(w1["platforms"]["douyin"]["collection"], "效率工具合集");

    // Second sync with `{}` JSON body (as in docs/API.md curl) -> uses stored settings, idempotent update
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/system/sync-external")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from("{}"))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let sync2 = read_json(res).await;
    assert_eq!(sync2["created"], 0);
    assert_eq!(sync2["updated"], 2);
}

#[tokio::test]
async fn test_clearing_nullable_fields_with_json_null() {
    let (_dir, _state, app) = make_test_state(false);

    // 1. Work notes & externalId + publishState publishedUrl / lastError
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/works")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "externalId": "ext-clear-1",
                        "notes": "initial note",
                        "common": { "title": "可空字段清空测试" }
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    let work_id = read_json(res).await["id"].as_str().unwrap().to_string();

    // Set publishedUrl & lastError
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PATCH)
                .uri(format!("/api/v1/works/{work_id}/publish/bilibili"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "status": "published",
                        "publishedUrl": "https://www.bilibili.com/video/BV1test",
                        "lastError": "old warning"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let after_set = read_json(res).await;
    assert_eq!(
        after_set["publishStates"]["bilibili"]["publishedUrl"],
        "https://www.bilibili.com/video/BV1test"
    );

    // Clear publishedUrl & lastError with explicit JSON null (omitting status keeps it published)
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PATCH)
                .uri(format!("/api/v1/works/{work_id}/publish/bilibili"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "publishedUrl": null,
                        "lastError": null
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let after_clear = read_json(res).await;
    assert_eq!(after_clear["publishStates"]["bilibili"]["status"], "published");
    assert!(after_clear["publishStates"]["bilibili"]["publishedUrl"].is_null());
    assert!(after_clear["publishStates"]["bilibili"]["lastError"].is_null());

    // Clear work notes & externalId with JSON null
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PATCH)
                .uri(format!("/api/v1/works/{work_id}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "notes": null, "externalId": null }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let cleared_work = read_json(res).await;
    assert!(cleared_work.get("notes").is_none());
    assert!(cleared_work["externalId"].is_null());

    // 2. Template description & descriptionFooter
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/templates")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "name": "可空清空模板",
                        "description": "desc",
                        "descriptionFooter": "footer"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    let tpl_id = read_json(res).await["id"].as_str().unwrap().to_string();

    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PATCH)
                .uri(format!("/api/v1/templates/{tpl_id}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "description": null, "descriptionFooter": null }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let cleared_tpl = read_json(res).await;
    assert!(cleared_tpl.get("description").is_none());
    assert!(cleared_tpl.get("descriptionFooter").is_none());
}

#[tokio::test]
async fn test_ffprobe_and_ffmpeg_extract_frame() {
    let Some(ffmpeg_bin) = find_binary("ffmpeg") else {
        eprintln!("Skipping ffmpeg/ffprobe test because ffmpeg is not installed");
        return;
    };
    if find_binary("ffprobe").is_none() {
        eprintln!("Skipping ffmpeg/ffprobe test because ffprobe is not installed");
        return;
    }

    let (dir, _state, app) = make_test_state(false);
    let sample_video: PathBuf = dir.path().join("sample.mp4");

    let status = tokio::process::Command::new(ffmpeg_bin)
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc=duration=1.5:size=640x360:rate=24",
            "-pix_fmt",
            "yuv420p",
            "-c:v",
            "libx264",
        ])
        .arg(&sample_video)
        .status()
        .await
        .expect("run ffmpeg");
    assert!(status.success(), "ffmpeg failed to synthesize test mp4");

    // Probe video
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/system/probe-video")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "path": sample_video.to_string_lossy() }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let info = read_json(res).await;
    assert_eq!(info["width"], 640);
    assert_eq!(info["height"], 360);
    assert_eq!(info["aspectRatio"], "16:9");
    assert!(info["durationSecs"].as_f64().unwrap() >= 1.0);
    assert!(info["sizeBytes"].as_u64().unwrap() > 1000);

    // Extract portrait 3:4 cover frame
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/system/extract-frame")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "videoPath": sample_video.to_string_lossy(),
                        "timestampSecs": 0.5,
                        "orientation": "portrait"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let frame = read_json(res).await;
    let cover_path = PathBuf::from(frame["coverPath"].as_str().unwrap());
    assert!(cover_path.is_file());
    assert_eq!(frame["width"], 270);
    assert_eq!(frame["height"], 360);
}

#[tokio::test]
async fn test_websocket_broadcast_and_heartbeat() {
    let dir = TempDir::new().unwrap();
    let cfg = AppConfig {
        host: "127.0.0.1".to_string(),
        port: 0,
        db_path: dir.path().join("ws.db"),
        media_dir: dir.path().join("media"),
        allow_seed: false,
    };

    let (addr, state, listener) = bind_and_start_server(cfg).await.unwrap();
    let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel::<()>();

    tokio::spawn(async move {
        let _ = serve_with_listener(listener, state, async {
            let _ = shutdown_rx.await;
        })
        .await;
    });

    let ws_url = format!("ws://{addr}/ws");
    let (mut ws_stream, _) = tokio_tungstenite::connect_async(&ws_url)
        .await
        .expect("connect ws");

    let client = reqwest::Client::new();

    // Create a work via HTTP -> WS must receive work.created
    let resp = client
        .post(format!("http://{addr}/api/v1/works"))
        .json(&json!({ "common": { "title": "WebSocket 广播测试" } }))
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::CREATED);

    let msg = tokio::time::timeout(std::time::Duration::from_secs(3), ws_stream.next())
        .await
        .expect("ws timeout")
        .expect("ws item")
        .expect("ws ok");
    let text = msg.into_text().unwrap();
    let event: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(event["type"], "work.created");
    assert_eq!(event["payload"]["work"]["common"]["title"], "WebSocket 广播测试");

    // Extension heartbeat round-trip
    ws_stream
        .send(WsMsg::Text(
            json!({
                "type": "extension.heartbeat",
                "payload": { "clientId": "ext-1", "platform": "bilibili" }
            })
            .to_string()
            .into(),
        ))
        .await
        .unwrap();

    let hb_msg = tokio::time::timeout(std::time::Duration::from_secs(3), ws_stream.next())
        .await
        .expect("hb timeout")
        .expect("hb item")
        .expect("hb ok");
    let hb_event: Value = serde_json::from_str(&hb_msg.into_text().unwrap()).unwrap();
    assert_eq!(hb_event["type"], "extension.heartbeat");
    assert_eq!(hb_event["payload"]["clientId"], "ext-1");
    assert_eq!(hb_event["payload"]["wsClients"], 1);

    let _ = ws_stream.close(None).await;
    let _ = shutdown_tx.send(());
}
