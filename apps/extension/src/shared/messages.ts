import type {
  Account,
  CustomSelectorsMap,
  FillOptions,
  FillReport,
  FillStepResult,
  HealthResponse,
  PlatformId,
  PublishingDefaultsSettings,
  RevealResponse,
  UpdatePublishStateInput,
  Work,
  WorksListResponse,
  WorksQueryParams,
} from "@creatorflow/shared";
import type { PageDiagnostics } from "../content/core/dom-engine";
import type { DataSourceMode, ExtensionSettings } from "./storage";

export type VideoUploadPhase = "idle" | "uploading" | "processing" | "ready" | "failed";

export interface PageAutomationState {
  platform: PlatformId | null;
  url: string;
  needsLogin: boolean;
  hasCaptcha: boolean;
  /** True iff uploadPhase === "uploading" || uploadPhase === "processing" */
  uploading: boolean;
  /** True iff uploadPhase === "ready" */
  videoReady: boolean;
  uploadPhase: VideoUploadPhase;
  /** Parsed upload percentage 0..100 when detectable in DOM, else null */
  uploadProgress: number | null;
  uploadStatusText?: string;
  hasVideoInput: boolean;
  coverReady: boolean;
  bilibiliMetadataReady?: boolean;
  /** Random id of the content script's document. Changes on reload or navigation. */
  documentId?: string;
  chaptersReady: boolean;
  uploadError?: string;
  reason?: string;
}

export interface OptInPublishResult {
  clicked: boolean;
  published: boolean;
  needsVerification: boolean;
  publishedUrl?: string;
  message: string;
}

export interface ActiveRunnerJobSummary {
  jobId: string;
  workId?: string;
  platform: PlatformId;
  stage: string;
  stageMessage?: string;
  tabId?: number;
}

export interface RunnerStatusSnapshot {
  connected: boolean;
  bilibiliQueryStatus?: "idle" | "ready" | "login" | "blocked" | "error";
  accountId: string;
  accountName: string;
  enabled: boolean;
  activeJobId: string | null;
  activePlatform: PlatformId | null;
  activeStage: string | null;
  activeJobs: ActiveRunnerJobSummary[];
}

export type PipelineStage =
  | "probing"
  | "uploading"
  | "waiting_upload"
  | "waiting_chapters"
  | "filling"
  | "done"
  | "needs_attention"
  | "error"
  | "cancelled";

export interface SerializedBinaryAsset {
  base64: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
}

export interface ActiveTabInfo {
  tabId: number | null;
  url: string;
  title: string;
  platform: PlatformId | null;
  isUploadPage: boolean;
  contentScriptReady: boolean;
}

export interface HealthCheckResult {
  ok: boolean;
  mode: DataSourceMode;
  latencyMs: number;
  health?: HealthResponse;
  externalCount?: number;
  externalSampleTitle?: string;
  error?: string;
}

/** Messages handled by the MV3 Background Service Worker */
export type BackgroundRequest =
  | { type: "BG_HEALTH_CHECK" }
  | { type: "BG_TEST_CONNECTION"; settings: ExtensionSettings }
  | { type: "BG_LIST_WORKS"; params?: WorksQueryParams }
  | { type: "BG_GET_WORK"; id: string }
  | {
      type: "BG_MARK_PUBLISHED";
      workId: string;
      platform: PlatformId;
      input: UpdatePublishStateInput;
    }
  | { type: "BG_SAVE_FILL_LOG"; report: FillReport }
  | { type: "BG_REVEAL_VIDEO"; path: string }
  | { type: "BG_OPEN_PENDING_PLATFORMS"; work: Work; platforms?: PlatformId[] }
  | { type: "BG_OPEN_URL"; url: string }
  | { type: "BG_PING_ACTIVE_TAB" }
  | { type: "BG_DIAGNOSE_ACTIVE_TAB"; tabId: number }
  | { type: "BG_CAPTURE_TAB_URL"; tabId: number }
  | { type: "BG_SYNC_LOCAL_SELECTORS"; forceApplyDefaults?: boolean }
  | { type: "BG_PUSH_LOCAL_SELECTORS"; customSelectors: CustomSelectorsMap }
  | {
      type: "BG_TRIGGER_FILL";
      tabId: number;
      runId: string;
      work: Work;
      platform: PlatformId;
      options: FillOptions;
    }
  | {
      type: "BG_UPLOAD_VIDEO";
      tabId: number;
      work: Work;
      platform: PlatformId;
    }
  | {
      type: "BG_UPLOAD_AND_FILL";
      tabId: number;
      workId: string;
      work: Work;
      platform: PlatformId;
      runId?: string;
      options?: FillOptions;
    }
  | {
      type: "BG_CANCEL_UPLOAD_AND_FILL";
      tabId: number;
    }
  | {
      type: "BG_SKIP_UPLOAD_WAIT";
      tabId: number;
    }
  | {
      type: "BG_FILL_BILIBILI_CHAPTERS";
      chaptersText: string;
      expectedCount: number;
    }
  | { type: "BG_LIST_ACCOUNTS" }
  | { type: "BG_GET_RUNNER_STATUS" };

/** Messages handled by the Content Script */
export type ContentRequest =
  | {
      type: "PREFILL_BILIBILI";
      runId: string;
      work: Work;
      options: FillOptions;
      customSelectors?: Record<string, string>;
    }
  | { type: "CANCEL_BILIBILI_PREFILL"; runId: string }
  | { type: "PING_PLATFORM" }
  | { type: "DIAGNOSE_PAGE" }
  | { type: "CAPTURE_CURRENT_URL" }
  | { type: "CHECK_PAGE_STATE"; platform: PlatformId }
  | {
      type: "EXECUTE_PUBLISH_CLICK";
      platform: PlatformId;
      /** Refuse to click when the page is no longer the document that received the upload. */
      expectedDocumentId?: string;
    }
  | {
      type: "VIDEO_TRANSFER_START";
      transferId: string;
      fileName: string;
      mimeType: string;
      totalBytes: number;
    }
  | {
      type: "VIDEO_TRANSFER_CHUNK";
      transferId: string;
      index: number;
      base64: string;
    }
  | {
      type: "VIDEO_TRANSFER_ABORT";
      transferId: string;
    }
  | {
      type: "EXECUTE_UPLOAD_VIDEO";
      work: Work;
      platform: PlatformId;
      videoAsset?: SerializedBinaryAsset | null;
      videoTransferId?: string;
      customSelectors?: Record<string, string>;
    }
  | {
      type: "EXECUTE_FILL";
      runId: string;
      work: Work;
      platform: PlatformId;
      options: FillOptions;
      /** Refuse to fill when the page is no longer the document that received the upload. */
      expectedDocumentId?: string;
      coverAsset?: SerializedBinaryAsset | null;
      fourByThreeCoverAsset?: SerializedBinaryAsset | null;
      landscapeCoverAsset?: SerializedBinaryAsset | null;
      portraitCoverAsset?: SerializedBinaryAsset | null;
      videoAsset?: SerializedBinaryAsset | null;
      videoTransferId?: string;
      customSelectors?: Record<string, string>;
    };

/** Broadcast events pushed live to Side Panel */
export type BroadcastEvent =
  | {
      type: "FILL_STEP_PROGRESS";
      runId: string;
      workId: string;
      platform: PlatformId;
      step: FillStepResult;
    }
  | {
      type: "ACTIVE_TAB_CHANGED";
      tab: ActiveTabInfo;
    }
  | {
      type: "HEALTH_STATUS_UPDATE";
      result: HealthCheckResult;
    }
  | {
      type: "REMOTE_DATA_CHANGED";
      eventType: string;
    }
  | {
      type: "RUNNER_STATUS_UPDATE";
      status: RunnerStatusSnapshot;
    }
  | {
      type: "PIPELINE_STAGE_UPDATE";
      tabId: number;
      runId: string;
      platform: PlatformId;
      stage: PipelineStage;
      message: string;
      uploadProgress?: number | null;
      uploadPhase?: VideoUploadPhase;
      canSkipWait?: boolean;
    };

export type ApiResponse<T> = { ok: true; data: T } | { ok: false; error: string };

export interface BackgroundResponseMap {
  BG_HEALTH_CHECK: HealthCheckResult;
  BG_TEST_CONNECTION: HealthCheckResult;
  BG_LIST_WORKS: ApiResponse<WorksListResponse>;
  BG_GET_WORK: ApiResponse<Work>;
  BG_MARK_PUBLISHED: ApiResponse<Work>;
  BG_SAVE_FILL_LOG: ApiResponse<{ saved: boolean }>;
  BG_REVEAL_VIDEO: ApiResponse<RevealResponse>;
  BG_OPEN_PENDING_PLATFORMS: ApiResponse<{ opened: PlatformId[]; urls: string[] }>;
  BG_OPEN_URL: ApiResponse<{ tabId?: number }>;
  BG_PING_ACTIVE_TAB: ActiveTabInfo;
  BG_DIAGNOSE_ACTIVE_TAB: ApiResponse<PageDiagnostics>;
  BG_CAPTURE_TAB_URL: ApiResponse<{ url: string; title: string }>;
  BG_SYNC_LOCAL_SELECTORS: ApiResponse<{
    customSelectors: CustomSelectorsMap;
    publishingDefaults?: PublishingDefaultsSettings;
  }>;
  BG_PUSH_LOCAL_SELECTORS: ApiResponse<{ synced: boolean }>;
  BG_TRIGGER_FILL: ApiResponse<{ report: FillReport; warnings: string[] }>;
  BG_UPLOAD_VIDEO: ApiResponse<{ step: FillStepResult; warnings: string[] }>;
  BG_UPLOAD_AND_FILL: ApiResponse<{
    report?: FillReport;
    warnings: string[];
    outcome?: "done" | "needs_attention" | "cancelled" | "failed";
    message?: string;
    attentionReason?: string;
  }>;
  BG_CANCEL_UPLOAD_AND_FILL: ApiResponse<{ cancelled: boolean }>;
  BG_SKIP_UPLOAD_WAIT: ApiResponse<{ skipped: boolean }>;
  BG_FILL_BILIBILI_CHAPTERS: ApiResponse<{
    saved: boolean;
    unchanged: boolean;
    chapterCount: number;
    errorMessage?: string;
  }>;
  BG_LIST_ACCOUNTS: ApiResponse<Account[]>;
  BG_GET_RUNNER_STATUS: RunnerStatusSnapshot;
}

export async function sendBackgroundMessage<TReq extends BackgroundRequest>(
  request: TReq,
): Promise<BackgroundResponseMap[TReq["type"]]> {
  return chrome.runtime.sendMessage(request) as Promise<BackgroundResponseMap[TReq["type"]]>;
}
