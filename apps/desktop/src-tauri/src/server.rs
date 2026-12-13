use std::net::{Ipv4Addr, Ipv6Addr};
use std::path::PathBuf;
use std::str::FromStr;
use std::sync::atomic::Ordering;

use axum::{
    body::Bytes,
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        DefaultBodyLimit, FromRequest, Multipart, Path as AxumPath, Query, Request, State,
    },
    http::{header, HeaderMap, HeaderValue, Method, StatusCode},
    middleware::{self, Next},
    response::{Html, IntoResponse, Response},
    routing::{delete, get, patch, post},
    Json, Router,
};
use chrono::Utc;
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::io::AsyncWriteExt;
use tokio::sync::mpsc;
use tower_http::cors::{AllowHeaders, AllowMethods, AllowOrigin, CorsLayer, ExposeHeaders};
use uuid::Uuid;

use crate::chrome::{
    detect_chrome_profiles, find_extension_dist_dir, launch_chrome_for_account, render_pairing_html,
};
use crate::error::{AppError, AppResult};
use crate::external_sync::sync_from_external_api;
use crate::mcp::{handle_mcp_payload, jsonrpc_error, McpDispatchOutcome};
use crate::media::{
    extract_frame, probe_video, resolve_work_asset_path, reveal_in_finder, sanitize_extension,
    stream_file_with_range,
};
use crate::media_library::{
    asset_filename, auto_import_work_assets_if_needed, cleanup_work_media, compute_media_stats,
    import_and_bind_work_asset, migrate_media_library, open_directory, pick_directory,
    resolve_root_dir, resolve_work_folder, write_work_sidecar,
};
use crate::models::{
    expand_tilde_path, Account, BackupBundle, BindAssetJsonRequest, ClearFinishedJobsRequest,
    ConnectedExtensionSession, CreateAccountRequest, CreateTemplateRequest, CreateWorkRequest,
    DeleteResponse, DetectedChromeProfile, EnqueuePublishJobsRequest, EnqueuePublishJobsResponse,
    ExternalApiConfig, ExtractFrameRequest, FillReport, HealthResponse, ImportBackupRequest,
    ImportBackupResponse, JobProgressUpdate, LaunchAccountBrowserRequest,
    LaunchAccountBrowserResponse, MediaLibraryStats, MediaStorageMode, MigrateMediaRequest,
    MigrateMediaResponse, OpenDirRequest, OpenDirResponse, PatchAccountRequest,
    PatchTemplateRequest, PatchWorkRequest, PickDirRequest, PickDirResponse, PlatformId,
    ProbeVideoRequest, PublishDispatchMode, PublishJob, PublishJobStatus, PublishStatus,
    RevealRequest, RevealResponse,
    UpdatePublishStateRequest, UploadAssetResponse, WsEvent, DEFAULT_ACCOUNT_ID,
};
use crate::openapi::openapi_document;
use crate::state::AppState;

fn is_allowed_origin(origin: &HeaderValue) -> bool {
    let Ok(s) = origin.to_str() else {
        return false;
    };
    let lower = s.trim().to_lowercase();
    lower.starts_with("chrome-extension://")
        || lower == "http://localhost"
        || lower.starts_with("http://localhost:")
        || lower == "http://127.0.0.1"
        || lower.starts_with("http://127.0.0.1:")
        || lower == "tauri://localhost"
        || lower == "http://tauri.localhost"
        || lower == "https://tauri.localhost"
}

/// Rejects any request whose `Origin` is not the desktop UI, the Chrome extension
/// or a local page, before auth or any handler runs.
///
/// CORS alone is not enough: a web page can still send a "simple" cross-origin
/// request (a `text/plain`, form or bodyless POST, or a WebSocket handshake)
/// without a preflight. CORS only hides the response from the page, and by then
/// the handler has already run. Browsers attach `Origin` to every such request
/// (as `null` when the referrer policy hides it), so checking it here covers
/// every route. Requests without `Origin` (CLI and MCP clients, the stdio bridge,
/// top-level navigations such as `/pair`) are unaffected.
async fn origin_guard(req: Request, next: Next) -> Result<Response, AppError> {
    match req.headers().get(header::ORIGIN) {
        Some(origin) if !is_allowed_origin(origin) => Err(AppError::Forbidden(
            "Cross-origin requests from this Origin are not allowed".to_string(),
        )),
        _ => Ok(next.run(req).await),
    }
}

/// True when `host` (a `Host` header value or a URI authority, with or without a
/// port) names this machine without a DNS lookup: `localhost` or an IP literal
/// (`127.0.0.1`, `[::1]`, or the LAN address when bound to `0.0.0.0`).
fn is_allowed_host(host: &str) -> bool {
    fn is_port(s: &str) -> bool {
        (1..=5).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit())
    }

    if let Some(rest) = host.strip_prefix('[') {
        let Some((ip, after)) = rest.split_once(']') else {
            return false;
        };
        let port_ok = after.is_empty() || after.strip_prefix(':').is_some_and(is_port);
        return port_ok && ip.parse::<Ipv6Addr>().is_ok();
    }
    let name = match host.rsplit_once(':') {
        Some((name, port)) if is_port(port) => name,
        Some(_) => return false,
        None => host,
    };
    name.eq_ignore_ascii_case("localhost") || name.parse::<Ipv4Addr>().is_ok()
}

/// Rejects any request that addresses the server by a name other than
/// `localhost`, so a DNS-rebinding page cannot read or drive it.
///
/// A page on `evil.example` can point its DNS at 127.0.0.1. Its requests to
/// `http://evil.example:28650/...` are then same-origin: GETs carry no `Origin`
/// and pass `origin_guard`, yet they still name `evil.example` in `Host`. A
/// browser always sends `Host`, and a page cannot set it.
///
/// Every IP literal is allowed, not only loopback: rebinding needs a name the
/// attacker's DNS answers, while a page whose URL holds an IP literal is this
/// server's own origin. That keeps a `CREATORFLOW_HOST` bind address (always an
/// IP, since it is parsed as a socket address) and, with `0.0.0.0`, the LAN
/// address working. A request with no `Host` at all (HTTP/1.0, in-process test
/// clients) cannot come from a browser and is let through. An absolute-form
/// request target is checked as well, since it overrides `Host`.
async fn host_guard(req: Request, next: Next) -> Result<Response, AppError> {
    let header_ok = req
        .headers()
        .get_all(header::HOST)
        .iter()
        .all(|v| v.to_str().is_ok_and(|s| is_allowed_host(s.trim())));
    let authority_ok = req
        .uri()
        .authority()
        .is_none_or(|a| is_allowed_host(a.as_str()));
    if header_ok && authority_ok {
        Ok(next.run(req).await)
    } else {
        Err(AppError::Forbidden(
            "Requests must address the server as localhost or by IP address".to_string(),
        ))
    }
}

/// True for `application/json`, with or without parameters such as `charset`.
fn is_json_content_type(headers: &HeaderMap) -> bool {
    headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(';').next())
        .is_some_and(|mime| mime.trim().eq_ignore_ascii_case("application/json"))
}

fn build_cors_layer() -> CorsLayer {
    CorsLayer::new()
        .allow_origin(AllowOrigin::predicate(|origin, _| is_allowed_origin(origin)))
        .allow_methods(AllowMethods::list([
            Method::GET,
            Method::POST,
            Method::PATCH,
            Method::PUT,
            Method::DELETE,
            Method::OPTIONS,
            Method::HEAD,
        ]))
        .allow_headers(AllowHeaders::list([
            header::AUTHORIZATION,
            header::CONTENT_TYPE,
            header::RANGE,
            header::ACCEPT,
            header::HeaderName::from_static("x-requested-with"),
            header::HeaderName::from_static("mcp-session-id"),
            header::HeaderName::from_static("mcp-protocol-version"),
        ]))
        .expose_headers(ExposeHeaders::list([
            header::CONTENT_RANGE,
            header::ACCEPT_RANGES,
            header::CONTENT_LENGTH,
            header::CONTENT_DISPOSITION,
            header::CONTENT_TYPE,
            header::HeaderName::from_static("mcp-session-id"),
        ]))
}

fn extract_query_token(query: Option<&str>) -> Option<String> {
    let q = query?;
    for pair in q.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == "token" && !v.is_empty() {
                return Some(percent_decode(v));
            }
        }
    }
    None
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex_str) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex_str, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        } else if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

async fn auth_middleware(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Result<Response, AppError> {
    if req.method() == Method::OPTIONS {
        return Ok(next.run(req).await);
    }

    let path = req.uri().path();
    if path == "/api/v1/health" || path == "/api/v1/docs" || path == "/pair" {
        return Ok(next.run(req).await);
    }

    let expected_key = state.current_api_key();
    if expected_key.trim().is_empty() {
        return Ok(next.run(req).await);
    }

    let bearer = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer ").or_else(|| s.strip_prefix("bearer ")))
        .map(|s| s.trim().to_string());

    let provided = bearer.or_else(|| extract_query_token(req.uri().query()));

    match provided {
        Some(token) if token == expected_key => Ok(next.run(req).await),
        _ => Err(AppError::Unauthorized(
            "Missing or invalid Bearer API key".to_string(),
        )),
    }
}

pub fn build_router(state: AppState) -> Router {
    let upload_route = Router::new()
        .route("/api/v1/works/{id}/upload-asset/{kind}", post(upload_asset))
        .layer(DefaultBodyLimit::disable());

    let api_routes = Router::new()
        .route("/api/v1/health", get(health_handler))
        .route("/api/v1/docs", get(docs_handler))
        .route("/api/v1/works", get(list_works).post(create_work))
        .route(
            "/api/v1/works/{id}",
            get(get_work).patch(patch_work).delete(delete_work),
        )
        .route("/api/v1/works/{id}/duplicate", post(duplicate_work))
        .route(
            "/api/v1/works/{id}/publish/{platform}",
            patch(update_publish_state),
        )
        .route("/api/v1/works/{id}/asset/{kind}", get(stream_work_asset))
        .route("/api/v1/templates", get(list_templates).post(create_template))
        .route(
            "/api/v1/templates/{id}",
            patch(patch_template).delete(delete_template),
        )
        .route("/api/v1/accounts", get(list_accounts).post(create_account))
        .route("/api/v1/accounts/chrome-profiles", get(list_chrome_profiles))
        .route(
            "/api/v1/accounts/{id}",
            get(get_account).patch(patch_account).delete(delete_account),
        )
        .route("/api/v1/accounts/{id}/launch", post(launch_account_browser))
        .route("/api/v1/extensions/sessions", get(list_extension_sessions))
        .route("/api/v1/jobs", get(list_publish_jobs))
        .route("/api/v1/jobs/enqueue", post(enqueue_publish_jobs))
        .route("/api/v1/jobs/clear-finished", post(clear_finished_publish_jobs))
        .route("/api/v1/jobs/{id}", delete(delete_publish_job))
        .route("/api/v1/jobs/{id}/cancel", post(cancel_publish_job))
        .route("/api/v1/jobs/{id}/retry", post(retry_publish_job))
        .route("/api/v1/jobs/{id}/resume", post(resume_publish_job))
        .route("/pair", get(pairing_page_handler))
        .route("/api/v1/logs", get(list_logs).post(create_log))
        .route("/api/v1/settings", get(get_settings).patch(patch_settings))
        .route("/api/v1/system/reveal", post(system_reveal))
        .route("/api/v1/system/probe-video", post(system_probe_video))
        .route("/api/v1/system/extract-frame", post(system_extract_frame))
        .route("/api/v1/system/sync-external", post(system_sync_external))
        .route("/api/v1/system/media-stats", get(system_media_stats))
        .route("/api/v1/system/open-dir", post(system_open_dir))
        .route("/api/v1/system/pick-dir", post(system_pick_dir))
        .route("/api/v1/system/migrate-media", post(system_migrate_media))
        .route(
            "/api/v1/system/backup",
            get(system_export_backup).post(system_import_backup),
        )
        .route("/mcp", post(mcp_http_handler))
        .route("/ws", get(ws_handler))
        .layer(DefaultBodyLimit::max(64 * 1024 * 1024));

    Router::new()
        .merge(api_routes)
        .merge(upload_route)
        .layer(middleware::from_fn_with_state(
            state.clone(),
            auth_middleware,
        ))
        // Outside auth so a foreign page is refused even when no API key is set.
        // CORS stays outermost and answers preflights itself.
        .layer(middleware::from_fn(origin_guard))
        // DNS rebinding: a same-origin page under a foreign name sends no Origin.
        .layer(middleware::from_fn(host_guard))
        .layer(build_cors_layer())
        .with_state(state)
}

// ---------------- Handlers ----------------

async fn health_handler(State(state): State<AppState>) -> AppResult<Json<HealthResponse>> {
    let db = state.db.clone();
    let works_count = tokio::task::spawn_blocking(move || db.count_works())
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;

    Ok(Json(HealthResponse {
        status: "ok".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        app_name: "CreatorFlow".to_string(),
        uptime_secs: state.started_at.elapsed().as_secs(),
        ffmpeg_available: state.ffmpeg_path.is_some(),
        ffprobe_available: state.ffprobe_path.is_some(),
        works_count,
        ws_clients: state.ws_clients.load(Ordering::Relaxed),
    }))
}

async fn docs_handler(State(state): State<AppState>) -> Json<Value> {
    Json(openapi_document(state.port))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorksQuery {
    #[serde(alias = "account_id")]
    account_id: Option<String>,
    q: Option<String>,
    status: Option<String>,
    platform: Option<String>,
    limit: Option<usize>,
    offset: Option<usize>,
}

async fn list_works(
    State(state): State<AppState>,
    Query(query): Query<WorksQuery>,
) -> AppResult<Json<crate::models::WorksListResponse>> {
    let db = state.db.clone();
    let res = tokio::task::spawn_blocking(move || {
        db.list_works_scoped(
            query.account_id,
            query.q,
            query.status,
            query.platform,
            query.limit,
            query.offset,
        )
    })
    .await
    .map_err(|e| AppError::Internal(e.to_string()))??;
    Ok(Json(res))
}

async fn create_work(
    State(state): State<AppState>,
    Json(req): Json<CreateWorkRequest>,
) -> AppResult<impl IntoResponse> {
    let db = state.db.clone();
    let work = tokio::task::spawn_blocking(move || db.create_work(req))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;

    let work = auto_import_work_assets_if_needed(&state, work).await?;

    state.broadcast("work.created", json!({ "work": work }));
    Ok((StatusCode::CREATED, Json(work)))
}

async fn get_work(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> AppResult<Json<crate::models::Work>> {
    let db = state.db.clone();
    let work = tokio::task::spawn_blocking(move || db.get_work(&id))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;
    Ok(Json(work))
}

async fn patch_work(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<PatchWorkRequest>,
) -> AppResult<Json<crate::models::Work>> {
    let db = state.db.clone();
    let work = tokio::task::spawn_blocking(move || db.patch_work(&id, req))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;

    let work = auto_import_work_assets_if_needed(&state, work).await?;

    state.broadcast("work.updated", json!({ "work": work }));
    Ok(Json(work))
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct DeleteWorkQuery {
    #[serde(alias = "cleanup_media")]
    cleanup_media: Option<bool>,
}

async fn delete_work(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Query(query): Query<DeleteWorkQuery>,
) -> AppResult<Json<DeleteResponse>> {
    let db = state.db.clone();
    let id_clone = id.clone();
    let (work, settings) = tokio::task::spawn_blocking(move || {
        let work = db.get_work(&id_clone)?;
        let settings = db.get_settings()?;
        db.delete_work(&id_clone)?;
        Ok::<_, AppError>((work, settings))
    })
    .await
    .map_err(|e| AppError::Internal(e.to_string()))??;

    let should_cleanup = query
        .cleanup_media
        .unwrap_or(settings.media_library.cleanup_on_delete);
    if should_cleanup {
        let root_dir = resolve_root_dir(&settings, &state.current_media_dir());
        let _ = cleanup_work_media(&root_dir, &work).await;
    }

    state.broadcast("work.deleted", json!({ "id": id }));
    Ok(Json(DeleteResponse { deleted: true, id }))
}

async fn duplicate_work(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> AppResult<impl IntoResponse> {
    let db = state.db.clone();
    let work = tokio::task::spawn_blocking(move || db.duplicate_work(&id))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;

    state.broadcast("work.created", json!({ "work": work }));
    Ok((StatusCode::CREATED, Json(work)))
}

async fn update_publish_state(
    State(state): State<AppState>,
    AxumPath((id, platform_str)): AxumPath<(String, String)>,
    Json(req): Json<UpdatePublishStateRequest>,
) -> AppResult<Json<crate::models::Work>> {
    let platform = PlatformId::from_str(&platform_str).map_err(AppError::BadRequest)?;
    let db = state.db.clone();
    let id_clone = id.clone();
    let (work, saved_report) =
        tokio::task::spawn_blocking(move || db.update_publish_state(&id_clone, platform, req))
            .await
            .map_err(|e| AppError::Internal(e.to_string()))??;

    let plat_state = work.publish_states.get(platform).clone();
    state.broadcast(
        "publish.updated",
        json!({
            "workId": work.id,
            "platform": platform,
            "state": plat_state,
            "workStatus": work.status,
        }),
    );

    if let Some(report) = saved_report {
        state.broadcast("log.created", json!({ "report": report }));
    }

    Ok(Json(work))
}

async fn stream_work_asset(
    State(state): State<AppState>,
    AxumPath((id, kind)): AxumPath<(String, String)>,
    headers: HeaderMap,
) -> AppResult<Response> {
    let db = state.db.clone();
    let work = tokio::task::spawn_blocking(move || db.get_work(&id))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;

    let asset_path = resolve_work_asset_path(&work, &kind).await?;
    let range_header = headers.get(header::RANGE).and_then(|v| v.to_str().ok());
    stream_file_with_range(&asset_path, range_header).await
}

async fn upload_asset(
    State(state): State<AppState>,
    AxumPath((id, kind)): AxumPath<(String, String)>,
    req: Request,
) -> AppResult<Json<UploadAssetResponse>> {
    if !matches!(
        kind.as_str(),
        "video" | "cover_4x3" | "cover_landscape" | "cover_portrait"
    ) {
        return Err(AppError::BadRequest(format!(
            "Invalid asset kind '{kind}'. Expected video, cover_4x3, cover_landscape, or cover_portrait"
        )));
    }

    let content_type = req
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_lowercase();

    if !content_type.starts_with("multipart/form-data") {
        let bytes = Bytes::from_request(req, &state)
            .await
            .map_err(|e| AppError::BadRequest(format!("Invalid request body: {e}")))?;
        let payload: BindAssetJsonRequest = serde_json::from_slice(&bytes).map_err(|e| {
            AppError::BadRequest(format!(
                "Expected JSON {{\"localPath\": \"...\"}} or multipart/form-data: {e}"
            ))
        })?;

        let mode_override = match (payload.storage_mode, payload.copy) {
            (Some(mode), _) => Some(mode),
            (None, Some(true)) => Some(MediaStorageMode::Copy),
            (None, Some(false)) => Some(MediaStorageMode::Reference),
            (None, None) => None,
        };

        let res =
            import_and_bind_work_asset(&state, &id, &kind, &payload.local_path, mode_override, None)
                .await?;
        return Ok(Json(res));
    }

    // Multipart upload -> always archived into the structured managed media library folder
    let db_check = state.db.clone();
    let id_check = id.clone();
    let (existing_work, settings) = tokio::task::spawn_blocking(move || {
        let work = db_check.get_work(&id_check)?;
        let settings = db_check.get_settings()?;
        Ok::<_, AppError>((work, settings))
    })
    .await
    .map_err(|e| AppError::Internal(e.to_string()))??;

    let mut multipart = Multipart::from_request(req, &state)
        .await
        .map_err(|e| AppError::BadRequest(format!("Invalid multipart payload: {e}")))?;

    let root_dir = resolve_root_dir(&settings, &state.current_media_dir());
    let structure = settings.media_library.folder_structure;
    let work_media_dir = resolve_work_folder(&root_dir, structure, &existing_work);
    tokio::fs::create_dir_all(&work_media_dir).await?;

    let mut saved: Option<(PathBuf, String, u64)> = None;
    while let Some(mut field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::BadRequest(format!("Multipart stream error: {e}")))?
    {
        let field_name = field.name().unwrap_or("");
        let orig_name = field.file_name().map(|s| s.to_string());
        if field_name != "file" && orig_name.is_none() {
            continue;
        }

        let default_ext = if kind == "video" { "mp4" } else { "jpg" };
        let ext = sanitize_extension(orig_name.as_deref(), default_ext);
        let safe_filename = asset_filename(structure, &id, &kind, &ext);
        let dest_path = work_media_dir.join(&safe_filename);

        let mut out_file = tokio::fs::File::create(&dest_path).await?;
        let mut written: u64 = 0;
        while let Some(chunk) = field
            .chunk()
            .await
            .map_err(|e| AppError::BadRequest(format!("Error reading upload chunk: {e}")))?
        {
            out_file.write_all(&chunk).await?;
            written += chunk.len() as u64;
        }
        out_file.flush().await?;

        let display_name = orig_name.unwrap_or(safe_filename);
        saved = Some((dest_path, display_name, written));
        break;
    }

    let (final_path, file_name, size_bytes) = saved.ok_or_else(|| {
        AppError::BadRequest("No file field found in multipart upload".to_string())
    })?;

    let final_canon = tokio::fs::canonicalize(&final_path)
        .await
        .map(crate::media::strip_verbatim_prefix)
        .unwrap_or(final_path);
    let final_path_str = final_canon.to_string_lossy().to_string();

    let patch_common = match kind.as_str() {
        "video" => {
            let mut v_obj = json!({
                "localPath": final_path_str,
                "fileName": file_name,
                "sizeBytes": size_bytes
            });
            if settings.media_library.auto_probe_video {
                if let Ok(info) = probe_video(state.ffprobe_path.as_deref(), &final_path_str).await
                {
                    if let Some(m) = v_obj.as_object_mut() {
                        m.insert("durationSecs".to_string(), json!(info.duration_secs));
                        m.insert("width".to_string(), json!(info.width));
                        m.insert("height".to_string(), json!(info.height));
                        m.insert("fps".to_string(), json!(info.fps));
                        m.insert("sizeBytes".to_string(), json!(info.size_bytes));
                        m.insert("codec".to_string(), json!(info.codec));
                        m.insert("aspectRatio".to_string(), json!(info.aspect_ratio));
                    }
                }
            }
            json!({ "video": v_obj })
        }
        "cover_4x3" => json!({
            "covers": {
                "fourByThreePath": final_path_str
            }
        }),
        "cover_landscape" => json!({
            "covers": {
                "landscapePath": final_path_str
            }
        }),
        "cover_portrait" => json!({
            "covers": {
                "portraitPath": final_path_str
            }
        }),
        _ => unreachable!(),
    };

    let db = state.db.clone();
    let id_for_patch = id.clone();
    let updated_work = tokio::task::spawn_blocking(move || {
        db.patch_work(
            &id_for_patch,
            PatchWorkRequest {
                common: Some(patch_common),
                ..PatchWorkRequest::default()
            },
        )
    })
    .await
    .map_err(|e| AppError::Internal(e.to_string()))??;

    if settings.media_library.save_metadata_sidecar {
        let _ = write_work_sidecar(&work_media_dir, structure, &updated_work).await;
    }

    state.broadcast("work.updated", json!({ "work": updated_work }));

    let asset_url = format!("/api/v1/works/{id}/asset/{kind}");
    Ok(Json(UploadAssetResponse {
        work_id: id,
        kind,
        local_path: final_path_str.clone(),
        asset_url,
        size_bytes,
        work: updated_work,
        stored_path: final_path_str,
        original_path: None,
        storage_mode: MediaStorageMode::Copy,
        cloned_cow: false,
    }))
}

// ---------------- Templates ----------------

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct TemplatesQuery {
    #[serde(alias = "account_id")]
    account_id: Option<String>,
}

async fn list_templates(
    State(state): State<AppState>,
    Query(query): Query<TemplatesQuery>,
) -> AppResult<Json<Vec<crate::models::TemplatePreset>>> {
    let db = state.db.clone();
    let items = tokio::task::spawn_blocking(move || db.list_templates_scoped(query.account_id))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;
    Ok(Json(items))
}

async fn create_template(
    State(state): State<AppState>,
    Json(req): Json<CreateTemplateRequest>,
) -> AppResult<impl IntoResponse> {
    let db = state.db.clone();
    let tpl = tokio::task::spawn_blocking(move || db.create_template(req))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;
    Ok((StatusCode::CREATED, Json(tpl)))
}

async fn patch_template(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<PatchTemplateRequest>,
) -> AppResult<Json<crate::models::TemplatePreset>> {
    let db = state.db.clone();
    let tpl = tokio::task::spawn_blocking(move || db.patch_template(&id, req))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;
    Ok(Json(tpl))
}

async fn delete_template(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> AppResult<Json<DeleteResponse>> {
    let db = state.db.clone();
    let id_clone = id.clone();
    tokio::task::spawn_blocking(move || db.delete_template(&id_clone))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;
    Ok(Json(DeleteResponse { deleted: true, id }))
}

// ---------------- Fill Logs ----------------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LogsQuery {
    #[serde(alias = "account_id")]
    account_id: Option<String>,
    work_id: Option<String>,
    platform: Option<String>,
    limit: Option<usize>,
}

async fn list_logs(
    State(state): State<AppState>,
    Query(query): Query<LogsQuery>,
) -> AppResult<Json<Vec<FillReport>>> {
    let db = state.db.clone();
    let logs = tokio::task::spawn_blocking(move || {
        db.list_logs_scoped(query.account_id, query.work_id, query.platform, query.limit)
    })
    .await
    .map_err(|e| AppError::Internal(e.to_string()))??;
    Ok(Json(logs))
}

async fn create_log(
    State(state): State<AppState>,
    Json(report): Json<FillReport>,
) -> AppResult<impl IntoResponse> {
    let db = state.db.clone();
    let saved = tokio::task::spawn_blocking(move || db.create_log(report))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;

    state.broadcast("log.created", json!({ "report": saved }));
    Ok((StatusCode::CREATED, Json(saved)))
}

// ---------------- Settings ----------------

async fn get_settings(
    State(state): State<AppState>,
) -> AppResult<Json<crate::models::AppSettings>> {
    let db = state.db.clone();
    let settings = tokio::task::spawn_blocking(move || db.get_settings())
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;
    Ok(Json(settings))
}

async fn patch_settings(
    State(state): State<AppState>,
    Json(patch): Json<Value>,
) -> AppResult<Json<crate::models::AppSettings>> {
    let db = state.db.clone();
    let updated = tokio::task::spawn_blocking(move || db.patch_settings(patch))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;

    state.set_api_key(updated.api_key.clone());
    let resolved_dir = resolve_root_dir(&updated, &state.current_media_dir());
    state.set_media_dir(resolved_dir);

    Ok(Json(updated))
}

// ---------------- System Utilities ----------------

async fn system_reveal(Json(req): Json<RevealRequest>) -> AppResult<Json<RevealResponse>> {
    let resolved = reveal_in_finder(&req.path).await?;
    Ok(Json(RevealResponse {
        ok: true,
        path: resolved,
    }))
}

async fn system_probe_video(
    State(state): State<AppState>,
    Json(req): Json<ProbeVideoRequest>,
) -> AppResult<Json<crate::models::ProbeVideoResponse>> {
    let info = probe_video(state.ffprobe_path.as_deref(), &req.path).await?;
    Ok(Json(info))
}

async fn system_extract_frame(
    State(state): State<AppState>,
    Json(req): Json<ExtractFrameRequest>,
) -> AppResult<Json<crate::models::ExtractFrameResponse>> {
    let media_dir = state.current_media_dir();
    let mut res = extract_frame(
        state.ffmpeg_path.as_deref(),
        state.ffprobe_path.as_deref(),
        &req.video_path,
        req.timestamp_secs,
        req.orientation.as_deref(),
        &media_dir,
    )
    .await?;

    if let Some(work_id) = req
        .bind_to_work_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let kind = req
            .bind_kind
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| {
                match req.orientation.as_deref().map(|s| s.trim().to_lowercase()).as_deref() {
                    Some("four_by_three") | Some("4:3") | Some("4x3") => "cover_4x3",
                    Some("portrait") | Some("3:4") | Some("vertical") | Some("9:16") => {
                        "cover_portrait"
                    }
                    _ => "cover_landscape",
                }
            });
        let bound = import_and_bind_work_asset(
            &state,
            work_id,
            kind,
            &res.cover_path,
            Some(MediaStorageMode::Move),
            Some(false),
        )
        .await?;
        res.cover_path = bound.stored_path;
    }

    Ok(Json(res))
}

async fn system_media_stats(State(state): State<AppState>) -> AppResult<Json<MediaLibraryStats>> {
    let stats = compute_media_stats(&state).await?;
    Ok(Json(stats))
}

async fn system_open_dir(
    State(state): State<AppState>,
    body: Bytes,
) -> AppResult<Json<OpenDirResponse>> {
    let req: OpenDirRequest = if body.iter().all(|b| b.is_ascii_whitespace()) {
        OpenDirRequest::default()
    } else {
        serde_json::from_slice(&body)
            .map_err(|e| AppError::BadRequest(format!("Invalid JSON body: {e}")))?
    };

    let target = match req.path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(p) => expand_tilde_path(p),
        None => {
            let db = state.db.clone();
            let settings = tokio::task::spawn_blocking(move || db.get_settings())
                .await
                .map_err(|e| AppError::Internal(e.to_string()))??;
            resolve_root_dir(&settings, &state.current_media_dir())
        }
    };

    let opened = open_directory(&target).await?;
    Ok(Json(OpenDirResponse {
        ok: true,
        path: opened,
    }))
}

async fn system_pick_dir(body: Bytes) -> AppResult<Json<PickDirResponse>> {
    let req: PickDirRequest = if body.iter().all(|b| b.is_ascii_whitespace()) {
        PickDirRequest::default()
    } else {
        serde_json::from_slice(&body)
            .map_err(|e| AppError::BadRequest(format!("Invalid JSON body: {e}")))?
    };

    let picked = pick_directory(req.default_path.as_deref()).await?;
    Ok(Json(picked))
}

async fn system_migrate_media(
    State(state): State<AppState>,
    body: Bytes,
) -> AppResult<Json<MigrateMediaResponse>> {
    let req: MigrateMediaRequest = if body.iter().all(|b| b.is_ascii_whitespace()) {
        MigrateMediaRequest::default()
    } else {
        serde_json::from_slice(&body)
            .map_err(|e| AppError::BadRequest(format!("Invalid JSON body: {e}")))?
    };

    let summary = migrate_media_library(&state, req).await?;
    Ok(Json(summary))
}

async fn system_export_backup(State(state): State<AppState>) -> AppResult<Json<BackupBundle>> {
    let db = state.db.clone();
    let bundle = tokio::task::spawn_blocking(move || {
        let works = db.list_all_works()?;
        let templates = db.list_templates()?;
        let settings = db.get_settings()?;
        Ok::<_, AppError>(BackupBundle {
            version: "2.0".to_string(),
            exported_at: Utc::now().to_rfc3339(),
            works,
            templates,
            settings,
        })
    })
    .await
    .map_err(|e| AppError::Internal(e.to_string()))??;

    Ok(Json(bundle))
}

async fn system_import_backup(
    State(state): State<AppState>,
    Json(req): Json<ImportBackupRequest>,
) -> AppResult<Json<ImportBackupResponse>> {
    let db = state.db.clone();
    let (works_imported, templates_imported, updated_settings) =
        tokio::task::spawn_blocking(move || {
            let mut w_count = 0usize;
            if let Some(works) = req.works {
                for work in works {
                    db.upsert_work_exact(&work)?;
                    w_count += 1;
                }
            }

            let mut t_count = 0usize;
            if let Some(templates) = req.templates {
                for tpl in templates {
                    db.upsert_template_exact(&tpl)?;
                    t_count += 1;
                }
            }

            let updated_settings = match req.settings {
                Some(v) if v.is_object() => Some(db.patch_settings(v)?),
                _ => None,
            };

            Ok::<_, AppError>((w_count, t_count, updated_settings))
        })
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;

    let settings_updated = if let Some(settings) = updated_settings {
        state.set_api_key(settings.api_key.clone());
        let resolved_dir = resolve_root_dir(&settings, &state.current_media_dir());
        state.set_media_dir(resolved_dir);
        true
    } else {
        false
    };

    Ok(Json(ImportBackupResponse {
        works_imported,
        templates_imported,
        settings_updated,
    }))
}

// ---------------- Streamable HTTP MCP Endpoint (`POST /mcp`) ----------------

async fn mcp_http_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> AppResult<Response> {
    // Foreign origins are already refused by `origin_guard`. Requiring JSON also
    // means a browser can never reach this handler without a CORS preflight.
    if !is_json_content_type(&headers) {
        return Err(AppError::UnsupportedMediaType(
            "POST /mcp requires Content-Type: application/json".to_string(),
        ));
    }

    let db = state.db.clone();
    let settings = tokio::task::spawn_blocking(move || db.get_settings())
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;

    if !settings.mcp.http_enabled {
        return Err(AppError::ServiceUnavailable(
            "Streamable HTTP MCP endpoint is disabled in Settings (mcp.httpEnabled = false)"
                .to_string(),
        ));
    }

    let payload: Value = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(e) => {
            let err = jsonrpc_error(Value::Null, -32700, format!("Parse error: {e}"), None);
            return Ok((StatusCode::OK, Json(err)).into_response());
        }
    };

    let is_initialize = payload
        .get("method")
        .and_then(|v| v.as_str())
        .is_some_and(|m| m == "initialize");

    let session_id = headers
        .get("mcp-session-id")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            if is_initialize {
                Some(format!("cf-mcp-{}", Uuid::new_v4().simple()))
            } else {
                None
            }
        });

    match handle_mcp_payload(&state, payload).await {
        McpDispatchOutcome::Accepted => {
            let mut res = StatusCode::ACCEPTED.into_response();
            if let Some(ref sid) = session_id {
                if let Ok(hv) = HeaderValue::from_str(sid) {
                    res.headers_mut().insert(
                        header::HeaderName::from_static("mcp-session-id"),
                        hv,
                    );
                }
            }
            Ok(res)
        }
        McpDispatchOutcome::Response(resp_val) => {
            let mut res = (StatusCode::OK, Json(resp_val)).into_response();
            if let Some(ref sid) = session_id {
                if let Ok(hv) = HeaderValue::from_str(sid) {
                    res.headers_mut().insert(
                        header::HeaderName::from_static("mcp-session-id"),
                        hv,
                    );
                }
            }
            Ok(res)
        }
    }
}

async fn system_sync_external(
    State(state): State<AppState>,
    body: Bytes,
) -> AppResult<Json<crate::models::SyncExternalResponse>> {
    let override_config: Option<ExternalApiConfig> = if body.iter().all(|b| b.is_ascii_whitespace())
    {
        None
    } else {
        let val: Value = serde_json::from_slice(&body)
            .map_err(|e| AppError::BadRequest(format!("Invalid JSON body: {e}")))?;
        if let Some(cfg_val) = val.get("config").filter(|v| v.is_object()) {
            let cfg: ExternalApiConfig = serde_json::from_value(cfg_val.clone())
                .map_err(|e| AppError::BadRequest(format!("Invalid external API config: {e}")))?;
            if cfg.base_url.trim().is_empty() {
                None
            } else {
                Some(cfg)
            }
        } else if val
            .get("baseUrl")
            .and_then(|v| v.as_str())
            .is_some_and(|s| !s.trim().is_empty())
        {
            let cfg: ExternalApiConfig = serde_json::from_value(val)
                .map_err(|e| AppError::BadRequest(format!("Invalid external API config: {e}")))?;
            Some(cfg)
        } else {
            None
        }
    };

    let config = match override_config {
        Some(cfg) => cfg,
        None => {
            let db = state.db.clone();
            let settings = tokio::task::spawn_blocking(move || db.get_settings())
                .await
                .map_err(|e| AppError::Internal(e.to_string()))??;
            settings.external_api
        }
    };

    let (summary, touched) =
        sync_from_external_api(&state.http_client, &state.db, &config).await?;

    for (work, created) in touched {
        if created {
            state.broadcast("work.created", json!({ "work": work }));
        } else {
            state.broadcast("work.updated", json!({ "work": work }));
        }
    }

    Ok(Json(summary))
}

// ---------------- Multi-Account Workspaces & Chrome Profiles ----------------

async fn list_accounts(State(state): State<AppState>) -> AppResult<Json<Vec<Account>>> {
    let db = state.db.clone();
    let items = tokio::task::spawn_blocking(move || db.list_accounts())
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;
    Ok(Json(items))
}

async fn get_account(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> AppResult<Json<Account>> {
    let db = state.db.clone();
    let acc = tokio::task::spawn_blocking(move || db.get_account(&id))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;
    Ok(Json(acc))
}

async fn create_account(
    State(state): State<AppState>,
    Json(req): Json<CreateAccountRequest>,
) -> AppResult<impl IntoResponse> {
    let db = state.db.clone();
    let acc = tokio::task::spawn_blocking(move || db.create_account(req))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;
    state.broadcast("account.created", json!({ "account": acc }));
    Ok((StatusCode::CREATED, Json(acc)))
}

async fn patch_account(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<PatchAccountRequest>,
) -> AppResult<Json<Account>> {
    let db = state.db.clone();
    let acc = tokio::task::spawn_blocking(move || db.patch_account(&id, req))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;
    state.broadcast("account.updated", json!({ "account": acc }));
    Ok(Json(acc))
}

async fn delete_account(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> AppResult<Json<DeleteResponse>> {
    let db = state.db.clone();
    let id_clone = id.clone();
    tokio::task::spawn_blocking(move || db.delete_account(&id_clone))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;
    state.broadcast("account.deleted", json!({ "id": id }));
    Ok(Json(DeleteResponse { deleted: true, id }))
}

async fn list_chrome_profiles() -> AppResult<Json<Vec<DetectedChromeProfile>>> {
    let profiles = tokio::task::spawn_blocking(detect_chrome_profiles)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;
    Ok(Json(profiles))
}

async fn launch_account_browser(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<LaunchAccountBrowserRequest>,
) -> AppResult<Json<LaunchAccountBrowserResponse>> {
    let db = state.db.clone();
    let acc = tokio::task::spawn_blocking(move || db.get_account(&id))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;

    let urls = req.urls.unwrap_or_default();
    let open_pairing = req.open_pairing.unwrap_or(false);
    let port = state.port;
    let res = tokio::task::spawn_blocking(move || {
        launch_chrome_for_account(&acc, port, &urls, open_pairing)
    })
    .await
    .map_err(|e| AppError::Internal(e.to_string()))??;

    Ok(Json(res))
}

async fn list_extension_sessions(
    State(state): State<AppState>,
) -> Json<Vec<ConnectedExtensionSession>> {
    Json(state.list_extension_sessions())
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct PairQuery {
    #[serde(alias = "account_id")]
    account_id: Option<String>,
}

async fn pairing_page_handler(
    State(state): State<AppState>,
    Query(query): Query<PairQuery>,
) -> AppResult<Html<String>> {
    let target_id = query
        .account_id
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| DEFAULT_ACCOUNT_ID.to_string());
    let db = state.db.clone();
    let acc = tokio::task::spawn_blocking(move || {
        db.get_account(&target_id)
            .or_else(|_| db.get_account(DEFAULT_ACCOUNT_ID))
    })
    .await
    .map_err(|e| AppError::Internal(e.to_string()))??;

    let ext_dist = find_extension_dist_dir().map(|p| p.to_string_lossy().to_string());
    Ok(Html(render_pairing_html(
        &acc,
        state.port,
        ext_dist.as_deref(),
    )))
}

// ---------------- Serial Auto-Publish Queue ----------------

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct PublishJobsQuery {
    #[serde(alias = "account_id")]
    account_id: Option<String>,
    #[serde(alias = "work_id")]
    work_id: Option<String>,
    status: Option<String>,
    limit: Option<usize>,
}

async fn list_publish_jobs(
    State(state): State<AppState>,
    Query(query): Query<PublishJobsQuery>,
) -> AppResult<Json<Vec<PublishJob>>> {
    let db = state.db.clone();
    let jobs = tokio::task::spawn_blocking(move || {
        db.list_publish_jobs(query.account_id, query.work_id, query.status, query.limit)
    })
    .await
    .map_err(|e| AppError::Internal(e.to_string()))??;
    Ok(Json(jobs))
}

async fn enqueue_publish_jobs(
    State(state): State<AppState>,
    Json(req): Json<EnqueuePublishJobsRequest>,
) -> AppResult<impl IntoResponse> {
    let db = state.db.clone();
    let res: EnqueuePublishJobsResponse =
        tokio::task::spawn_blocking(move || db.enqueue_publish_jobs(req))
            .await
            .map_err(|e| AppError::Internal(e.to_string()))??;

    for job in &res.jobs {
        state.broadcast("job.created", json!({ "job": job }));
    }
    if !res.jobs.is_empty() {
        state.scheduler_notify.notify_one();
    }

    Ok((StatusCode::CREATED, Json(res)))
}

async fn cancel_publish_job(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> AppResult<Json<PublishJob>> {
    let db = state.db.clone();
    let job = tokio::task::spawn_blocking(move || db.cancel_publish_job(&id))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;
    state.broadcast("job.updated", json!({ "job": job }));
    state.scheduler_notify.notify_one();
    Ok(Json(job))
}

async fn retry_publish_job(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> AppResult<Json<PublishJob>> {
    let db = state.db.clone();
    let job = tokio::task::spawn_blocking(move || db.retry_or_resume_publish_job(&id, false))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;
    state.broadcast("job.updated", json!({ "job": job }));
    state.scheduler_notify.notify_one();
    Ok(Json(job))
}

async fn resume_publish_job(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> AppResult<Json<PublishJob>> {
    let db = state.db.clone();
    let job = tokio::task::spawn_blocking(move || db.retry_or_resume_publish_job(&id, true))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;
    state.broadcast("job.updated", json!({ "job": job }));
    state.scheduler_notify.notify_one();
    Ok(Json(job))
}

async fn delete_publish_job(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> AppResult<Json<DeleteResponse>> {
    let db = state.db.clone();
    let id_clone = id.clone();
    tokio::task::spawn_blocking(move || db.delete_publish_job(&id_clone))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;
    state.broadcast("job.deleted", json!({ "id": id }));
    state.scheduler_notify.notify_one();
    Ok(Json(DeleteResponse { deleted: true, id }))
}

async fn clear_finished_publish_jobs(
    State(state): State<AppState>,
    Json(req): Json<ClearFinishedJobsRequest>,
) -> AppResult<Json<Value>> {
    let db = state.db.clone();
    let deleted = tokio::task::spawn_blocking(move || db.clear_finished_publish_jobs(req.account_id))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;
    Ok(Json(json!({ "deleted": deleted })))
}

// ---------------- WebSocket ----------------

struct WsClientGuard {
    state: AppState,
    extension_client_id: Option<String>,
    direct_tx: mpsc::UnboundedSender<WsEvent>,
}

impl Drop for WsClientGuard {
    fn drop(&mut self) {
        let remaining = self
            .state
            .ws_clients
            .fetch_sub(1, Ordering::Relaxed)
            .saturating_sub(1);
        if let Some(ref cid) = self.extension_client_id {
            if !self.state.unregister_extension_session(cid, &self.direct_tx) {
                return;
            }
            self.state.broadcast(
                "extension.heartbeat",
                json!({
                    "clientId": cid,
                    "wsClients": remaining,
                    "disconnected": true
                }),
            );
        }
    }
}

async fn ws_handler(ws: WebSocketUpgrade, headers: HeaderMap, State(state): State<AppState>) -> Response {
    // Browsers set Origin on WebSocket handshakes. A web page cannot opt itself
    // into receiving private queries by claiming to be an extension.
    let extension_origin = headers.get(header::ORIGIN).is_none_or(|origin| {
        origin.as_bytes().starts_with(b"chrome-extension://")
    });
    ws.on_upgrade(move |socket| handle_ws_connection(socket, state, extension_origin))
}

async fn handle_incoming_job_progress(state: &AppState, payload: Value) {
    let Ok(update) = serde_json::from_value::<JobProgressUpdate>(payload) else {
        return;
    };
    let report_for_work = update.fill_report.clone();
    let db = state.db.clone();
    let updated_job = match tokio::task::spawn_blocking(move || db.update_publish_job_progress(update)).await {
        Ok(Ok(j)) => j,
        _ => return,
    };

    state.broadcast("job.updated", json!({ "job": updated_job }));

    // Mirror terminal publish/fill states back onto the Work record + Fill Logs
    if matches!(
        updated_job.status,
        PublishJobStatus::ReadyToPublish | PublishJobStatus::Published | PublishJobStatus::Failed
    ) {
        let publish_status = match updated_job.status {
            PublishJobStatus::Published => Some(PublishStatus::Published),
            PublishJobStatus::ReadyToPublish => Some(PublishStatus::Filled),
            PublishJobStatus::Failed => Some(PublishStatus::Failed),
            _ => None,
        };
        let db_work = state.db.clone();
        let work_id = updated_job.work_id.clone();
        let platform = updated_job.platform;
        let published_url = updated_job.published_url.clone();
        let last_error = updated_job.error_message.clone();
        if let Ok(Ok((work, saved_log))) = tokio::task::spawn_blocking(move || {
            db_work.update_publish_state(
                &work_id,
                platform,
                UpdatePublishStateRequest {
                    status: publish_status,
                    published_url: published_url.map(Some),
                    last_error: last_error.map(Some),
                    fill_report: report_for_work,
                    ..Default::default()
                },
            )
        })
        .await
        {
            state.broadcast("work.updated", json!({ "work": work }));
            if let Some(log) = saved_log {
                state.broadcast("log.created", json!({ "report": log }));
            }
        }
    }

    // Apply stagger delay ONLY for staggered-mode jobs that finished without cancellation
    if updated_job.status.is_terminal() {
        if updated_job.dispatch_mode == PublishDispatchMode::Staggered
            && updated_job.stagger_seconds > 0
            && updated_job.status != PublishJobStatus::Cancelled
        {
            let jitter = (Utc::now().timestamp_subsec_millis() % 5) as i64;
            let delay = i64::from(updated_job.stagger_seconds) + jitter;
            let db_stagger = state.db.clone();
            let acc_id = updated_job.account_id.clone();
            if let Ok(Ok(Some(staggered_next))) =
                tokio::task::spawn_blocking(move || {
                    db_stagger.set_next_queued_job_stagger(&acc_id, delay)
                })
                .await
            {
                state.broadcast("job.updated", json!({ "job": staggered_next }));
            }
        }
        state.scheduler_notify.notify_one();
    }
}

async fn handle_ws_connection(socket: WebSocket, state: AppState, extension_origin: bool) {
    state.ws_clients.fetch_add(1, Ordering::Relaxed);
    let (direct_tx, mut direct_rx) = mpsc::unbounded_channel::<WsEvent>();
    let mut guard = WsClientGuard {
        state: state.clone(),
        extension_client_id: None,
        direct_tx: direct_tx.clone(),
    };

    let mut rx = state.ws_tx.subscribe();
    let (mut sender, mut receiver) = socket.split();

    loop {
        tokio::select! {
            direct_evt = direct_rx.recv() => {
                match direct_evt {
                    Some(ws_event) => {
                        if let Ok(text) = serde_json::to_string(&ws_event) {
                            if sender.send(Message::Text(text.into())).await.is_err() {
                                break;
                            }
                        }
                    }
                    None => break,
                }
            }
            evt = rx.recv() => {
                match evt {
                    Ok(ws_event) => {
                        if let Ok(text) = serde_json::to_string(&ws_event) {
                            if sender.send(Message::Text(text.into())).await.is_err() {
                                break;
                            }
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                }
            }
            incoming = receiver.next() => {
                match incoming {
                    Some(Ok(Message::Text(text))) => {
                        if let Ok(mut val) = serde_json::from_str::<Value>(&text) {
                            let msg_type = val.get("type").and_then(|v| v.as_str()).unwrap_or("");
                            match msg_type {
                                "ping" => {
                                    let pong = WsEvent::new(
                                        "pong",
                                        json!({
                                            "wsClients": state.ws_clients.load(Ordering::Relaxed)
                                        }),
                                    );
                                    if let Ok(s) = serde_json::to_string(&pong) {
                                        let _ = sender.send(Message::Text(s.into())).await;
                                    }
                                }
                                "extension.hello" | "extension.heartbeat" => {
                                    let mut payload = val
                                        .get("payload")
                                        .cloned()
                                        .unwrap_or_else(|| json!({}));
                                    let client_id = payload
                                        .get("clientId")
                                        .and_then(|v| v.as_str())
                                        .map(|s| s.trim().to_string())
                                        .filter(|s| !s.is_empty())
                                        .unwrap_or_else(|| {
                                            guard
                                                .extension_client_id
                                                .clone()
                                                .unwrap_or_else(|| format!("ext-{}", &Uuid::new_v4().simple().to_string()[..8]))
                                        });
                                    let account_id = payload
                                        .get("accountId")
                                        .and_then(|v| v.as_str())
                                        .map(|s| s.to_string());
                                    let platform = payload
                                        .get("platform")
                                        .and_then(|v| v.as_str())
                                        .and_then(|s| PlatformId::from_str(s).ok());
                                    let url = payload
                                        .get("url")
                                        .and_then(|v| v.as_str())
                                        .map(|s| s.to_string());
                                    let ext_version = payload
                                        .get("extensionVersion")
                                        .and_then(|v| v.as_str())
                                        .map(|s| s.to_string());

                                    if let Some(prev_cid) = &guard.extension_client_id {
                                        if prev_cid != &client_id {
                                            state.unregister_extension_session(prev_cid, &direct_tx);
                                        }
                                    }
                                    guard.extension_client_id = Some(client_id.clone());

                                    if let Some(obj) = payload.as_object_mut() {
                                        obj.insert("clientId".to_string(), json!(client_id));
                                        obj.insert(
                                            "wsClients".to_string(),
                                            json!(state.ws_clients.load(Ordering::Relaxed)),
                                        );
                                    }
                                    let bilibili_query = extension_origin && payload["bilibiliQuery"] == true;
                                    state.broadcast("extension.heartbeat", payload);

                                    state.register_ws_session(
                                        client_id.clone(),
                                        account_id.clone(),
                                        platform,
                                        url,
                                        ext_version,
                                        direct_tx.clone(),
                                        bilibili_query,
                                    );
                                }
                                "bilibili.result" => {
                                    if let Some(client_id) = &guard.extension_client_id {
                                        state.resolve_bilibili_query(client_id, &direct_tx, &mut val["payload"]);
                                    }
                                }
                                "job.progress" => {
                                    let payload = val
                                        .get("payload")
                                        .cloned()
                                        .unwrap_or_else(|| json!({}));
                                    handle_incoming_job_progress(&state, payload).await;
                                }
                                _ => {}
                            }
                        }
                    }
                    Some(Ok(Message::Ping(data))) => {
                        if sender.send(Message::Pong(data)).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Err(_)) => break,
                    _ => {}
                }
            }
        }
    }
}
