use std::path::PathBuf;
use std::sync::atomic::AtomicUsize;
use std::sync::{Arc, RwLock};
use std::time::Instant;

use tokio::sync::broadcast;

use crate::db::Database;
use crate::error::AppResult;
use crate::media::find_binary;
use crate::models::{default_media_library_root_dir, expand_tilde_path, WsEvent};

#[derive(Debug, Clone)]
pub struct AppConfig {
    pub host: String,
    pub port: u16,
    pub db_path: PathBuf,
    pub media_dir: PathBuf,
    pub allow_seed: bool,
}

impl AppConfig {
    pub fn from_env() -> Self {
        let base_dir = dirs::data_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("CreatorFlow");

        let db_path = std::env::var("CREATORFLOW_DB_PATH")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .map(|s| expand_tilde_path(&s))
            .unwrap_or_else(|| base_dir.join("creatorflow.db"));

        let media_dir = default_media_library_root_dir();

        let port = std::env::var("CREATORFLOW_PORT")
            .ok()
            .and_then(|s| s.parse::<u16>().ok())
            .unwrap_or(28650);

        let host = std::env::var("CREATORFLOW_HOST")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "127.0.0.1".to_string());

        let allow_seed = !matches!(
            std::env::var("CREATORFLOW_NO_SEED").ok().as_deref(),
            Some("1") | Some("true") | Some("TRUE") | Some("yes")
        );

        Self {
            host,
            port,
            db_path,
            media_dir,
            allow_seed,
        }
    }
}

#[derive(Clone)]
pub struct AppState {
    pub db: Database,
    pub db_path: PathBuf,
    pub ws_tx: broadcast::Sender<WsEvent>,
    pub ws_clients: Arc<AtomicUsize>,
    pub extension_clients: Arc<AtomicUsize>,
    pub started_at: Instant,
    pub media_dir: Arc<RwLock<PathBuf>>,
    pub api_key: Arc<RwLock<String>>,
    pub http_client: reqwest::Client,
    pub ffmpeg_path: Option<PathBuf>,
    pub ffprobe_path: Option<PathBuf>,
    pub port: u16,
}

impl AppState {
    pub fn initialize(config: &AppConfig) -> AppResult<Self> {
        std::fs::create_dir_all(&config.media_dir)?;
        let db = Database::open(&config.db_path, &config.media_dir, config.allow_seed)?;
        let settings = db.get_settings()?;

        let resolved_media_dir = if !settings.media_library.root_dir.trim().is_empty() {
            expand_tilde_path(&settings.media_library.root_dir)
        } else if !settings.media_dir.trim().is_empty() {
            expand_tilde_path(&settings.media_dir)
        } else {
            config.media_dir.clone()
        };
        let _ = std::fs::create_dir_all(&resolved_media_dir);

        let (ws_tx, _) = broadcast::channel(128);
        let http_client = reqwest::Client::builder()
            .user_agent(format!("CreatorFlow/{}", env!("CARGO_PKG_VERSION")))
            .build()
            .unwrap_or_default();

        Ok(Self {
            db,
            db_path: config.db_path.clone(),
            ws_tx,
            ws_clients: Arc::new(AtomicUsize::new(0)),
            extension_clients: Arc::new(AtomicUsize::new(0)),
            started_at: Instant::now(),
            media_dir: Arc::new(RwLock::new(resolved_media_dir)),
            api_key: Arc::new(RwLock::new(settings.api_key)),
            http_client,
            ffmpeg_path: find_binary("ffmpeg"),
            ffprobe_path: find_binary("ffprobe"),
            port: config.port,
        })
    }

    pub fn current_api_key(&self) -> String {
        self.api_key
            .read()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    pub fn set_api_key(&self, key: String) {
        if let Ok(mut g) = self.api_key.write() {
            *g = key;
        }
    }

    pub fn current_media_dir(&self) -> PathBuf {
        self.media_dir
            .read()
            .map(|g| g.clone())
            .unwrap_or_else(|_| PathBuf::from("."))
    }

    pub fn set_media_dir(&self, dir: PathBuf) {
        let _ = std::fs::create_dir_all(&dir);
        if let Ok(mut g) = self.media_dir.write() {
            *g = dir;
        }
    }

    pub fn broadcast(&self, event_type: &str, payload: serde_json::Value) {
        let _ = self.ws_tx.send(WsEvent::new(event_type, payload));
    }
}
