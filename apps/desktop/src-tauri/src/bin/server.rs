use creatorflow_lib::{bind_and_start_server, serve_with_listener, state::AppConfig};
use tracing::info;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .init();

    // Keep Tokio worker pool compact for ultra-low RSS memory footprint
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()?;

    runtime.block_on(async {
        let mut config = AppConfig::from_env();
        if std::env::var("CREATORFLOW_PORT").is_err() {
            if let Ok(tmp_db) =
                creatorflow_lib::db::Database::open(&config.db_path, &config.media_dir, false)
            {
                if let Ok(settings) = tmp_db.get_settings() {
                    if settings.api_port > 0 {
                        config.port = settings.api_port;
                    }
                }
            }
        }
        let (addr, state, listener) = bind_and_start_server(config.clone()).await?;

        info!(
            "CreatorFlow headless server listening on http://{} (db: {}, ffmpeg: {}, ffprobe: {})",
            addr,
            config.db_path.display(),
            state.ffmpeg_path.is_some(),
            state.ffprobe_path.is_some()
        );

        let shutdown = async {
            let ctrl_c = async {
                let _ = tokio::signal::ctrl_c().await;
            };

            #[cfg(unix)]
            let terminate = async {
                if let Ok(mut sig) =
                    tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
                {
                    sig.recv().await;
                }
            };

            #[cfg(not(unix))]
            let terminate = std::future::pending::<()>();

            tokio::select! {
                _ = ctrl_c => {},
                _ = terminate => {},
            }
            info!("Shutting down CreatorFlow server gracefully...");
        };

        serve_with_listener(listener, state, shutdown).await?;
        Ok::<(), Box<dyn std::error::Error>>(())
    })
}
