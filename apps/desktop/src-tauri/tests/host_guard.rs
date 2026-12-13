//! A DNS-rebinding page must not be able to read or drive the local server. Its
//! requests are same-origin, so its GETs carry no `Origin` and pass the origin
//! guard, but they name the attacker's domain in `Host`. Requests that address
//! the server as `localhost` or by IP literal, or send no `Host`, still work.
use std::net::SocketAddr;
use std::time::Duration;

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
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tower::ServiceExt;

/// Hosts a rebinding page could put in `Host`: any DNS name but `localhost`.
const FOREIGN_HOSTS: &[&str] = &[
    "evil.example",
    "evil.example:28650",
    "EVIL.example:28650",
    "localhost.evil.example:28650",
    "127.0.0.1.nip.io:28650",
    "localhost:28650.evil.example",
    "[::1].evil.example",
    "tauri.localhost",
    "",
];

fn make_state() -> (TempDir, AppState, Router) {
    let dir = TempDir::new().expect("tempdir");
    let state = AppState::initialize(&AppConfig {
        host: "127.0.0.1".to_string(),
        port: 28650,
        db_path: dir.path().join("host_guard.db"),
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
            common: json!({ "title": "Host 防护测试" }),
            ..Default::default()
        })
        .expect("create work")
        .id
}

async fn send(
    app: &Router,
    method: Method,
    uri: &str,
    host: Option<&str>,
    origin: Option<&str>,
    content_type: Option<&str>,
    body: String,
) -> (StatusCode, Value) {
    let mut req = Request::builder().method(method).uri(uri);
    if let Some(host) = host {
        req = req.header(header::HOST, host);
    }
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
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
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

/// Serves the router on a real socket, so `Host` arrives exactly as written.
async fn spawn_server(app: Router) -> SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    addr
}

/// Sends a raw HTTP request and returns the status code of the response.
async fn raw_status(addr: SocketAddr, request: &str) -> u16 {
    let mut stream = TcpStream::connect(addr).await.unwrap();
    stream.write_all(request.as_bytes()).await.unwrap();
    let mut buf = Vec::new();
    let mut chunk = [0u8; 1024];
    tokio::time::timeout(Duration::from_secs(5), async {
        while !buf.windows(2).any(|w| w == b"\r\n") {
            let n = stream.read(&mut chunk).await.unwrap();
            if n == 0 {
                break;
            }
            buf.extend_from_slice(&chunk[..n]);
        }
    })
    .await
    .expect("response status line");
    let text = String::from_utf8_lossy(&buf);
    text.split_whitespace()
        .nth(1)
        .and_then(|code| code.parse().ok())
        .unwrap_or_else(|| panic!("no status line in {text:?}"))
}

fn ws_handshake(host: &str) -> String {
    format!(
        "GET /ws HTTP/1.1\r\nHost: {host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\
         Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n"
    )
}

#[tokio::test]
async fn foreign_host_cannot_read_backup_settings_or_pages() {
    let (_dir, state, app) = make_state();
    let work_id = seed_work(&state);
    // No API key, the default: nothing but the Host check stands in the way.
    assert!(state.db.get_settings().unwrap().api_key.is_empty());

    let reads = [
        "/api/v1/system/backup".to_string(),
        "/api/v1/settings".to_string(),
        "/api/v1/works".to_string(),
        format!("/api/v1/works/{work_id}"),
        format!("/api/v1/works/{work_id}/asset/video"),
        // Routes that skip auth are covered as well.
        "/api/v1/health".to_string(),
        "/api/v1/docs".to_string(),
        "/pair".to_string(),
    ];
    for uri in &reads {
        for host in FOREIGN_HOSTS {
            let (st, err) = send(
                &app,
                Method::GET,
                uri,
                Some(host),
                None,
                None,
                String::new(),
            )
            .await;
            assert_eq!(st, StatusCode::FORBIDDEN, "GET {uri} with Host {host:?}");
            assert_eq!(err["code"], "FORBIDDEN", "GET {uri} with Host {host:?}");
        }
    }

    // An absolute-form target names the host too, and wins over `Host`.
    let (st, _) = send(
        &app,
        Method::GET,
        "http://evil.example:28650/api/v1/system/backup",
        Some("127.0.0.1:28650"),
        None,
        None,
        String::new(),
    )
    .await;
    assert_eq!(st, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn foreign_host_cannot_drive_mcp() {
    let (_dir, state, app) = make_state();
    let work_id = seed_work(&state);
    let before = state.db.get_settings().unwrap();
    assert!(before.mcp.http_enabled);

    let attacks = [
        tool_call("delete_work", json!({ "id": work_id })),
        tool_call(
            "update_settings",
            json!({ "apiKey": "attacker", "mcp": { "httpEnabled": false } }),
        ),
    ];
    for body in attacks {
        for host in FOREIGN_HOSTS {
            // A rebinding page is same-origin: its own Origin, or none at all.
            for origin in [None, Some("http://evil.example:28650")] {
                let (st, err) = send(
                    &app,
                    Method::POST,
                    "/mcp",
                    Some(host),
                    origin,
                    Some("application/json"),
                    body.clone(),
                )
                .await;
                assert_eq!(
                    st,
                    StatusCode::FORBIDDEN,
                    "Host {host:?}, Origin {origin:?}"
                );
                assert_eq!(err["code"], "FORBIDDEN");
            }
        }
    }

    assert!(state.db.get_work(&work_id).is_ok());
    let after = state.db.get_settings().unwrap();
    assert_eq!(after.api_key, before.api_key);
    assert!(after.mcp.http_enabled);
}

#[tokio::test]
async fn foreign_host_cannot_open_websocket() {
    let (_dir, _state, app) = make_state();

    for host in FOREIGN_HOSTS {
        let (st, _) = send(
            &app,
            Method::GET,
            "/ws",
            Some(host),
            None,
            None,
            String::new(),
        )
        .await;
        assert_eq!(st, StatusCode::FORBIDDEN, "Host {host:?}");
    }

    // A full handshake on a real socket: refused for a foreign name, upgraded locally.
    let addr = spawn_server(app).await;
    let port = addr.port();
    for host in ["evil.example".to_string(), format!("evil.example:{port}")] {
        assert_eq!(
            raw_status(addr, &ws_handshake(&host)).await,
            403,
            "Host {host}"
        );
    }
    for host in [format!("127.0.0.1:{port}"), format!("localhost:{port}")] {
        assert_eq!(
            raw_status(addr, &ws_handshake(&host)).await,
            101,
            "Host {host}"
        );
    }
}

#[tokio::test]
async fn local_hosts_still_work() {
    let (_dir, state, app) = make_state();
    let work_id = seed_work(&state);

    let local_hosts = [
        None, // in-process clients and HTTP/1.0 send no Host
        Some("127.0.0.1"),
        Some("127.0.0.1:28650"),
        Some("localhost"),
        Some("localhost:28650"),
        Some("LocalHost:1420"), // the vite dev server proxying with its own Host
        Some("[::1]"),
        Some("[::1]:28650"),
        // A CREATORFLOW_HOST bind address, or the LAN address when bound to 0.0.0.0.
        Some("192.168.1.20:28650"),
        Some("[fe80::1]:28650"),
    ];
    for host in local_hosts {
        let (st, settings) = send(
            &app,
            Method::GET,
            "/api/v1/settings",
            host,
            None,
            None,
            String::new(),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "Host {host:?}");
        assert!(settings.is_object(), "Host {host:?}");

        let (st, _) = send(
            &app,
            Method::GET,
            "/api/v1/system/backup",
            host,
            None,
            None,
            String::new(),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "Host {host:?}");

        let (st, _) = send(&app, Method::GET, "/pair", host, None, None, String::new()).await;
        assert_ne!(st, StatusCode::FORBIDDEN, "Host {host:?}");

        // The stdio bridge and MCP clients (no Origin), the Chrome extension and the desktop UI.
        for origin in [
            None,
            Some("chrome-extension://abcdefghijklmnopabcdefghijklmnop"),
            Some("tauri://localhost"),
        ] {
            let (st, res) = send(
                &app,
                Method::POST,
                "/mcp",
                host,
                origin,
                Some("application/json"),
                tool_call("get_work", json!({ "id": work_id })),
            )
            .await;
            assert_eq!(st, StatusCode::OK, "Host {host:?}, Origin {origin:?}");
            assert_eq!(res["result"]["structuredContent"]["id"], work_id);
        }
    }

    let (st, res) = send(
        &app,
        Method::POST,
        "/mcp",
        Some("localhost:28650"),
        None,
        Some("application/json"),
        tool_call("update_settings", json!({ "theme": "dark" })),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_ne!(res["result"]["isError"], true, "{res}");
    assert_eq!(
        state.db.get_settings().unwrap().theme,
        ThemePreference::Dark
    );
}

#[tokio::test]
async fn host_is_checked_on_the_wire() {
    let (_dir, _state, app) = make_state();
    let addr = spawn_server(app).await;
    let port = addr.port();

    let get = |target: &str, host: Option<&str>| match host {
        Some(host) => format!("GET {target} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n"),
        None => format!("GET {target} HTTP/1.0\r\n\r\n"),
    };

    assert_eq!(
        raw_status(
            addr,
            &get(
                "/api/v1/system/backup",
                Some(&format!("evil.example:{port}"))
            )
        )
        .await,
        403
    );
    assert_eq!(
        raw_status(
            addr,
            &get("/api/v1/system/backup", Some(&format!("localhost:{port}")))
        )
        .await,
        200
    );
    assert_eq!(
        raw_status(
            addr,
            &get("/api/v1/system/backup", Some(&format!("127.0.0.1:{port}")))
        )
        .await,
        200
    );
    // HTTP/1.0 without Host.
    assert_eq!(raw_status(addr, &get("/api/v1/health", None)).await, 200);
    // An absolute-form target that names a foreign host, even with a local Host.
    assert_eq!(
        raw_status(
            addr,
            &get(
                &format!("http://evil.example:{port}/api/v1/settings"),
                Some(&format!("127.0.0.1:{port}"))
            )
        )
        .await,
        403
    );
}
