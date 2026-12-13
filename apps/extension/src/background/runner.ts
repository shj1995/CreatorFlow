import {
  createDefaultFillOptions,
  PLATFORM_RULES,
  type Account,
  type FillReport,
  type PlatformId,
  type PublishJob,
  type PublishJobStatus,
  type TagPlacement,
  type Work,
} from "@creatorflow/shared";
import {
  fetchLocalAppSettings,
  getLocalAccount,
  prepareFillAssets,
  streamWorkVideoToTab,
} from "../shared/api-gateway";
import type {
  ActiveRunnerJobSummary,
  BroadcastEvent,
  ContentRequest,
  OptInPublishResult,
  PageAutomationState,
  RunnerStatusSnapshot,
} from "../shared/messages";
import {
  getExtensionSettings,
  isLocalQueryTarget,
  saveExtensionSettings,
  type ExtensionSettings,
} from "../shared/storage";
import { classifyBilibiliReply, queryBilibili, type BilibiliReply } from "./bilibili-query";
import {
  AbortError,
  AsyncSemaphore,
  defaultCheckTabExists,
  isAbortError,
  runUploadThenWaitForReady,
  startBilibiliPrefill,
  sleepWithSignals,
  waitForTabComplete,
  type UploadWaitTimingOptions,
} from "./upload-wait";

export const RUNNER_KEEPALIVE_ALARM = "creatorflow-runner-keepalive";
const TAB_LOAD_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_CONCURRENT_STREAMS = 2;
const ATTENTION_FOCUS_DEBOUNCE_MS = 1_500;

export interface RunnerDeps {
  sendToTabWithInjection: <TResponse>(tabId: number, message: ContentRequest, injectIfMissing?: boolean) => Promise<TResponse>;
  broadcastEvent: (event: BroadcastEvent) => void;
  syncSidePanelForTab: (tabId: number, url?: string) => Promise<void>;
  inspectActiveTab: () => Promise<{ platform: PlatformId | null; url: string }>;
  // Optional hooks primarily for deterministic unit testing
  getSettings?: () => Promise<ExtensionSettings>;
  createWebSocket?: (url: string) => WebSocket;
  streamVideo?: typeof streamWorkVideoToTab;
  prepareAssets?: typeof prepareFillAssets;
  fetchAppSettings?: typeof fetchLocalAppSettings;
  checkTabExists?: (tabId: number) => Promise<boolean>;
  waitForTabLoad?: (tabId: number, timeoutMs?: number, signal?: AbortSignal) => Promise<boolean>;
  focusTab?: (tabId: number) => Promise<void>;
  createTab?: (opts: {
    url: string;
    active: boolean;
    windowId?: number;
  }) => Promise<{ id?: number; windowId?: number }>;
  getTab?: (
    tabId: number,
  ) => Promise<{ id?: number; url?: string; status?: string; windowId?: number }>;
  getTargetWindowId?: () => Promise<number | undefined>;
  maxConcurrentStreams?: number;
  uploadWaitTimings?: UploadWaitTimingOptions;
  tabPostLoadSettleMs?: number;
  fillFocusSettleMs?: number;
  publishJitterRangeMs?: [number, number];
  reconnectDelayMs?: number;
  heartbeatIntervalMs?: number;
}

export interface JobDispatchPayload {
  job: PublishJob;
  work: Work;
  account?: Account;
}

export interface JobProgressFramePayload {
  jobId: string;
  status: PublishJobStatus;
  stageMessage?: string;
  attentionReason?: string;
  errorMessage?: string;
  tabId?: number;
  publishedUrl?: string;
  fillReport?: FillReport;
}

interface ActiveJobRun {
  jobId: string;
  workId: string;
  platform: PlatformId;
  stage: PublishJobStatus;
  stageMessage: string;
  tabId?: number;
  abortController: AbortController;
  abortReason?: "cancelled" | "tab_closed";
  prefill?: ReturnType<typeof startBilibiliPrefill>;
  startedAt: number;
}

function randomInt(min: number, max: number): number {
  if (max <= min) return min;
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

const CLEAN_UPLOAD_PAGE_PATTERNS: Record<PlatformId, RegExp> = {
  bilibili: /^https?:\/\/member\.bilibili\.com\/platform\/upload\/video(\/|$|\?|#)/i,
  douyin: /^https?:\/\/creator\.douyin\.com\/creator-micro\/content\/(upload|publish|post)(\/|$|\?|#)/i,
  xiaohongshu: /^https?:\/\/creator\.xiaohongshu\.com\/publish\/publish(\/|$|\?|#)/i,
  channels: /^https?:\/\/channels\.weixin\.qq\.com\/platform\/post\/(create|edit)(\/|$|\?|#)/i,
  kuaishou: /^https?:\/\/cp\.kuaishou\.com\/article\/publish(\/|$|\?|#)/i,
};

function isCleanUploadPageUrl(url: string | undefined, platform: PlatformId): boolean {
  if (!url) return false;
  return CLEAN_UPLOAD_PAGE_PATTERNS[platform].test(url);
}

async function defaultFocusTabSafely(tabId: number): Promise<void> {
  if (typeof chrome === "undefined" || !chrome.tabs?.update) return;
  try {
    const tab = await chrome.tabs.update(tabId, { active: true });
    if (tab?.windowId !== undefined && chrome.windows?.update) {
      await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
    }
  } catch {
    // Ignore if tab closed
  }
}

async function defaultGetTargetWindowId(): Promise<number | undefined> {
  if (typeof chrome === "undefined" || !chrome.windows?.getLastFocused) return undefined;
  try {
    const win = await chrome.windows.getLastFocused({ windowTypes: ["normal"] });
    return typeof win?.id === "number" ? win.id : undefined;
  } catch {
    return undefined;
  }
}

export class AccountRunnerController {
  private ws: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private clientId = `ext-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  private boundAccountId = "";
  private boundApiUrl = "";
  private boundApiKey = "";
  private cachedSettings: ExtensionSettings | null = null;
  private queryStatus: RunnerStatusSnapshot["bilibiliQueryStatus"] = "idle";
  private readonly queries = new Map<string, AbortController>();

  // Concurrent multi-platform active job tracking (serialized strictly per platform)
  private readonly activeRuns = new Map<string, ActiveJobRun>();
  private readonly activePlatformRuns = new Map<PlatformId, string>();

  // Latest-wins per-job WS progress buffer so disconnects never drop terminal frames
  private readonly pendingProgressFrames = new Map<string, JobProgressFramePayload>();

  // Concurrency coordinators
  private readonly tabCreateMutex = new AsyncSemaphore(1);
  private readonly videoStreamSemaphore: AsyncSemaphore;
  private readonly fillFocusMutex = new AsyncSemaphore(1);
  private sharedWindowId: number | undefined = undefined;
  private lastAttentionFocusAt = 0;

  private readonly onTabRemovedListener = (tabId: number) => {
    this.handleTabRemoved(tabId);
  };
  private tabListenerAttached = false;

  constructor(private readonly deps: RunnerDeps) {
    this.videoStreamSemaphore = new AsyncSemaphore(
      deps.maxConcurrentStreams ?? DEFAULT_MAX_CONCURRENT_STREAMS,
    );
    this.attachTabListeners();
  }

  private attachTabListeners(): void {
    if (this.tabListenerAttached) return;
    if (typeof chrome !== "undefined" && chrome.tabs?.onRemoved?.addListener) {
      chrome.tabs.onRemoved.addListener(this.onTabRemovedListener);
      this.tabListenerAttached = true;
    }
  }

  dispose(): void {
    this.disconnect();
    for (const run of this.activeRuns.values()) {
      run.abortReason = "cancelled";
      run.abortController.abort();
    }
    this.activeRuns.clear();
    this.activePlatformRuns.clear();
    if (this.tabListenerAttached && typeof chrome !== "undefined" && chrome.tabs?.onRemoved?.removeListener) {
      chrome.tabs.onRemoved.removeListener(this.onTabRemovedListener);
      this.tabListenerAttached = false;
    }
  }

  getStatus(): RunnerStatusSnapshot {
    const activeJobs: ActiveRunnerJobSummary[] = Array.from(this.activeRuns.values()).map(
      (run) => ({
        jobId: run.jobId,
        workId: run.workId,
        platform: run.platform,
        stage: run.stage,
        stageMessage: run.stageMessage,
        tabId: run.tabId,
      }),
    );
    const primary = activeJobs[0] ?? null;

    return {
      connected: this.ws?.readyState === WebSocket.OPEN,
      bilibiliQueryStatus: this.queryStatus,
      accountId: this.cachedSettings?.accountId ?? (this.boundAccountId || "acc-default"),
      accountName: this.cachedSettings?.accountName ?? "默认账号",
      enabled:
        (this.cachedSettings?.mode ?? "local") === "local" &&
        this.cachedSettings?.enableBackgroundRunner !== false,
      activeJobId: primary?.jobId ?? null,
      activePlatform: primary?.platform ?? null,
      activeStage: primary?.stageMessage ?? null,
      activeJobs,
    };
  }

  getStatusSnapshot(): RunnerStatusSnapshot {
    return this.getStatus();
  }

  private emitStatus(): void {
    this.deps.broadcastEvent({
      type: "RUNNER_STATUS_UPDATE",
      status: this.getStatus(),
    });
  }

  private async loadSettings(): Promise<ExtensionSettings> {
    return this.deps.getSettings ? this.deps.getSettings() : getExtensionSettings();
  }

  async ensureAlarm(): Promise<void> {
    try {
      if (typeof chrome === "undefined" || !chrome.alarms) return;
      const existing = await chrome.alarms.get(RUNNER_KEEPALIVE_ALARM);
      if (!existing) {
        await chrome.alarms.create(RUNNER_KEEPALIVE_ALARM, { periodInMinutes: 1 });
      }
    } catch {
      // Ignore if alarms unavailable
    }
  }

  async syncWithSettings(forceReconnect = false): Promise<void> {
    const settings = await this.loadSettings();
    this.cachedSettings = settings;

    if (settings.mode !== "local" || !settings.enableBackgroundRunner) {
      this.disconnect();
      this.emitStatus();
      return;
    }

    await this.ensureAlarm();

    const configChanged =
      this.boundAccountId !== settings.accountId ||
      this.boundApiUrl !== settings.localApiUrl ||
      this.boundApiKey !== settings.localApiKey;

    if (forceReconnect || configChanged) {
      this.disconnect();
    }

    this.boundAccountId = settings.accountId;
    this.boundApiUrl = settings.localApiUrl;
    this.boundApiKey = settings.localApiKey;

    if (
      this.ws &&
      (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)
    ) {
      if (this.ws.readyState === WebSocket.OPEN) {
        await this.sendHelloOrHeartbeat("extension.heartbeat");
        this.flushPendingProgressFrames();
      }
      return;
    }

    this.connect(settings);
  }

  private disconnect(): void {
    this.cancelBilibiliQueries();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.onclose = null;
        this.ws.onerror = null;
        this.ws.onmessage = null;
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }

  private connect(settings: ExtensionSettings): void {
    const wsFactory =
      this.deps.createWebSocket ??
      (typeof WebSocket !== "undefined" ? (url: string) => new WebSocket(url) : null);
    if (!wsFactory) return;

    try {
      const wsBase = settings.localApiUrl.trim().replace(/\/+$/, "").replace(/^http/i, "ws");
      const wsUrl = settings.localApiKey.trim()
        ? `${wsBase}/ws?token=${encodeURIComponent(settings.localApiKey.trim())}`
        : `${wsBase}/ws`;

      const socket = wsFactory(wsUrl);
      this.ws = socket;

      socket.onopen = () => {
        if (this.ws !== socket) return;
        this.emitStatus();
        void this.sendHelloOrHeartbeat("extension.hello");
        this.flushPendingProgressFrames();
        if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = setInterval(() => {
          void this.sendHelloOrHeartbeat("extension.heartbeat");
        }, this.deps.heartbeatIntervalMs ?? 20_000);
      };

      socket.onmessage = (ev) => {
        if (this.ws === socket) this.handleWsMessage(String(ev.data));
      };

      socket.onerror = () => {
        // onclose handles reconnect
      };

      socket.onclose = () => {
        if (this.ws === socket) {
          this.ws = null;
          this.cancelBilibiliQueries();
          if (this.heartbeatTimer) {
            clearInterval(this.heartbeatTimer);
            this.heartbeatTimer = null;
          }
          this.emitStatus();
          this.scheduleReconnect();
        }
      };
    } catch {
      this.ws = null;
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.syncWithSettings(false);
    }, this.deps.reconnectDelayMs ?? 5_000);
  }

  async sendHelloOrHeartbeat(type: "extension.hello" | "extension.heartbeat"): Promise<void> {
    const socket = this.ws;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    try {
      const tab = await this.deps.inspectActiveTab();
      const settings = this.cachedSettings;
      if (!settings || socket !== this.ws) return;
      const manifestVersion =
        (typeof chrome !== "undefined" ? chrome.runtime?.getManifest?.()?.version : undefined) ??
        "0.2.1";
      socket.send(
        JSON.stringify({
          type,
          timestamp: new Date().toISOString(),
          payload: {
            clientId: this.clientId,
            accountId: settings.accountId,
            platform: tab.platform,
            url: tab.url,
            extensionVersion: manifestVersion,
            bilibiliQuery: this.canQueryBilibili(settings),
          },
        }),
      );
    } catch {
      // ignore transient ws send errors
    }
  }

  private canQueryBilibili(settings: ExtensionSettings): boolean {
    return !!settings.accountId.trim() && settings.enableBackgroundRunner &&
      isLocalQueryTarget(settings) && settings.accountId === this.boundAccountId &&
      settings.localApiUrl === this.boundApiUrl && settings.localApiKey === this.boundApiKey;
  }

  private cancelBilibiliQueries(): void {
    for (const controller of this.queries.values()) controller.abort();
    this.queries.clear();
    this.queryStatus = "idle";
  }

  private async handleBilibiliQuery(payload: unknown): Promise<void> {
    const socket = this.ws;
    if (!socket || !payload || typeof payload !== "object") return;
    const { requestId, accountId, tool, args } = payload as Record<string, unknown>;
    if (accountId !== this.boundAccountId || typeof requestId !== "string" ||
        !requestId || requestId.length > 64 || typeof tool !== "string" || this.queries.has(requestId)) return;
    const respond = (reply: BilibiliReply) => {
      if (socket === this.ws && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: "bilibili.result", payload: { requestId, accountId, reply } }));
      }
    };
    if (!this.cachedSettings || !this.canQueryBilibili(this.cachedSettings)) return respond({ error: "disabled" });
    if (this.queries.size >= 4) return respond({ error: "busy" });
    const controller = new AbortController();
    this.queries.set(requestId, controller);
    try {
      if (!this.canQueryBilibili(await this.loadSettings()) || controller.signal.aborted) return;
      const reply = await queryBilibili(tool, args, controller.signal);
      const current = await this.loadSettings();
      if (controller.signal.aborted || socket !== this.ws || !this.canQueryBilibili(current)) return;
      respond(reply);
      const status = classifyBilibiliReply(reply);
      if (status !== this.queryStatus) {
        this.queryStatus = status;
        this.emitStatus();
      }
    } finally {
      if (this.queries.get(requestId) === controller) this.queries.delete(requestId);
    }
  }

  private flushPendingProgressFrames(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    if (this.pendingProgressFrames.size === 0) return;

    for (const [jobId, payload] of Array.from(this.pendingProgressFrames.entries())) {
      try {
        this.ws.send(
          JSON.stringify({
            type: "job.progress",
            timestamp: new Date().toISOString(),
            payload,
          }),
        );
        this.pendingProgressFrames.delete(jobId);
      } catch {
        // Leave remaining buffered until next reconnect
        break;
      }
    }
  }

  private sendJobProgress(payload: JobProgressFramePayload): void {
    const run = this.activeRuns.get(payload.jobId);
    if (run) {
      run.stage = payload.status;
      if (payload.stageMessage) {
        run.stageMessage = payload.stageMessage;
      }
      if (payload.tabId !== undefined) {
        run.tabId = payload.tabId;
      }
      this.emitStatus();
    }

    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      this.pendingProgressFrames.set(payload.jobId, payload);
      return;
    }

    try {
      this.ws.send(
        JSON.stringify({
          type: "job.progress",
          timestamp: new Date().toISOString(),
          payload,
        }),
      );
      this.pendingProgressFrames.delete(payload.jobId);
    } catch {
      this.pendingProgressFrames.set(payload.jobId, payload);
    }
  }

  /** Aborts an active job if it matches a backend cancellation or explicit cancel frame. */
  cancelActiveJob(jobId: string, reason: "cancelled" | "tab_closed" = "cancelled"): boolean {
    if (reason === "cancelled") {
      this.pendingProgressFrames.delete(jobId);
    }
    const run = this.activeRuns.get(jobId);
    if (!run) return false;
    if (!run.abortController.signal.aborted) {
      run.abortReason = reason;
      run.abortController.abort();
    }
    return true;
  }

  /** Aborts any active job whose owned tab was closed by the user. */
  handleTabRemoved(tabId: number): void {
    for (const run of this.activeRuns.values()) {
      if (run.tabId === tabId) {
        this.cancelActiveJob(run.jobId, "tab_closed");
      }
    }
  }

  private handleWsMessage(raw: string): void {
    try {
      const parsed = JSON.parse(raw) as { type?: string; payload?: unknown };
      if (!parsed.type) return;
      if (parsed.type === "bilibili.query") {
        void this.handleBilibiliQuery(parsed.payload).catch(() => {
          this.queryStatus = "error";
          this.emitStatus();
        });
        return;
      }

      if (parsed.type === "job.updated" && parsed.payload && typeof parsed.payload === "object") {
        const job = (parsed.payload as { job?: { id?: string; status?: string } }).job;
        if (job?.id && job.status === "cancelled") {
          this.cancelActiveJob(job.id, "cancelled");
        }
      }

      if (parsed.type === "job.cancel" && parsed.payload && typeof parsed.payload === "object") {
        const p = parsed.payload as { jobId?: string; id?: string; job?: { id?: string } };
        const id = p.jobId ?? p.id ?? p.job?.id;
        if (id) {
          this.cancelActiveJob(id, "cancelled");
        }
        return;
      }

      if (
        parsed.type === "work.created" ||
        parsed.type === "work.updated" ||
        parsed.type === "work.deleted" ||
        parsed.type === "publish.updated" ||
        parsed.type === "account.updated" ||
        parsed.type === "job.updated"
      ) {
        this.deps.broadcastEvent({ type: "REMOTE_DATA_CHANGED", eventType: parsed.type });
        return;
      }

      if (parsed.type === "job.dispatch" && parsed.payload && typeof parsed.payload === "object") {
        const dispatch = parsed.payload as JobDispatchPayload;
        if (dispatch.job && dispatch.work) {
          void this.handleJobDispatch(dispatch);
        }
      }
    } catch {
      // ignore non-JSON frames
    }
  }

  private async handleJobDispatch(dispatch: JobDispatchPayload): Promise<void> {
    const job = dispatch.job;

    // Fast-path synchronous guards BEFORE any `await` to eliminate back-to-back WS dispatch races!
    if (this.boundAccountId && job.accountId !== this.boundAccountId) {
      return;
    }

    if (this.activeRuns.has(job.id)) {
      return;
    }

    const existingPlatformJobId = this.activePlatformRuns.get(job.platform);
    if (existingPlatformJobId && existingPlatformJobId !== job.id) {
      // Defense-in-depth: never silently drop a duplicate same-platform dispatch — roll back cleanly to queued!
      this.sendJobProgress({
        jobId: job.id,
        status: "queued",
        stageMessage: `${PLATFORM_RULES[job.platform].shortName} 当前已有任务执行中，等待重新调度…`,
      });
      return;
    }

    // Reserve both per-job and per-platform slots synchronously before any await.
    // Leave `tabId` undefined until `openPlatformTabForJob` verifies/creates the tab inside
    // `tabCreateMutex`, so concurrent batch launches know whether any tab has been opened yet.
    const run: ActiveJobRun = {
      jobId: job.id,
      workId: job.workId,
      platform: job.platform,
      stage: "uploading",
      stageMessage: "准备执行任务…",
      tabId: undefined,
      abortController: new AbortController(),
      startedAt: Date.now(),
    };
    this.activeRuns.set(job.id, run);
    this.activePlatformRuns.set(job.platform, job.id);
    this.emitStatus();

    try {
      const settings = await this.loadSettings();
      this.cachedSettings = settings;

      if (job.accountId !== settings.accountId) {
        return;
      }

      if (run.abortController.signal.aborted) {
        this.reportAbortedRunIfNeeded(run);
        return;
      }

      await this.runDispatchedJob(settings, job, dispatch.work, run);
    } catch (err) {
      if (isAbortError(err) || run.abortController.signal.aborted) {
        this.reportAbortedRunIfNeeded(run);
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.sendJobProgress({
        jobId: job.id,
        status: "failed",
        tabId: run.tabId,
        stageMessage: "任务执行异常",
        errorMessage: msg,
      });
    } finally {
      run.prefill?.cancel();
      this.activeRuns.delete(job.id);
      if (this.activePlatformRuns.get(job.platform) === job.id) {
        this.activePlatformRuns.delete(job.platform);
      }
      if (this.activeRuns.size === 0) {
        this.sharedWindowId = undefined;
      }
      this.emitStatus();
    }
  }

  private reportAbortedRunIfNeeded(run: ActiveJobRun): void {
    if (run.abortReason === "tab_closed") {
      const shortName = PLATFORM_RULES[run.platform].shortName;
      this.sendJobProgress({
        jobId: run.jobId,
        status: "failed",
        tabId: run.tabId,
        stageMessage: "该平台标签页已被关闭",
        errorMessage: `${shortName} 发布标签页已被关闭`,
      });
    }
    // If abortReason === "cancelled", backend already transitioned the job to `cancelled` — emit nothing.
  }

  private async focusTab(tabId: number): Promise<void> {
    if (this.deps.focusTab) {
      await this.deps.focusTab(tabId);
      return;
    }
    await defaultFocusTabSafely(tabId);
  }

  private async focusAttentionTab(
    tabId: number,
    opts: { insideFillMutex?: boolean } = {},
  ): Promise<void> {
    // Never steal foreground focus from another platform actively running EXECUTE_FILL
    if (!opts.insideFillMutex && this.fillFocusMutex.inFlight > 0) {
      return;
    }
    const now = Date.now();
    if (now - this.lastAttentionFocusAt < ATTENTION_FOCUS_DEBOUNCE_MS) {
      return;
    }
    this.lastAttentionFocusAt = now;
    await this.focusTab(tabId);
  }

  private async wakeTabForHydration(tabId: number, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return;
    // Acquire fillFocusMutex so waking a throttled background tab NEVER interrupts an active fill
    await this.fillFocusMutex.run(async () => {
      if (signal.aborted) return;
      await this.focusTab(tabId);
      const settleMs = this.deps.fillFocusSettleMs ?? 350;
      await sleepWithSignals(settleMs, signal);
    }, signal);
  }

  private async sendToTabWithConnectRetry<TResponse>(
    tabId: number,
    message: ContentRequest,
    signal: AbortSignal,
    currentDocumentOnly = false,
  ): Promise<TResponse> {
    if (currentDocumentOnly) return this.deps.sendToTabWithInjection<TResponse>(tabId, message, false);
    const maxRetries = 2;
    const checkExists = this.deps.checkTabExists ?? defaultCheckTabExists;
    const waitForLoad = this.deps.waitForTabLoad ?? waitForTabComplete;
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.deps.sendToTabWithInjection<TResponse>(tabId, message);
      } catch (err) {
        if (signal.aborted) throw new AbortError();
        const msg = err instanceof Error ? err.message : String(err);
        const isNotConnected =
          msg.includes("Receiving end does not exist") ||
          msg.includes("Could not establish connection");
        if (!isNotConnected || attempt >= maxRetries) {
          throw err;
        }
        if (!(await checkExists(tabId))) {
          throw err;
        }
        await waitForLoad(tabId, 10_000, signal);
        if (signal.aborted) throw new AbortError();
        const backoffMs = Math.min(600, this.deps.tabPostLoadSettleMs ?? 600);
        await sleepWithSignals(backoffMs, signal);
        if (signal.aborted) throw new AbortError();
      }
    }
  }

  private async openPlatformTabForJob(
    platform: PlatformId,
    run: ActiveJobRun,
    resumedTabId?: number,
  ): Promise<number> {
    const uploadUrl = PLATFORM_RULES[platform].uploadUrl;
    const signal = run.abortController.signal;
    const waitForLoad = this.deps.waitForTabLoad ?? waitForTabComplete;

    const getTabFn =
      this.deps.getTab ??
      ((id: number) =>
        chrome.tabs.get(id) as Promise<{
          id?: number;
          url?: string;
          status?: string;
          windowId?: number;
        }>);
    const createTabFn =
      this.deps.createTab ??
      ((opts: { url: string; active: boolean; windowId?: number }) =>
        chrome.tabs.create(opts) as Promise<{ id?: number; windowId?: number }>);
    const getWindowIdFn = this.deps.getTargetWindowId ?? defaultGetTargetWindowId;

    // Serialize tab creation (~50ms) so concurrent jobs land cleanly inside ONE Chrome window
    const { tabId, reused } = await this.tabCreateMutex.run(async () => {
      // Only the first tab opened across currently active runs should be foregrounded;
      // subsequent concurrent tabs open in the background (`active: false`) without stealing focus.
      const hasExistingRunTab = Array.from(this.activeRuns.values()).some(
        (r) => r.jobId !== run.jobId && r.tabId !== undefined,
      );
      const shouldBeActive = !hasExistingRunTab;

      // Only reuse the exact tab THIS job previously opened and paused on (e.g. after manual
      // >512MB video drop or login/CAPTCHA resolution), and ONLY if it is still on the exact
      // platform upload URL. Never hijack arbitrary already-open tabs!
      if (typeof resumedTabId === "number") {
        try {
          const existing = await getTabFn(resumedTabId);
          if (existing.id !== undefined && isCleanUploadPageUrl(existing.url, platform)) {
            run.tabId = existing.id;
            if (typeof existing.windowId === "number") {
              this.sharedWindowId = existing.windowId;
            }
            if (shouldBeActive) {
              await this.focusTab(existing.id);
            }
            return { tabId: existing.id, reused: true };
          }
        } catch {
          // Tab no longer exists; fall through to open a fresh tab
        }
      }

      if (this.sharedWindowId === undefined) {
        this.sharedWindowId = await getWindowIdFn();
      }

      let created: { id?: number; windowId?: number };
      try {
        created = await createTabFn({
          url: uploadUrl,
          active: shouldBeActive,
          ...(this.sharedWindowId !== undefined ? { windowId: this.sharedWindowId } : {}),
        });
      } catch {
        // Stored sharedWindowId may have been closed; retry without windowId
        this.sharedWindowId = undefined;
        created = await createTabFn({ url: uploadUrl, active: shouldBeActive });
      }

      if (typeof created.id !== "number") {
        throw new Error(`无法打开 ${PLATFORM_RULES[platform].name} 上传页面`);
      }
      if (typeof created.windowId === "number") {
        this.sharedWindowId = created.windowId;
      }
      run.tabId = created.id;
      void this.deps.syncSidePanelForTab(created.id, uploadUrl);
      return { tabId: created.id, reused: false };
    }, signal);

    if (signal.aborted) {
      throw new AbortError();
    }

    // Wait for page load OUTSIDE tabCreateMutex so all platform tabs load in parallel!
    const loaded = await waitForLoad(tabId, TAB_LOAD_TIMEOUT_MS, signal);
    if (signal.aborted) {
      throw new AbortError();
    }
    if (!loaded) {
      run.abortReason = "tab_closed";
      run.abortController.abort();
      throw new AbortError("Tab closed during load");
    }

    const settleMs = this.deps.tabPostLoadSettleMs ?? (reused ? 500 : 1_400);
    await sleepWithSignals(settleMs, signal);
    if (signal.aborted) {
      throw new AbortError();
    }

    // If a freshly opened creator tab triggered a post-load client/SSO redirect (e.g. Kuaishou),
    // wait for the secondary navigation to finish loading before probing content script.
    if (!reused && (this.deps.getTab || (typeof chrome !== "undefined" && Boolean(chrome.tabs?.get)))) {
      try {
        const currentTab = await getTabFn(tabId);
        if (currentTab?.status === "loading") {
          const reloaded = await waitForLoad(tabId, TAB_LOAD_TIMEOUT_MS, signal);
          if (signal.aborted) {
            throw new AbortError();
          }
          if (!reloaded) {
            run.abortReason = "tab_closed";
            run.abortController.abort();
            throw new AbortError("Tab closed during redirect");
          }
          await sleepWithSignals(Math.min(settleMs, 800), signal);
          if (signal.aborted) {
            throw new AbortError();
          }
        }
      } catch (err) {
        if (isAbortError(err) || signal.aborted) {
          throw err;
        }
        // Ignore non-fatal tab inspection errors
      }
    }

    return tabId;
  }

  private async probePageState(
    tabId: number,
    platform: PlatformId,
    signal?: AbortSignal,
  ): Promise<PageAutomationState> {
    const res = signal
      ? await this.sendToTabWithConnectRetry<
          { ok: true; state: PageAutomationState } | { ok: false; error: string }
        >(tabId, { type: "CHECK_PAGE_STATE", platform }, signal)
      : await this.deps.sendToTabWithInjection<
          { ok: true; state: PageAutomationState } | { ok: false; error: string }
        >(tabId, { type: "CHECK_PAGE_STATE", platform });
    if (!res.ok) {
      throw new Error(res.error);
    }
    return res.state;
  }

  private async runDispatchedJob(
    settings: ExtensionSettings,
    job: PublishJob,
    work: Work,
    run: ActiveJobRun,
  ): Promise<void> {
    const platform = job.platform;
    const rule = PLATFORM_RULES[platform];
    const signal = run.abortController.signal;

    this.sendJobProgress({
      jobId: job.id,
      status: "uploading",
      stageMessage: `正在打开 ${rule.shortName} 创作发布页…`,
    });

    const tabId = await this.openPlatformTabForJob(platform, run, job.tabId ?? undefined);
    const merged = await this.resolveMergedPlatformSelectors(settings, platform);

    if (signal.aborted) {
      this.reportAbortedRunIfNeeded(run);
      return;
    }

    // Always use complete queue settings for both stages, independent of sidebar toggles.
    const runId = `job-${job.id}-${Date.now()}`;
    const fillOptions = {
      ...createDefaultFillOptions(),
      uploadVideoSmallOnly: false,
      tagPlacement:
        (settings.tagPlacementOverridden
          ? settings.fillOptions.tagPlacement
          : (merged.tagPlacement ?? settings.fillOptions.tagPlacement)) ?? "append_newline",
    };

    // Phase 1 & 2 (CONCURRENT across platforms!): Upload video & strictly wait for completion
    const waitResult = await runUploadThenWaitForReady({
      tabId,
      platform,
      work,
      settings,
      customSelectors: merged.selectors,
      sendToTab: this.deps.sendToTabWithInjection,
      streamVideo: this.deps.streamVideo,
      checkTabExists: this.deps.checkTabExists ?? defaultCheckTabExists,
      waitForTabLoad: this.deps.waitForTabLoad ?? waitForTabComplete,
      wakeTab: (id) => this.wakeTabForHydration(id, signal),
      streamSemaphore: this.videoStreamSemaphore,
      signal,
      timings: this.deps.uploadWaitTimings,
      onBilibiliFormReady: job.mode === "review" ? () => {
        run.prefill = startBilibiliPrefill(this.deps.sendToTabWithInjection, tabId, signal, {
          type: "PREFILL_BILIBILI", runId, work, options: fillOptions, customSelectors: merged.selectors,
        });
      } : undefined,
      onStage: (ev) => {
        if (signal.aborted) return;
        this.sendJobProgress({
          jobId: job.id,
          status: ev.jobStatus,
          tabId,
          stageMessage: ev.message,
        });
      },
    });

    if (waitResult.outcome === "cancelled") {
      this.reportAbortedRunIfNeeded(run);
      return;
    }

    if (waitResult.outcome === "failed") {
      this.sendJobProgress({
        jobId: job.id,
        status: "failed",
        tabId,
        stageMessage: waitResult.stageMessage,
        errorMessage: waitResult.errorMessage,
      });
      return;
    }

    if (waitResult.outcome === "needs_attention") {
      run.prefill?.cancel();
      await this.focusAttentionTab(tabId);
      this.sendJobProgress({
        jobId: job.id,
        status: "needs_attention",
        tabId,
        stageMessage: waitResult.stageMessage,
        attentionReason: waitResult.attentionReason,
      });
      return;
    }

    // Phase 3 (Brief Foreground-Serialized Fill + Opt-in Publish):
    // Serializing only the ~3-6s foreground DOM fill prevents Chrome background-tab timer clamping
    // (setTimeout >= 1000ms) and paused requestAnimationFrame (broken cover croppers), while all
    // other platforms continue uploading & transcoding at 100% concurrency!
    if (this.fillFocusMutex.inFlight > 0) {
      this.sendJobProgress({
        jobId: job.id,
        status: "filling",
        tabId,
        stageMessage: `视频已上传完成，等待前一个平台填表完成后填写 ${rule.shortName}…`,
      });
    }

    await this.fillFocusMutex.run(async () => {
      if (signal.aborted) {
        this.reportAbortedRunIfNeeded(run);
        return;
      }

      await this.focusTab(tabId);
      const focusSettleMs = this.deps.fillFocusSettleMs ?? 250;
      await sleepWithSignals(focusSettleMs, signal);
      if (signal.aborted) {
        this.reportAbortedRunIfNeeded(run);
        return;
      }

      this.sendJobProgress({
        jobId: job.id,
        status: "filling",
        tabId,
        stageMessage: `视频已上传完成，正在智能填充 ${rule.shortName} 封面、标题、简介、标签与章节…`,
      });

      const prepareAssetsFn = this.deps.prepareAssets ?? prepareFillAssets;
      const fillAssets = await prepareAssetsFn(settings, work, platform, {
        uploadCover: fillOptions.uploadCover,
        uploadVideoSmallOnly: false,
      });

      if (signal.aborted) {
        this.reportAbortedRunIfNeeded(run);
        return;
      }

      const fillRes = await this.sendToTabWithConnectRetry<
        { ok: true; report: FillReport } | { ok: false; error: string }
      >(
        tabId,
        {
          type: "EXECUTE_FILL",
          runId,
          work,
          platform,
          options: fillOptions,
          expectedDocumentId: waitResult.uploadDocumentId,
          coverAsset: fillAssets.coverAsset,
          fourByThreeCoverAsset: fillAssets.fourByThreeCoverAsset,
          landscapeCoverAsset: fillAssets.landscapeCoverAsset,
          portraitCoverAsset: fillAssets.portraitCoverAsset,
          videoAsset: null,
          customSelectors: merged.selectors,
        },
        signal,
        !!run.prefill,
      );

      if (signal.aborted) {
        this.reportAbortedRunIfNeeded(run);
        return;
      }

      if (!fillRes.ok) {
        this.sendJobProgress({
          jobId: job.id,
          status: "failed",
          tabId,
          stageMessage: "智能填充执行失败",
          errorMessage: fillRes.error,
        });
        return;
      }

      run.prefill?.finish();
      const report = fillRes.report;

      // Default `review` (半自动) mode: stop cleanly at ready_to_publish for human review
      if (job.mode === "review") {
        this.sendJobProgress({
          jobId: job.id,
          status: "ready_to_publish",
          tabId,
          fillReport: report,
          stageMessage: `智能填充完成（${report.successCount} 成功 · ${report.warningCount} 警告 · ${report.errorCount} 失败），请人工终审后点击发布`,
        });
        return;
      }

      // Opt-in `auto_publish` (全自动) mode: strict 0-error pre-flight verification before clicking publish
      const criticalStepIssues = report.steps.filter(
        (s) =>
          s.status === "error" ||
          ((s.step === "title" ||
            s.step === "shortTitle" ||
            s.step === "cover" ||
            s.step === "description" ||
            (platform === "bilibili" && ["copyright", "reprintRights", "topic", "tags"].includes(s.step))) &&
            s.status === "warning"),
      );

      if (report.errorCount > 0 || criticalStepIssues.length > 0) {
        const summary = criticalStepIssues
          .map((s) => `${s.label}(${s.message})`)
          .slice(0, 3)
          .join("；");
        await this.focusAttentionTab(tabId, { insideFillMutex: true });
        this.sendJobProgress({
          jobId: job.id,
          status: "needs_attention",
          tabId,
          fillReport: report,
          stageMessage: "填充存在关键项异常，已暂停自动点击发布",
          attentionReason: `为避免发布残缺稿件，已拦截自动发布：${summary || `${report.errorCount} 项错误`}。请在浏览器核对并手动发布。`,
        });
        return;
      }

      // Re-verify no login/CAPTCHA appeared AND video is still completely ready (not uploading)
      const prePublishState = await this.probePageState(tabId, platform, signal);
      if (signal.aborted) {
        this.reportAbortedRunIfNeeded(run);
        return;
      }

      const uploadDocumentId = waitResult.uploadDocumentId;
      if (uploadDocumentId && prePublishState.documentId && prePublishState.documentId !== uploadDocumentId) {
        await this.focusAttentionTab(tabId, { insideFillMutex: true });
        this.sendJobProgress({
          jobId: job.id,
          status: "needs_attention",
          tabId,
          fillReport: report,
          stageMessage: "发布前检测到投稿页已刷新或跳转，已暂停自动发布",
          attentionReason: `${rule.shortName} 投稿页已不是上传视频的页面，已拦截自动点击发布，请在浏览器核对后手动发布。`,
        });
        return;
      }

      if (prePublishState.needsLogin || prePublishState.hasCaptcha) {
        await this.focusAttentionTab(tabId, { insideFillMutex: true });
        this.sendJobProgress({
          jobId: job.id,
          status: "needs_attention",
          tabId,
          fillReport: report,
          stageMessage: "发布前检测到登录或安全验证",
          attentionReason: prePublishState.reason ?? "请人工完成验证后发布。",
        });
        return;
      }

      if (prePublishState.uploading || !prePublishState.videoReady) {
        await this.focusAttentionTab(tabId, { insideFillMutex: true });
        this.sendJobProgress({
          jobId: job.id,
          status: "needs_attention",
          tabId,
          fillReport: report,
          stageMessage: "发布前检测到视频尚未完全就绪，已暂停自动发布",
          attentionReason:
            prePublishState.reason ??
            `${rule.shortName} 页面显示视频仍在上传或未就绪，已拦截自动点击发布，请在浏览器核对后手动发布。`,
        });
        return;
      }

      const [minJitter, maxJitter] = this.deps.publishJitterRangeMs ?? [2_500, 4_500];
      const jitterMs = randomInt(minJitter, maxJitter);
      this.sendJobProgress({
        jobId: job.id,
        status: "publishing",
        tabId,
        fillReport: report,
        stageMessage: `0 报错校验通过，随机停顿 ${(jitterMs / 1000).toFixed(1)}s 后自动点击发布…`,
      });
      await sleepWithSignals(jitterMs, signal);
      if (signal.aborted) {
        this.reportAbortedRunIfNeeded(run);
        return;
      }

      const publishRes = await this.deps.sendToTabWithInjection<
        { ok: true; result: OptInPublishResult } | { ok: false; error: string }
      >(tabId, {
        type: "EXECUTE_PUBLISH_CLICK",
        platform,
        expectedDocumentId: uploadDocumentId,
      });

      if (signal.aborted) {
        this.reportAbortedRunIfNeeded(run);
        return;
      }

      if (!publishRes.ok) {
        await this.focusAttentionTab(tabId, { insideFillMutex: true });
        this.sendJobProgress({
          jobId: job.id,
          status: "needs_attention",
          tabId,
          fillReport: report,
          stageMessage: "触发发布按钮时出错",
          attentionReason: `${publishRes.error}，请在浏览器核对并手动发布。`,
        });
        return;
      }

      const pub = publishRes.result;
      if (pub.published) {
        this.sendJobProgress({
          jobId: job.id,
          status: "published",
          tabId,
          publishedUrl: pub.publishedUrl,
          fillReport: report,
          stageMessage: pub.message,
        });
        return;
      }

      await this.focusAttentionTab(tabId, { insideFillMutex: true });
      this.sendJobProgress({
        jobId: job.id,
        status: "needs_attention",
        tabId,
        fillReport: report,
        stageMessage: pub.needsVerification ? "等待人工完成发布验证" : "未能确认自动发布成功",
        attentionReason: pub.message,
      });
    }, signal);
  }

  private async resolveMergedPlatformSelectors(
    settings: ExtensionSettings,
    platform: PlatformId,
  ): Promise<{ selectors: Record<string, string>; tagPlacement?: TagPlacement }> {
    let selectors: Record<string, string> = { ...(settings.customSelectors[platform] ?? {}) };
    let tagPlacement: TagPlacement | undefined;

    if (settings.mode === "local") {
      try {
        const fetchFn = this.deps.fetchAppSettings ?? fetchLocalAppSettings;
        const remote = await fetchFn(settings);
        if (remote?.customSelectors?.[platform]) {
          selectors = {
            ...remote.customSelectors[platform],
            ...selectors,
          };
        }
        tagPlacement = remote?.publishingDefaults?.tagPlacement;
      } catch {
        // Non-fatal
      }
    }

    return { selectors, tagPlacement };
  }
}

/**
 * Automatically pairs this Chrome Profile's CreatorFlow extension to the target account
 * whenever a user opens `http://127.0.0.1:<port>/pair?accountId=<id>` from Desktop App.
 */
export async function handlePairingTabIfMatched(
  tabId: number,
  url: string | undefined,
  runner: AccountRunnerController,
): Promise<boolean> {
  if (!url) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }

  if (
    (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") ||
    parsed.pathname !== "/pair"
  ) {
    return false;
  }

  const accountId = parsed.searchParams.get("accountId")?.trim();
  if (!accountId) return false;

  const current = await getExtensionSettings();
  const nextLocalApiUrl = parsed.origin;
  const probeSettings: ExtensionSettings = {
    ...current,
    mode: "local",
    localApiUrl: nextLocalApiUrl,
  };

  let accountName = accountId;
  const fetched = await getLocalAccount(probeSettings, accountId);
  if (fetched?.name) {
    accountName = fetched.name;
  } else {
    // Fallback: read data-cf-pair-account-name from the /pair DOM
    try {
      const domRes = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => document.body?.getAttribute("data-cf-pair-account-name") ?? "",
      });
      const domName = domRes[0]?.result;
      if (typeof domName === "string" && domName.trim()) {
        accountName = domName.trim();
      }
    } catch {
      // ignore
    }
  }

  await saveExtensionSettings({
    mode: "local",
    localApiUrl: nextLocalApiUrl,
    accountId,
    accountName,
    enableBackgroundRunner: true,
  });

  await runner.syncWithSettings(true);

  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: (accName: string, accId: string) => {
        const el = document.getElementById("cf-pair-status");
        if (el) {
          el.classList.add("bound");
          el.innerHTML = `✅ <strong>绑定成功！</strong>当前 Chrome 窗口已专属绑定到账号「<strong>${accName}</strong>」（<code>${accId}</code>）。<br />现在可以关闭本页，在此窗口登录各平台创作后台，桌面端队列将自动调度此窗口。`;
        }
      },
      args: [accountName, accountId],
    });
  } catch {
    // Non-fatal if tab navigated away
  }

  return true;
}
