use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use chrono::{DateTime, Utc};
use serde_json::{json, Value};
use tokio::process::Command;

use crate::error::{AppError, AppResult};
use crate::media::{find_binary, probe_video, sanitize_extension};
use crate::models::{
    expand_tilde_path, AppSettings, MediaFolderStructure, MediaLibraryStats, MediaStorageMode,
    MigrateMediaRequest, MigrateMediaResponse, PatchWorkRequest, PickDirResponse,
    UploadAssetResponse, Work,
};
use crate::state::AppState;

const MAX_TITLE_SEGMENT_CHARS: usize = 40;

pub fn sanitize_folder_segment(title: &str) -> String {
    let mut cleaned = String::with_capacity(title.len());
    let mut prev_space = false;

    for ch in title.trim().chars() {
        if ch.is_control()
            || matches!(
                ch,
                '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'
            )
        {
            if !prev_space && !cleaned.is_empty() {
                cleaned.push('_');
                prev_space = true;
            }
            continue;
        }
        if ch.is_whitespace() {
            if !prev_space && !cleaned.is_empty() {
                cleaned.push('_');
                prev_space = true;
            }
            continue;
        }
        cleaned.push(ch);
        prev_space = false;
    }

    let trimmed = cleaned.trim_matches(|c: char| c == '.' || c == '_' || c.is_whitespace());
    let truncated: String = trimmed.chars().take(MAX_TITLE_SEGMENT_CHARS).collect();
    let final_seg = truncated.trim_matches(|c: char| c == '.' || c == '_' || c.is_whitespace());

    if final_seg.is_empty() {
        "work".to_string()
    } else {
        final_seg.to_string()
    }
}

pub fn work_short_id(work_id: &str) -> String {
    let stripped = work_id.strip_prefix("work-").unwrap_or(work_id);
    let safe: String = stripped
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(8)
        .collect();
    if safe.is_empty() {
        "work".to_string()
    } else {
        safe
    }
}

pub fn work_year_month(created_at: &str) -> String {
    if let Ok(dt) = DateTime::parse_from_rfc3339(created_at) {
        return dt.format("%Y-%m").to_string();
    }
    Utc::now().format("%Y-%m").to_string()
}

pub fn resolve_root_dir(settings: &AppSettings, fallback: &Path) -> PathBuf {
    if !settings.media_library.root_dir.trim().is_empty() {
        expand_tilde_path(&settings.media_library.root_dir)
    } else if !settings.media_dir.trim().is_empty() {
        expand_tilde_path(&settings.media_dir)
    } else {
        fallback.to_path_buf()
    }
}

pub fn asset_filename(
    structure: MediaFolderStructure,
    work_id: &str,
    kind: &str,
    ext: &str,
) -> String {
    match structure {
        MediaFolderStructure::Flat => format!("{work_id}_{kind}.{ext}"),
        MediaFolderStructure::ByMonthWork | MediaFolderStructure::ByWork => {
            format!("{kind}.{ext}")
        }
    }
}

fn find_matching_subdir_sync(parent: &Path, prefix: &str) -> Option<PathBuf> {
    let entries = std::fs::read_dir(parent).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                if name.starts_with(prefix) {
                    return Some(path);
                }
            }
        }
    }
    None
}

/// Resolves the managed directory for a work under `root_dir` for the given `structure`.
/// If an existing folder with `{short_id}_` already exists at the exact structure level,
/// reuses it so title edits never split assets across multiple folders.
pub fn resolve_work_folder(
    root_dir: &Path,
    structure: MediaFolderStructure,
    work: &Work,
) -> PathBuf {
    match structure {
        MediaFolderStructure::Flat => root_dir.join("files"),
        MediaFolderStructure::ByMonthWork => {
            let ym = work_year_month(&work.created_at);
            let month_dir = root_dir.join("works").join(&ym);
            let prefix = format!("{}_", work_short_id(&work.id));
            if let Some(existing) = find_matching_subdir_sync(&month_dir, &prefix) {
                return existing;
            }
            let title_seg = sanitize_folder_segment(&work.common.title);
            month_dir.join(format!("{prefix}{title_seg}"))
        }
        MediaFolderStructure::ByWork => {
            let works_dir = root_dir.join("works");
            let prefix = format!("{}_", work_short_id(&work.id));
            if let Some(existing) = find_matching_subdir_sync(&works_dir, &prefix) {
                return existing;
            }
            let title_seg = sanitize_folder_segment(&work.common.title);
            works_dir.join(format!("{prefix}{title_seg}"))
        }
    }
}

pub fn find_existing_managed_folders(root_dir: &Path, work: &Work) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let prefix = format!("{}_", work_short_id(&work.id));

    let works_dir = root_dir.join("works");
    if works_dir.is_dir() {
        if let Ok(entries) = std::fs::read_dir(&works_dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if !p.is_dir() {
                    continue;
                }
                let Some(name) = p.file_name().and_then(|n| n.to_str()) else {
                    continue;
                };
                if name.starts_with(&prefix) {
                    found.push(p);
                } else if is_year_month_dir(name) {
                    if let Ok(month_entries) = std::fs::read_dir(&p) {
                        for m_entry in month_entries.flatten() {
                            let mp = m_entry.path();
                            if mp.is_dir() {
                                if let Some(mname) = mp.file_name().and_then(|n| n.to_str()) {
                                    if mname.starts_with(&prefix) {
                                        found.push(mp);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Also include legacy V1 `<root>/<work.id>` folder if it exists
    let legacy = root_dir.join(&work.id);
    if legacy.is_dir() {
        found.push(legacy);
    }

    found
}

fn is_year_month_dir(name: &str) -> bool {
    let bytes = name.as_bytes();
    bytes.len() == 7
        && bytes[4] == b'-'
        && bytes[0..4].iter().all(|b| b.is_ascii_digit())
        && bytes[5..7].iter().all(|b| b.is_ascii_digit())
}

/// Instant APFS copy-on-write clone on macOS (`cp -c`), falling back cleanly to regular copy.
/// Returns `Ok(true)` if APFS CoW clone succeeded, `Ok(false)` if standard copy was used.
pub async fn copy_file_cow(src: &Path, dst: &Path) -> AppResult<bool> {
    if let Some(parent) = dst.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }
    if dst.exists() {
        let _ = tokio::fs::remove_file(dst).await;
    }

    #[cfg(target_os = "macos")]
    {
        let output = Command::new("/bin/cp")
            .arg("-c")
            .arg(src)
            .arg(dst)
            .output()
            .await;

        if let Ok(out) = output {
            if out.status.success() && dst.exists() {
                return Ok(true);
            }
        }
        // Clean up any partial artifact before standard copy fallback
        let _ = tokio::fs::remove_file(dst).await;
    }

    tokio::fs::copy(src, dst).await?;
    Ok(false)
}

pub async fn write_work_sidecar(
    work_dir: &Path,
    structure: MediaFolderStructure,
    work: &Work,
) -> AppResult<PathBuf> {
    tokio::fs::create_dir_all(work_dir).await?;
    let sidecar_path = match structure {
        MediaFolderStructure::Flat => work_dir.join(format!("{}.meta.json", work.id)),
        MediaFolderStructure::ByMonthWork | MediaFolderStructure::ByWork => {
            work_dir.join("work.meta.json")
        }
    };
    let pretty = serde_json::to_string_pretty(work)
        .map_err(|e| AppError::Internal(format!("Failed to serialize work metadata sidecar: {e}")))?;
    tokio::fs::write(&sidecar_path, pretty).await?;
    Ok(sidecar_path)
}

pub async fn refresh_existing_sidecar_if_enabled(
    root_dir: &Path,
    settings: &AppSettings,
    work: &Work,
) {
    if !settings.media_library.save_metadata_sidecar {
        return;
    }
    match settings.media_library.folder_structure {
        MediaFolderStructure::Flat => {
            let files_dir = root_dir.join("files");
            if files_dir.is_dir() {
                let prefix = format!("{}_", work.id);
                let has_asset = std::fs::read_dir(&files_dir)
                    .ok()
                    .map(|entries| {
                        entries.flatten().any(|e| {
                            e.file_name()
                                .to_str()
                                .is_some_and(|n| n.starts_with(&prefix))
                        })
                    })
                    .unwrap_or(false);
                if has_asset {
                    let _ = write_work_sidecar(&files_dir, MediaFolderStructure::Flat, work).await;
                }
            }
        }
        structure => {
            let existing = find_existing_managed_folders(root_dir, work);
            for dir in existing {
                if dir.is_dir() {
                    let _ = write_work_sidecar(&dir, structure, work).await;
                }
            }
        }
    }
}

#[derive(Debug, Clone)]
pub struct ImportedAsset {
    pub stored_path: PathBuf,
    pub original_path: Option<String>,
    pub file_name: String,
    pub size_bytes: u64,
    pub storage_mode: MediaStorageMode,
    pub cloned_cow: bool,
    pub work_dir: PathBuf,
}

pub async fn import_local_asset(
    root_dir: &Path,
    settings: &AppSettings,
    work: &Work,
    kind: &str,
    src_path: &str,
    mode_override: Option<MediaStorageMode>,
) -> AppResult<ImportedAsset> {
    if !matches!(kind, "video" | "cover_4x3" | "cover_landscape" | "cover_portrait") {
        return Err(AppError::BadRequest(format!(
            "Invalid asset kind '{kind}'. Expected video, cover_4x3, cover_landscape, or cover_portrait"
        )));
    }

    let trimmed = src_path.trim();
    if trimmed.is_empty() {
        return Err(AppError::BadRequest("localPath is required".to_string()));
    }

    let expanded = expand_tilde_path(trimmed);
    let src_canon = tokio::fs::canonicalize(&expanded)
        .await
        .map_err(|_| AppError::NotFound(format!("Local asset file not found: {trimmed}")))?;
    let meta = tokio::fs::metadata(&src_canon).await?;
    if !meta.is_file() {
        return Err(AppError::BadRequest(
            "localPath must point to a regular file".to_string(),
        ));
    }

    let orig_name = src_canon
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("asset")
        .to_string();
    let orig_path_str = src_canon.to_string_lossy().to_string();
    let effective_mode = mode_override.unwrap_or(settings.media_library.storage_mode);

    if effective_mode == MediaStorageMode::Reference {
        return Ok(ImportedAsset {
            stored_path: src_canon,
            original_path: Some(orig_path_str),
            file_name: orig_name,
            size_bytes: meta.len(),
            storage_mode: MediaStorageMode::Reference,
            cloned_cow: false,
            work_dir: root_dir.to_path_buf(),
        });
    }

    let default_ext = if kind == "video" { "mp4" } else { "jpg" };
    let ext = sanitize_extension(Some(&orig_name), default_ext);
    let structure = settings.media_library.folder_structure;
    let work_dir = resolve_work_folder(root_dir, structure, work);
    tokio::fs::create_dir_all(&work_dir).await?;
    let work_dir_canon = tokio::fs::canonicalize(&work_dir)
        .await
        .unwrap_or_else(|_| work_dir.clone());

    let dest_name = asset_filename(structure, &work.id, kind, &ext);
    let dest_path = work_dir_canon.join(&dest_name);

    // Idempotent check 1: exact same canonical file
    if dest_path.exists() {
        if let Ok(dest_canon) = tokio::fs::canonicalize(&dest_path).await {
            if dest_canon == src_canon {
                return Ok(ImportedAsset {
                    stored_path: dest_canon,
                    original_path: Some(orig_path_str),
                    file_name: orig_name,
                    size_bytes: meta.len(),
                    storage_mode: effective_mode,
                    cloned_cow: false,
                    work_dir: work_dir_canon,
                });
            }
        }
    }

    // Idempotent check 2: already inside this exact work folder with matching asset stem
    if structure != MediaFolderStructure::Flat
        && src_canon.parent() == Some(work_dir_canon.as_path())
        && src_canon.file_stem() == Some(OsStr::new(kind))
    {
        return Ok(ImportedAsset {
            stored_path: src_canon,
            original_path: Some(orig_path_str),
            file_name: orig_name,
            size_bytes: meta.len(),
            storage_mode: effective_mode,
            cloned_cow: false,
            work_dir: work_dir_canon,
        });
    }

    let cloned_cow = match effective_mode {
        MediaStorageMode::Copy => copy_file_cow(&src_canon, &dest_path).await?,
        MediaStorageMode::Move => {
            if dest_path.exists() {
                let _ = tokio::fs::remove_file(&dest_path).await;
            }
            match tokio::fs::rename(&src_canon, &dest_path).await {
                Ok(()) => false,
                Err(_) => {
                    let cow = copy_file_cow(&src_canon, &dest_path).await?;
                    tokio::fs::remove_file(&src_canon).await?;
                    cow
                }
            }
        }
        MediaStorageMode::Reference => unreachable!(),
    };

    let stored_canon = tokio::fs::canonicalize(&dest_path)
        .await
        .map(crate::media::strip_verbatim_prefix)
        .unwrap_or(dest_path);
    let stored_len = tokio::fs::metadata(&stored_canon)
        .await
        .map(|m| m.len())
        .unwrap_or(meta.len());

    Ok(ImportedAsset {
        stored_path: stored_canon,
        original_path: Some(orig_path_str),
        file_name: orig_name,
        size_bytes: stored_len,
        storage_mode: effective_mode,
        cloned_cow,
        work_dir: work_dir_canon,
    })
}

/// Imports a local file into the managed media library, probes video metadata if configured,
/// updates the Work in SQLite, writes `work.meta.json` sidecar if enabled, and broadcasts `work.updated`.
pub async fn import_and_bind_work_asset(
    state: &AppState,
    work_id: &str,
    kind: &str,
    local_path: &str,
    mode_override: Option<MediaStorageMode>,
    auto_probe_override: Option<bool>,
) -> AppResult<UploadAssetResponse> {
    let db = state.db.clone();
    let wid = work_id.to_string();
    let (work, settings) = tokio::task::spawn_blocking(move || {
        let work = db.get_work(&wid)?;
        let settings = db.get_settings()?;
        Ok::<_, AppError>((work, settings))
    })
    .await
    .map_err(|e| AppError::Internal(e.to_string()))??;

    let root_dir = resolve_root_dir(&settings, &state.current_media_dir());
    let imported =
        import_local_asset(&root_dir, &settings, &work, kind, local_path, mode_override).await?;

    let final_path_str = imported.stored_path.to_string_lossy().to_string();
    let should_probe =
        auto_probe_override.unwrap_or(settings.media_library.auto_probe_video) && kind == "video";

    let patch_common = match kind {
        "video" => {
            let mut video_obj = json!({
                "localPath": final_path_str,
                "fileName": imported.file_name,
                "sizeBytes": imported.size_bytes
            });
            if should_probe {
                if let Ok(info) = probe_video(state.ffprobe_path.as_deref(), &final_path_str).await
                {
                    if let Some(map) = video_obj.as_object_mut() {
                        map.insert("durationSecs".to_string(), json!(info.duration_secs));
                        map.insert("width".to_string(), json!(info.width));
                        map.insert("height".to_string(), json!(info.height));
                        map.insert("fps".to_string(), json!(info.fps));
                        map.insert("sizeBytes".to_string(), json!(info.size_bytes));
                        map.insert("codec".to_string(), json!(info.codec));
                        map.insert("aspectRatio".to_string(), json!(info.aspect_ratio));
                    }
                }
            }
            json!({ "video": video_obj })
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
        _ => {
            return Err(AppError::BadRequest(format!(
                "Invalid asset kind '{kind}'"
            )))
        }
    };

    let db2 = state.db.clone();
    let wid2 = work_id.to_string();
    let updated_work = tokio::task::spawn_blocking(move || {
        db2.patch_work(
            &wid2,
            PatchWorkRequest {
                common: Some(patch_common),
                ..PatchWorkRequest::default()
            },
        )
    })
    .await
    .map_err(|e| AppError::Internal(e.to_string()))??;

    if settings.media_library.save_metadata_sidecar
        && imported.storage_mode != MediaStorageMode::Reference
    {
        let _ = write_work_sidecar(
            &imported.work_dir,
            settings.media_library.folder_structure,
            &updated_work,
        )
        .await;
    }

    state.broadcast("work.updated", json!({ "work": updated_work }));

    let asset_url = format!("/api/v1/works/{work_id}/asset/{kind}");
    Ok(UploadAssetResponse {
        work_id: work_id.to_string(),
        kind: kind.to_string(),
        local_path: final_path_str.clone(),
        asset_url,
        size_bytes: imported.size_bytes,
        work: updated_work,
        stored_path: final_path_str,
        original_path: imported.original_path,
        storage_mode: imported.storage_mode,
        cloned_cow: imported.cloned_cow,
    })
}

/// Automatically imports existing local files provided on `create_work` or `patch_work`
/// when `storageMode != Reference` and the file resides outside `mediaLibrary.rootDir`.
/// Silently skips non-existent or remote paths so drafts and unit tests never break.
pub async fn auto_import_work_assets_if_needed(state: &AppState, work: Work) -> AppResult<Work> {
    let db = state.db.clone();
    let settings = tokio::task::spawn_blocking(move || db.get_settings())
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;

    let root_dir = resolve_root_dir(&settings, &state.current_media_dir());

    if settings.media_library.storage_mode == MediaStorageMode::Reference {
        refresh_existing_sidecar_if_enabled(&root_dir, &settings, &work).await;
        return Ok(work);
    }

    let _ = tokio::fs::create_dir_all(&root_dir).await;
    let canon_root = tokio::fs::canonicalize(&root_dir)
        .await
        .unwrap_or_else(|_| root_dir.clone());

    let mut patch_map = serde_json::Map::new();
    let mut touched_work_dir: Option<PathBuf> = None;

    // 1. Video
    let video_path = work.common.video.local_path.trim().to_string();
    if !video_path.is_empty()
        && !video_path.starts_with("http://")
        && !video_path.starts_with("https://")
    {
        if let Ok(canon_src) = tokio::fs::canonicalize(expand_tilde_path(&video_path)).await {
            if tokio::fs::metadata(&canon_src)
                .await
                .map(|m| m.is_file())
                .unwrap_or(false)
                && !canon_src.starts_with(&canon_root)
            {
                if let Ok(imported) =
                    import_local_asset(&root_dir, &settings, &work, "video", &video_path, None)
                        .await
                {
                    let stored_str = imported.stored_path.to_string_lossy().to_string();
                    let mut v_obj = json!({
                        "localPath": stored_str,
                        "fileName": imported.file_name,
                        "sizeBytes": imported.size_bytes,
                    });
                    if settings.media_library.auto_probe_video
                        && work.common.video.duration_secs.is_none()
                    {
                        if let Ok(info) =
                            probe_video(state.ffprobe_path.as_deref(), &stored_str).await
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
                    patch_map.insert("video".to_string(), v_obj);
                    touched_work_dir = Some(imported.work_dir);
                }
            }
        }
    }

    // 2. Covers
    let mut covers_map = serde_json::Map::new();
    for (kind, field_name, opt_path) in [
        (
            "cover_4x3",
            "fourByThreePath",
            work.common.covers.four_by_three_path.as_deref(),
        ),
        (
            "cover_landscape",
            "landscapePath",
            work.common.covers.landscape_path.as_deref(),
        ),
        (
            "cover_portrait",
            "portraitPath",
            work.common.covers.portrait_path.as_deref(),
        ),
    ] {
        let Some(raw) = opt_path.map(str::trim).filter(|s| !s.is_empty()) else {
            continue;
        };
        if raw.starts_with("http://") || raw.starts_with("https://") {
            continue;
        }
        if let Ok(canon_src) = tokio::fs::canonicalize(expand_tilde_path(raw)).await {
            if tokio::fs::metadata(&canon_src)
                .await
                .map(|m| m.is_file())
                .unwrap_or(false)
                && !canon_src.starts_with(&canon_root)
            {
                if let Ok(imported) =
                    import_local_asset(&root_dir, &settings, &work, kind, raw, None).await
                {
                    let stored_str = imported.stored_path.to_string_lossy().to_string();
                    covers_map.insert(field_name.to_string(), json!(stored_str));
                    touched_work_dir = Some(imported.work_dir);
                }
            }
        }
    }
    if !covers_map.is_empty() {
        patch_map.insert("covers".to_string(), Value::Object(covers_map));
    }

    if patch_map.is_empty() {
        refresh_existing_sidecar_if_enabled(&root_dir, &settings, &work).await;
        return Ok(work);
    }

    let db2 = state.db.clone();
    let wid = work.id.clone();
    let updated = tokio::task::spawn_blocking(move || {
        db2.patch_work(
            &wid,
            PatchWorkRequest {
                common: Some(Value::Object(patch_map)),
                ..PatchWorkRequest::default()
            },
        )
    })
    .await
    .map_err(|e| AppError::Internal(e.to_string()))??;

    if settings.media_library.save_metadata_sidecar {
        if let Some(dir) = touched_work_dir {
            let _ =
                write_work_sidecar(&dir, settings.media_library.folder_structure, &updated).await;
        }
    }

    Ok(updated)
}

/// Safely removes ONLY the managed folder/files belonging to `work` strictly inside `root_dir`.
/// Never deletes `root_dir`, `works/`, `files/`, or any path outside `root_dir`.
pub async fn cleanup_work_media(root_dir: &Path, work: &Work) -> AppResult<usize> {
    let Ok(canon_root) = tokio::fs::canonicalize(root_dir).await else {
        return Ok(0);
    };
    let mut removed_count = 0usize;

    // 1. Remove structured work folders (ByMonthWork, ByWork, legacy <root>/<work.id>)
    let folders = find_existing_managed_folders(&canon_root, work);
    let works_root = canon_root.join("works");
    let files_root = canon_root.join("files");

    for folder in folders {
        let Ok(canon_folder) = tokio::fs::canonicalize(&folder).await else {
            continue;
        };
        // Strict containment guard: must be strictly inside canon_root and NOT root/works/files
        if !canon_folder.starts_with(&canon_root)
            || canon_folder == canon_root
            || canon_folder == works_root
            || canon_folder == files_root
        {
            continue;
        }
        // Never delete a bare YYYY-MM month container directory
        if canon_folder.parent() == Some(works_root.as_path())
            && canon_folder
                .file_name()
                .and_then(|n| n.to_str())
                .is_some_and(is_year_month_dir)
        {
            continue;
        }

        let parent_dir = canon_folder.parent().map(|p| p.to_path_buf());
        if tokio::fs::remove_dir_all(&canon_folder).await.is_ok() {
            removed_count += 1;

            // Tidy up empty YYYY-MM parent folder if strictly inside works/
            if let Some(parent) = parent_dir {
                if parent.parent() == Some(works_root.as_path())
                    && parent
                        .file_name()
                        .and_then(|n| n.to_str())
                        .is_some_and(is_year_month_dir)
                {
                    if let Ok(mut rd) = tokio::fs::read_dir(&parent).await {
                        if rd.next_entry().await.ok().flatten().is_none() {
                            let _ = tokio::fs::remove_dir(&parent).await;
                        }
                    }
                }
            }
        }
    }

    // 2. Remove flat-mode files belonging solely to this work inside `<root>/files/`
    if files_root.is_dir() {
        let asset_prefix = format!("{}_", work.id);
        let sidecar_name = format!("{}.meta.json", work.id);
        if let Ok(mut rd) = tokio::fs::read_dir(&files_root).await {
            while let Ok(Some(entry)) = rd.next_entry().await {
                let path = entry.path();
                let Some(fname) = path.file_name().and_then(|n| n.to_str()) else {
                    continue;
                };
                if fname.starts_with(&asset_prefix) || fname == sidecar_name {
                    if let Ok(canon_file) = tokio::fs::canonicalize(&path).await {
                        if canon_file.starts_with(&files_root)
                            && canon_file != files_root
                            && tokio::fs::metadata(&canon_file)
                                .await
                                .map(|m| m.is_file())
                                .unwrap_or(false)
                            && tokio::fs::remove_file(&canon_file).await.is_ok()
                        {
                            removed_count += 1;
                        }
                    }
                }
            }
        }
    }

    Ok(removed_count)
}

fn is_video_ext(ext: &str) -> bool {
    matches!(
        ext,
        "mp4" | "mov" | "m4v" | "webm" | "mkv" | "avi" | "flv" | "ts" | "mts"
    )
}

fn is_image_ext(ext: &str) -> bool {
    matches!(ext, "jpg" | "jpeg" | "png" | "webp" | "gif" | "bmp" | "heic")
}

pub fn find_mcp_binary() -> Option<String> {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let sibling = dir.join("creatorflow-mcp");
            if sibling.is_file() {
                return Some(sibling.to_string_lossy().to_string());
            }
            // Inside CreatorFlow.app/Contents/MacOS/creatorflow -> check target/release/creatorflow-mcp
            if let Some(bundle_root) = dir.parent().and_then(|p| p.parent()).and_then(|p| p.parent())
            {
                for candidate in [
                    bundle_root.join("creatorflow-mcp"),
                    bundle_root.parent().map(|p| p.join("creatorflow-mcp")).unwrap_or_default(),
                    bundle_root
                        .parent()
                        .and_then(|p| p.parent())
                        .map(|p| p.join("creatorflow-mcp"))
                        .unwrap_or_default(),
                ] {
                    if candidate.is_file() {
                        return Some(candidate.to_string_lossy().to_string());
                    }
                }
            }
        }
    }

    let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
    for candidate in [
        manifest_dir.join("target/release/creatorflow-mcp"),
        manifest_dir.join("target/debug/creatorflow-mcp"),
    ] {
        if candidate.is_file() {
            return Some(candidate.to_string_lossy().to_string());
        }
    }

    find_binary("creatorflow-mcp").map(|p| p.to_string_lossy().to_string())
}

pub fn compute_media_stats_sync(
    root_dir: &Path,
    db_path: &Path,
    port: u16,
) -> MediaLibraryStats {
    let exists = root_dir.exists();
    let mut total_bytes = 0u64;
    let mut video_count = 0usize;
    let mut cover_count = 0usize;
    let mut work_folder_count = 0usize;

    if exists && root_dir.is_dir() {
        let works_dir = root_dir.join("works");
        if works_dir.is_dir() {
            if let Ok(entries) = std::fs::read_dir(&works_dir) {
                for entry in entries.flatten() {
                    let p = entry.path();
                    if !p.is_dir() {
                        continue;
                    }
                    let Some(name) = p.file_name().and_then(|n| n.to_str()) else {
                        continue;
                    };
                    if is_year_month_dir(name) {
                        if let Ok(month_entries) = std::fs::read_dir(&p) {
                            for me in month_entries.flatten() {
                                if me.path().is_dir() {
                                    work_folder_count += 1;
                                }
                            }
                        }
                    } else {
                        work_folder_count += 1;
                    }
                }
            }
        }

        // Count legacy V1 `<root>/work-*` folders as well
        if let Ok(top_entries) = std::fs::read_dir(root_dir) {
            for entry in top_entries.flatten() {
                let p = entry.path();
                if p.is_dir() {
                    if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
                        if name.starts_with("work-") {
                            work_folder_count += 1;
                        }
                    }
                }
            }
        }

        // Safe iterative traversal avoiding symlink loops
        let mut stack = vec![root_dir.to_path_buf()];
        while let Some(dir) = stack.pop() {
            let Ok(entries) = std::fs::read_dir(&dir) else {
                continue;
            };
            for entry in entries.flatten() {
                let Ok(ft) = entry.file_type() else {
                    continue;
                };
                if ft.is_symlink() {
                    continue;
                }
                let path = entry.path();
                if ft.is_dir() {
                    stack.push(path);
                } else if ft.is_file() {
                    if let Ok(meta) = entry.metadata() {
                        total_bytes = total_bytes.saturating_add(meta.len());
                    }
                    if let Some(ext) = path
                        .extension()
                        .and_then(|e| e.to_str())
                        .map(|s| s.to_lowercase())
                    {
                        if is_video_ext(&ext) {
                            video_count += 1;
                        } else if is_image_ext(&ext) {
                            cover_count += 1;
                        }
                    }
                }
            }
        }
    }

    let db_bytes = std::fs::metadata(db_path).map(|m| m.len()).unwrap_or(0);

    MediaLibraryStats {
        root_dir: root_dir.to_string_lossy().to_string(),
        exists,
        total_bytes,
        video_count,
        cover_count,
        work_folder_count,
        db_bytes,
        db_path: db_path.to_string_lossy().to_string(),
        mcp_binary_path: find_mcp_binary(),
        mcp_http_url: format!("http://127.0.0.1:{port}/mcp"),
    }
}

pub async fn compute_media_stats(state: &AppState) -> AppResult<MediaLibraryStats> {
    let db = state.db.clone();
    let settings = tokio::task::spawn_blocking(move || db.get_settings())
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;
    let root_dir = resolve_root_dir(&settings, &state.current_media_dir());
    let db_path = state.db_path.clone();
    let port = state.port;

    tokio::task::spawn_blocking(move || compute_media_stats_sync(&root_dir, &db_path, port))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))
}

pub async fn open_directory(path: &Path) -> AppResult<String> {
    tokio::fs::create_dir_all(path).await?;
    let canonical = tokio::fs::canonicalize(path)
        .await
        .unwrap_or_else(|_| path.to_path_buf());

    #[cfg(target_os = "macos")]
    {
        let status = Command::new("open")
            .arg(&canonical)
            .status()
            .await
            .map_err(|e| AppError::Internal(format!("Failed to open directory in Finder: {e}")))?;
        if !status.success() {
            return Err(AppError::Internal(format!(
                "open exited with status: {status}"
            )));
        }
    }

    #[cfg(target_os = "windows")]
    {
        // explorer.exe exits with code 1 even on success; only a spawn failure is an error
        Command::new("explorer")
            .arg(crate::media::strip_verbatim_prefix(canonical.clone()))
            .status()
            .await
            .map_err(|e| AppError::Internal(format!("Failed to open Explorer: {e}")))?;
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let status = Command::new("xdg-open")
            .arg(&canonical)
            .status()
            .await
            .map_err(|e| AppError::Internal(format!("Failed to open directory: {e}")))?;
        if !status.success() {
            return Err(AppError::Internal(format!(
                "xdg-open exited with status: {status}"
            )));
        }
    }

    Ok(crate::media::strip_verbatim_prefix(canonical).to_string_lossy().to_string())
}

pub async fn pick_directory(default_path: Option<&str>) -> AppResult<PickDirResponse> {
    #[cfg(target_os = "macos")]
    {
        let mut cmd = Command::new("osascript");
        cmd.args([
            "-e",
            "on run argv",
            "-e",
            "try",
            "-e",
            "if (count of argv) > 0 then",
            "-e",
            "return POSIX path of (choose folder with prompt \"选择 CreatorFlow 默认媒体库目录\" default location (POSIX file (item 1 of argv)))",
            "-e",
            "else",
            "-e",
            "return POSIX path of (choose folder with prompt \"选择 CreatorFlow 默认媒体库目录\")",
            "-e",
            "end if",
            "-e",
            "on error number -128",
            "-e",
            "return \"\"",
            "-e",
            "end try",
            "-e",
            "end run",
        ]);

        if let Some(raw) = default_path.map(str::trim).filter(|s| !s.is_empty()) {
            let expanded = expand_tilde_path(raw);
            if expanded.is_dir() {
                cmd.arg("--").arg(expanded);
            }
        }

        let output = cmd
            .output()
            .await
            .map_err(|e| AppError::Internal(format!("Failed to launch folder picker: {e}")))?;

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(AppError::Internal(format!(
                "Folder picker failed: {stderr}"
            )));
        }

        let selected = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if selected.is_empty() {
            return Ok(PickDirResponse {
                cancelled: true,
                path: None,
            });
        }

        let normalized = if selected.len() > 1 {
            selected.trim_end_matches('/').to_string()
        } else {
            selected
        };
        Ok(PickDirResponse {
            cancelled: false,
            path: Some(normalized),
        })
    }

    #[cfg(target_os = "windows")]
    {
        let start_dir = default_path
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(expand_tilde_path)
            .filter(|p| p.is_dir());
        let picked = tokio::task::spawn_blocking(move || {
            let mut dialog = rfd::FileDialog::new().set_title("选择 CreatorFlow 默认媒体库目录");
            if let Some(dir) = start_dir {
                dialog = dialog.set_directory(dir);
            }
            dialog.pick_folder()
        })
        .await
        .map_err(|e| AppError::Internal(format!("Failed to launch folder picker: {e}")))?;
        Ok(match picked {
            Some(dir) => PickDirResponse {
                cancelled: false,
                path: Some(dir.to_string_lossy().to_string()),
            },
            None => PickDirResponse {
                cancelled: true,
                path: None,
            },
        })
    }

    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    {
        let _ = default_path;
        Ok(PickDirResponse {
            cancelled: true,
            path: None,
        })
    }
}

pub async fn migrate_media_library(
    state: &AppState,
    req: MigrateMediaRequest,
) -> AppResult<MigrateMediaResponse> {
    // 1. Update rootDir in settings if targetDir was specified
    let settings = if let Some(target_raw) = req
        .target_dir
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let expanded = expand_tilde_path(target_raw);
        tokio::fs::create_dir_all(&expanded).await?;
        let resolved_str = expanded.to_string_lossy().to_string();
        let db = state.db.clone();
        let patch = json!({
            "mediaDir": resolved_str,
            "mediaLibrary": {
                "rootDir": resolved_str
            }
        });
        let updated = tokio::task::spawn_blocking(move || db.patch_settings(patch))
            .await
            .map_err(|e| AppError::Internal(e.to_string()))??;
        state.set_media_dir(expanded);
        updated
    } else {
        let db = state.db.clone();
        tokio::task::spawn_blocking(move || db.get_settings())
            .await
            .map_err(|e| AppError::Internal(e.to_string()))??
    };

    let root_dir = resolve_root_dir(&settings, &state.current_media_dir());
    tokio::fs::create_dir_all(&root_dir).await?;

    // If user explicitly requests migration without specifying mode while currently in Reference mode,
    // default to non-destructive Copy so migration actually organizes files into the managed library.
    let effective_mode = req.storage_mode.unwrap_or_else(|| {
        if settings.media_library.storage_mode == MediaStorageMode::Reference {
            MediaStorageMode::Copy
        } else {
            settings.media_library.storage_mode
        }
    });

    let db = state.db.clone();
    let works = tokio::task::spawn_blocking(move || db.list_all_works())
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;

    let mut migrated_works = 0usize;
    let mut migrated_files = 0usize;
    let mut skipped = 0usize;
    let mut errors = Vec::new();

    for work in works {
        let mut patch_map = serde_json::Map::new();
        let mut covers_map = serde_json::Map::new();
        let mut work_dir_for_sidecar: Option<PathBuf> = None;

        // Check video
        let v_path = work.common.video.local_path.trim().to_string();
        if !v_path.is_empty() && !v_path.starts_with("http://") && !v_path.starts_with("https://") {
            let expanded = expand_tilde_path(&v_path);
            if expanded.is_file() {
                let expected_dir = resolve_work_folder(
                    &root_dir,
                    settings.media_library.folder_structure,
                    &work,
                );
                let already_in_place = is_already_in_target_dir(&expanded, &expected_dir).await;
                if already_in_place || effective_mode == MediaStorageMode::Reference {
                    skipped += 1;
                    work_dir_for_sidecar = Some(expected_dir);
                } else {
                    match import_local_asset(
                        &root_dir,
                        &settings,
                        &work,
                        "video",
                        &v_path,
                        Some(effective_mode),
                    )
                    .await
                    {
                        Ok(imported) => {
                            let stored_str = imported.stored_path.to_string_lossy().to_string();
                            patch_map.insert(
                                "video".to_string(),
                                json!({
                                    "localPath": stored_str,
                                    "fileName": imported.file_name,
                                    "sizeBytes": imported.size_bytes
                                }),
                            );
                            work_dir_for_sidecar = Some(imported.work_dir);
                            migrated_files += 1;
                        }
                        Err(e) => errors.push(format!("{}: video: {e}", work.id)),
                    }
                }
            }
        }

        // Check covers
        for (kind, field, opt_p) in [
            (
                "cover_4x3",
                "fourByThreePath",
                work.common.covers.four_by_three_path.as_deref(),
            ),
            (
                "cover_landscape",
                "landscapePath",
                work.common.covers.landscape_path.as_deref(),
            ),
            (
                "cover_portrait",
                "portraitPath",
                work.common.covers.portrait_path.as_deref(),
            ),
        ] {
            let Some(raw) = opt_p.map(str::trim).filter(|s| !s.is_empty()) else {
                continue;
            };
            if raw.starts_with("http://") || raw.starts_with("https://") {
                continue;
            }
            let expanded = expand_tilde_path(raw);
            if !expanded.is_file() {
                continue;
            }
            let expected_dir = resolve_work_folder(
                &root_dir,
                settings.media_library.folder_structure,
                &work,
            );
            let already_in_place = is_already_in_target_dir(&expanded, &expected_dir).await;
            if already_in_place || effective_mode == MediaStorageMode::Reference {
                skipped += 1;
                work_dir_for_sidecar = Some(expected_dir);
            } else {
                match import_local_asset(
                    &root_dir,
                    &settings,
                    &work,
                    kind,
                    raw,
                    Some(effective_mode),
                )
                .await
                {
                    Ok(imported) => {
                        let stored_str = imported.stored_path.to_string_lossy().to_string();
                        covers_map.insert(field.to_string(), json!(stored_str));
                        work_dir_for_sidecar = Some(imported.work_dir);
                        migrated_files += 1;
                    }
                    Err(e) => errors.push(format!("{}: {kind}: {e}", work.id)),
                }
            }
        }

        if !covers_map.is_empty() {
            patch_map.insert("covers".to_string(), Value::Object(covers_map));
        }

        if !patch_map.is_empty() {
            let db_p = state.db.clone();
            let wid = work.id.clone();
            match tokio::task::spawn_blocking(move || {
                db_p.patch_work(
                    &wid,
                    PatchWorkRequest {
                        common: Some(Value::Object(patch_map)),
                        ..PatchWorkRequest::default()
                    },
                )
            })
            .await
            {
                Ok(Ok(updated)) => {
                    migrated_works += 1;
                    if settings.media_library.save_metadata_sidecar {
                        if let Some(dir) = work_dir_for_sidecar {
                            let _ = write_work_sidecar(
                                &dir,
                                settings.media_library.folder_structure,
                                &updated,
                            )
                            .await;
                        }
                    }
                    state.broadcast("work.updated", json!({ "work": updated }));
                }
                Ok(Err(e)) => errors.push(format!("{}: db update failed: {e}", work.id)),
                Err(e) => errors.push(format!("{}: task join error: {e}", work.id)),
            }
        } else if settings.media_library.save_metadata_sidecar {
            if let Some(dir) = work_dir_for_sidecar {
                if dir.is_dir() {
                    let _ = write_work_sidecar(
                        &dir,
                        settings.media_library.folder_structure,
                        &work,
                    )
                    .await;
                }
            }
        }
    }

    Ok(MigrateMediaResponse {
        migrated_works,
        migrated_files,
        skipped,
        errors,
    })
}

async fn is_already_in_target_dir(file_path: &Path, target_dir: &Path) -> bool {
    let Ok(canon_file) = tokio::fs::canonicalize(file_path).await else {
        return false;
    };
    let Ok(canon_dir) = tokio::fs::canonicalize(target_dir).await else {
        return false;
    };
    canon_file.parent() == Some(canon_dir.as_path())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_sanitize_folder_segment_unicode_and_unsafe_chars() {
        assert_eq!(
            sanitize_folder_segment("2026 Mac mini M4 剪辑/测试:视频*demo?"),
            "2026_Mac_mini_M4_剪辑_测试_视频_demo"
        );
        assert_eq!(sanitize_folder_segment("   /\\:*?\"<>|   "), "work");
        assert_eq!(sanitize_folder_segment("..."), "work");

        let long_cn = "这是一段非常非常非常长的中文视频标题用来测试按字符数而不是字节数截断不会导致UTF8崩溃的边界情况";
        let seg = sanitize_folder_segment(long_cn);
        assert!(seg.chars().count() <= MAX_TITLE_SEGMENT_CHARS);
        assert!(!seg.is_empty());
    }

    #[test]
    fn test_work_short_id_and_year_month() {
        assert_eq!(work_short_id("work-a1b2c3d4e5f6"), "a1b2c3d4");
        assert_eq!(work_short_id("work-demo-01"), "demo-01");
        assert_eq!(work_year_month("2026-11-28T01:00:00Z"), "2026-11");
    }
}
