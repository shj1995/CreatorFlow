//! One-shot replies belong to a specific WebSocket, never to the broadcast channel.
use std::collections::HashMap;
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use serde_json::{json, Value};
use tokio::sync::{mpsc, oneshot};
use uuid::Uuid;

use super::{AppState, PlatformId, WsEvent};

const MAX_PENDING: usize = 4;
pub(super) type PendingQueries = Mutex<HashMap<String, oneshot::Sender<Value>>>;

// Dropping the session closes its reply channels immediately. A cancelled MCP
// call must also release its slot without keeping the browser session alive.
struct Pending {
    queries: Weak<PendingQueries>,
    id: String,
}

impl Drop for Pending {
    fn drop(&mut self) {
        if let Some(queries) = self.queries.upgrade() {
            if let Ok(mut pending) = queries.lock() {
                pending.remove(&self.id);
            }
        }
    }
}

fn browser_error(message: &str) -> Value {
    json!({"kind": "browser", "message": message})
}

impl AppState {
    pub(crate) async fn query_bilibili(
        &self,
        account_id: Option<&str>,
        tool: &str,
        args: &Value,
    ) -> Result<Value, Value> {
        let db = self.db.clone();
        let accounts = tokio::task::spawn_blocking(move || db.list_accounts())
            .await
            .ok()
            .and_then(Result::ok)
            .ok_or_else(|| browser_error("读取账号失败，请检查创流桌面端。"))?;
        let offline = || {
            browser_error("请确认创流桌面端正在运行、Chrome 扩展已配对并连接后台队列，且创流账号已启用 B 站。")
        };
        let (tx, rx) = oneshot::channel();
        let _pending = {
            let sessions = self.extension_sessions.read().map_err(|_| offline())?;
            let mut matches = sessions.values().filter_map(|session| {
                let queries = session.queries.as_ref()?;
                let id = session.info.account_id.as_str();
                (account_id.is_none_or(|wanted| wanted == id)
                    && !session.tx.is_closed()
                    && accounts
                        .iter()
                        .any(|a| a.id == id && a.enabled_platforms.contains(&PlatformId::Bilibili)))
                .then_some((session, queries))
            });
            let (session, queries) = matches.next().ok_or_else(offline)?;
            if matches.next().is_some() {
                return Err(browser_error(
                    "有多个匹配的浏览器，请指定 accountId。同一创流账号请只连接一个 Chrome 配置。",
                ));
            }
            let id = Uuid::new_v4().to_string();
            let guard = Pending {
                queries: Arc::downgrade(queries),
                id,
            };
            {
                let mut pending = queries.lock().map_err(|_| offline())?;
                if pending.len() >= MAX_PENDING {
                    return Err(browser_error("浏览器查询繁忙，请稍后重试。"));
                }
                pending.insert(guard.id.clone(), tx);
            }
            session
                .tx
                .send(WsEvent::new(
                    "bilibili.query",
                    json!({
                        "requestId": guard.id, "accountId": session.info.account_id,
                        "tool": tool, "args": args,
                    }),
                ))
                .map_err(|_| offline())?;
            guard
        };
        tokio::time::timeout(Duration::from_secs(16), rx)
            .await
            .map_err(|_| browser_error("浏览器查询超时，请检查 Chrome 与 B 站连接。"))?
            .map_err(|_| browser_error("查询已中断，请检查浏览器连接和配对账号。"))
    }

    pub(crate) fn resolve_bilibili_query(
        &self,
        client_id: &str,
        tx: &mpsc::UnboundedSender<WsEvent>,
        payload: &mut Value,
    ) {
        let Ok(sessions) = self.extension_sessions.read() else {
            return;
        };
        let Some(session) = sessions.get(client_id) else {
            return;
        };
        if !session.tx.same_channel(tx) || payload["accountId"] != session.info.account_id {
            return;
        }
        let Some(queries) = &session.queries else {
            return;
        };
        let Some(id) = payload["requestId"].as_str() else {
            return;
        };
        let Ok(mut pending) = queries.lock() else {
            return;
        };
        if let Some(reply) = pending.remove(id) {
            let _ = reply.send(payload["reply"].take());
        }
    }
}
