use std::collections::HashSet;
use std::time::Duration;

use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use creatorflow_lib::chrome::account_launch_count;
use creatorflow_lib::models::DEFAULT_ACCOUNT_ID;
use creatorflow_lib::server::build_router;
use creatorflow_lib::state::{AppConfig, AppState};
use creatorflow_lib::{bind_and_start_server, serve_with_listener};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tempfile::TempDir;
use tokio_tungstenite::tungstenite::Message as WsMsg;
use tower::ServiceExt;

fn test_config(tmp: &TempDir) -> AppConfig {
    AppConfig {
        host: "127.0.0.1".to_string(),
        port: 0,
        db_path: tmp.path().join("cf_v3.db"),
        media_dir: tmp.path().join("media"),
        allow_seed: false,
    }
}

async fn json_req(
    app: &axum::Router,
    method: Method,
    uri: &str,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let mut builder = Request::builder().method(method).uri(uri);
    let body_bytes = if let Some(v) = body {
        builder = builder.header("content-type", "application/json");
        Body::from(v.to_string())
    } else {
        Body::empty()
    };
    let req = builder.body(body_bytes).unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let bytes = axum::body::to_bytes(resp.into_body(), 4 * 1024 * 1024)
        .await
        .unwrap();
    let parsed: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    (status, parsed)
}

#[tokio::test]
async fn test_multi_account_workspace_isolation_and_pairing_page() {
    let tmp = TempDir::new().unwrap();
    let state = AppState::initialize(&test_config(&tmp)).unwrap();
    let app = build_router(state.clone());

    // 1. Default account seeded automatically by v2 migration
    let (st, accounts) = json_req(&app, Method::GET, "/api/v1/accounts", None).await;
    assert_eq!(st, StatusCode::OK);
    let arr = accounts.as_array().unwrap();
    assert_eq!(arr.len(), 1);
    assert_eq!(arr[0]["id"], DEFAULT_ACCOUNT_ID);
    assert_eq!(arr[0]["isDefault"], true);

    // 2. Create a 2nd account workspace ("历史科普号")
    let (st, acc2) = json_req(
        &app,
        Method::POST,
        "/api/v1/accounts",
        Some(json!({
            "name": "历史科普号",
            "color": "#EC4899",
            "chromeProfileMode": "isolated_dir"
        })),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED);
    let acc2_id = acc2["id"].as_str().unwrap().to_string();
    assert!(acc2_id.starts_with("acc-"));

    // 3. Create isolated works & templates in both workspaces
    let (st, w1) = json_req(
        &app,
        Method::POST,
        "/api/v1/works",
        Some(json!({
            "accountId": DEFAULT_ACCOUNT_ID,
            "common": { "title": "数学主号第一课" }
        })),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED);
    assert_eq!(w1["accountId"], DEFAULT_ACCOUNT_ID);

    let (st, w2) = json_req(
        &app,
        Method::POST,
        "/api/v1/works",
        Some(json!({
            "accountId": acc2_id,
            "common": { "title": "历史分号第一课" }
        })),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED);
    assert_eq!(w2["accountId"], acc2_id);

    let (st, _) = json_req(
        &app,
        Method::POST,
        "/api/v1/templates",
        Some(json!({
            "accountId": acc2_id,
            "name": "历史专属模板",
            "tags": ["历史科普"]
        })),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED);

    // 4. Verify strict workspace isolation
    let (_, list_default) = json_req(
        &app,
        Method::GET,
        &format!("/api/v1/works?accountId={DEFAULT_ACCOUNT_ID}"),
        None,
    )
    .await;
    assert_eq!(list_default["total"], 1);
    assert_eq!(list_default["items"][0]["common"]["title"], "数学主号第一课");

    let (_, list_acc2) = json_req(
        &app,
        Method::GET,
        &format!("/api/v1/works?accountId={acc2_id}"),
        None,
    )
    .await;
    assert_eq!(list_acc2["total"], 1);
    assert_eq!(list_acc2["items"][0]["common"]["title"], "历史分号第一课");

    // 4b. Verify transferring a work to another account via PATCH /api/v1/works/{id}
    let w1_id = w1["id"].as_str().unwrap().to_string();
    let (st_invalid, _) = json_req(
        &app,
        Method::PATCH,
        &format!("/api/v1/works/{w1_id}"),
        Some(json!({ "accountId": "acc-does-not-exist" })),
    )
    .await;
    assert_eq!(st_invalid, StatusCode::NOT_FOUND);

    let (st_move, moved) = json_req(
        &app,
        Method::PATCH,
        &format!("/api/v1/works/{w1_id}"),
        Some(json!({ "accountId": acc2_id })),
    )
    .await;
    assert_eq!(st_move, StatusCode::OK);
    assert_eq!(moved["accountId"], acc2_id);

    let (_, list_default_after_move) = json_req(
        &app,
        Method::GET,
        &format!("/api/v1/works?accountId={DEFAULT_ACCOUNT_ID}"),
        None,
    )
    .await;
    assert_eq!(list_default_after_move["total"], 0);

    let (_, list_acc2_after_move) = json_req(
        &app,
        Method::GET,
        &format!("/api/v1/works?accountId={acc2_id}"),
        None,
    )
    .await;
    assert_eq!(list_acc2_after_move["total"], 2);

    // Move w1 back to default account so downstream assertions remain consistent
    let (st_back, _) = json_req(
        &app,
        Method::PATCH,
        &format!("/api/v1/works/{w1_id}"),
        Some(json!({ "accountId": DEFAULT_ACCOUNT_ID })),
    )
    .await;
    assert_eq!(st_back, StatusCode::OK);

    let (_, tpl_default) = json_req(
        &app,
        Method::GET,
        &format!("/api/v1/templates?accountId={DEFAULT_ACCOUNT_ID}"),
        None,
    )
    .await;
    assert_eq!(tpl_default.as_array().unwrap().len(), 0);

    let (_, tpl_acc2) = json_req(
        &app,
        Method::GET,
        &format!("/api/v1/templates?accountId={acc2_id}"),
        None,
    )
    .await;
    assert_eq!(tpl_acc2.as_array().unwrap().len(), 1);
    assert_eq!(tpl_acc2[0]["name"], "历史专属模板");

    // 5. Pairing HTML endpoint renders cleanly without auth
    let req = Request::builder()
        .method(Method::GET)
        .uri(format!("/pair?accountId={acc2_id}"))
        .body(Body::empty())
        .unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let html = String::from_utf8(
        axum::body::to_bytes(resp.into_body(), 1024 * 1024)
            .await
            .unwrap()
            .to_vec(),
    )
    .unwrap();
    assert!(html.contains(&acc2_id));
    assert!(html.contains("历史科普号"));

    // 6. Deleting acc2 reassigns its works safely to default account
    let (st, _) = json_req(
        &app,
        Method::DELETE,
        &format!("/api/v1/accounts/{acc2_id}"),
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK);

    let (_, after_del) = json_req(
        &app,
        Method::GET,
        &format!("/api/v1/works?accountId={DEFAULT_ACCOUNT_ID}"),
        None,
    )
    .await;
    assert_eq!(after_del["total"], 2);
}

#[tokio::test]
async fn test_serial_publish_queue_targeted_ws_dispatch_and_stagger() {
    let tmp = TempDir::new().unwrap();
    let (addr, state, listener) = bind_and_start_server(test_config(&tmp)).await.unwrap();
    let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel::<()>();

    let server_task = tokio::spawn(async move {
        let _ = serve_with_listener(listener, state, async move {
            let _ = shutdown_rx.await;
        })
        .await;
    });

    let base_http = format!("http://127.0.0.1:{}", addr.port());
    let base_ws = format!("ws://127.0.0.1:{}/ws", addr.port());
    let client = reqwest::Client::new();

    // 1. Create a second account and a work inside it
    let acc_b: Value = client
        .post(format!("{base_http}/api/v1/accounts"))
        .json(&json!({ "name": "物理实验号" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let acc_b_id = acc_b["id"].as_str().unwrap().to_string();

    let work: Value = client
        .post(format!("{base_http}/api/v1/works"))
        .json(&json!({
            "accountId": acc_b_id,
            "common": { "title": "牛顿第一定律精讲" }
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let work_id = work["id"].as_str().unwrap().to_string();

    // 2. Connect TWO mock Chrome extension WebSockets: one for acc-default, one for acc_b
    let (mut ws_default, _) = tokio_tungstenite::connect_async(&base_ws).await.unwrap();
    ws_default
        .send(WsMsg::Text(
            json!({
                "type": "extension.hello",
                "payload": { "clientId": "ext-default-1", "accountId": DEFAULT_ACCOUNT_ID }
            })
            .to_string()
            .into(),
        ))
        .await
        .unwrap();

    let (mut ws_b, _) = tokio_tungstenite::connect_async(&base_ws).await.unwrap();
    ws_b.send(WsMsg::Text(
        json!({
            "type": "extension.hello",
            "payload": { "clientId": "ext-b-1", "accountId": acc_b_id }
        })
        .to_string()
        .into(),
    ))
    .await
    .unwrap();

    tokio::time::sleep(Duration::from_millis(120)).await;

    // Verify sessions endpoint reports both accounts online
    let sessions: Value = client
        .get(format!("{base_http}/api/v1/extensions/sessions"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(sessions.as_array().unwrap().len(), 2);

    // 3. Enqueue 2 platforms (bilibili + douyin) for acc_b with 30s stagger
    let enqueue_res: Value = client
        .post(format!("{base_http}/api/v1/jobs/enqueue"))
        .json(&json!({
            "accountId": acc_b_id,
            "workIds": [work_id],
            "platforms": ["bilibili", "douyin"],
            "mode": "review",
            "staggerSeconds": 30
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(enqueue_res["jobs"].as_array().unwrap().len(), 2);
    let job1_id = enqueue_res["jobs"][0]["id"].as_str().unwrap().to_string();
    let job2_id = enqueue_res["jobs"][1]["id"].as_str().unwrap().to_string();

    // 4. Verify ws_b receives `job.dispatch` ONLY for job1 (strictly 1 active job per account!)
    let mut dispatched_job_id: Option<String> = None;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(4);
    while tokio::time::Instant::now() < deadline {
        if let Ok(Some(Ok(WsMsg::Text(txt)))) =
            tokio::time::timeout(Duration::from_millis(300), ws_b.next()).await
        {
            if let Ok(v) = serde_json::from_str::<Value>(&txt) {
                if v["type"] == "job.dispatch" {
                    dispatched_job_id = v["payload"]["job"]["id"].as_str().map(|s| s.to_string());
                    break;
                }
            }
        }
    }
    assert_eq!(dispatched_job_id.as_deref(), Some(job1_id.as_str()));

    // Verify ws_default NEVER received acc_b's job.dispatch
    let mut default_got_dispatch = false;
    while let Ok(Some(Ok(WsMsg::Text(txt)))) =
        tokio::time::timeout(Duration::from_millis(120), ws_default.next()).await
    {
        if let Ok(v) = serde_json::from_str::<Value>(&txt) {
            if v["type"] == "job.dispatch" {
                default_got_dispatch = true;
            }
        }
    }
    assert!(!default_got_dispatch, "Account A must NEVER receive Account B's job.dispatch");

    // 5. Simulate extension completing job1 (`ready_to_publish`)
    ws_b.send(WsMsg::Text(
        json!({
            "type": "job.progress",
            "payload": {
                "jobId": job1_id,
                "status": "ready_to_publish",
                "stageMessage": "已自动填完 B站，待人工复核发布"
            }
        })
        .to_string()
        .into(),
    ))
    .await
    .unwrap();

    tokio::time::sleep(Duration::from_millis(200)).await;

    // Verify job1 is ready_to_publish, work.publishStates.bilibili became `filled`,
    // AND job2 now has an anti-risk-control stagger `runAfter` timestamp!
    let jobs_after: Value = client
        .get(format!("{base_http}/api/v1/jobs?accountId={acc_b_id}"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let j1 = jobs_after
        .as_array()
        .unwrap()
        .iter()
        .find(|j| j["id"] == job1_id)
        .unwrap();
    let j2 = jobs_after
        .as_array()
        .unwrap()
        .iter()
        .find(|j| j["id"] == job2_id)
        .unwrap();
    assert_eq!(j1["status"], "ready_to_publish");
    assert_eq!(j2["status"], "queued");
    assert!(j2["runAfter"].as_str().is_some(), "Job 2 should carry anti-risk-control stagger delay");

    let refreshed_work: Value = client
        .get(format!("{base_http}/api/v1/works/{work_id}"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(refreshed_work["publishStates"]["bilibili"]["status"], "filled");

    let _ = shutdown_tx.send(());
    let _ = server_task.await;
}

async fn collect_dispatches<S>(
    ws: &mut S,
    expected_count: usize,
    timeout: Duration,
) -> Vec<(String, String)>
where
    S: StreamExt<Item = Result<WsMsg, tokio_tungstenite::tungstenite::Error>> + Unpin,
{
    let mut out = Vec::new();
    let deadline = tokio::time::Instant::now() + timeout;
    while out.len() < expected_count && tokio::time::Instant::now() < deadline {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        let wait_step = remaining.min(Duration::from_millis(200));
        match tokio::time::timeout(wait_step, ws.next()).await {
            Ok(Some(Ok(WsMsg::Text(txt)))) => {
                if let Ok(v) = serde_json::from_str::<Value>(&txt) {
                    if v["type"] == "job.dispatch" {
                        if let (Some(jid), Some(plat)) = (
                            v["payload"]["job"]["id"].as_str(),
                            v["payload"]["job"]["platform"].as_str(),
                        ) {
                            out.push((jid.to_string(), plat.to_string()));
                        }
                    }
                }
            }
            Ok(Some(Ok(_))) => continue,
            Ok(None) | Ok(Some(Err(_))) => break,
            Err(_) => continue,
        }
    }
    out
}

#[tokio::test]
async fn test_concurrent_default_multi_platform_dispatch_and_same_platform_serialization() {
    let tmp = TempDir::new().unwrap();
    let (addr, state, listener) = bind_and_start_server(test_config(&tmp)).await.unwrap();
    let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel::<()>();

    let server_task = tokio::spawn(async move {
        let _ = serve_with_listener(listener, state, async move {
            let _ = shutdown_rx.await;
        })
        .await;
    });

    let base_http = format!("http://127.0.0.1:{}", addr.port());
    let base_ws = format!("ws://127.0.0.1:{}/ws", addr.port());
    let client = reqwest::Client::new();

    let acc: Value = client
        .post(format!("{base_http}/api/v1/accounts"))
        .json(&json!({ "name": "并发测试号" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let acc_id = acc["id"].as_str().unwrap().to_string();

    let w1: Value = client
        .post(format!("{base_http}/api/v1/works"))
        .json(&json!({
            "accountId": acc_id,
            "common": { "title": "并发作品一" }
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let w1_id = w1["id"].as_str().unwrap().to_string();

    let w2: Value = client
        .post(format!("{base_http}/api/v1/works"))
        .json(&json!({
            "accountId": acc_id,
            "common": { "title": "并发作品二" }
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let w2_id = w2["id"].as_str().unwrap().to_string();

    let (mut ws, _) = tokio_tungstenite::connect_async(&base_ws).await.unwrap();
    ws.send(WsMsg::Text(
        json!({
            "type": "extension.hello",
            "payload": { "clientId": "ext-conc-1", "accountId": acc_id }
        })
        .to_string()
        .into(),
    ))
    .await
    .unwrap();
    tokio::time::sleep(Duration::from_millis(120)).await;

    // 1. Enqueue Work 1 across 3 platforms with NO dispatchMode / staggerSeconds -> defaults to concurrent + 0s
    let enq1: Value = client
        .post(format!("{base_http}/api/v1/jobs/enqueue"))
        .json(&json!({
            "accountId": acc_id,
            "workIds": [w1_id],
            "platforms": ["bilibili", "douyin", "xiaohongshu"],
            "mode": "review"
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let jobs1 = enq1["jobs"].as_array().unwrap();
    assert_eq!(jobs1.len(), 3);
    for j in jobs1 {
        assert_eq!(j["dispatchMode"], "concurrent");
        assert_eq!(j["staggerSeconds"], 0);
    }
    let w1_bili_id = jobs1
        .iter()
        .find(|j| j["platform"] == "bilibili")
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();

    // All 3 platforms of Work 1 must dispatch concurrently right away
    let dispatched1 = collect_dispatches(&mut ws, 3, Duration::from_secs(3)).await;
    assert_eq!(dispatched1.len(), 3, "All 3 platforms should dispatch concurrently");
    let plats1: HashSet<String> = dispatched1.iter().map(|(_, p)| p.clone()).collect();
    assert_eq!(
        plats1,
        HashSet::from([
            "bilibili".to_string(),
            "douyin".to_string(),
            "xiaohongshu".to_string()
        ])
    );

    // 2. While Work 1 is active on all 3 platforms, enqueue Work 2 on bilibili + douyin
    let enq2: Value = client
        .post(format!("{base_http}/api/v1/jobs/enqueue"))
        .json(&json!({
            "accountId": acc_id,
            "workIds": [w2_id],
            "platforms": ["bilibili", "douyin"],
            "mode": "review"
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let jobs2 = enq2["jobs"].as_array().unwrap();
    let w2_bili_id = jobs2
        .iter()
        .find(|j| j["platform"] == "bilibili")
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let w2_douyin_id = jobs2
        .iter()
        .find(|j| j["platform"] == "douyin")
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();

    // Neither Work 2 job should dispatch while same (account, platform) is active
    let premature = collect_dispatches(&mut ws, 1, Duration::from_millis(300)).await;
    assert!(
        premature.is_empty(),
        "Same (account, platform) must stay strictly serialized while active"
    );

    // 3. Complete Work 1 bilibili -> Work 2 bilibili must dispatch IMMEDIATELY with zero stagger/jitter
    //    even while Work 1 douyin & xiaohongshu are still active!
    ws.send(WsMsg::Text(
        json!({
            "type": "job.progress",
            "payload": {
                "jobId": w1_bili_id,
                "status": "ready_to_publish",
                "stageMessage": "B站已填完"
            }
        })
        .to_string()
        .into(),
    ))
    .await
    .unwrap();

    let dispatched_next = collect_dispatches(&mut ws, 1, Duration::from_secs(2)).await;
    assert_eq!(
        dispatched_next,
        vec![(w2_bili_id.clone(), "bilibili".to_string())],
        "Work 2 bilibili must dispatch immediately with 0 stagger"
    );

    // Verify Work 2 bilibili had no runAfter delay and Work 2 douyin is still queued
    let all_jobs: Value = client
        .get(format!("{base_http}/api/v1/jobs?accountId={acc_id}"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let j_w2_bili = all_jobs
        .as_array()
        .unwrap()
        .iter()
        .find(|j| j["id"] == w2_bili_id)
        .unwrap();
    let j_w2_douyin = all_jobs
        .as_array()
        .unwrap()
        .iter()
        .find(|j| j["id"] == w2_douyin_id)
        .unwrap();
    assert!(j_w2_bili["runAfter"].is_null(), "Concurrent job must not carry stagger runAfter");
    assert_eq!(j_w2_bili["status"], "uploading");
    assert_eq!(j_w2_douyin["status"], "queued");

    let _ = shutdown_tx.send(());
    let _ = server_task.await;
}

#[tokio::test]
async fn test_offline_account_coalesces_single_chrome_launch() {
    std::env::set_var("CREATORFLOW_SKIP_BROWSER_LAUNCH", "1");

    let tmp = TempDir::new().unwrap();
    let (addr, state, listener) = bind_and_start_server(test_config(&tmp)).await.unwrap();
    let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel::<()>();

    let server_task = tokio::spawn(async move {
        let _ = serve_with_listener(listener, state, async move {
            let _ = shutdown_rx.await;
        })
        .await;
    });

    let base_http = format!("http://127.0.0.1:{}", addr.port());
    let base_ws = format!("ws://127.0.0.1:{}/ws", addr.port());
    let client = reqwest::Client::new();

    let acc: Value = client
        .post(format!("{base_http}/api/v1/accounts"))
        .json(&json!({ "name": "离线并发启动号" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let acc_id = acc["id"].as_str().unwrap().to_string();
    assert_eq!(account_launch_count(&acc_id), 0);

    let work: Value = client
        .post(format!("{base_http}/api/v1/works"))
        .json(&json!({
            "accountId": acc_id,
            "common": { "title": "离线启动测试作品" }
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let work_id = work["id"].as_str().unwrap().to_string();

    // Enqueue 3 concurrent platforms while NO extension is online for acc_id
    let enq: Value = client
        .post(format!("{base_http}/api/v1/jobs/enqueue"))
        .json(&json!({
            "accountId": acc_id,
            "workIds": [work_id],
            "platforms": ["bilibili", "douyin", "xiaohongshu"],
            "mode": "review"
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(enq["jobs"].as_array().unwrap().len(), 3);

    // Wait for scheduler tick to launch Chrome
    tokio::time::sleep(Duration::from_millis(350)).await;

    let jobs_launching: Value = client
        .get(format!("{base_http}/api/v1/jobs?accountId={acc_id}"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    for j in jobs_launching.as_array().unwrap() {
        assert_eq!(
            j["status"], "launching",
            "All 3 concurrent runnable jobs should enter launching together"
        );
    }
    assert_eq!(
        account_launch_count(&acc_id),
        1,
        "Scheduler MUST coalesce Chrome launch to exactly ONCE per offline account"
    );

    // Now simulate the account's Chrome extension coming online
    let (mut ws, _) = tokio_tungstenite::connect_async(&base_ws).await.unwrap();
    ws.send(WsMsg::Text(
        json!({
            "type": "extension.hello",
            "payload": { "clientId": "ext-offline-boot", "accountId": acc_id }
        })
        .to_string()
        .into(),
    ))
    .await
    .unwrap();

    // All 3 launching jobs should dispatch immediately in parallel
    let dispatched = collect_dispatches(&mut ws, 3, Duration::from_secs(3)).await;
    assert_eq!(dispatched.len(), 3);
    let plats: HashSet<String> = dispatched.iter().map(|(_, p)| p.clone()).collect();
    assert_eq!(
        plats,
        HashSet::from([
            "bilibili".to_string(),
            "douyin".to_string(),
            "xiaohongshu".to_string()
        ])
    );

    let _ = shutdown_tx.send(());
    let _ = server_task.await;
}

#[tokio::test]
async fn test_cancelled_job_not_overwritten_by_stale_progress() {
    let tmp = TempDir::new().unwrap();
    let (addr, state, listener) = bind_and_start_server(test_config(&tmp)).await.unwrap();
    let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel::<()>();

    let server_task = tokio::spawn(async move {
        let _ = serve_with_listener(listener, state, async move {
            let _ = shutdown_rx.await;
        })
        .await;
    });

    let base_http = format!("http://127.0.0.1:{}", addr.port());
    let base_ws = format!("ws://127.0.0.1:{}/ws", addr.port());
    let client = reqwest::Client::new();

    let acc: Value = client
        .post(format!("{base_http}/api/v1/accounts"))
        .json(&json!({ "name": "取消防护号" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let acc_id = acc["id"].as_str().unwrap().to_string();

    let work: Value = client
        .post(format!("{base_http}/api/v1/works"))
        .json(&json!({
            "accountId": acc_id,
            "common": { "title": "取消防护测试作品" }
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let work_id = work["id"].as_str().unwrap().to_string();

    let (mut ws, _) = tokio_tungstenite::connect_async(&base_ws).await.unwrap();
    ws.send(WsMsg::Text(
        json!({
            "type": "extension.hello",
            "payload": { "clientId": "ext-cancel-1", "accountId": acc_id }
        })
        .to_string()
        .into(),
    ))
    .await
    .unwrap();
    tokio::time::sleep(Duration::from_millis(120)).await;

    let enq: Value = client
        .post(format!("{base_http}/api/v1/jobs/enqueue"))
        .json(&json!({
            "accountId": acc_id,
            "workIds": [work_id],
            "platforms": ["bilibili"],
            "mode": "review"
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let job_id = enq["jobs"][0]["id"].as_str().unwrap().to_string();

    let dispatched = collect_dispatches(&mut ws, 1, Duration::from_secs(3)).await;
    assert_eq!(dispatched.len(), 1);

    // User cancels the active job
    let cancelled: Value = client
        .post(format!("{base_http}/api/v1/jobs/{job_id}/cancel"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(cancelled["status"], "cancelled");

    // Extension sends stale progress frames AFTER cancellation
    for stale_status in ["filling", "ready_to_publish", "published"] {
        ws.send(WsMsg::Text(
            json!({
                "type": "job.progress",
                "payload": {
                    "jobId": job_id,
                    "status": stale_status,
                    "stageMessage": "stale update"
                }
            })
            .to_string()
            .into(),
        ))
        .await
        .unwrap();
    }
    tokio::time::sleep(Duration::from_millis(200)).await;

    let jobs_after: Value = client
        .get(format!("{base_http}/api/v1/jobs?accountId={acc_id}"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(
        jobs_after[0]["status"], "cancelled",
        "Stale extension progress must NEVER overwrite a cancelled job"
    );

    let refreshed_work: Value = client
        .get(format!("{base_http}/api/v1/works/{work_id}"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(
        refreshed_work["publishStates"]["bilibili"]["status"], "pending",
        "Stale progress on a cancelled job must NOT mutate work publishStates"
    );

    let _ = shutdown_tx.send(());
    let _ = server_task.await;
}

#[tokio::test]
async fn test_mixed_staggered_and_concurrent_isolation() {
    let tmp = TempDir::new().unwrap();
    let (addr, state, listener) = bind_and_start_server(test_config(&tmp)).await.unwrap();
    let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel::<()>();

    let server_task = tokio::spawn(async move {
        let _ = serve_with_listener(listener, state, async move {
            let _ = shutdown_rx.await;
        })
        .await;
    });

    let base_http = format!("http://127.0.0.1:{}", addr.port());
    let base_ws = format!("ws://127.0.0.1:{}/ws", addr.port());
    let client = reqwest::Client::new();

    let acc: Value = client
        .post(format!("{base_http}/api/v1/accounts"))
        .json(&json!({ "name": "混合模式号" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let acc_id = acc["id"].as_str().unwrap().to_string();

    let w1: Value = client
        .post(format!("{base_http}/api/v1/works"))
        .json(&json!({
            "accountId": acc_id,
            "common": { "title": "错峰作品" }
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let w1_id = w1["id"].as_str().unwrap().to_string();

    let w2: Value = client
        .post(format!("{base_http}/api/v1/works"))
        .json(&json!({
            "accountId": acc_id,
            "common": { "title": "并发作品" }
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let w2_id = w2["id"].as_str().unwrap().to_string();

    let (mut ws, _) = tokio_tungstenite::connect_async(&base_ws).await.unwrap();
    ws.send(WsMsg::Text(
        json!({
            "type": "extension.hello",
            "payload": { "clientId": "ext-mixed-1", "accountId": acc_id }
        })
        .to_string()
        .into(),
    ))
    .await
    .unwrap();
    tokio::time::sleep(Duration::from_millis(120)).await;

    // 1. Enqueue 3 staggered jobs (S1=bilibili, S2=douyin, S3=xiaohongshu)
    let enq_stagger: Value = client
        .post(format!("{base_http}/api/v1/jobs/enqueue"))
        .json(&json!({
            "accountId": acc_id,
            "workIds": [w1_id],
            "platforms": ["bilibili", "douyin", "xiaohongshu"],
            "mode": "review",
            "dispatchMode": "staggered",
            "staggerSeconds": 30
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let s1_id = enq_stagger["jobs"][0]["id"].as_str().unwrap().to_string();
    let s2_id = enq_stagger["jobs"][1]["id"].as_str().unwrap().to_string();
    let s3_id = enq_stagger["jobs"][2]["id"].as_str().unwrap().to_string();
    assert_eq!(enq_stagger["jobs"][0]["dispatchMode"], "staggered");
    assert_eq!(enq_stagger["jobs"][0]["staggerSeconds"], 30);

    let first = collect_dispatches(&mut ws, 1, Duration::from_secs(3)).await;
    assert_eq!(first, vec![(s1_id.clone(), "bilibili".to_string())]);

    // 2. While staggered S1 is active, enqueue concurrent C1 on kuaishou -> MUST wait until S1 finishes
    let enq_conc: Value = client
        .post(format!("{base_http}/api/v1/jobs/enqueue"))
        .json(&json!({
            "accountId": acc_id,
            "workIds": [w2_id],
            "platforms": ["kuaishou"],
            "mode": "review",
            "dispatchMode": "concurrent"
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let c1_id = enq_conc["jobs"][0]["id"].as_str().unwrap().to_string();
    assert_eq!(enq_conc["jobs"][0]["dispatchMode"], "concurrent");
    assert_eq!(enq_conc["jobs"][0]["staggerSeconds"], 0);

    let blocked_while_stagger_active =
        collect_dispatches(&mut ws, 1, Duration::from_millis(300)).await;
    assert!(
        blocked_while_stagger_active.is_empty(),
        "Concurrent job must wait while a staggered job is actively running"
    );

    // 3. Complete S1 -> S2 receives stagger runAfter, S3 MUST NOT leapfrog S2,
    //    and concurrent C1 (no stagger!) dispatches cleanly on kuaishou.
    ws.send(WsMsg::Text(
        json!({
            "type": "job.progress",
            "payload": {
                "jobId": s1_id,
                "status": "ready_to_publish",
                "stageMessage": "S1 完成"
            }
        })
        .to_string()
        .into(),
    ))
    .await
    .unwrap();

    let next_dispatches = collect_dispatches(&mut ws, 1, Duration::from_secs(2)).await;
    assert_eq!(
        next_dispatches,
        vec![(c1_id.clone(), "kuaishou".to_string())],
        "Concurrent C1 should dispatch without being staggered, and S3 must not leapfrog S2"
    );

    // Confirm no extra dispatches (neither S2 nor S3 ran prematurely)
    let extra = collect_dispatches(&mut ws, 1, Duration::from_millis(300)).await;
    assert!(extra.is_empty(), "Staggered S3 must NEVER leapfrog S2 while S2 waits on runAfter");

    let jobs_after: Value = client
        .get(format!("{base_http}/api/v1/jobs?accountId={acc_id}"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let find_job = |id: &str| {
        jobs_after
            .as_array()
            .unwrap()
            .iter()
            .find(|j| j["id"] == id)
            .unwrap()
            .clone()
    };
    assert_eq!(find_job(&s2_id)["status"], "queued");
    assert!(find_job(&s2_id)["runAfter"].as_str().is_some());
    assert_eq!(find_job(&s3_id)["status"], "queued");
    assert_eq!(find_job(&c1_id)["status"], "uploading");
    assert!(find_job(&c1_id)["runAfter"].is_null());

    // 4. Reverse isolation check: while concurrent C1 is active, a brand-new staggered job on
    //    a separate account waits for active concurrent job to finish before running.
    let acc2: Value = client
        .post(format!("{base_http}/api/v1/accounts"))
        .json(&json!({ "name": "反向隔离号" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let acc2_id = acc2["id"].as_str().unwrap().to_string();
    let w3: Value = client
        .post(format!("{base_http}/api/v1/works"))
        .json(&json!({
            "accountId": acc2_id,
            "common": { "title": "反向隔离作品" }
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let w3_id = w3["id"].as_str().unwrap().to_string();

    let (mut ws2, _) = tokio_tungstenite::connect_async(&base_ws).await.unwrap();
    ws2.send(WsMsg::Text(
        json!({
            "type": "extension.hello",
            "payload": { "clientId": "ext-mixed-2", "accountId": acc2_id }
        })
        .to_string()
        .into(),
    ))
    .await
    .unwrap();
    tokio::time::sleep(Duration::from_millis(120)).await;

    let enq_c_first: Value = client
        .post(format!("{base_http}/api/v1/jobs/enqueue"))
        .json(&json!({
            "accountId": acc2_id,
            "workIds": [w3_id],
            "platforms": ["bilibili"],
            "dispatchMode": "concurrent"
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let c_first_id = enq_c_first["jobs"][0]["id"].as_str().unwrap().to_string();
    assert_eq!(
        collect_dispatches(&mut ws2, 1, Duration::from_secs(2)).await,
        vec![(c_first_id.clone(), "bilibili".to_string())]
    );

    // Enqueue staggered job on douyin while concurrent bilibili is active
    let enq_s_after: Value = client
        .post(format!("{base_http}/api/v1/jobs/enqueue"))
        .json(&json!({
            "accountId": acc2_id,
            "workIds": [w3_id],
            "platforms": ["douyin"],
            "dispatchMode": "staggered",
            "staggerSeconds": 20
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let s_after_id = enq_s_after["jobs"][0]["id"].as_str().unwrap().to_string();

    assert!(
        collect_dispatches(&mut ws2, 1, Duration::from_millis(300))
            .await
            .is_empty(),
        "Staggered job must wait for active concurrent jobs on the same account to finish"
    );

    // Finish concurrent bilibili -> staggered douyin now dispatches
    ws2.send(WsMsg::Text(
        json!({
            "type": "job.progress",
            "payload": {
                "jobId": c_first_id,
                "status": "ready_to_publish",
                "stageMessage": "并发任务完成"
            }
        })
        .to_string()
        .into(),
    ))
    .await
    .unwrap();
    assert_eq!(
        collect_dispatches(&mut ws2, 1, Duration::from_secs(2)).await,
        vec![(s_after_id, "douyin".to_string())]
    );

    let _ = shutdown_tx.send(());
    let _ = server_task.await;
}

#[tokio::test]
async fn test_launching_extension_disconnect_does_not_leak_to_queued_jobs() {
    use std::collections::HashMap;
    use std::time::Instant;

    use creatorflow_lib::models::{
        CreateAccountRequest, CreateWorkRequest, EnqueuePublishJobsRequest, JobProgressUpdate,
        PlatformId, PublishDispatchMode, PublishJobStatus,
    };
    use creatorflow_lib::scheduler::tick_scheduler;

    std::env::set_var("CREATORFLOW_SKIP_BROWSER_LAUNCH", "1");

    let tmp = TempDir::new().unwrap();
    let state = AppState::initialize(&test_config(&tmp)).unwrap();

    let acc = state
        .db
        .create_account(CreateAccountRequest {
            name: "断连防泄漏号".to_string(),
            ..Default::default()
        })
        .unwrap();
    let w1 = state
        .db
        .create_work(CreateWorkRequest {
            account_id: Some(acc.id.clone()),
            common: json!({ "title": "先入队作品一" }),
            ..Default::default()
        })
        .unwrap();
    let w2 = state
        .db
        .create_work(CreateWorkRequest {
            account_id: Some(acc.id.clone()),
            common: json!({ "title": "后入队作品二" }),
            ..Default::default()
        })
        .unwrap();

    // Enqueue J1 (bilibili) and put it in `launching` state
    let enq1 = state
        .db
        .enqueue_publish_jobs(EnqueuePublishJobsRequest {
            account_id: Some(acc.id.clone()),
            work_ids: vec![w1.id.clone()],
            platforms: Some(vec![PlatformId::Bilibili]),
            dispatch_mode: Some(PublishDispatchMode::Concurrent),
            ..Default::default()
        })
        .unwrap();
    let j1_id = enq1.jobs[0].id.clone();
    state
        .db
        .update_publish_job_progress(JobProgressUpdate {
            job_id: j1_id.clone(),
            status: PublishJobStatus::Launching,
            stage_message: Some("等待扩展上线…".to_string()),
            ..Default::default()
        })
        .unwrap();

    // Enqueue newer J2 (bilibili & douyin) in `queued` state
    let enq2 = state
        .db
        .enqueue_publish_jobs(EnqueuePublishJobsRequest {
            account_id: Some(acc.id.clone()),
            work_ids: vec![w2.id.clone()],
            platforms: Some(vec![PlatformId::Bilibili, PlatformId::Douyin]),
            dispatch_mode: Some(PublishDispatchMode::Concurrent),
            ..Default::default()
        })
        .unwrap();
    let j2_bili_id = enq2.jobs[0].id.clone();
    let j2_douyin_id = enq2.jobs[1].id.clone();

    // Register a session whose receiver is already dropped so Step 1 triggers ExtensionDisconnected
    let (dead_tx, dead_rx) = tokio::sync::mpsc::unbounded_channel();
    drop(dead_rx);
    state.register_extension_session(
        "ext-dead-1".to_string(),
        Some(acc.id.clone()),
        None,
        None,
        None,
        dead_tx,
    );

    let mut account_launching_since: HashMap<String, Instant> = HashMap::new();
    tick_scheduler(&state, &mut account_launching_since).await;

    // J1 was rolled back to Queued; Step 2 MUST skip this account for the rest of the tick
    // so J2 neither gets dispatched nor triggers an out-of-order Chrome launch!
    assert_eq!(
        state.db.get_publish_job(&j1_id).unwrap().status,
        PublishJobStatus::Queued
    );
    assert_eq!(
        state.db.get_publish_job(&j2_bili_id).unwrap().status,
        PublishJobStatus::Queued
    );
    assert_eq!(
        state.db.get_publish_job(&j2_douyin_id).unwrap().status,
        PublishJobStatus::Queued
    );
    assert_eq!(
        account_launch_count(&acc.id),
        0,
        "Disconnected account in Step 1 must not trigger Step 2 offline Chrome launch on the same tick"
    );
}
