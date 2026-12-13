use std::collections::HashMap;
use std::str::FromStr;

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PlatformId {
    Bilibili,
    Douyin,
    Xiaohongshu,
    Channels,
    Kuaishou,
}

impl PlatformId {
    pub const ALL: [PlatformId; 5] = [
        PlatformId::Bilibili,
        PlatformId::Douyin,
        PlatformId::Xiaohongshu,
        PlatformId::Channels,
        PlatformId::Kuaishou,
    ];

    pub fn as_str(&self) -> &'static str {
        match self {
            PlatformId::Bilibili => "bilibili",
            PlatformId::Douyin => "douyin",
            PlatformId::Xiaohongshu => "xiaohongshu",
            PlatformId::Channels => "channels",
            PlatformId::Kuaishou => "kuaishou",
        }
    }
}

impl FromStr for PlatformId {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_lowercase().as_str() {
            "bilibili" => Ok(PlatformId::Bilibili),
            "douyin" => Ok(PlatformId::Douyin),
            "xiaohongshu" => Ok(PlatformId::Xiaohongshu),
            "channels" => Ok(PlatformId::Channels),
            "kuaishou" => Ok(PlatformId::Kuaishou),
            other => Err(format!("Unsupported platform: {other}")),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PublishStatus {
    #[default]
    Pending,
    Filled,
    Published,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WorkStatus {
    #[default]
    Draft,
    Ready,
    Partial,
    Published,
}

impl WorkStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            WorkStatus::Draft => "draft",
            WorkStatus::Ready => "ready",
            WorkStatus::Partial => "partial",
            WorkStatus::Published => "published",
        }
    }
}

impl FromStr for WorkStatus {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_lowercase().as_str() {
            "draft" => Ok(WorkStatus::Draft),
            "ready" => Ok(WorkStatus::Ready),
            "partial" => Ok(WorkStatus::Partial),
            "published" => Ok(WorkStatus::Published),
            other => Err(format!("Invalid work status: {other}")),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Chapter {
    pub time: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct VideoMeta {
    pub local_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_secs: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fps: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub codec: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub aspect_ratio: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct CoverAssets {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub four_by_three_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub landscape_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub portrait_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub four_by_three_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub landscape_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub portrait_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct WorkCommon {
    pub title: String,
    pub short_title: String,
    pub description: String,
    pub tags: Vec<String>,
    pub is_original: bool,
    pub video: VideoMeta,
    pub covers: CoverAssets,
    pub chapters: Vec<Chapter>,
    pub scheduled_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub location: Option<String>,
}

impl Default for WorkCommon {
    fn default() -> Self {
        Self {
            title: String::new(),
            short_title: String::new(),
            description: String::new(),
            tags: Vec::new(),
            is_original: true,
            video: VideoMeta::default(),
            covers: CoverAssets::default(),
            chapters: Vec::new(),
            scheduled_at: None,
            location: None,
        }
    }
}

fn default_copyright() -> String {
    "original".to_string()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BilibiliCreationStatement {
    AiGenerated,
    None,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct BilibiliConfig {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title_override: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description_override: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tags_override: Option<Vec<String>>,
    #[serde(default = "default_copyright")]
    pub copyright: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub creation_statement: Option<BilibiliCreationStatement>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reprint_source: Option<String>,
    pub category: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dynamic_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub collection: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub allow_reprint: Option<bool>,
    /// `None` keeps the legacy behavior of following `allow_reprint`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub allow_remix: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub no_watermark: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub open_subtitle: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub enable_chapters: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub activity_tag: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scheduled_at: Option<String>,
}

impl Default for BilibiliConfig {
    fn default() -> Self {
        Self {
            title_override: None,
            description_override: None,
            tags_override: None,
            copyright: default_copyright(),
            creation_statement: None,
            reprint_source: None,
            category: vec!["科技".to_string(), "软件应用".to_string()],
            dynamic_text: None,
            collection: None,
            allow_reprint: Some(false),
            // Stays None so works saved before allowRemix keep following allowReprint.
            allow_remix: None,
            no_watermark: Some(false),
            open_subtitle: Some(false),
            enable_chapters: Some(true),
            activity_tag: None,
            scheduled_at: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct DouyinConfig {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title_override: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description_override: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tags_override: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_original: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub collection: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub location: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub allow_download: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub visibility: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub enable_chapters: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scheduled_at: Option<String>,
}

impl Default for DouyinConfig {
    fn default() -> Self {
        Self {
            title_override: None,
            description_override: None,
            tags_override: None,
            is_original: Some(true),
            collection: None,
            location: None,
            allow_download: Some(true),
            visibility: Some("public".to_string()),
            enable_chapters: Some(true),
            scheduled_at: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct XiaohongshuConfig {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title_override: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description_override: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tags_override: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_original: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub collection: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub location: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub visibility: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub enable_chapters: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scheduled_at: Option<String>,
}

impl Default for XiaohongshuConfig {
    fn default() -> Self {
        Self {
            title_override: None,
            description_override: None,
            tags_override: None,
            is_original: Some(true),
            collection: None,
            location: None,
            visibility: Some("public".to_string()),
            enable_chapters: Some(true),
            scheduled_at: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ChannelsConfig {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub short_title_override: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description_override: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tags_override: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_original: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub original_category: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub collection: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub location: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ext_link: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scheduled_at: Option<String>,
}

impl Default for ChannelsConfig {
    fn default() -> Self {
        Self {
            short_title_override: None,
            description_override: None,
            tags_override: None,
            is_original: Some(true),
            original_category: Some("科技数码".to_string()),
            collection: None,
            location: None,
            ext_link: None,
            scheduled_at: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct KuaishouConfig {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description_override: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tags_override: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_original: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub category: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub collection: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub location: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub visibility: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub allow_download: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub allow_duet: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub enable_chapters: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scheduled_at: Option<String>,
}

impl Default for KuaishouConfig {
    fn default() -> Self {
        Self {
            description_override: None,
            tags_override: None,
            is_original: Some(true),
            category: Some(vec!["科技数码".to_string(), "软件教程".to_string()]),
            collection: None,
            location: None,
            visibility: Some("public".to_string()),
            allow_download: Some(true),
            allow_duet: Some(true),
            enable_chapters: Some(true),
            scheduled_at: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct WorkPlatforms {
    pub bilibili: BilibiliConfig,
    pub douyin: DouyinConfig,
    pub xiaohongshu: XiaohongshuConfig,
    pub channels: ChannelsConfig,
    pub kuaishou: KuaishouConfig,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct PlatformPublishState {
    pub status: PublishStatus,
    pub published_url: Option<String>,
    pub published_at: Option<String>,
    pub last_filled_at: Option<String>,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct WorkPublishStates {
    pub bilibili: PlatformPublishState,
    pub douyin: PlatformPublishState,
    pub xiaohongshu: PlatformPublishState,
    pub channels: PlatformPublishState,
    pub kuaishou: PlatformPublishState,
}

impl WorkPublishStates {
    pub fn get(&self, platform: PlatformId) -> &PlatformPublishState {
        match platform {
            PlatformId::Bilibili => &self.bilibili,
            PlatformId::Douyin => &self.douyin,
            PlatformId::Xiaohongshu => &self.xiaohongshu,
            PlatformId::Channels => &self.channels,
            PlatformId::Kuaishou => &self.kuaishou,
        }
    }

    pub fn get_mut(&mut self, platform: PlatformId) -> &mut PlatformPublishState {
        match platform {
            PlatformId::Bilibili => &mut self.bilibili,
            PlatformId::Douyin => &mut self.douyin,
            PlatformId::Xiaohongshu => &mut self.xiaohongshu,
            PlatformId::Channels => &mut self.channels,
            PlatformId::Kuaishou => &mut self.kuaishou,
        }
    }

    pub fn all(&self) -> [&PlatformPublishState; 5] {
        [
            &self.bilibili,
            &self.douyin,
            &self.xiaohongshu,
            &self.channels,
            &self.kuaishou,
        ]
    }
}

pub const DEFAULT_ACCOUNT_ID: &str = "acc-default";

pub fn default_account_id() -> String {
    DEFAULT_ACCOUNT_ID.to_string()
}

pub fn default_account_color() -> String {
    "#6366F1".to_string()
}

pub fn default_enabled_platforms() -> Vec<PlatformId> {
    PlatformId::ALL.to_vec()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ChromeProfileMode {
    #[default]
    IsolatedDir,
    ChromeProfile,
}

impl ChromeProfileMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::IsolatedDir => "isolated_dir",
            Self::ChromeProfile => "chrome_profile",
        }
    }
}

impl std::str::FromStr for ChromeProfileMode {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_lowercase().as_str() {
            "isolated_dir" | "isolateddir" => Ok(Self::IsolatedDir),
            "chrome_profile" | "chromeprofile" => Ok(Self::ChromeProfile),
            other => Err(format!("Unsupported chromeProfileMode: {other}")),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: String,
    pub name: String,
    #[serde(default = "default_account_color")]
    pub color: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
    pub is_default: bool,
    #[serde(default)]
    pub chrome_profile_mode: ChromeProfileMode,
    pub chrome_user_data_dir: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chrome_profile_directory: Option<String>,
    #[serde(default = "default_enabled_platforms")]
    pub enabled_platforms: Vec<PlatformId>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct CreateAccountRequest {
    pub name: String,
    pub color: Option<String>,
    pub notes: Option<String>,
    pub is_default: Option<bool>,
    pub chrome_profile_mode: Option<ChromeProfileMode>,
    pub chrome_user_data_dir: Option<String>,
    pub chrome_profile_directory: Option<String>,
    pub enabled_platforms: Option<Vec<PlatformId>>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct PatchAccountRequest {
    pub name: Option<String>,
    pub color: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub notes: Option<Option<String>>,
    pub is_default: Option<bool>,
    pub chrome_profile_mode: Option<ChromeProfileMode>,
    pub chrome_user_data_dir: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub chrome_profile_directory: Option<Option<String>>,
    pub enabled_platforms: Option<Vec<PlatformId>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedChromeProfile {
    pub profile_directory: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user_name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectedExtensionSession {
    pub client_id: String,
    pub account_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub platform: Option<PlatformId>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub extension_version: Option<String>,
    #[serde(default)]
    pub bilibili_query: bool,
    pub connected_at: String,
    pub last_seen_at: String,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct LaunchAccountBrowserRequest {
    pub urls: Option<Vec<String>>,
    pub open_pairing: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchAccountBrowserResponse {
    pub ok: bool,
    pub account_id: String,
    pub chrome_profile_mode: ChromeProfileMode,
    pub profile_path: String,
    pub pairing_url: String,
    pub launched_urls: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub extension_dist_path: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum PublishJobMode {
    #[default]
    Review,
    AutoPublish,
}

impl PublishJobMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Review => "review",
            Self::AutoPublish => "auto_publish",
        }
    }
}

impl std::str::FromStr for PublishJobMode {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_lowercase().as_str() {
            "review" => Ok(Self::Review),
            "auto_publish" | "autopublish" => Ok(Self::AutoPublish),
            other => Err(format!("Unsupported publish job mode: {other}")),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum PublishDispatchMode {
    #[default]
    Concurrent,
    Staggered,
}

impl PublishDispatchMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Concurrent => "concurrent",
            Self::Staggered => "staggered",
        }
    }
}

impl std::str::FromStr for PublishDispatchMode {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_lowercase().as_str() {
            "concurrent" | "parallel" => Ok(Self::Concurrent),
            "staggered" | "serial" => Ok(Self::Staggered),
            other => Err(format!("Unsupported publish dispatch mode: {other}")),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum PublishJobStatus {
    #[default]
    Queued,
    Launching,
    Uploading,
    WaitingParse,
    Filling,
    ReadyToPublish,
    Publishing,
    Published,
    NeedsAttention,
    Failed,
    Cancelled,
}

impl PublishJobStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::Launching => "launching",
            Self::Uploading => "uploading",
            Self::WaitingParse => "waiting_parse",
            Self::Filling => "filling",
            Self::ReadyToPublish => "ready_to_publish",
            Self::Publishing => "publishing",
            Self::Published => "published",
            Self::NeedsAttention => "needs_attention",
            Self::Failed => "failed",
            Self::Cancelled => "cancelled",
        }
    }

    pub fn is_active(&self) -> bool {
        matches!(
            self,
            Self::Launching
                | Self::Uploading
                | Self::WaitingParse
                | Self::Filling
                | Self::Publishing
        )
    }

    pub fn is_terminal(&self) -> bool {
        matches!(
            self,
            Self::ReadyToPublish
                | Self::Published
                | Self::NeedsAttention
                | Self::Failed
                | Self::Cancelled
        )
    }
}

impl std::str::FromStr for PublishJobStatus {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_lowercase().as_str() {
            "queued" => Ok(Self::Queued),
            "launching" => Ok(Self::Launching),
            "uploading" => Ok(Self::Uploading),
            "waiting_parse" => Ok(Self::WaitingParse),
            "filling" => Ok(Self::Filling),
            "ready_to_publish" => Ok(Self::ReadyToPublish),
            "publishing" => Ok(Self::Publishing),
            "published" => Ok(Self::Published),
            "needs_attention" => Ok(Self::NeedsAttention),
            "failed" => Ok(Self::Failed),
            "cancelled" => Ok(Self::Cancelled),
            other => Err(format!("Unsupported publish job status: {other}")),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishJob {
    pub id: String,
    pub account_id: String,
    pub work_id: String,
    pub work_title: String,
    pub platform: PlatformId,
    pub mode: PublishJobMode,
    #[serde(default)]
    pub dispatch_mode: PublishDispatchMode,
    pub status: PublishJobStatus,
    pub stage_message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attention_reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tab_id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub published_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fill_report: Option<FillReport>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub run_after: Option<String>,
    pub stagger_seconds: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub started_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub finished_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct EnqueuePublishJobsRequest {
    pub account_id: Option<String>,
    pub work_ids: Vec<String>,
    pub platforms: Option<Vec<PlatformId>>,
    pub mode: Option<PublishJobMode>,
    pub dispatch_mode: Option<PublishDispatchMode>,
    pub stagger_seconds: Option<u32>,
    pub start_after: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkippedPublishJobItem {
    pub work_id: String,
    pub platform: PlatformId,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnqueuePublishJobsResponse {
    pub jobs: Vec<PublishJob>,
    pub skipped: Vec<SkippedPublishJobItem>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct JobProgressUpdate {
    pub job_id: String,
    pub status: PublishJobStatus,
    pub stage_message: Option<String>,
    pub attention_reason: Option<String>,
    pub error_message: Option<String>,
    pub tab_id: Option<i64>,
    pub published_url: Option<String>,
    pub fill_report: Option<FillReport>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct ClearFinishedJobsRequest {
    pub account_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Work {
    pub id: String,
    #[serde(default = "default_account_id")]
    pub account_id: String,
    pub external_id: Option<String>,
    pub status: WorkStatus,
    pub common: WorkCommon,
    pub platforms: WorkPlatforms,
    pub publish_states: WorkPublishStates,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

impl Work {
    /// Mirrors `@creatorflow/shared` `computeWorkStatus` 1:1.
    pub fn recompute_status(&mut self) {
        let states = self.publish_states.all();
        let published_count = states
            .iter()
            .filter(|s| s.status == PublishStatus::Published)
            .count();

        if published_count == states.len() {
            self.status = WorkStatus::Published;
        } else if published_count > 0 || states.iter().any(|s| s.status == PublishStatus::Filled) {
            self.status = WorkStatus::Partial;
        } else if self.status == WorkStatus::Draft {
            self.status = WorkStatus::Draft;
        } else {
            self.status = WorkStatus::Ready;
        }
    }
}

/// Deep-merges `patch` into `base`: JSON Objects merge recursively; arrays and scalars replace.
pub fn deep_merge_json(base: &mut Value, patch: Value) {
    match (base, patch) {
        (Value::Object(base_map), Value::Object(patch_map)) => {
            for (k, v) in patch_map {
                match base_map.get_mut(&k) {
                    Some(existing) if existing.is_object() && v.is_object() => {
                        deep_merge_json(existing, v);
                    }
                    _ => {
                        base_map.insert(k, v);
                    }
                }
            }
        }
        (slot, replacement) => {
            *slot = replacement;
        }
    }
}

/// Deserializes a JSON field distinguishing between:
/// - absent key -> `None`
/// - explicit `null` -> `Some(None)`
/// - explicit value `v` -> `Some(Some(v))`
pub fn deserialize_double_option<'de, T, D>(
    deserializer: D,
) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: serde::Deserializer<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct CreateWorkRequest {
    pub account_id: Option<String>,
    pub external_id: Option<String>,
    pub status: Option<WorkStatus>,
    pub common: Value,
    pub platforms: Option<Value>,
    pub publish_states: Option<Value>,
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct PatchWorkRequest {
    pub account_id: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub external_id: Option<Option<String>>,
    pub status: Option<WorkStatus>,
    pub common: Option<Value>,
    pub platforms: Option<Value>,
    pub publish_states: Option<Value>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub notes: Option<Option<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorksListResponse {
    pub items: Vec<Work>,
    pub total: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteResponse {
    pub deleted: bool,
    pub id: String,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct UpdatePublishStateRequest {
    pub status: Option<PublishStatus>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub published_url: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub published_at: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub last_filled_at: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub last_error: Option<Option<String>>,
    pub fill_report: Option<FillReport>,
}

fn default_empty_object() -> Value {
    Value::Object(serde_json::Map::new())
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplatePreset {
    pub id: String,
    #[serde(default = "default_account_id")]
    pub account_id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub tags: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description_footer: Option<String>,
    #[serde(default = "default_empty_object")]
    pub default_platforms: Value,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct CreateTemplateRequest {
    pub account_id: Option<String>,
    pub name: String,
    pub description: Option<String>,
    pub tags: Vec<String>,
    pub description_footer: Option<String>,
    pub default_platforms: Option<Value>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct PatchTemplateRequest {
    pub name: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub description: Option<Option<String>>,
    pub tags: Option<Vec<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub description_footer: Option<Option<String>>,
    pub default_platforms: Option<Value>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FillStepResult {
    pub step: String,
    pub label: String,
    pub status: String,
    pub message: String,
    pub duration_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub selector_used: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FillReport {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    pub work_id: String,
    pub platform: PlatformId,
    pub started_at: String,
    pub finished_at: String,
    pub success_count: u32,
    pub warning_count: u32,
    pub error_count: u32,
    pub steps: Vec<FillStepResult>,
}

fn default_title_field() -> String {
    "title".to_string()
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ExternalFieldMapping {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub list_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id_field: Option<String>,
    #[serde(default = "default_title_field")]
    pub title_field: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub short_title_field: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description_field: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tags_field: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_original_field: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub video_path_field: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover_four_by_three_field: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover_landscape_field: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover_portrait_field: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chapters_field: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scheduled_at_field: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub location_field: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notes_field: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bilibili_category_field: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bilibili_dynamic_field: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub channels_original_category_field: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub collection_field: Option<String>,
}

impl Default for ExternalFieldMapping {
    fn default() -> Self {
        Self {
            list_path: Some("items".to_string()),
            id_field: Some("id".to_string()),
            title_field: "title".to_string(),
            short_title_field: Some("shortTitle".to_string()),
            description_field: Some("description".to_string()),
            tags_field: Some("tags".to_string()),
            is_original_field: Some("isOriginal".to_string()),
            video_path_field: Some("videoPath".to_string()),
            cover_four_by_three_field: Some("coverFourByThree".to_string()),
            cover_landscape_field: Some("coverLandscape".to_string()),
            cover_portrait_field: Some("coverPortrait".to_string()),
            chapters_field: Some("chapters".to_string()),
            scheduled_at_field: Some("scheduledAt".to_string()),
            location_field: Some("location".to_string()),
            notes_field: Some("notes".to_string()),
            bilibili_category_field: None,
            bilibili_dynamic_field: None,
            channels_original_category_field: None,
            collection_field: None,
        }
    }
}

fn default_list_endpoint() -> String {
    "/works".to_string()
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ExternalApiConfig {
    pub enabled: bool,
    pub base_url: String,
    #[serde(default = "default_list_endpoint")]
    pub list_endpoint: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub method: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auth_header_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auth_header_value: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub headers: Option<HashMap<String, String>>,
    pub mapping: ExternalFieldMapping,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auto_sync_interval_mins: Option<u32>,
}

impl Default for ExternalApiConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            base_url: String::new(),
            list_endpoint: default_list_endpoint(),
            method: Some("GET".to_string()),
            auth_header_name: Some("Authorization".to_string()),
            auth_header_value: Some(String::new()),
            headers: Some(HashMap::new()),
            mapping: ExternalFieldMapping::default(),
            auto_sync_interval_mins: Some(0),
        }
    }
}

pub fn expand_tilde_path(raw: &str) -> std::path::PathBuf {
    let trimmed = raw.trim();
    if trimmed == "~" {
        if let Some(home) = dirs::home_dir() {
            return home;
        }
    } else if let Some(rest) = trimmed.strip_prefix("~/") {
        if let Some(home) = dirs::home_dir() {
            return home.join(rest);
        }
    }
    std::path::PathBuf::from(trimmed)
}

pub fn default_media_library_root_dir() -> std::path::PathBuf {
    if let Ok(env_dir) = std::env::var("CREATORFLOW_MEDIA_DIR") {
        let trimmed = env_dir.trim();
        if !trimmed.is_empty() {
            return expand_tilde_path(trimmed);
        }
    }

    #[cfg(target_os = "macos")]
    {
        if let Some(home) = dirs::home_dir() {
            return home.join("Movies").join("CreatorFlow");
        }
    }

    if let Some(video_dir) = dirs::video_dir() {
        return video_dir.join("CreatorFlow");
    }

    dirs::data_dir()
        .unwrap_or_else(|| std::path::PathBuf::from("."))
        .join("CreatorFlow")
        .join("media")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MediaStorageMode {
    #[default]
    Copy,
    Move,
    Reference,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MediaFolderStructure {
    #[default]
    ByMonthWork,
    ByWork,
    Flat,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TagPlacement {
    #[default]
    AppendNewline,
    AppendInline,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ThemePreference {
    #[default]
    System,
    Light,
    Dark,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct MediaLibrarySettings {
    pub root_dir: String,
    pub storage_mode: MediaStorageMode,
    pub folder_structure: MediaFolderStructure,
    pub cleanup_on_delete: bool,
    pub auto_probe_video: bool,
    pub save_metadata_sidecar: bool,
}

impl Default for MediaLibrarySettings {
    fn default() -> Self {
        Self {
            root_dir: default_media_library_root_dir()
                .to_string_lossy()
                .to_string(),
            storage_mode: MediaStorageMode::Copy,
            folder_structure: MediaFolderStructure::ByMonthWork,
            cleanup_on_delete: false,
            auto_probe_video: true,
            save_metadata_sidecar: true,
        }
    }
}

pub fn default_stagger_seconds_value() -> u32 {
    30
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PublishingDefaultsSettings {
    pub tag_placement: TagPlacement,
    pub default_is_original: bool,
    pub auto_open_pending_in_background: bool,
    #[serde(default)]
    pub default_dispatch_mode: PublishDispatchMode,
    #[serde(default = "default_stagger_seconds_value")]
    pub default_stagger_seconds: u32,
}

impl Default for PublishingDefaultsSettings {
    fn default() -> Self {
        Self {
            tag_placement: TagPlacement::AppendNewline,
            default_is_original: true,
            auto_open_pending_in_background: false,
            default_dispatch_mode: PublishDispatchMode::Concurrent,
            default_stagger_seconds: default_stagger_seconds_value(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct McpSettings {
    pub http_enabled: bool,
}

impl Default for McpSettings {
    fn default() -> Self {
        Self { http_enabled: true }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AppSettings {
    pub api_port: u16,
    pub api_key: String,
    pub media_dir: String,
    pub auto_open_tray: bool,
    pub theme: ThemePreference,
    pub minimize_to_tray_on_close: bool,
    pub media_library: MediaLibrarySettings,
    pub publishing_defaults: PublishingDefaultsSettings,
    pub mcp: McpSettings,
    pub external_api: ExternalApiConfig,
    pub custom_selectors: HashMap<String, HashMap<String, String>>,
}

impl Default for AppSettings {
    fn default() -> Self {
        let media_library = MediaLibrarySettings::default();
        let media_dir = media_library.root_dir.clone();
        Self {
            api_port: 28650,
            api_key: String::new(),
            media_dir,
            auto_open_tray: true,
            theme: ThemePreference::System,
            minimize_to_tray_on_close: true,
            media_library,
            publishing_defaults: PublishingDefaultsSettings::default(),
            mcp: McpSettings::default(),
            external_api: ExternalApiConfig::default(),
            custom_selectors: HashMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthResponse {
    pub status: String,
    pub version: String,
    pub app_name: String,
    pub uptime_secs: u64,
    pub ffmpeg_available: bool,
    pub ffprobe_available: bool,
    pub works_count: usize,
    pub ws_clients: usize,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RevealRequest {
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RevealResponse {
    pub ok: bool,
    pub path: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeVideoRequest {
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeVideoResponse {
    pub duration_secs: f64,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub size_bytes: u64,
    pub codec: String,
    pub aspect_ratio: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractFrameRequest {
    pub video_path: String,
    pub timestamp_secs: f64,
    #[serde(default)]
    pub orientation: Option<String>,
    #[serde(default)]
    pub bind_to_work_id: Option<String>,
    #[serde(default)]
    pub bind_kind: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractFrameResponse {
    pub cover_path: String,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct SyncExternalRequest {
    pub config: Option<ExternalApiConfig>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncExternalResponse {
    pub synced: usize,
    pub created: usize,
    pub updated: usize,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BindAssetJsonRequest {
    pub local_path: String,
    #[serde(default)]
    pub copy: Option<bool>,
    #[serde(default)]
    pub storage_mode: Option<MediaStorageMode>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadAssetResponse {
    pub work_id: String,
    pub kind: String,
    pub local_path: String,
    pub asset_url: String,
    pub size_bytes: u64,
    pub work: Work,
    pub stored_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub original_path: Option<String>,
    pub storage_mode: MediaStorageMode,
    pub cloned_cow: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaLibraryStats {
    pub root_dir: String,
    pub exists: bool,
    pub total_bytes: u64,
    pub video_count: usize,
    pub cover_count: usize,
    pub work_folder_count: usize,
    pub db_bytes: u64,
    pub db_path: String,
    pub mcp_binary_path: Option<String>,
    pub mcp_http_url: String,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct OpenDirRequest {
    pub path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenDirResponse {
    pub ok: bool,
    pub path: String,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct PickDirRequest {
    pub default_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PickDirResponse {
    pub cancelled: bool,
    pub path: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct MigrateMediaRequest {
    pub target_dir: Option<String>,
    pub storage_mode: Option<MediaStorageMode>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MigrateMediaResponse {
    pub migrated_works: usize,
    pub migrated_files: usize,
    pub skipped: usize,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupBundle {
    pub version: String,
    pub exported_at: String,
    pub works: Vec<Work>,
    pub templates: Vec<TemplatePreset>,
    pub settings: AppSettings,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct ImportBackupRequest {
    pub version: Option<String>,
    pub exported_at: Option<String>,
    pub works: Option<Vec<Work>>,
    pub templates: Option<Vec<TemplatePreset>>,
    pub settings: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportBackupResponse {
    pub works_imported: usize,
    pub templates_imported: usize,
    pub settings_updated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WsEvent {
    #[serde(rename = "type")]
    pub event_type: String,
    pub timestamp: String,
    pub payload: Value,
}

impl WsEvent {
    pub fn new(event_type: impl Into<String>, payload: Value) -> Self {
        Self {
            event_type: event_type.into(),
            timestamp: chrono::Utc::now().to_rfc3339(),
            payload,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn test_deep_merge_json_preserves_siblings_and_replaces_arrays() {
        let mut base = json!({
            "title": "Old",
            "tags": ["a", "b"],
            "video": { "localPath": "/a.mp4", "width": 1920 },
            "scheduledAt": "2026-12-01T00:00:00Z"
        });
        deep_merge_json(
            &mut base,
            json!({
                "title": "New",
                "tags": ["x"],
                "video": { "width": 3840 },
                "scheduledAt": null
            }),
        );
        assert_eq!(base["title"], "New");
        assert_eq!(base["tags"], json!(["x"]));
        assert_eq!(base["video"]["localPath"], "/a.mp4");
        assert_eq!(base["video"]["width"], 3840);
        assert!(base["scheduledAt"].is_null());
    }

    #[test]
    fn test_work_recompute_status_matches_shared() {
        let mut work = Work {
            id: "w1".into(),
            account_id: DEFAULT_ACCOUNT_ID.to_string(),
            external_id: None,
            status: WorkStatus::Draft,
            common: WorkCommon::default(),
            platforms: WorkPlatforms::default(),
            publish_states: WorkPublishStates::default(),
            notes: None,
            created_at: String::new(),
            updated_at: String::new(),
        };
        work.recompute_status();
        assert_eq!(work.status, WorkStatus::Draft);

        work.publish_states.bilibili.status = PublishStatus::Filled;
        work.recompute_status();
        assert_eq!(work.status, WorkStatus::Partial);

        for p in PlatformId::ALL {
            work.publish_states.get_mut(p).status = PublishStatus::Published;
        }
        work.recompute_status();
        assert_eq!(work.status, WorkStatus::Published);
    }

    #[test]
    fn test_bilibili_creation_statement_round_trip_and_clear() {
        let legacy: BilibiliConfig = serde_json::from_str("{}").unwrap();
        assert_eq!(legacy.creation_statement, None);
        let mut value = serde_json::to_value(&legacy).unwrap();
        assert!(value.get("creationStatement").is_none());

        for statement in ["ai_generated", "none"] {
            deep_merge_json(&mut value, json!({ "creationStatement": statement }));
            let cfg: BilibiliConfig = serde_json::from_value(value.clone()).unwrap();
            assert_eq!(
                serde_json::to_value(cfg).unwrap()["creationStatement"],
                statement
            );
        }

        deep_merge_json(&mut value, json!({ "creationStatement": null }));
        let cleared: BilibiliConfig = serde_json::from_value(value).unwrap();
        assert_eq!(cleared, legacy);
        let invalid = json!({ "creationStatement": "unknown" });
        assert!(serde_json::from_value::<BilibiliConfig>(invalid).is_err());
    }

    #[test]
    fn test_bilibili_allow_remix_stays_absent_for_older_works() {
        let legacy: BilibiliConfig =
            serde_json::from_value(json!({ "allowReprint": true })).unwrap();
        assert_eq!(legacy.allow_remix, None);
        let value = serde_json::to_value(&legacy).unwrap();
        assert!(value.get("allowRemix").is_none());

        let explicit: BilibiliConfig =
            serde_json::from_value(json!({ "allowReprint": true, "allowRemix": false })).unwrap();
        assert_eq!(serde_json::to_value(explicit).unwrap()["allowRemix"], false);
    }

    #[test]
    fn test_bilibili_config_defaults_no_watermark_false() {
        let default_cfg = BilibiliConfig::default();
        assert_eq!(default_cfg.no_watermark, Some(false));

        let deserialized: BilibiliConfig = serde_json::from_str("{}").unwrap();
        assert_eq!(deserialized.no_watermark, Some(false));

        let explicit_true: BilibiliConfig =
            serde_json::from_str(r#"{"noWatermark": true}"#).unwrap();
        assert_eq!(explicit_true.no_watermark, Some(true));
    }
}
