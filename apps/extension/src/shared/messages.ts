import type {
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
      type: "BG_FILL_BILIBILI_CHAPTERS";
      chaptersText: string;
      expectedCount: number;
    };

/** Messages handled by the Content Script */
export type ContentRequest =
  | { type: "PING_PLATFORM" }
  | { type: "DIAGNOSE_PAGE" }
  | { type: "CAPTURE_CURRENT_URL" }
  | {
      type: "EXECUTE_UPLOAD_VIDEO";
      work: Work;
      platform: PlatformId;
      videoAsset?: SerializedBinaryAsset | null;
      customSelectors?: Record<string, string>;
    }
  | {
      type: "EXECUTE_FILL";
      runId: string;
      work: Work;
      platform: PlatformId;
      options: FillOptions;
      coverAsset?: SerializedBinaryAsset | null;
      fourByThreeCoverAsset?: SerializedBinaryAsset | null;
      landscapeCoverAsset?: SerializedBinaryAsset | null;
      portraitCoverAsset?: SerializedBinaryAsset | null;
      videoAsset?: SerializedBinaryAsset | null;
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
  BG_FILL_BILIBILI_CHAPTERS: ApiResponse<{
    saved: boolean;
    unchanged: boolean;
    chapterCount: number;
    errorMessage?: string;
  }>;
}

export async function sendBackgroundMessage<TReq extends BackgroundRequest>(
  request: TReq,
): Promise<BackgroundResponseMap[TReq["type"]]> {
  return chrome.runtime.sendMessage(request) as Promise<BackgroundResponseMap[TReq["type"]]>;
}
