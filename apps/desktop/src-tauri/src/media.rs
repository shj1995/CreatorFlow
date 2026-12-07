use std::io::SeekFrom;
use std::path::{Path, PathBuf};

use axum::{
    body::Body,
    http::{header, HeaderValue, StatusCode},
    response::Response,
};
use serde_json::Value;
use tokio::fs::File;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio::process::Command;
use tokio_util::io::ReaderStream;
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::models::{ExtractFrameResponse, ProbeVideoResponse, Work};

pub fn find_binary(name: &str) -> Option<PathBuf> {
    // On Windows executables carry `.exe` (`ffmpeg.exe`, `creatorflow-mcp.exe`)
    let file_names: Vec<String> = if cfg!(windows) && Path::new(name).extension().is_none() {
        vec![format!("{name}.exe"), name.to_string()]
    } else {
        vec![name.to_string()]
    };

    let mut search_dirs: Vec<PathBuf> = Vec::new();
    if let Ok(path_var) = std::env::var("PATH") {
        search_dirs.extend(std::env::split_paths(&path_var));
    }
    // Next to our own executable (bundled tools / sibling binaries)
    if let Some(exe_dir) = std::env::current_exe().ok().and_then(|p| p.parent().map(Path::to_path_buf)) {
        search_dirs.push(exe_dir);
    }
    if cfg!(windows) {
        // Common ffmpeg install locations: winget, Chocolatey, Scoop, manual unzip
        if let Some(local) = dirs::data_local_dir() {
            search_dirs.push(local.join("Microsoft").join("WinGet").join("Links"));
        }
        if let Some(home) = dirs::home_dir() {
            search_dirs.push(home.join("scoop").join("shims"));
        }
        search_dirs.push(PathBuf::from(r"C:\ProgramData\chocolatey\bin"));
        search_dirs.push(PathBuf::from(r"C:\ffmpeg\bin"));
        search_dirs.push(PathBuf::from(r"C:\Program Files\ffmpeg\bin"));
    } else {
        for extra in ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"] {
            search_dirs.push(PathBuf::from(extra));
        }
    }

    for dir in search_dirs {
        for file_name in &file_names {
            let candidate = dir.join(file_name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    None
}

/// Creates a command for a console tool (ffmpeg, ffprobe, cmd) that never flashes a console
/// window on Windows when spawned from the GUI app.
pub fn background_command(program: impl AsRef<std::ffi::OsStr>) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// Strips the Windows verbatim prefix (`\\?\C:\...`) that `canonicalize` adds, so paths
/// shown in the UI or passed to Explorer look normal. No-op on other platforms.
pub fn strip_verbatim_prefix(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        let raw = path.to_string_lossy();
        if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{rest}"));
        }
        if let Some(rest) = raw.strip_prefix(r"\\?\") {
            return PathBuf::from(rest.to_string());
        }
    }
    path
}

pub fn guess_mime_type(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_lowercase())
        .as_deref()
    {
        Some("mp4") | Some("m4v") => "video/mp4",
        Some("mov") => "video/quicktime",
        Some("webm") => "video/webm",
        Some("mkv") => "video/x-matroska",
        Some("avi") => "video/x-msvideo",
        Some("flv") => "video/x-flv",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("png") => "image/png",
        Some("webp") => "image/webp",
        Some("gif") => "image/gif",
        Some("bmp") => "image/bmp",
        Some("svg") => "image/svg+xml",
        Some("mp3") => "audio/mpeg",
        Some("wav") => "audio/wav",
        Some("aac") | Some("m4a") => "audio/mp4",
        Some("json") => "application/json",
        Some("txt") | Some("srt") | Some("vtt") => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

pub fn sanitize_extension(file_name: Option<&str>, fallback: &str) -> String {
    let ext = file_name
        .and_then(|n| Path::new(n).extension())
        .and_then(|e| e.to_str())
        .map(|s| {
            s.chars()
                .filter(|c| c.is_ascii_alphanumeric())
                .collect::<String>()
                .to_lowercase()
        })
        .filter(|s| !s.is_empty() && s.len() <= 10);

    ext.unwrap_or_else(|| fallback.to_string())
}

pub async fn resolve_work_asset_path(work: &Work, kind: &str) -> AppResult<PathBuf> {
    let raw_path = match kind {
        "video" => {
            if work.common.video.local_path.trim().is_empty() {
                None
            } else {
                Some(work.common.video.local_path.as_str())
            }
        }
        "cover_4x3" => work
            .common
            .covers
            .four_by_three_path
            .as_deref()
            .filter(|s| !s.trim().is_empty()),
        "cover_landscape" => work
            .common
            .covers
            .landscape_path
            .as_deref()
            .filter(|s| !s.trim().is_empty()),
        "cover_portrait" => work
            .common
            .covers
            .portrait_path
            .as_deref()
            .filter(|s| !s.trim().is_empty()),
        other => {
            return Err(AppError::BadRequest(format!(
                "Invalid asset kind '{other}'. Expected video, cover_4x3, cover_landscape, or cover_portrait"
            )));
        }
    };

    let path_str = raw_path
        .ok_or_else(|| AppError::NotFound(format!("No '{kind}' asset bound to work {}", work.id)))?;

    let canonical = tokio::fs::canonicalize(path_str)
        .await
        .map_err(|_| AppError::NotFound(format!("Asset file does not exist on disk: {path_str}")))?;

    let meta = tokio::fs::metadata(&canonical).await?;
    if !meta.is_file() {
        return Err(AppError::Forbidden(
            "Asset path is not a regular file".to_string(),
        ));
    }

    Ok(canonical)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ByteRange {
    pub start: u64,
    pub end: u64,
}

pub fn parse_range_header(range_header: &str, total_len: u64) -> Result<ByteRange, u64> {
    if total_len == 0 {
        return Err(0);
    }

    let trimmed = range_header.trim();
    let spec = trimmed
        .strip_prefix("bytes=")
        .ok_or(total_len)?;

    // Multi-range not needed; reject cleanly if comma present
    if spec.contains(',') {
        return Err(total_len);
    }

    let (start_s, end_s) = spec.split_once('-').ok_or(total_len)?;
    let start_s = start_s.trim();
    let end_s = end_s.trim();

    if start_s.is_empty() {
        // Suffix range: bytes=-N
        let suffix_len: u64 = end_s.parse().map_err(|_| total_len)?;
        if suffix_len == 0 {
            return Err(total_len);
        }
        let start = total_len.saturating_sub(suffix_len);
        Ok(ByteRange {
            start,
            end: total_len - 1,
        })
    } else {
        let start: u64 = start_s.parse().map_err(|_| total_len)?;
        if start >= total_len {
            return Err(total_len);
        }
        let end = if end_s.is_empty() {
            total_len - 1
        } else {
            let parsed_end: u64 = end_s.parse().map_err(|_| total_len)?;
            if parsed_end < start {
                return Err(total_len);
            }
            parsed_end.min(total_len - 1)
        };
        Ok(ByteRange { start, end })
    }
}

pub async fn stream_file_with_range(
    path: &Path,
    range_header: Option<&str>,
) -> AppResult<Response> {
    let meta = tokio::fs::metadata(path)
        .await
        .map_err(|_| AppError::NotFound(format!("File not found: {}", path.display())))?;
    if !meta.is_file() {
        return Err(AppError::Forbidden("Not a regular file".to_string()));
    }

    let total_len = meta.len();
    let content_type = guess_mime_type(path);
    let mut file = File::open(path).await?;

    if let Some(range_val) = range_header {
        let range = parse_range_header(range_val, total_len)
            .map_err(AppError::RangeNotSatisfiable)?;

        let chunk_len = range.end - range.start + 1;
        file.seek(SeekFrom::Start(range.start)).await?;
        let limited = file.take(chunk_len);
        let stream = ReaderStream::with_capacity(limited, 64 * 1024);

        let mut res = Response::builder()
            .status(StatusCode::PARTIAL_CONTENT)
            .header(header::CONTENT_TYPE, content_type)
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::CONTENT_LENGTH, chunk_len.to_string())
            .header(
                header::CONTENT_RANGE,
                format!("bytes {}-{}/{total_len}", range.start, range.end),
            )
            .header(header::CACHE_CONTROL, "no-cache")
            .body(Body::from_stream(stream))
            .map_err(|e| AppError::Internal(e.to_string()))?;

        if let Some(fname) = path.file_name().and_then(|f| f.to_str()) {
            let safe_name = fname.replace('"', "");
            if let Ok(hv) = HeaderValue::from_str(&format!("inline; filename=\"{safe_name}\"")) {
                res.headers_mut().insert(header::CONTENT_DISPOSITION, hv);
            }
        }

        Ok(res)
    } else {
        let stream = ReaderStream::with_capacity(file, 64 * 1024);
        let mut res = Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, content_type)
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::CONTENT_LENGTH, total_len.to_string())
            .header(header::CACHE_CONTROL, "no-cache")
            .body(Body::from_stream(stream))
            .map_err(|e| AppError::Internal(e.to_string()))?;

        if let Some(fname) = path.file_name().and_then(|f| f.to_str()) {
            let safe_name = fname.replace('"', "");
            if let Ok(hv) = HeaderValue::from_str(&format!("inline; filename=\"{safe_name}\"")) {
                res.headers_mut().insert(header::CONTENT_DISPOSITION, hv);
            }
        }

        Ok(res)
    }
}

pub async fn reveal_in_finder(path_str: &str) -> AppResult<String> {
    let trimmed = path_str.trim();
    if trimmed.is_empty() {
        return Err(AppError::BadRequest("path is required".to_string()));
    }

    let canonical = tokio::fs::canonicalize(trimmed)
        .await
        .map_err(|_| AppError::NotFound(format!("File or directory not found: {trimmed}")))?;

    #[cfg(target_os = "macos")]
    {
        let status = Command::new("open")
            .arg("-R")
            .arg(&canonical)
            .status()
            .await
            .map_err(|e| AppError::Internal(format!("Failed to launch Finder: {e}")))?;

        if !status.success() {
            return Err(AppError::Internal(format!(
                "Finder reveal exited with status: {status}"
            )));
        }
    }

    #[cfg(target_os = "windows")]
    {
        // explorer.exe exits with code 1 even on success, so only spawn failures are errors.
        // It also cannot parse `\\?\` verbatim paths from `canonicalize`.
        let plain = strip_verbatim_prefix(canonical.clone());
        Command::new("explorer")
            .arg(format!("/select,{}", plain.display()))
            .status()
            .await
            .map_err(|e| AppError::Internal(format!("Failed to launch Explorer: {e}")))?;
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let target = if canonical.is_file() {
            canonical.parent().unwrap_or(&canonical)
        } else {
            canonical.as_path()
        };
        let status = Command::new("xdg-open")
            .arg(target)
            .status()
            .await
            .map_err(|e| AppError::Internal(format!("Failed to launch file manager: {e}")))?;
        if !status.success() {
            return Err(AppError::Internal(format!(
                "xdg-open exited with status: {status}"
            )));
        }
    }

    Ok(strip_verbatim_prefix(canonical).to_string_lossy().to_string())
}

fn parse_fps(raw: Option<&str>) -> f64 {
    let Some(s) = raw else {
        return 0.0;
    };
    if let Some((num_s, den_s)) = s.split_once('/') {
        let num: f64 = num_s.parse().unwrap_or(0.0);
        let den: f64 = den_s.parse().unwrap_or(0.0);
        if den > 0.0 {
            return ((num / den) * 100.0).round() / 100.0;
        }
    }
    let v: f64 = s.parse().unwrap_or(0.0);
    (v * 100.0).round() / 100.0
}

fn gcd(mut a: u32, mut b: u32) -> u32 {
    while b != 0 {
        let t = b;
        b = a % b;
        a = t;
    }
    a.max(1)
}

pub fn compute_aspect_ratio(width: u32, height: u32) -> String {
    if width == 0 || height == 0 {
        return "unknown".to_string();
    }
    let ratio = width as f64 / height as f64;
    let common: [(&str, f64); 6] = [
        ("16:9", 16.0 / 9.0),
        ("9:16", 9.0 / 16.0),
        ("4:3", 4.0 / 3.0),
        ("3:4", 3.0 / 4.0),
        ("1:1", 1.0),
        ("21:9", 21.0 / 9.0),
    ];
    for (label, target) in common {
        if (ratio - target).abs() < 0.03 {
            return label.to_string();
        }
    }
    let d = gcd(width, height);
    format!("{}:{}", width / d, height / d)
}

pub async fn probe_video(
    ffprobe_bin: Option<&Path>,
    path_str: &str,
) -> AppResult<ProbeVideoResponse> {
    let bin = ffprobe_bin.ok_or_else(|| {
        AppError::ServiceUnavailable(
            "ffprobe is not installed or not found in PATH (/opt/homebrew/bin/ffprobe)".to_string(),
        )
    })?;

    let trimmed = path_str.trim();
    if trimmed.is_empty() {
        return Err(AppError::BadRequest("path is required".to_string()));
    }

    let canonical = tokio::fs::canonicalize(trimmed)
        .await
        .map_err(|_| AppError::NotFound(format!("Video file not found: {trimmed}")))?;

    let file_meta = tokio::fs::metadata(&canonical).await?;
    if !file_meta.is_file() {
        return Err(AppError::BadRequest("Path is not a file".to_string()));
    }

    let output = background_command(bin)
        .args([
            "-v",
            "quiet",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
        ])
        .arg(&canonical)
        .output()
        .await
        .map_err(|e| AppError::Internal(format!("Failed to execute ffprobe: {e}")))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(AppError::BadRequest(format!(
            "ffprobe could not read media file: {stderr}"
        )));
    }

    let json: Value = serde_json::from_slice(&output.stdout)
        .map_err(|e| AppError::Internal(format!("Invalid ffprobe JSON output: {e}")))?;

    let video_stream = json
        .get("streams")
        .and_then(|s| s.as_array())
        .and_then(|arr| {
            arr.iter()
                .find(|st| st.get("codec_type").and_then(|v| v.as_str()) == Some("video"))
        })
        .ok_or_else(|| AppError::BadRequest("No video stream found in file".to_string()))?;

    let width = video_stream
        .get("width")
        .and_then(|v| v.as_u64())
        .unwrap_or(0) as u32;
    let height = video_stream
        .get("height")
        .and_then(|v| v.as_u64())
        .unwrap_or(0) as u32;
    let codec = video_stream
        .get("codec_name")
        .and_then(|v| v.as_str())
        .unwrap_or("unknown")
        .to_string();

    let fps_avg = parse_fps(video_stream.get("avg_frame_rate").and_then(|v| v.as_str()));
    let fps = if fps_avg > 0.0 {
        fps_avg
    } else {
        parse_fps(video_stream.get("r_frame_rate").and_then(|v| v.as_str()))
    };

    let duration_secs = json
        .get("format")
        .and_then(|f| f.get("duration"))
        .and_then(|v| v.as_str())
        .and_then(|s| s.parse::<f64>().ok())
        .or_else(|| {
            video_stream
                .get("duration")
                .and_then(|v| v.as_str())
                .and_then(|s| s.parse::<f64>().ok())
        })
        .unwrap_or(0.0);

    let size_bytes = json
        .get("format")
        .and_then(|f| f.get("size"))
        .and_then(|v| v.as_str())
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(file_meta.len());

    let aspect_ratio = compute_aspect_ratio(width, height);

    Ok(ProbeVideoResponse {
        duration_secs: (duration_secs * 100.0).round() / 100.0,
        width,
        height,
        fps,
        size_bytes,
        codec,
        aspect_ratio,
    })
}

pub async fn extract_frame(
    ffmpeg_bin: Option<&Path>,
    ffprobe_bin: Option<&Path>,
    video_path: &str,
    timestamp_secs: f64,
    orientation: Option<&str>,
    media_dir: &Path,
) -> AppResult<ExtractFrameResponse> {
    let bin = ffmpeg_bin.ok_or_else(|| {
        AppError::ServiceUnavailable(
            "ffmpeg is not installed or not found in PATH (/opt/homebrew/bin/ffmpeg)".to_string(),
        )
    })?;

    let trimmed = video_path.trim();
    if trimmed.is_empty() {
        return Err(AppError::BadRequest("videoPath is required".to_string()));
    }
    if !timestamp_secs.is_finite() || timestamp_secs < 0.0 {
        return Err(AppError::BadRequest(
            "timestampSecs must be a non-negative finite number".to_string(),
        ));
    }

    let canonical = tokio::fs::canonicalize(trimmed)
        .await
        .map_err(|_| AppError::NotFound(format!("Video file not found: {trimmed}")))?;

    let frames_dir = media_dir.join("frames");
    tokio::fs::create_dir_all(&frames_dir).await?;

    let suffix = match orientation.map(|s| s.trim().to_lowercase()).as_deref() {
        Some("four_by_three") | Some("4:3") | Some("4x3") => "4x3",
        Some("landscape") | Some("16:9") => "landscape",
        Some("portrait") | Some("3:4") => "portrait",
        Some("vertical") | Some("9:16") => "vertical",
        _ => "original",
    };

    let out_path = frames_dir.join(format!("frame-{}-{suffix}.jpg", Uuid::new_v4().simple()));

    let vf_filter = match suffix {
        "4x3" => Some("crop=min(iw\\,ih*4/3):min(ih\\,iw*3/4)"),
        "landscape" => Some("crop=min(iw\\,ih*16/9):min(ih\\,iw*9/16)"),
        "portrait" => Some("crop=min(iw\\,ih*3/4):min(ih\\,iw*4/3)"),
        "vertical" => Some("crop=min(iw\\,ih*9/16):min(ih\\,iw*16/9)"),
        _ => None,
    };

    let ts_arg = format!("{timestamp_secs:.3}");
    let mut cmd = background_command(bin);
    cmd.args(["-y", "-hide_banner", "-loglevel", "error", "-ss", &ts_arg, "-i"])
        .arg(&canonical)
        .args(["-frames:v", "1"]);
    if let Some(vf) = vf_filter {
        cmd.args(["-vf", vf]);
    }
    cmd.args(["-q:v", "2"]).arg(&out_path);

    let output = cmd
        .output()
        .await
        .map_err(|e| AppError::Internal(format!("Failed to execute ffmpeg: {e}")))?;

    if !output.status.success() || !out_path.exists() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(AppError::BadRequest(format!(
            "ffmpeg frame extraction failed (check timestamp vs video duration): {stderr}"
        )));
    }

    let (width, height) = if let Some(probe_bin) = ffprobe_bin {
        match probe_video(Some(probe_bin), &out_path.to_string_lossy()).await {
            Ok(info) => (info.width, info.height),
            Err(_) => (0, 0),
        }
    } else {
        (0, 0)
    };

    Ok(ExtractFrameResponse {
        cover_path: out_path.to_string_lossy().to_string(),
        width,
        height,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_range_header_variants() {
        assert_eq!(
            parse_range_header("bytes=0-99", 500),
            Ok(ByteRange { start: 0, end: 99 })
        );
        assert_eq!(
            parse_range_header("bytes=100-", 500),
            Ok(ByteRange { start: 100, end: 499 })
        );
        assert_eq!(
            parse_range_header("bytes=450-9999", 500),
            Ok(ByteRange { start: 450, end: 499 })
        );
        assert_eq!(
            parse_range_header("bytes=-50", 500),
            Ok(ByteRange { start: 450, end: 499 })
        );
        assert_eq!(
            parse_range_header("bytes=-1000", 500),
            Ok(ByteRange { start: 0, end: 499 })
        );
        assert_eq!(parse_range_header("bytes=500-600", 500), Err(500));
        assert_eq!(parse_range_header("bytes=200-100", 500), Err(500));
        assert_eq!(parse_range_header("bytes=0-10,20-30", 500), Err(500));
        assert_eq!(parse_range_header("items=0-10", 500), Err(500));
    }

    #[test]
    fn test_compute_aspect_ratio_and_mime() {
        assert_eq!(compute_aspect_ratio(1920, 1080), "16:9");
        assert_eq!(compute_aspect_ratio(3840, 2160), "16:9");
        assert_eq!(compute_aspect_ratio(1080, 1920), "9:16");
        assert_eq!(compute_aspect_ratio(900, 1200), "3:4");
        assert_eq!(compute_aspect_ratio(1080, 1080), "1:1");
        assert_eq!(guess_mime_type(Path::new("clip.MP4")), "video/mp4");
        assert_eq!(guess_mime_type(Path::new("thumb.webp")), "image/webp");
        assert_eq!(sanitize_extension(Some("../../evil.tar.jpg"), "png"), "jpg");
        assert_eq!(sanitize_extension(Some("noext"), "mp4"), "mp4");
    }
}
