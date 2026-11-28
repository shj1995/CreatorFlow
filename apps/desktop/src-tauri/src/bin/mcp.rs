use std::time::Duration;

use creatorflow_lib::{
    mcp::{handle_mcp_payload, jsonrpc_error, McpDispatchOutcome},
    state::{AppConfig, AppState},
};
use serde_json::Value;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tracing::warn;

struct LiveForwardConfig {
    mcp_url: String,
    api_key: String,
}

fn normalize_mcp_url(raw: &str) -> String {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.ends_with("/mcp") {
        trimmed.to_string()
    } else {
        format!("{trimmed}/mcp")
    }
}

fn resolve_live_forward_config(config: &AppConfig) -> Option<LiveForwardConfig> {
    let env_api_url = std::env::var("CREATORFLOW_API_URL")
        .ok()
        .filter(|s| !s.trim().is_empty());
    let env_port = std::env::var("CREATORFLOW_PORT")
        .ok()
        .and_then(|s| s.parse::<u16>().ok());
    let env_db_path = std::env::var("CREATORFLOW_DB_PATH")
        .ok()
        .filter(|s| !s.trim().is_empty());
    let force_http = matches!(
        std::env::var("CREATORFLOW_MCP_FORCE_HTTP").ok().as_deref(),
        Some("1") | Some("true") | Some("TRUE") | Some("yes")
    );
    let env_api_key = std::env::var("CREATORFLOW_API_KEY")
        .ok()
        .map(|s| s.trim().to_string());

    if let Some(url) = env_api_url {
        let api_key = env_api_key.unwrap_or_else(|| peek_db_api_key(config).unwrap_or_default());
        return Some(LiveForwardConfig {
            mcp_url: normalize_mcp_url(&url),
            api_key,
        });
    }

    if let Some(port) = env_port {
        let api_key = env_api_key.unwrap_or_else(|| peek_db_api_key(config).unwrap_or_default());
        return Some(LiveForwardConfig {
            mcp_url: format!("http://127.0.0.1:{port}/mcp"),
            api_key,
        });
    }

    // If an isolated custom DB path is specified without an explicit API URL/port,
    // use that SQLite DB directly so tests/offline scripts stay strictly isolated.
    if env_db_path.is_some() && !force_http {
        return None;
    }

    let (port, db_key) = peek_db_port_and_key(config);
    Some(LiveForwardConfig {
        mcp_url: format!("http://127.0.0.1:{port}/mcp"),
        api_key: env_api_key.unwrap_or(db_key),
    })
}

fn peek_db_api_key(config: &AppConfig) -> Option<String> {
    if !config.db_path.is_file() {
        return None;
    }
    let db = creatorflow_lib::db::Database::open(&config.db_path, &config.media_dir, false).ok()?;
    let settings = db.get_settings().ok()?;
    Some(settings.api_key)
}

fn peek_db_port_and_key(config: &AppConfig) -> (u16, String) {
    if config.db_path.is_file() {
        if let Ok(db) =
            creatorflow_lib::db::Database::open(&config.db_path, &config.media_dir, false)
        {
            if let Ok(settings) = db.get_settings() {
                let port = if settings.api_port > 0 {
                    settings.api_port
                } else {
                    28650
                };
                return (port, settings.api_key);
            }
        }
    }
    (config.port, String::new())
}

enum ForwardResult {
    Handled(McpDispatchOutcome),
    FallbackToLocal,
}

async fn try_forward_http(
    client: &reqwest::Client,
    live: &LiveForwardConfig,
    session_id: &mut Option<String>,
    payload: &Value,
) -> ForwardResult {
    let mut req = client
        .post(&live.mcp_url)
        .header("Content-Type", "application/json")
        .header("Accept", "application/json");

    if !live.api_key.trim().is_empty() {
        req = req.bearer_auth(live.api_key.trim());
    }
    if let Some(ref sid) = session_id {
        req = req.header("Mcp-Session-Id", sid.as_str());
    }

    let resp = match req.json(payload).send().await {
        Ok(r) => r,
        Err(_) => return ForwardResult::FallbackToLocal,
    };

    if let Some(sid) = resp
        .headers()
        .get("mcp-session-id")
        .and_then(|v| v.to_str().ok())
    {
        if !sid.trim().is_empty() {
            *session_id = Some(sid.trim().to_string());
        }
    }

    let status = resp.status();
    if status == reqwest::StatusCode::ACCEPTED {
        return ForwardResult::Handled(McpDispatchOutcome::Accepted);
    }

    if status == reqwest::StatusCode::SERVICE_UNAVAILABLE {
        // Live server has HTTP MCP disabled; fall back to local SQLite in-process
        return ForwardResult::FallbackToLocal;
    }

    if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
        let req_id = payload.get("id").cloned().unwrap_or(Value::Null);
        let msg = resp
            .text()
            .await
            .unwrap_or_else(|_| "Unauthorized: check CREATORFLOW_API_KEY".to_string());
        return ForwardResult::Handled(McpDispatchOutcome::Response(jsonrpc_error(
            req_id,
            -32001,
            format!("Live CreatorFlow server rejected credentials ({status}): {msg}"),
            None,
        )));
    }

    if status.is_success() {
        match resp.json::<Value>().await {
            Ok(json_body) => ForwardResult::Handled(McpDispatchOutcome::Response(json_body)),
            Err(e) => {
                warn!("Invalid JSON from live MCP server: {e}");
                ForwardResult::FallbackToLocal
            }
        }
    } else {
        ForwardResult::FallbackToLocal
    }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    // CRITICAL: MCP stdio transport owns stdout exclusively; route all diagnostics to stderr.
    tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .with_ansi(false)
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("warn")),
        )
        .init();

    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()?;

    runtime.block_on(async {
        let config = AppConfig::from_env();
        let live_cfg = resolve_live_forward_config(&config);

        let http_client = reqwest::Client::builder()
            .connect_timeout(Duration::from_millis(300))
            .timeout(Duration::from_secs(60))
            .user_agent(format!("CreatorFlow-MCP/{}", env!("CARGO_PKG_VERSION")))
            .build()?;

        let mut local_state: Option<AppState> = None;
        let mut session_id: Option<String> = None;

        let stdin = tokio::io::stdin();
        let mut lines = BufReader::new(stdin).lines();
        let mut stdout = tokio::io::stdout();

        while let Some(line) = lines.next_line().await? {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }

            let payload: Value = match serde_json::from_str(trimmed) {
                Ok(v) => v,
                Err(e) => {
                    let err_json = jsonrpc_error(
                        Value::Null,
                        -32700,
                        format!("Parse error: {e}"),
                        None,
                    );
                    let mut out = serde_json::to_string(&err_json)?;
                    out.push('\n');
                    stdout.write_all(out.as_bytes()).await?;
                    stdout.flush().await?;
                    continue;
                }
            };

            let outcome = if let Some(ref live) = live_cfg {
                match try_forward_http(&http_client, live, &mut session_id, &payload).await {
                    ForwardResult::Handled(o) => o,
                    ForwardResult::FallbackToLocal => {
                        let state = match local_state {
                            Some(ref s) => s,
                            None => {
                                let initialized = AppState::initialize(&config)?;
                                local_state.insert(initialized)
                            }
                        };
                        handle_mcp_payload(state, payload).await
                    }
                }
            } else {
                let state = match local_state {
                    Some(ref s) => s,
                    None => {
                        let initialized = AppState::initialize(&config)?;
                        local_state.insert(initialized)
                    }
                };
                handle_mcp_payload(state, payload).await
            };

            if let McpDispatchOutcome::Response(resp) = outcome {
                let mut out = serde_json::to_string(&resp)?;
                out.push('\n');
                stdout.write_all(out.as_bytes()).await?;
                stdout.flush().await?;
            }
        }

        Ok::<(), Box<dyn std::error::Error>>(())
    })
}
