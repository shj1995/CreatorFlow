/**
 * Canonical camelCase data models for CreatorFlow (创流).
 * Matches the Rust Axum/SQLite backend (`#[serde(rename_all = "camelCase")]`) 1:1.
 */

export const PLATFORM_IDS = [
  "bilibili",
  "douyin",
  "xiaohongshu",
  "channels",
  "kuaishou",
] as const;

export type PlatformId = (typeof PLATFORM_IDS)[number];

export type PublishStatus = "pending" | "filled" | "published" | "failed";

export type WorkStatus = "draft" | "ready" | "partial" | "published";

export type AssetKind = "video" | "cover_4x3" | "cover_landscape" | "cover_portrait";

export type CoverOrientation = "four_by_three" | "landscape" | "portrait";

export interface Chapter {
  /** Timestamp in "MM:SS" or "HH:MM:SS" format, e.g. "00:00", "01:45" */
  time: string;
  /** Chapter name / title (Xiaohongshu max 11 chars) */
  title: string;
  /** Optional chapter description / summary (Xiaohongshu max 100 chars) */
  description?: string;
}

export interface VideoMeta {
  localPath: string;
  fileName?: string;
  durationSecs?: number;
  width?: number;
  height?: number;
  fps?: number;
  sizeBytes?: number;
  codec?: string;
  aspectRatio?: string;
}

export interface CoverAssets {
  /** 4:3 horizontal cover (used by 抖音横封面 & B站 4:3 封面) */
  fourByThreePath?: string;
  /** 16:9 widescreen cover (used by B站主封面 & 视频号横封面) */
  landscapePath?: string;
  /** 3:4 portrait cover (used by 抖音竖封面 / 小红书 / 视频号竖封面 / 快手) */
  portraitPath?: string;
  fourByThreeUrl?: string;
  landscapeUrl?: string;
  portraitUrl?: string;
}

export interface WorkCommon {
  title: string;
  shortTitle: string;
  description: string;
  tags: string[];
  isOriginal: boolean;
  video: VideoMeta;
  covers: CoverAssets;
  chapters: Chapter[];
  scheduledAt?: string | null;
  location?: string;
}

export interface BilibiliConfig {
  titleOverride?: string;
  descriptionOverride?: string;
  tagsOverride?: string[];
  copyright: "original" | "reprint";
  /** Omit to keep the existing choice on update, or send null to clear it. */
  creationStatement?: "ai_generated" | "none" | null;
  reprintSource?: string;
  /** Bilibili partition, e.g. ["知识"]. The upload page has one level, so only the first entry is used. */
  category: string[];
  dynamicText?: string;
  collection?: string;
  /** `false` adds Bilibili's self-made declaration 「未经作者允许，禁止转载」. Only applies to `copyright: "original"`. */
  allowReprint?: boolean;
  /** Bilibili 「允许二创」. Falls back to `allowReprint` for works saved before this field existed. */
  allowRemix?: boolean;
  noWatermark?: boolean;
  openSubtitle?: boolean;
  enableChapters?: boolean;
  activityTag?: string;
  scheduledAt?: string | null;
}

export interface DouyinConfig {
  titleOverride?: string;
  descriptionOverride?: string;
  tagsOverride?: string[];
  isOriginal?: boolean;
  collection?: string;
  location?: string;
  allowDownload?: boolean;
  visibility?: "public" | "friends" | "private";
  enableChapters?: boolean;
  scheduledAt?: string | null;
}

export interface XiaohongshuConfig {
  /** Short title override (strict max 20 characters on Xiaohongshu) */
  titleOverride?: string;
  descriptionOverride?: string;
  tagsOverride?: string[];
  isOriginal?: boolean;
  collection?: string;
  location?: string;
  visibility?: "public" | "private";
  enableChapters?: boolean;
  scheduledAt?: string | null;
}

export interface ChannelsConfig {
  /** Short title override (6-16 characters on WeChat Channels) */
  shortTitleOverride?: string;
  descriptionOverride?: string;
  tagsOverride?: string[];
  isOriginal?: boolean;
  originalCategory?: string;
  collection?: string;
  location?: string;
  extLink?: string;
  scheduledAt?: string | null;
}

export interface KuaishouConfig {
  descriptionOverride?: string;
  tagsOverride?: string[];
  isOriginal?: boolean;
  category?: string[];
  collection?: string;
  location?: string;
  visibility?: "public" | "friends" | "private";
  allowDownload?: boolean;
  allowDuet?: boolean;
  enableChapters?: boolean;
  scheduledAt?: string | null;
}

export interface WorkPlatforms {
  bilibili: BilibiliConfig;
  douyin: DouyinConfig;
  xiaohongshu: XiaohongshuConfig;
  channels: ChannelsConfig;
  kuaishou: KuaishouConfig;
}

export type PartialWorkPlatforms = {
  bilibili?: Partial<BilibiliConfig>;
  douyin?: Partial<DouyinConfig>;
  xiaohongshu?: Partial<XiaohongshuConfig>;
  channels?: Partial<ChannelsConfig>;
  kuaishou?: Partial<KuaishouConfig>;
};

export interface PlatformPublishState {
  status: PublishStatus;
  publishedUrl?: string | null;
  publishedAt?: string | null;
  lastFilledAt?: string | null;
  lastError?: string | null;
}

export const DEFAULT_ACCOUNT_ID = "acc-default";

export type ChromeProfileMode = "isolated_dir" | "chrome_profile";

export interface Account {
  id: string;
  name: string;
  color: string;
  notes?: string;
  isDefault: boolean;
  chromeProfileMode: ChromeProfileMode;
  chromeUserDataDir: string;
  chromeProfileDirectory?: string | null;
  enabledPlatforms: PlatformId[];
  createdAt: string;
  updatedAt: string;
}

export interface CreateAccountInput {
  name: string;
  color?: string;
  notes?: string;
  isDefault?: boolean;
  chromeProfileMode?: ChromeProfileMode;
  chromeUserDataDir?: string;
  chromeProfileDirectory?: string | null;
  enabledPlatforms?: PlatformId[];
}

export interface UpdateAccountInput {
  name?: string;
  color?: string;
  notes?: string;
  isDefault?: boolean;
  chromeProfileMode?: ChromeProfileMode;
  chromeUserDataDir?: string;
  chromeProfileDirectory?: string | null;
  enabledPlatforms?: PlatformId[];
}

export interface DetectedChromeProfile {
  profileDirectory: string;
  name: string;
  userName?: string | null;
}

export interface ConnectedExtensionSession {
  clientId: string;
  accountId: string;
  platform?: PlatformId | null;
  url?: string;
  extensionVersion?: string;
  connectedAt: string;
  lastSeenAt: string;
}

export interface LaunchAccountBrowserRequest {
  urls?: string[];
  openPairing?: boolean;
}

export interface LaunchAccountBrowserResponse {
  ok: boolean;
  accountId: string;
  chromeProfileMode: ChromeProfileMode;
  profilePath: string;
  pairingUrl: string;
  launchedUrls: string[];
  extensionDistPath?: string | null;
}

export type PublishJobMode = "review" | "auto_publish";

export type PublishDispatchMode = "concurrent" | "staggered";

export type PublishJobStatus =
  | "queued"
  | "launching"
  | "uploading"
  | "waiting_parse"
  | "filling"
  | "ready_to_publish"
  | "publishing"
  | "published"
  | "needs_attention"
  | "failed"
  | "cancelled";

export interface PublishJob {
  id: string;
  accountId: string;
  workId: string;
  workTitle: string;
  platform: PlatformId;
  mode: PublishJobMode;
  dispatchMode: PublishDispatchMode;
  status: PublishJobStatus;
  stageMessage: string;
  attentionReason?: string | null;
  errorMessage?: string | null;
  tabId?: number | null;
  publishedUrl?: string | null;
  fillReport?: FillReport | null;
  runAfter?: string | null;
  staggerSeconds: number;
  startedAt?: string | null;
  finishedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EnqueuePublishJobsInput {
  accountId?: string;
  workIds: string[];
  platforms?: PlatformId[];
  mode?: PublishJobMode;
  dispatchMode?: PublishDispatchMode;
  staggerSeconds?: number;
  startAfter?: string | null;
}

export interface EnqueuePublishJobsResponse {
  jobs: PublishJob[];
  skipped: Array<{ workId: string; platform: PlatformId; reason: string }>;
}

export interface PublishJobsQueryParams {
  accountId?: string;
  workId?: string;
  status?: PublishJobStatus;
  limit?: number;
}

export interface Work {
  id: string;
  accountId?: string;
  externalId?: string | null;
  status: WorkStatus;
  common: WorkCommon;
  platforms: WorkPlatforms;
  publishStates: Record<PlatformId, PlatformPublishState>;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateWorkInput {
  accountId?: string;
  externalId?: string | null;
  status?: WorkStatus;
  common: Partial<WorkCommon> & { title: string };
  platforms?: PartialWorkPlatforms;
  publishStates?: Partial<Record<PlatformId, Partial<PlatformPublishState>>>;
  notes?: string;
}

export interface UpdateWorkInput {
  accountId?: string;
  externalId?: string | null;
  status?: WorkStatus;
  common?: Partial<WorkCommon>;
  platforms?: PartialWorkPlatforms;
  publishStates?: Partial<Record<PlatformId, Partial<PlatformPublishState>>>;
  notes?: string;
}

export interface TemplatePreset {
  id: string;
  accountId?: string;
  name: string;
  description?: string;
  tags: string[];
  descriptionFooter?: string;
  defaultPlatforms: Partial<Work["platforms"]>;
  createdAt: string;
  updatedAt: string;
}

export interface CreateTemplateInput {
  accountId?: string;
  name: string;
  description?: string;
  tags?: string[];
  descriptionFooter?: string;
  defaultPlatforms?: PartialWorkPlatforms;
}

export interface UpdateTemplateInput {
  accountId?: string;
  name?: string;
  description?: string;
  tags?: string[];
  descriptionFooter?: string;
  defaultPlatforms?: PartialWorkPlatforms;
}

export type FillStepStatus = "success" | "warning" | "error" | "skipped";

export interface FillStepResult {
  step: string;
  label: string;
  status: FillStepStatus;
  message: string;
  durationMs: number;
  selectorUsed?: string;
}

export interface FillReport {
  id?: string;
  workId: string;
  platform: PlatformId;
  startedAt: string;
  finishedAt: string;
  successCount: number;
  warningCount: number;
  errorCount: number;
  steps: FillStepResult[];
}

export type MediaStorageMode = "copy" | "move" | "reference";

export type MediaFolderStructure = "by_month_work" | "by_work" | "flat";

export type TagPlacement = "append_newline" | "append_inline";

export type ThemePreference = "system" | "light" | "dark";

export interface MediaLibrarySettings {
  rootDir: string;
  storageMode: MediaStorageMode;
  folderStructure: MediaFolderStructure;
  cleanupOnDelete: boolean;
  autoProbeVideo: boolean;
  saveMetadataSidecar: boolean;
}

export interface PublishingDefaultsSettings {
  tagPlacement: TagPlacement;
  defaultIsOriginal: boolean;
  autoOpenPendingInBackground: boolean;
  defaultDispatchMode?: PublishDispatchMode;
  defaultStaggerSeconds?: number;
}

export interface McpSettings {
  httpEnabled: boolean;
}

export interface FillOptions {
  fillTitle: boolean;
  fillDescription: boolean;
  fillTags: boolean;
  uploadCover: boolean;
  fillOriginal: boolean;
  fillChapters: boolean;
  fillExtra: boolean;
  fillSchedule: boolean;
  uploadVideoSmallOnly: boolean;
  tagPlacement?: TagPlacement;
}

export interface UpdatePublishStateInput {
  status?: PublishStatus;
  publishedUrl?: string | null;
  publishedAt?: string | null;
  lastFilledAt?: string | null;
  lastError?: string | null;
  fillReport?: FillReport;
}

export interface ExternalFieldMapping {
  /** Dot-path to items array in API response, e.g. "data.items" */
  listPath?: string;
  /** Dot-path to external ID field, e.g. "id" */
  idField?: string;
  /** Dot-path to title field, e.g. "title" */
  titleField: string;
  shortTitleField?: string;
  descriptionField?: string;
  tagsField?: string;
  isOriginalField?: string;
  videoPathField?: string;
  coverFourByThreeField?: string;
  coverLandscapeField?: string;
  coverPortraitField?: string;
  chaptersField?: string;
  scheduledAtField?: string;
  locationField?: string;
  notesField?: string;
  bilibiliCategoryField?: string;
  bilibiliDynamicField?: string;
  channelsOriginalCategoryField?: string;
  collectionField?: string;
}

export interface ExternalApiConfig {
  enabled: boolean;
  baseUrl: string;
  listEndpoint: string;
  method?: "GET" | "POST";
  authHeaderName?: string;
  authHeaderValue?: string;
  headers?: Record<string, string>;
  mapping: ExternalFieldMapping;
  autoSyncIntervalMins?: number;
}

export type CustomSelectorsMap = Partial<Record<PlatformId, Record<string, string>>>;

export interface AppSettings {
  apiPort: number;
  apiKey: string;
  mediaDir: string;
  autoOpenTray: boolean;
  externalApi: ExternalApiConfig;
  customSelectors: CustomSelectorsMap;
  theme?: ThemePreference;
  minimizeToTrayOnClose?: boolean;
  mediaLibrary?: MediaLibrarySettings;
  publishingDefaults?: PublishingDefaultsSettings;
  mcp?: McpSettings;
}

/** REST API request / response payloads */

export interface HealthResponse {
  status: "ok";
  version: string;
  appName: string;
  uptimeSecs: number;
  ffmpegAvailable: boolean;
  ffprobeAvailable: boolean;
  worksCount: number;
  wsClients: number;
}

export interface WorksQueryParams {
  accountId?: string;
  q?: string;
  status?: WorkStatus;
  platform?: PlatformId;
  limit?: number;
  offset?: number;
}

export interface WorksListResponse {
  items: Work[];
  total: number;
}

export interface DeleteResponse {
  deleted: boolean;
  id: string;
}

export interface LogsQueryParams {
  accountId?: string;
  workId?: string;
  platform?: PlatformId;
  limit?: number;
}

export interface UploadAssetResponse {
  workId: string;
  kind: AssetKind;
  localPath: string;
  assetUrl: string;
  sizeBytes: number;
  work?: Work;
  storedPath?: string;
  originalPath?: string | null;
  storageMode?: MediaStorageMode;
  clonedCow?: boolean;
}

export interface MediaLibraryStats {
  rootDir: string;
  exists: boolean;
  totalBytes: number;
  videoCount: number;
  coverCount: number;
  workFolderCount: number;
  dbBytes: number;
  dbPath: string;
  mcpBinaryPath?: string | null;
  mcpHttpUrl: string;
}

export interface ImportAssetResponse {
  work: Work;
  storedPath: string;
  originalPath?: string | null;
  storageMode: MediaStorageMode;
  clonedCow?: boolean;
  sizeBytes: number;
}

export interface OpenDirectoryResponse {
  ok: boolean;
  path: string;
}

export interface PickDirectoryResponse {
  cancelled: boolean;
  path?: string | null;
}

export interface MigrateMediaRequest {
  targetDir?: string;
  storageMode?: MediaStorageMode;
}

export interface MigrateMediaResponse {
  migratedWorks: number;
  migratedFiles: number;
  skipped: number;
  errors: string[];
}

export interface BackupBundle {
  version: string;
  exportedAt: string;
  works: Work[];
  templates: TemplatePreset[];
  settings: AppSettings;
}

export interface ImportBackupResponse {
  worksImported: number;
  templatesImported: number;
  settingsUpdated: boolean;
}

export interface McpToolSummary {
  name: string;
  description?: string;
}

export interface McpTestResponse {
  ok: boolean;
  protocolVersion?: string;
  serverName?: string;
  serverVersion?: string;
  tools: McpToolSummary[];
  error?: string;
}

export interface RevealRequest {
  path: string;
}

export interface RevealResponse {
  ok: boolean;
  path: string;
}

export interface ProbeVideoRequest {
  path: string;
}

export interface ProbeVideoResponse {
  durationSecs: number;
  width: number;
  height: number;
  fps: number;
  sizeBytes: number;
  codec: string;
  aspectRatio: string;
}

export interface ExtractFrameRequest {
  videoPath: string;
  timestampSecs: number;
  orientation?: CoverOrientation;
}

export interface ExtractFrameResponse {
  coverPath: string;
  width: number;
  height: number;
}

export interface SyncExternalResponse {
  synced: number;
  created: number;
  updated: number;
  errors: string[];
}

/** WebSocket live event union (`GET /ws`) */
export type WsEvent =
  | {
      type: "work.created";
      timestamp: string;
      payload: { work: Work };
    }
  | {
      type: "work.updated";
      timestamp: string;
      payload: { work: Work };
    }
  | {
      type: "work.deleted";
      timestamp: string;
      payload: { id: string };
    }
  | {
      type: "publish.updated";
      timestamp: string;
      payload: {
        workId: string;
        platform: PlatformId;
        state: PlatformPublishState;
        workStatus: WorkStatus;
      };
    }
  | {
      type: "log.created";
      timestamp: string;
      payload: { report: FillReport };
    }
  | {
      type: "extension.heartbeat";
      timestamp: string;
      payload: {
        clientId?: string;
        accountId?: string;
        platform?: PlatformId | null;
        url?: string;
        wsClients?: number;
        disconnected?: boolean;
      };
    }
  | {
      type: "extension.sessions";
      timestamp: string;
      payload: {
        sessions: ConnectedExtensionSession[];
      };
    }
  | {
      type: "account.created";
      timestamp: string;
      payload: { account: Account };
    }
  | {
      type: "account.updated";
      timestamp: string;
      payload: { account: Account };
    }
  | {
      type: "account.deleted";
      timestamp: string;
      payload: { id: string };
    }
  | {
      type: "job.created";
      timestamp: string;
      payload: { job: PublishJob };
    }
  | {
      type: "job.updated";
      timestamp: string;
      payload: { job: PublishJob };
    }
  | {
      type: "job.deleted";
      timestamp: string;
      payload: { id: string };
    }
  | {
      type: "job.dispatch";
      timestamp: string;
      payload: {
        job: PublishJob;
        work: Work;
        account: Account;
      };
    };

/** Shared Chrome Extension Adapter Contracts (`ext-core` <-> `ext-adapters`) */

export interface BinaryAssetPayload {
  bytes: Uint8Array;
  fileName: string;
  mimeType: string;
}

export interface FillContext {
  work: Work;
  options: FillOptions;
  /** Primary cover image matching the platform's preferred orientation (or fallback) */
  coverAsset?: BinaryAssetPayload | null;
  /** Optional explicit 4:3 horizontal cover (used by 抖音横封面 4:3 & B站 4:3 封面) */
  fourByThreeCoverAsset?: BinaryAssetPayload | null;
  /** Optional explicit landscape 16:9 cover (used by B站主封面 & 视频号横封面) */
  landscapeCoverAsset?: BinaryAssetPayload | null;
  /** Optional explicit portrait 3:4 cover (used by 抖音竖封面 3:4 / 小红书 / 视频号 / 快手) */
  portraitCoverAsset?: BinaryAssetPayload | null;
  /** Optional small video binary (<512MB) when options.uploadVideoSmallOnly is enabled */
  videoAsset?: BinaryAssetPayload | null;
  /** Per-platform user CSS selector overrides: fieldKey -> CSS selector */
  customSelectors?: Record<string, string>;
  /** Emitted live after each step completes so Side Panel updates incrementally */
  onStepProgress?: (step: FillStepResult) => void;
  /** Optional Document root override for isolated DOM unit testing */
  doc?: Document;
}

export interface PlatformAdapter {
  readonly id: PlatformId;
  readonly name: string;
  matchUrl(url: string): boolean;
  fill(ctx: FillContext): Promise<FillReport>;
}

/** Factory helpers for default structures */

export const DEFAULT_FILL_OPTIONS: Readonly<FillOptions> = {
  fillTitle: true,
  fillDescription: true,
  fillTags: true,
  uploadCover: true,
  fillOriginal: true,
  fillChapters: true,
  fillExtra: true,
  fillSchedule: true,
  uploadVideoSmallOnly: false,
  tagPlacement: "append_newline",
};

export function createDefaultFillOptions(): FillOptions {
  return { ...DEFAULT_FILL_OPTIONS };
}

export function createDefaultWorkPlatforms(): WorkPlatforms {
  return {
    bilibili: {
      copyright: "original",
      category: ["科技"],
      allowReprint: false,
      allowRemix: false,
      noWatermark: false,
      openSubtitle: false,
      enableChapters: true,
    },
    douyin: {
      isOriginal: true,
      allowDownload: true,
      visibility: "public",
      enableChapters: true,
    },
    xiaohongshu: {
      isOriginal: true,
      visibility: "public",
      enableChapters: true,
    },
    channels: {
      isOriginal: true,
      originalCategory: "科技数码",
    },
    kuaishou: {
      isOriginal: true,
      category: ["科技数码", "软件教程"],
      visibility: "public",
      allowDownload: true,
      allowDuet: true,
      enableChapters: true,
    },
  };
}

export function createDefaultPublishStates(): Record<PlatformId, PlatformPublishState> {
  return {
    bilibili: { status: "pending" },
    douyin: { status: "pending" },
    xiaohongshu: { status: "pending" },
    channels: { status: "pending" },
    kuaishou: { status: "pending" },
  };
}

export function createDefaultWorkCommon(overrides?: Partial<WorkCommon>): WorkCommon {
  return {
    title: "",
    shortTitle: "",
    description: "",
    tags: [],
    isOriginal: true,
    video: { localPath: "" },
    covers: {},
    chapters: [],
    scheduledAt: null,
    location: "",
    ...overrides,
  };
}

export function createDefaultExternalFieldMapping(): ExternalFieldMapping {
  return {
    listPath: "items",
    idField: "id",
    titleField: "title",
    shortTitleField: "shortTitle",
    descriptionField: "description",
    tagsField: "tags",
    isOriginalField: "isOriginal",
    videoPathField: "videoPath",
    coverFourByThreeField: "coverFourByThree",
    coverLandscapeField: "coverLandscape",
    coverPortraitField: "coverPortrait",
    chaptersField: "chapters",
    scheduledAtField: "scheduledAt",
    locationField: "location",
    notesField: "notes",
  };
}

export function createDefaultMediaLibrarySettings(
  overrides?: Partial<MediaLibrarySettings>,
): MediaLibrarySettings {
  return {
    rootDir: "",
    storageMode: "copy",
    folderStructure: "by_month_work",
    cleanupOnDelete: false,
    autoProbeVideo: true,
    saveMetadataSidecar: true,
    ...overrides,
  };
}

export function createDefaultPublishingDefaultsSettings(
  overrides?: Partial<PublishingDefaultsSettings>,
): PublishingDefaultsSettings {
  return {
    tagPlacement: "append_newline",
    defaultIsOriginal: true,
    autoOpenPendingInBackground: false,
    defaultDispatchMode: "concurrent",
    defaultStaggerSeconds: 30,
    ...overrides,
  };
}

export function createDefaultMcpSettings(overrides?: Partial<McpSettings>): McpSettings {
  return {
    httpEnabled: true,
    ...overrides,
  };
}

export function createDefaultAppSettings(): AppSettings {
  return {
    apiPort: 28650,
    apiKey: "",
    mediaDir: "",
    autoOpenTray: true,
    externalApi: {
      enabled: false,
      baseUrl: "",
      listEndpoint: "/works",
      method: "GET",
      authHeaderName: "Authorization",
      authHeaderValue: "",
      headers: {},
      mapping: createDefaultExternalFieldMapping(),
      autoSyncIntervalMins: 0,
    },
    customSelectors: {},
    theme: "system",
    minimizeToTrayOnClose: true,
    mediaLibrary: createDefaultMediaLibrarySettings(),
    publishingDefaults: createDefaultPublishingDefaultsSettings(),
    mcp: createDefaultMcpSettings(),
  };
}

export function computeWorkStatus(
  publishStates: Record<PlatformId, PlatformPublishState>,
  currentStatus?: WorkStatus,
): WorkStatus {
  const states = PLATFORM_IDS.map((p) => publishStates[p]?.status ?? "pending");
  const publishedCount = states.filter((s) => s === "published").length;
  if (publishedCount === PLATFORM_IDS.length) {
    return "published";
  }
  if (publishedCount > 0 || states.some((s) => s === "filled")) {
    return "partial";
  }
  if (currentStatus === "draft") {
    return "draft";
  }
  return "ready";
}
