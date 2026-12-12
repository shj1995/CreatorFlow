//! Exercise the MCP / WS boundary without credentials, Chrome or external network access.
use creatorflow_lib::models::{CreateAccountRequest, DEFAULT_ACCOUNT_ID};
use creatorflow_lib::{bind_and_start_server, server::build_router, state::AppConfig};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::time::Duration;
use tokio::net::TcpStream;
use tokio_tungstenite::{connect_async, tungstenite::Message, MaybeTlsStream, WebSocketStream};

type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

async fn send(ws: &mut Socket, kind: &str, payload: Value) {
    let event = json!({"type": kind, "payload": payload});
    ws.send(Message::Text(event.to_string().into()))
        .await
        .unwrap();
}

async fn receive(ws: &mut Socket, kind: &str) -> Value {
    tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            let event = ws.next().await.unwrap().unwrap().into_text().unwrap();
            let event: Value = serde_json::from_str(&event).unwrap();
            if event["type"] == kind {
                return event["payload"].clone();
            }
            assert!(!event["type"].as_str().unwrap().starts_with("bilibili."));
        }
    })
    .await
    .unwrap()
}

// A pong is ordered after processing earlier messages on the same socket.
async fn sync(ws: &mut Socket) {
    send(ws, "ping", json!({})).await;
    receive(ws, "pong").await;
}

async fn announce(ws: &mut Socket, id: &str, account: &str, enabled: bool) {
    send(
        ws,
        "extension.heartbeat",
        json!({
            "clientId": id, "accountId": account, "bilibiliQuery": enabled
        }),
    )
    .await;
    sync(ws).await;
}

#[tokio::test]
async fn only_the_paired_query_socket_can_receive_and_answer_a_query() {
    let tmp = tempfile::tempdir().unwrap();
    let (addr, state, listener) = bind_and_start_server(AppConfig {
        host: "127.0.0.1".into(),
        port: 0,
        allow_seed: false,
        db_path: tmp.path().join("test.db"),
        media_dir: tmp.path().join("media"),
    })
    .await
    .unwrap();
    let second = state
        .db
        .create_account(CreateAccountRequest {
            name: "第二个工作区".into(),
            ..Default::default()
        })
        .unwrap()
        .id;
    let mut broadcasts = state.ws_tx.subscribe();
    let server = tokio::spawn(async move {
        axum::serve(listener, build_router(state)).await.unwrap();
    });
    let url = format!("ws://{addr}/ws");
    let (mut first, _) = connect_async(&url).await.unwrap();
    let (mut other, _) = connect_async(&url).await.unwrap();
    let request = json!({
        "jsonrpc":"2.0","id":1,"method":"tools/call",
        "params":{"name":"bilibili_recommend_tags","arguments":{"title":"observing birds"}}
    });
    let call = |account: Option<&str>| {
        let mut body = request.clone();
        if let Some(account) = account {
            body["params"]["arguments"]["accountId"] = json!(account);
        }
        tokio::spawn(async move {
            let reply: Value = reqwest::Client::new()
                .post(format!("http://{addr}/mcp"))
                .timeout(Duration::from_secs(4))
                .json(&body)
                .send()
                .await
                .unwrap()
                .json()
                .await
                .unwrap();
            reply["result"]["structuredContent"].clone()
        })
    };

    // Missing query support, an unbound account and an ambiguous profile all fail locally.
    send(
        &mut first,
        "extension.hello",
        json!({"clientId":"first","accountId":DEFAULT_ACCOUNT_ID}),
    )
    .await;
    sync(&mut first).await;
    announce(&mut other, "other", "", true).await;
    assert_eq!(call(None).await.unwrap()["kind"], "browser");
    announce(&mut first, "first", DEFAULT_ACCOUNT_ID, true).await;
    announce(&mut other, "other", DEFAULT_ACCOUNT_ID, true).await;
    assert_eq!(
        call(Some(DEFAULT_ACCOUNT_ID)).await.unwrap()["kind"],
        "browser"
    );
    announce(&mut other, "other", &second, true).await;
    assert_eq!(call(None).await.unwrap()["kind"], "browser");
    assert_eq!(call(Some("missing")).await.unwrap()["kind"], "browser");

    let call1 = call(Some(DEFAULT_ACCOUNT_ID));
    let query = receive(&mut first, "bilibili.query").await;
    assert_eq!(query["args"], request["params"]["arguments"]);
    assert_eq!(query["accountId"], DEFAULT_ACCOUNT_ID);
    assert_eq!(query["tool"], "bilibili_recommend_tags");
    let answer = |account: &str, tag: &str| {
        json!({
            "requestId":query["requestId"], "accountId":account,
            "reply":{"httpStatus":200,"data":{"code":0,"data":[{"tag":tag}]}}
        })
    };
    send(
        &mut other,
        "bilibili.result",
        answer(DEFAULT_ACCOUNT_ID, "wrong socket"),
    )
    .await;
    sync(&mut other).await;
    send(
        &mut first,
        "bilibili.result",
        answer(&second, "wrong account"),
    )
    .await;
    announce(&mut first, "first", DEFAULT_ACCOUNT_ID, true).await;
    send(
        &mut first,
        "bilibili.result",
        answer(DEFAULT_ACCOUNT_ID, "wildlife"),
    )
    .await;
    assert_eq!(call1.await.unwrap()["tags"], json!(["wildlife"]));

    announce(&mut other, "other", &second, false).await;
    let call2 = call(None);
    let next = receive(&mut first, "bilibili.query").await;
    assert_ne!(query["requestId"], next["requestId"]);
    send(
        &mut first,
        "bilibili.result",
        answer(DEFAULT_ACCOUNT_ID, "stale"),
    )
    .await;
    announce(&mut first, "first", DEFAULT_ACCOUNT_ID, false).await;
    assert_eq!(call2.await.unwrap()["kind"], "browser");

    announce(&mut first, "first", DEFAULT_ACCOUNT_ID, true).await;
    let call3 = call(None);
    receive(&mut first, "bilibili.query").await;
    first.close(None).await.unwrap();
    assert_eq!(call3.await.unwrap()["kind"], "browser");
    while let Ok(event) = broadcasts.try_recv() {
        assert!(!event.event_type.starts_with("bilibili."));
        assert!(!event.payload.to_string().contains("observing birds"));
    }
    server.abort();
}
