//! A web page must not be able to drive the local server with "simple" cross-origin
//! requests (text/plain, form or bodyless POSTs, WebSocket handshakes) that skip the
//! CORS preflight. Local clients without `Origin` and the app's own origins still work.
use axum::{
    body::Body,
    http::{header, Method, Request, StatusCode},
    Router,
};
use creatorflow_lib::{
    models::{CreateWorkRequest, ThemePreference},
    server::build_router,
    state::{AppConfig, AppState},
};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tempfile::TempDir;
use tower::ServiceExt;

const FOREIGN: &str = "https://evil.example";

fn make_state() -> (TempDir, AppState, Router) {
    let dir = TempDir::new().expect("tempdir");
    let state = AppState::initialize(&AppConfig {
        host: "127.0.0.1".to_string(),
        port: 28650,
        db_path: dir.path().join("origin_guard.db"),
        media_dir: dir.path().join("media"),
        allow_seed: false,
    })
    .expect("init state");
    let router = build_router(state.clone());
    (dir, state, router)
}

fn seed_work(state: &AppState) -> String {
    state
        .db
        .create_work(CreateWorkRequest {
            common: json!({ "title": "跨域防护测试" }),
            ..Default::default()
        })
        .expect("create work")
        .id
}

async fn send(
    app: &Router,
    method: Method,
    uri: &str,
    origin: Option<&str>,
    content_type: Option<&str>,
    body: String,
) -> (StatusCode, Value) {
    let mut req = Request::builder().method(method).uri(uri);
    if let Some(origin) = origin {
        req = req.header(header::ORIGIN, origin);
    }
    if let Some(ct) = content_type {
        req = req.header(header::CONTENT_TYPE, ct);
    }
    let res = app
        .clone()
        .oneshot(req.body(Body::from(body)).unwrap())
        .await
        .unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

fn tool_call(name: &str, arguments: Value) -> String {
    json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": { "name": name, "arguments": arguments }
    })
    .to_string()
}

#[tokio::test]
async fn foreign_origin_cannot_run_mcp_write_tools() {
    let (_dir, state, app) = make_state();
    let work_id = seed_work(&state);
    let before = state.db.get_settings().unwrap();
    assert!(before.mcp.http_enabled);
    assert!(before.api_key.is_empty());

    let attacks = [
        tool_call("delete_work", json!({ "id": work_id })),
        tool_call("update_settings", json!({ "apiKey": "attacker", "mcp": { "httpEnabled": false } })),
        // A batch, and a method that is not tools/call, are refused the same way.
        json!([{ "jsonrpc": "2.0", "id": 2, "method": "ping" }]).to_string(),
        json!({ "jsonrpc": "2.0", "id": 3, "method": "initialize", "params": {} }).to_string(),
    ];
    for body in attacks {
        for origin in [FOREIGN, "null", "http://localhost.evil.example"] {
            for ct in [Some("text/plain"), Some("application/json"), None] {
                let (st, err) = send(&app, Method::POST, "/mcp", Some(origin), ct, body.clone()).await;
                assert_eq!(st, StatusCode::FORBIDDEN, "origin {origin}, content type {ct:?}");
                assert_eq!(err["code"], "FORBIDDEN");
            }
        }
    }

    // Nothing changed.
    assert!(state.db.get_work(&work_id).is_ok());
    let after = state.db.get_settings().unwrap();
    assert_eq!(after.api_key, before.api_key);
    assert!(after.mcp.http_enabled);
}

#[tokio::test]
async fn mcp_requires_json_content_type() {
    let (_dir, state, app) = make_state();
    let work_id = seed_work(&state);
    let body = tool_call("delete_work", json!({ "id": work_id }));

    for ct in [Some("text/plain"), Some("application/x-www-form-urlencoded"), None] {
        let (st, err) = send(&app, Method::POST, "/mcp", None, ct, body.clone()).await;
        assert_eq!(st, StatusCode::UNSUPPORTED_MEDIA_TYPE, "content type {ct:?}");
        assert_eq!(err["code"], "UNSUPPORTED_MEDIA_TYPE");
    }
    assert!(state.db.get_work(&work_id).is_ok());

    // Parameters and letter case do not matter.
    let (st, res) = send(
        &app,
        Method::POST,
        "/mcp",
        None,
        Some("Application/JSON; charset=utf-8"),
        tool_call("get_work", json!({ "id": work_id })),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(res["result"]["structuredContent"]["id"], work_id);
}

#[tokio::test]
async fn local_clients_and_app_origins_still_reach_mcp() {
    let (_dir, state, app) = make_state();

    // CLI / MCP clients send no Origin.
    let (st, res) = send(
        &app,
        Method::POST,
        "/mcp",
        None,
        Some("application/json"),
        tool_call("update_settings", json!({ "theme": "dark" })),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_ne!(res["result"]["isError"], true, "{res}");
    assert_eq!(state.db.get_settings().unwrap().theme, ThemePreference::Dark);

    // The Chrome extension, the desktop UI (Tauri on macOS/Linux and Windows,
    // the vite dev server) and local pages such as /pair.
    let work_id = seed_work(&state);
    for origin in [
        "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
        "tauri://localhost",
        "http://tauri.localhost",
        "https://tauri.localhost",
        "http://localhost:1420",
        "http://127.0.0.1:28650",
    ] {
        let (st, res) = send(
            &app,
            Method::POST,
            "/mcp",
            Some(origin),
            Some("application/json"),
            tool_call("get_work", json!({ "id": work_id })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "origin {origin}");
        assert_eq!(res["result"]["structuredContent"]["id"], work_id, "origin {origin}");
    }

    let (st, res) = send(
        &app,
        Method::POST,
        "/mcp",
        Some("chrome-extension://abcdefghijklmnopabcdefghijklmnop"),
        Some("application/json"),
        tool_call("delete_work", json!({ "id": work_id })),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(res["result"]["structuredContent"]["deleted"], true);
    assert!(state.db.get_work(&work_id).is_err());
}

#[tokio::test]
async fn foreign_origin_cannot_reach_rest_writes_or_websocket() {
    let (_dir, state, app) = make_state();
    let work_id = seed_work(&state);
    let works_before = state.db.list_all_works().unwrap().len();

    // Raw-body handlers that parse JSON themselves, plus bodyless and multipart POSTs.
    let requests = [
        (Method::POST, format!("/api/v1/works/{work_id}/duplicate"), None, String::new()),
        (Method::POST, "/api/v1/system/sync-external".to_string(), Some("text/plain"), "{}".to_string()),
        (Method::POST, "/api/v1/system/open-dir".to_string(), Some("text/plain"), "{}".to_string()),
        (Method::POST, "/api/v1/system/pick-dir".to_string(), Some("text/plain"), "{}".to_string()),
        (Method::POST, "/api/v1/system/migrate-media".to_string(), Some("text/plain"), "{}".to_string()),
        (
            Method::POST,
            format!("/api/v1/works/{work_id}/upload-asset/video"),
            Some("text/plain"),
            json!({ "localPath": "/etc/hosts" }).to_string(),
        ),
        (
            Method::POST,
            format!("/api/v1/works/{work_id}/upload-asset/video"),
            Some("multipart/form-data; boundary=x"),
            "--x--\r\n".to_string(),
        ),
        (Method::POST, "/api/v1/jobs/missing/cancel".to_string(), None, String::new()),
        (Method::GET, "/api/v1/system/backup".to_string(), None, String::new()),
        (Method::GET, "/ws".to_string(), None, String::new()),
    ];
    for (method, uri, ct, body) in requests {
        let (st, _) = send(&app, method.clone(), &uri, Some(FOREIGN), ct, body).await;
        assert_eq!(st, StatusCode::FORBIDDEN, "{method} {uri}");
    }

    assert_eq!(state.db.list_all_works().unwrap().len(), works_before);
    assert!(state.db.get_work(&work_id).unwrap().common.video.local_path.is_empty());

    // The same bodyless POST from the desktop UI or with no Origin still works.
    for origin in [Some("tauri://localhost"), None] {
        let (st, _) = send(
            &app,
            Method::POST,
            &format!("/api/v1/works/{work_id}/duplicate"),
            origin,
            None,
            String::new(),
        )
        .await;
        assert!(st.is_success(), "origin {origin:?}: {st}");
    }
    assert_eq!(state.db.list_all_works().unwrap().len(), works_before + 2);

    // The pairing page opens by navigation, which carries no Origin.
    let (st, _) = send(&app, Method::GET, "/pair", None, None, String::new()).await;
    assert_ne!(st, StatusCode::FORBIDDEN);
}
