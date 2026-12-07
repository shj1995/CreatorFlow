pub mod chrome;
pub mod db;
pub mod error;
pub mod external_sync;
pub mod mcp;
pub mod media;
pub mod media_library;
pub mod models;
pub mod openapi;
pub mod scheduler;
pub mod server;
pub mod state;

use std::net::SocketAddr;

use tokio::net::TcpListener;

use crate::error::{AppError, AppResult};
use crate::scheduler::spawn_publish_scheduler;
use crate::server::build_router;
use crate::state::{AppConfig, AppState};

pub async fn bind_and_start_server(
    config: AppConfig,
) -> AppResult<(SocketAddr, AppState, TcpListener)> {
    let mut state = AppState::initialize(&config)?;
    let addr: SocketAddr = format!("{}:{}", config.host, config.port)
        .parse()
        .map_err(|e| AppError::BadRequest(format!("Invalid bind address: {e}")))?;

    let listener = TcpListener::bind(addr)
        .await
        .map_err(|e| AppError::Internal(format!("Failed to bind {addr}: {e}")))?;

    let local_addr = listener.local_addr()?;
    state.port = local_addr.port();
    Ok((local_addr, state, listener))
}

pub async fn serve_with_listener(
    listener: TcpListener,
    state: AppState,
    shutdown: impl std::future::Future<Output = ()> + Send + 'static,
) -> AppResult<()> {
    let scheduler_handle = spawn_publish_scheduler(state.clone());
    let app = build_router(state);
    let res = axum::serve(listener, app)
        .with_graceful_shutdown(shutdown)
        .await
        .map_err(|e| AppError::Internal(format!("HTTP server error: {e}")));
    scheduler_handle.abort();
    res
}
