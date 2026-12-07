#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::sync::Arc;

use creatorflow_lib::{
    bind_and_start_server,
    media::reveal_in_finder as reveal_file_in_finder,
    serve_with_listener,
    state::{AppConfig, AppState},
};
use serde::Serialize;
use tauri::{
    image::Image,
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager, State, WindowEvent,
};
use tracing::{error, info};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ServerInfo {
    base_url: String,
    ws_url: String,
    port: u16,
    api_key: String,
    has_api_key: bool,
    version: String,
}

struct DesktopServerHandle {
    port: u16,
    state: Arc<AppState>,
}

#[tauri::command]
fn get_server_info(handle: State<'_, DesktopServerHandle>) -> ServerInfo {
    let port = handle.port;
    let api_key = handle.state.current_api_key();
    let has_api_key = !api_key.trim().is_empty();
    ServerInfo {
        base_url: format!("http://127.0.0.1:{port}"),
        ws_url: format!("ws://127.0.0.1:{port}/ws"),
        port,
        api_key,
        has_api_key,
        version: env!("CARGO_PKG_VERSION").to_string(),
    }
}

#[tauri::command]
async fn reveal_in_finder(path: String) -> Result<String, String> {
    reveal_file_in_finder(&path)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn pick_media_file(kind: Option<String>) -> Result<Option<String>, String> {
    let media_kind = kind.unwrap_or_else(|| "video".to_string());

    #[cfg(target_os = "macos")]
    {
        let script = match media_kind.as_str() {
            "cover_4x3" | "cover_landscape" | "cover_portrait" | "image" => {
                r#"try
                    POSIX path of (choose file with prompt "选择封面图片" of type {"public.image"})
                on error number -128
                    return ""
                end try"#
            }
            _ => {
                r#"try
                    POSIX path of (choose file with prompt "选择视频文件" of type {"public.movie", "public.mpeg-4", "com.apple.quicktime-movie"})
                on error number -128
                    return ""
                end try"#
            }
        };

        let output = tokio::process::Command::new("osascript")
            .args(["-e", script])
            .output()
            .await
            .map_err(|e| format!("Failed to open file dialog: {e}"))?;

        if !output.status.success() {
            let err = String::from_utf8_lossy(&output.stderr);
            return Err(format!("File dialog failed: {err}"));
        }

        let selected = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if selected.is_empty() {
            Ok(None)
        } else {
            Ok(Some(selected))
        }
    }

    #[cfg(target_os = "windows")]
    {
        let picked = tokio::task::spawn_blocking(move || {
            let dialog = match media_kind.as_str() {
                "cover_4x3" | "cover_landscape" | "cover_portrait" | "image" => rfd::FileDialog::new()
                    .set_title("选择封面图片")
                    .add_filter("图片", &["jpg", "jpeg", "png", "webp", "bmp", "gif", "heic"]),
                _ => rfd::FileDialog::new()
                    .set_title("选择视频文件")
                    .add_filter("视频", &["mp4", "mov", "m4v", "mkv", "avi", "flv", "webm", "wmv"]),
            };
            dialog.pick_file()
        })
        .await
        .map_err(|e| format!("Failed to open file dialog: {e}"))?;
        Ok(picked.map(|p| p.to_string_lossy().to_string()))
    }

    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    {
        let _ = media_kind;
        Ok(None)
    }
}

fn copy_text_to_clipboard(text: &str) {
    #[cfg(target_os = "macos")]
    {
        if let Ok(mut child) = std::process::Command::new("pbcopy")
            .stdin(std::process::Stdio::piped())
            .spawn()
        {
            use std::io::Write;
            if let Some(mut stdin) = child.stdin.take() {
                let _ = stdin.write_all(text.as_bytes());
            }
            let _ = child.wait();
        }
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        if let Ok(mut child) = std::process::Command::new("clip")
            .stdin(std::process::Stdio::piped())
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
        {
            use std::io::Write;
            if let Some(mut stdin) = child.stdin.take() {
                let _ = stdin.write_all(text.as_bytes());
            }
            let _ = child.wait();
        }
    }
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    {
        let _ = text;
    }
}

fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .init();

    let mut config = AppConfig::from_env();

    // Respect stored apiPort in settings unless CREATORFLOW_PORT env explicitly overrides it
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

    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .expect("Failed to create Tokio runtime");

    let (bound_addr, state, listener) = rt
        .block_on(bind_and_start_server(config))
        .expect("Failed to start embedded CreatorFlow API server");

    let actual_port = bound_addr.port();
    info!("CreatorFlow embedded API listening on http://{}", bound_addr);

    let state_for_server = state.clone();
    let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel::<()>();
    rt.spawn(async move {
        if let Err(err) = serve_with_listener(listener, state_for_server, async {
            let _ = shutdown_rx.await;
        })
        .await
        {
            error!("Embedded HTTP server stopped with error: {err}");
        }
    });

    let server_handle = DesktopServerHandle {
        port: actual_port,
        state: Arc::new(state),
    };
    let state_for_close = server_handle.state.clone();
    let api_url_for_tray = format!("http://127.0.0.1:{actual_port}");

    tauri::Builder::default()
        .manage(server_handle)
        .invoke_handler(tauri::generate_handler![
            get_server_info,
            reveal_in_finder,
            pick_media_file
        ])
        .setup(move |app| {
            let show_item = MenuItem::with_id(app, "show", "显示 CreatorFlow 窗口", true, None::<&str>)?;
            let copy_item = MenuItem::with_id(
                app,
                "copy_api",
                format!("复制 API 地址 ({api_url_for_tray})"),
                true,
                None::<&str>,
            )?;
            let sep = PredefinedMenuItem::separator(app)?;
            let quit_item = MenuItem::with_id(app, "quit", "退出 CreatorFlow", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_item, &copy_item, &sep, &quit_item])?;

            let tray_icon = Image::from_bytes(include_bytes!("../icons/32x32.png"))
                .or_else(|_| Image::from_bytes(include_bytes!("../icons/icon.png")))?;

            let copy_url = api_url_for_tray.clone();
            let _tray = TrayIconBuilder::with_id("creatorflow-tray")
                .icon(tray_icon)
                .tooltip("CreatorFlow 创流 — 本地多平台视频发布中枢")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(move |app, event| match event.id().as_ref() {
                    "show" => show_main_window(app),
                    "copy_api" => copy_text_to_clipboard(&copy_url),
                    "quit" => {
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main_window(tray.app_handle());
                    }
                })
                .build(app)?;

            Ok(())
        })
        .on_window_event(move |window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let keep_in_tray = state_for_close
                    .db
                    .get_settings()
                    .map(|s| s.minimize_to_tray_on_close)
                    .unwrap_or(true);
                if keep_in_tray {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("Error running CreatorFlow Tauri application");

    let _ = shutdown_tx.send(());
    rt.shutdown_timeout(std::time::Duration::from_secs(2));
}
