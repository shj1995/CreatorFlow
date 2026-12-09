use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::Value;

use crate::error::{AppError, AppResult};
use crate::models::{
    expand_tilde_path, Account, ChromeProfileMode, DetectedChromeProfile,
    LaunchAccountBrowserResponse, PlatformId,
};

struct AccountLaunchState {
    last_launched_at: Option<Instant>,
    launch_count: usize,
}

static ACCOUNT_LAUNCH_GUARDS: OnceLock<Mutex<HashMap<String, Arc<Mutex<AccountLaunchState>>>>> =
    OnceLock::new();

fn account_launch_guard(account_id: &str) -> Arc<Mutex<AccountLaunchState>> {
    let map = ACCOUNT_LAUNCH_GUARDS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut guard = map.lock().unwrap_or_else(|e| e.into_inner());
    guard
        .entry(account_id.to_string())
        .or_insert_with(|| {
            Arc::new(Mutex::new(AccountLaunchState {
                last_launched_at: None,
                launch_count: 0,
            }))
        })
        .clone()
}

/// Returns total number of non-deduped Chrome launch attempts recorded for `account_id` in this process.
/// Useful for integration tests verifying coalesced single-launch behavior.
pub fn account_launch_count(account_id: &str) -> usize {
    let lock = account_launch_guard(account_id);
    let guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    guard.launch_count
}

pub fn default_profiles_root_dir() -> PathBuf {
    dirs::data_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("CreatorFlow")
        .join("profiles")
}

pub fn default_account_profile_dir(account_id: &str) -> PathBuf {
    let safe_id: String = account_id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let folder = if safe_id.is_empty() {
        "acc-default".to_string()
    } else {
        safe_id
    };
    default_profiles_root_dir().join(folder)
}

pub fn platform_upload_url(platform: PlatformId) -> &'static str {
    match platform {
        PlatformId::Bilibili => "https://member.bilibili.com/platform/upload/video/frame",
        PlatformId::Douyin => "https://creator.douyin.com/creator-micro/content/upload",
        PlatformId::Xiaohongshu => {
            "https://creator.xiaohongshu.com/publish/publish?from=menu&target=video"
        }
        PlatformId::Channels => "https://channels.weixin.qq.com/platform/post/create",
        PlatformId::Kuaishou => "https://cp.kuaishou.com/article/publish/video",
    }
}

pub fn find_extension_dist_dir() -> Option<PathBuf> {
    if let Ok(env_path) = std::env::var("CREATORFLOW_EXTENSION_DIST") {
        let p = expand_tilde_path(&env_path);
        if p.join("manifest.json").exists() {
            return Some(p);
        }
    }

    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("apps/extension/dist"));
        candidates.push(cwd.join("../extension/dist"));
        candidates.push(cwd.join("../../extension/dist"));
        candidates.push(cwd.join("../../../apps/extension/dist"));
    }
    if let Ok(exe) = std::env::current_exe() {
        let mut cursor = exe.parent().map(Path::to_path_buf);
        for _ in 0..6 {
            if let Some(dir) = cursor {
                candidates.push(dir.join("apps/extension/dist"));
                candidates.push(dir.join("extension/dist"));
                cursor = dir.parent().map(Path::to_path_buf);
            } else {
                break;
            }
        }
    }

    candidates
        .into_iter()
        .find(|p| p.join("manifest.json").exists())
        .and_then(|p| p.canonicalize().ok().or(Some(p)))
}

fn system_chrome_local_state_path() -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        dirs::home_dir().map(|h| h.join("Library/Application Support/Google/Chrome/Local State"))
    }
    #[cfg(target_os = "windows")]
    {
        dirs::data_local_dir().map(|d| d.join("Google\\Chrome\\User Data\\Local State"))
    }
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    {
        dirs::config_dir().map(|c| c.join("google-chrome/Local State"))
    }
}

pub fn parse_chrome_local_state(raw_json: &str) -> Vec<DetectedChromeProfile> {
    let Ok(val) = serde_json::from_str::<Value>(raw_json) else {
        return Vec::new();
    };
    let Some(info_cache) = val
        .get("profile")
        .and_then(|p| p.get("info_cache"))
        .and_then(|c| c.as_object())
    else {
        return Vec::new();
    };

    let mut profiles: Vec<DetectedChromeProfile> = info_cache
        .iter()
        .filter_map(|(dir_key, entry)| {
            let obj = entry.as_object()?;
            let name = obj
                .get("name")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| dir_key.clone());
            let user_name = obj
                .get("user_name")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());

            Some(DetectedChromeProfile {
                profile_directory: dir_key.clone(),
                name,
                user_name,
            })
        })
        .collect();

    profiles.sort_by(|a, b| {
        let a_default = a.profile_directory == "Default";
        let b_default = b.profile_directory == "Default";
        b_default
            .cmp(&a_default)
            .then_with(|| a.profile_directory.cmp(&b.profile_directory))
    });
    profiles
}

pub fn detect_chrome_profiles() -> Vec<DetectedChromeProfile> {
    let Some(path) = system_chrome_local_state_path() else {
        return Vec::new();
    };
    let Ok(raw) = std::fs::read_to_string(&path) else {
        return Vec::new();
    };
    parse_chrome_local_state(&raw)
}

pub fn build_pairing_url(port: u16, account: &Account) -> String {
    format!(
        "http://127.0.0.1:{}/pair?accountId={}",
        port,
        url_encode_component(&account.id)
    )
}

fn url_encode_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.as_bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(*byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// Launches a genuine everyday Google Chrome window bound to this account's isolated Profile
/// (ZERO `--enable-automation`, ZERO CDP debugging port, ZERO WebDriver flags).
/// Serializes launches per `account.id` so concurrent callers cannot race on macOS `SingletonLock`.
pub fn launch_chrome_for_account(
    account: &Account,
    port: u16,
    urls: &[String],
    open_pairing: bool,
) -> AppResult<LaunchAccountBrowserResponse> {
    launch_chrome_for_account_with_cooldown(account, port, urls, open_pairing, None)
        .map(|opt| opt.expect("unconditional launch always returns response"))
}

/// Coalesced per-account Chrome launch for the background scheduler: if a Chrome launch for the
/// same account already occurred within `cooldown`, returns `Ok(None)` without spawning a second
/// competing process (avoiding macOS `open -na --user-data-dir` SingletonLock races when manual
/// launch and scheduler overlap).
pub fn launch_chrome_for_account_deduped(
    account: &Account,
    port: u16,
    urls: &[String],
    open_pairing: bool,
    cooldown: Duration,
) -> AppResult<Option<LaunchAccountBrowserResponse>> {
    launch_chrome_for_account_with_cooldown(account, port, urls, open_pairing, Some(cooldown))
}

fn launch_chrome_for_account_with_cooldown(
    account: &Account,
    port: u16,
    urls: &[String],
    open_pairing: bool,
    cooldown: Option<Duration>,
) -> AppResult<Option<LaunchAccountBrowserResponse>> {
    let guard_arc = account_launch_guard(&account.id);
    let mut launch_state = guard_arc.lock().unwrap_or_else(|e| e.into_inner());

    if let Some(window) = cooldown {
        if launch_state
            .last_launched_at
            .is_some_and(|ts| ts.elapsed() < window)
        {
            return Ok(None);
        }
    }

    let pairing_url = build_pairing_url(port, account);
    let mut launch_urls: Vec<String> = Vec::new();
    if open_pairing || urls.is_empty() {
        launch_urls.push(pairing_url.clone());
    }
    for u in urls {
        let trimmed = u.trim();
        if !trimmed.is_empty() && !launch_urls.iter().any(|existing| existing == trimmed) {
            launch_urls.push(trimmed.to_string());
        }
    }

    let extension_dist = find_extension_dist_dir().map(|p| p.to_string_lossy().to_string());

    let profile_path = match account.chrome_profile_mode {
        ChromeProfileMode::IsolatedDir => {
            let dir = if account.chrome_user_data_dir.trim().is_empty() {
                default_account_profile_dir(&account.id)
            } else {
                expand_tilde_path(&account.chrome_user_data_dir)
            };
            std::fs::create_dir_all(&dir)?;
            dir.to_string_lossy().to_string()
        }
        ChromeProfileMode::ChromeProfile => account
            .chrome_profile_directory
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "Default".to_string()),
    };

    // Allow unit/integration tests to dry-run launching without actually popping Chrome windows
    if std::env::var("CREATORFLOW_SKIP_BROWSER_LAUNCH").ok().as_deref() == Some("1") {
        launch_state.last_launched_at = Some(Instant::now());
        launch_state.launch_count += 1;
        return Ok(Some(LaunchAccountBrowserResponse {
            ok: true,
            account_id: account.id.clone(),
            chrome_profile_mode: account.chrome_profile_mode,
            profile_path,
            pairing_url,
            launched_urls: launch_urls,
            extension_dist_path: extension_dist,
        }));
    }

    #[cfg(target_os = "macos")]
    {
        let mut cmd = Command::new("open");
        match account.chrome_profile_mode {
            ChromeProfileMode::IsolatedDir => {
                cmd.args([
                    "-na",
                    "Google Chrome",
                    "--args",
                    &format!("--user-data-dir={profile_path}"),
                    "--no-first-run",
                    "--no-default-browser-check",
                ]);
            }
            ChromeProfileMode::ChromeProfile => {
                cmd.args([
                    "-a",
                    "Google Chrome",
                    "--args",
                    &format!("--profile-directory={profile_path}"),
                ]);
            }
        }
        for u in &launch_urls {
            cmd.arg(u);
        }
        let status = cmd
            .status()
            .map_err(|e| AppError::Internal(format!("启动 Google Chrome 失败: {e}")))?;
        if !status.success() {
            return Err(AppError::Internal(
                "启动 Google Chrome 失败，请确认本机已安装 Google Chrome".to_string(),
            ));
        }
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let mut cmd = Command::new("cmd");
        cmd.creation_flags(CREATE_NO_WINDOW);
        cmd.args(["/C", "start", "", "chrome"]);
        match account.chrome_profile_mode {
            ChromeProfileMode::IsolatedDir => {
                cmd.arg(format!("--user-data-dir={profile_path}"));
                cmd.arg("--no-first-run");
                cmd.arg("--no-default-browser-check");
            }
            ChromeProfileMode::ChromeProfile => {
                cmd.arg(format!("--profile-directory={profile_path}"));
            }
        }
        for u in &launch_urls {
            cmd.arg(u);
        }
        cmd.spawn()
            .map_err(|e| AppError::Internal(format!("启动 Google Chrome 失败: {e}")))?;
    }

    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    {
        let mut cmd = Command::new("google-chrome");
        match account.chrome_profile_mode {
            ChromeProfileMode::IsolatedDir => {
                cmd.arg(format!("--user-data-dir={profile_path}"));
                cmd.arg("--no-first-run");
                cmd.arg("--no-default-browser-check");
            }
            ChromeProfileMode::ChromeProfile => {
                cmd.arg(format!("--profile-directory={profile_path}"));
            }
        }
        for u in &launch_urls {
            cmd.arg(u);
        }
        cmd.spawn()
            .map_err(|e| AppError::Internal(format!("启动 Google Chrome 失败: {e}")))?;
    }

    launch_state.last_launched_at = Some(Instant::now());
    launch_state.launch_count += 1;

    Ok(Some(LaunchAccountBrowserResponse {
        ok: true,
        account_id: account.id.clone(),
        chrome_profile_mode: account.chrome_profile_mode,
        profile_path,
        pairing_url,
        launched_urls: launch_urls,
        extension_dist_path: extension_dist,
    }))
}

fn escape_html(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

pub fn render_pairing_html(
    account: &Account,
    port: u16,
    extension_dist_path: Option<&str>,
) -> String {
    let acc_id = escape_html(&account.id);
    let acc_name = escape_html(&account.name);
    let acc_color = escape_html(&account.color);
    let acc_initial = escape_html(
        &account
            .name
            .chars()
            .next()
            .map(|c| c.to_uppercase().to_string())
            .unwrap_or_else(|| "C".to_string()),
    );
    // Only dev runs (or CREATORFLOW_EXTENSION_DIST) find a real dist dir. Release installs
    // don't ship one next to the app, so point them at the zip they unzipped instead of a
    // repo path that doesn't exist on their machine.
    let extension_step_html = match extension_dist_path.filter(|p| !p.trim().is_empty()) {
        Some(path) => {
            let dist_html = escape_html(path);
            // JSON-encode for the JS string literal so Windows backslashes survive the copy.
            let dist_js = escape_html(
                &serde_json::to_string(path).unwrap_or_else(|_| "\"\"".to_string()),
            );
            format!(
                r#"点击「加载已解压的扩展程序」，选择目录：<br /><code>{dist_html}</code>
          <br /><button class="btn" type="button" onclick="navigator.clipboard?.writeText({dist_js}).then(()=>this.textContent='已复制扩展目录路径')">复制扩展目录路径</button>"#
            )
        }
        None => r#"点击「加载已解压的扩展程序」，选择你解压 <code>CreatorFlow-extension-v&lt;版本&gt;.zip</code> 得到的文件夹（里面直接能看到 <code>manifest.json</code> 的那一层）。
          <br /><span class="section-hint">之前在别的 Chrome 里装过扩展，就选同一个文件夹；还没有的话，先从 CreatorFlow 的 GitHub Releases 下载这个 zip，解压到一个固定位置（之后不要删除或移动）。</span>"#
            .to_string(),
    };

    let platform_meta: &[(PlatformId, &str, &str, &str, &str)] = &[
        (
            PlatformId::Bilibili,
            "B",
            "B站创作中心",
            "视频投稿页",
            "#00A1D6",
        ),
        (
            PlatformId::Douyin,
            "抖",
            "抖音创作者中心",
            "发布视频页",
            "#FE2C55",
        ),
        (
            PlatformId::Xiaohongshu,
            "红",
            "小红书创作平台",
            "视频笔记发布",
            "#FF2442",
        ),
        (
            PlatformId::Channels,
            "视",
            "微信视频号助手",
            "发表动态页",
            "#07C160",
        ),
        (
            PlatformId::Kuaishou,
            "快",
            "快手创作者平台",
            "视频发布页",
            "#FF4906",
        ),
    ];

    let mut platform_cards_html = String::new();
    let mut open_all_urls: Vec<&str> = Vec::new();
    for &(pid, badge, title, subtitle, color) in platform_meta {
        let url = platform_upload_url(pid);
        let enabled = account.enabled_platforms.is_empty()
            || account.enabled_platforms.contains(&pid);
        if enabled {
            open_all_urls.push(url);
        }
        let disabled_cls = if enabled { "" } else { " platform-card--muted" };
        platform_cards_html.push_str(&format!(
            r#"<a class="platform-card{disabled_cls}" href="{url}" target="_blank" rel="noopener noreferrer">
          <span class="p-badge" style="background:{color}">{badge}</span>
          <span class="p-info">
            <span class="p-name">{title}</span>
            <span class="p-sub">{subtitle}</span>
          </span>
          <span class="p-arrow">↗</span>
        </a>"#
        ));
    }
    if open_all_urls.is_empty() {
        open_all_urls = platform_meta
            .iter()
            .map(|&(pid, ..)| platform_upload_url(pid))
            .collect();
    }
    let open_all_urls_json =
        serde_json::to_string(&open_all_urls).unwrap_or_else(|_| "[]".to_string());

    format!(
        r#"<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>CreatorFlow 账号绑定 · {acc_name}</title>
  <style>
    :root {{ color-scheme: light dark; }}
    * {{ box-sizing: border-box; }}
    body {{
      margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #0f172a; color: #e2e8f0; display: flex; min-height: 100vh;
      align-items: center; justify-content: center; padding: 24px;
    }}
    .card {{
      width: 100%; max-width: 620px; background: #1e293b; border: 1px solid #334155;
      border-radius: 18px; padding: 28px; box-shadow: 0 24px 60px rgba(0,0,0,0.45);
    }}
    .header {{ display: flex; align-items: center; gap: 14px; margin-bottom: 18px; }}
    .avatar {{
      width: 44px; height: 44px; border-radius: 12px; display: flex; align-items: center;
      justify-content: center; font-weight: 700; font-size: 18px; color: #fff;
      background: {acc_color}; flex-shrink: 0;
    }}
    h1 {{ margin: 0; font-size: 18px; }}
    .sub {{ margin: 4px 0 0; font-size: 12px; color: #94a3b8; font-family: ui-monospace, monospace; }}
    .status {{
      border-radius: 12px; padding: 14px 16px; font-size: 13px; margin: 18px 0;
      background: rgba(99, 102, 241, 0.14); border: 1px solid rgba(99, 102, 241, 0.35);
      color: #c7d2fe; line-height: 1.6;
    }}
    .status.bound {{
      background: rgba(16, 185, 129, 0.14); border-color: rgba(16, 185, 129, 0.4);
      color: #a7f3d0;
    }}
    .section {{
      background: #0f172a; border: 1px solid #334155; border-radius: 12px;
      padding: 16px 18px; margin-bottom: 16px;
    }}
    .section-head {{
      display: flex; align-items: center; justify-content: space-between; gap: 12px;
      margin-bottom: 12px;
    }}
    .section-title {{ font-size: 13px; font-weight: 600; color: #f8fafc; }}
    .section-hint {{ font-size: 11px; color: #94a3b8; margin-top: 2px; }}
    .platforms-grid {{
      display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 10px;
    }}
    .platform-card {{
      display: flex; align-items: center; gap: 10px; padding: 10px 12px;
      border-radius: 10px; background: #1e293b; border: 1px solid #334155;
      color: #f1f5f9; text-decoration: none; transition: all 0.15s ease;
    }}
    .platform-card:hover {{
      border-color: #6366f1; background: #26334a; transform: translateY(-1px);
    }}
    .platform-card--muted {{ opacity: 0.65; }}
    .p-badge {{
      width: 30px; height: 30px; border-radius: 8px; display: flex; align-items: center;
      justify-content: center; font-weight: 700; font-size: 13px; color: #fff; flex-shrink: 0;
    }}
    .p-info {{ display: flex; flex-direction: column; min-width: 0; flex: 1; }}
    .p-name {{ font-size: 12.5px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }}
    .p-sub {{ font-size: 11px; color: #94a3b8; margin-top: 1px; }}
    .p-arrow {{ font-size: 13px; color: #64748b; flex-shrink: 0; }}
    .platform-card:hover .p-arrow {{ color: #a5b4fc; }}
    .steps {{
      background: #0f172a; border: 1px solid #334155; border-radius: 12px;
      padding: 16px 18px; font-size: 13px; line-height: 1.75; color: #cbd5e1;
    }}
    .steps ol {{ margin: 8px 0 0; padding-left: 20px; }}
    code {{
      background: #1e293b; border: 1px solid #334155; padding: 2px 6px; border-radius: 6px;
      font-family: ui-monospace, SFMono-Regular, monospace; font-size: 12px; color: #f8fafc;
      word-break: break-all;
    }}
    .btn {{
      display: inline-block; margin-top: 10px; padding: 7px 14px; border-radius: 8px;
      background: #4f46e5; color: #fff; font-size: 12px; font-weight: 600; border: none;
      cursor: pointer; transition: background 0.15s ease;
    }}
    .btn:hover {{ background: #4338ca; }}
    .btn-sm {{
      margin-top: 0; padding: 5px 11px; font-size: 11.5px; background: rgba(99, 102, 241, 0.2);
      border: 1px solid rgba(99, 102, 241, 0.45); color: #c7d2fe;
    }}
    .btn-sm:hover {{ background: #4f46e5; color: #fff; border-color: #4f46e5; }}
  </style>
</head>
<body data-cf-pair-account-id="{acc_id}" data-cf-pair-account-name="{acc_name}" data-cf-api-port="{port}">
  <div class="card">
    <div class="header">
      <div class="avatar">{acc_initial}</div>
      <div>
        <h1>绑定 CreatorFlow 账号：{acc_name}</h1>
        <p class="sub">Account ID: {acc_id} · Local API: http://127.0.0.1:{port}</p>
      </div>
    </div>

    <div id="cf-pair-status" class="status">
      ⏳ 正在等待当前 Chrome 窗口中的 <strong>CreatorFlow 创流</strong> 扩展自动完成账号绑定…
      <br />若本窗口已安装扩展，几秒内会自动变为绿色「绑定成功」。
    </div>

    <div class="section">
      <div class="section-head">
        <div>
          <div class="section-title">创作平台快捷入口</div>
          <div class="section-hint">点击即可在当前账号专属 Chrome 窗口中打开对应平台登录或发布</div>
        </div>
        <button id="cf-open-all-btn" class="btn btn-sm" type="button">一键打开全部</button>
      </div>
      <div class="platforms-grid">
        {platform_cards_html}
      </div>
    </div>

    <div class="steps">
      <strong>首次启用这个账号的独立 Chrome 窗口？只需 3 步（以后永久记住）：</strong>
      <ol>
        <li>新建标签页打开 <code>chrome://extensions/</code>，打开右上角「开发者模式」。</li>
        <li>{extension_step_html}
        </li>
        <li>加载完成后刷新本页，扩展即自动绑定到 <strong>{acc_name}</strong>，接着点击上方快捷入口登录各平台即可长期保持独立登录态。</li>
      </ol>
    </div>
  </div>
  <script>
    document.getElementById('cf-open-all-btn')?.addEventListener('click', function() {{
      var urls = {open_all_urls_json};
      var blocked = 0;
      urls.forEach(function(u) {{
        var w = window.open(u, '_blank', 'noopener,noreferrer');
        if (!w) blocked++;
      }});
      if (blocked > 0) {{
        this.textContent = '部分被浏览器拦截，请允许弹出式窗口或逐个点击';
      }} else {{
        this.textContent = '已打开 ' + urls.length + ' 个平台';
      }}
    }});
  </script>
</body>
</html>"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_chrome_local_state_profiles() {
        let sample = r#"{
          "profile": {
            "info_cache": {
              "Profile 2": { "name": "数学科普号", "user_name": "math@example.com" },
              "Default": { "name": "主账号", "user_name": "" },
              "Profile 1": { "name": "历史号" }
            }
          }
        }"#;
        let parsed = parse_chrome_local_state(sample);
        assert_eq!(parsed.len(), 3);
        assert_eq!(parsed[0].profile_directory, "Default");
        assert_eq!(parsed[0].name, "主账号");
        assert_eq!(parsed[0].user_name, None);
        assert_eq!(parsed[1].profile_directory, "Profile 1");
        assert_eq!(parsed[2].profile_directory, "Profile 2");
        assert_eq!(parsed[2].user_name.as_deref(), Some("math@example.com"));
    }

    fn pairing_test_account() -> Account {
        Account {
            id: "acc-test".to_string(),
            name: "数学科普号".to_string(),
            color: "#6366F1".to_string(),
            notes: None,
            is_default: false,
            chrome_profile_mode: ChromeProfileMode::IsolatedDir,
            chrome_user_data_dir: "/tmp/cf-test".to_string(),
            chrome_profile_directory: None,
            enabled_platforms: vec![
                PlatformId::Bilibili,
                PlatformId::Douyin,
                PlatformId::Xiaohongshu,
                PlatformId::Channels,
                PlatformId::Kuaishou,
            ],
            created_at: "2026-01-01T00:00:00Z".to_string(),
            updated_at: "2026-01-01T00:00:00Z".to_string(),
        }
    }

    #[test]
    fn test_render_pairing_html_includes_all_creator_shortcuts() {
        let acc = pairing_test_account();
        let html = render_pairing_html(&acc, 28650, Some("/tmp/dist"));
        assert!(html.contains("https://member.bilibili.com/platform/upload/video/frame"));
        assert!(html.contains("https://creator.douyin.com/creator-micro/content/upload"));
        assert!(html.contains("https://creator.xiaohongshu.com/publish/publish?from=menu&target=video"));
        assert!(html.contains("https://channels.weixin.qq.com/platform/post/create"));
        assert!(html.contains("https://cp.kuaishou.com/article/publish/video"));
        assert!(html.contains("cf-open-all-btn"));
        assert!(html.contains(">数<"));
    }

    #[test]
    fn test_render_pairing_html_shows_found_extension_dir_with_copy_button() {
        let acc = pairing_test_account();
        let html = render_pairing_html(&acc, 28650, Some(r"C:\Users\me\creatorflow\dist"));
        assert!(html.contains(r"<code>C:\Users\me\creatorflow\dist</code>"));
        assert!(html.contains("复制扩展目录路径"));
        // JSON-escaped inside the JS call so backslashes aren't eaten by the string literal.
        assert!(html.contains(r"writeText(&quot;C:\\Users\\me\\creatorflow\\dist&quot;)"));
        assert!(!html.contains("CreatorFlow-extension-v"));
    }

    #[test]
    fn test_render_pairing_html_without_extension_dir_points_to_unzipped_folder() {
        let acc = pairing_test_account();
        for missing in [None, Some(""), Some("  ")] {
            let html = render_pairing_html(&acc, 28650, missing);
            assert!(!html.contains("apps/extension/dist"));
            assert!(!html.contains("复制扩展目录路径"));
            assert!(!html.contains("clipboard"));
            assert!(html.contains("CreatorFlow-extension-v&lt;版本&gt;.zip"));
            assert!(html.contains("manifest.json"));
        }
    }
}
