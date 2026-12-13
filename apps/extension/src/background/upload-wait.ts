import { PLATFORM_RULES, type FillStepResult, type PlatformId, type Work } from "@creatorflow/shared";
import {
  streamWorkVideoToTab,
  type StreamVideoToTabResult,
} from "../shared/api-gateway";
import type {
  ContentRequest,
  PageAutomationState,
  VideoUploadPhase,
} from "../shared/messages";
import type { ExtensionSettings } from "../shared/storage";

export class AbortError extends Error {
  constructor(message = "Aborted") {
    super(message);
    this.name = "AbortError";
  }
}

export function isAbortError(err: unknown): boolean {
  return err instanceof AbortError || (err instanceof Error && err.name === "AbortError");
}

interface SemaphoreWaiter {
  resolve: (release: () => void) => void;
  reject: (err: unknown) => void;
  cleanup: () => void;
}

/**
 * Lightweight Promise semaphore/mutex with AbortSignal cancellation support.
 * Used to cap concurrent loopback video streams (preventing MV3 SW OOM),
 * serialize tab creation into a single window, and coordinate brief foreground fills.
 */
export class AsyncSemaphore {
  private active = 0;
  private readonly waiters: SemaphoreWaiter[] = [];

  constructor(private readonly maxConcurrent: number) {
    if (maxConcurrent < 1) {
      throw new Error("AsyncSemaphore maxConcurrent must be >= 1");
    }
  }

  get inFlight(): number {
    return this.active;
  }

  get pending(): number {
    return this.waiters.length;
  }

  private createRelease(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiters.shift();
      if (next) {
        next.cleanup();
        next.resolve(this.createRelease());
      } else {
        this.active = Math.max(0, this.active - 1);
      }
    };
  }

  acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) {
      return Promise.reject(new AbortError());
    }
    if (this.active < this.maxConcurrent) {
      this.active += 1;
      return Promise.resolve(this.createRelease());
    }

    return new Promise<() => void>((resolve, reject) => {
      const waiter: SemaphoreWaiter = {
        resolve,
        reject,
        cleanup: () => {},
      };

      if (signal) {
        const onAbort = () => {
          const idx = this.waiters.indexOf(waiter);
          if (idx >= 0) {
            this.waiters.splice(idx, 1);
          }
          waiter.cleanup();
          reject(new AbortError());
        };
        signal.addEventListener("abort", onAbort, { once: true });
        waiter.cleanup = () => signal.removeEventListener("abort", onAbort);
      }

      this.waiters.push(waiter);
    });
  }

  async run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const release = await this.acquire(signal);
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

export function sleepWithSignals(
  ms: number,
  signal?: AbortSignal,
  skipWaitSignal?: AbortSignal,
): Promise<void> {
  if (ms <= 0 || signal?.aborted || skipWaitSignal?.aborted) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      skipWaitSignal?.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener("abort", finish, { once: true });
    skipWaitSignal?.addEventListener("abort", finish, { once: true });
  });
}

export async function defaultCheckTabExists(tabId: number): Promise<boolean> {
  if (typeof chrome === "undefined" || !chrome.tabs?.get) return true;
  try {
    await chrome.tabs.get(tabId);
    return true;
  } catch {
    return false;
  }
}

/**
 * Waits for a tab to reach `status === "complete"`.
 * Returns `false` if the tab was closed or `signal` aborted before completion.
 */
export async function waitForTabComplete(
  tabId: number,
  timeoutMs = 20_000,
  signal?: AbortSignal,
): Promise<boolean> {
  if (signal?.aborted) return false;
  if (typeof chrome === "undefined" || !chrome.tabs?.get) return true;

  try {
    const existing = await chrome.tabs.get(tabId);
    if (existing.status === "complete") {
      return true;
    }
  } catch {
    return false;
  }

  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      chrome.tabs.onUpdated?.removeListener(onUpdated);
      chrome.tabs.onRemoved?.removeListener(onRemoved);
      signal?.removeEventListener("abort", onAbort);
      clearTimeout(timer);
      resolve(ok);
    };
    const onUpdated = (updatedId: number, info: chrome.tabs.TabChangeInfo) => {
      if (updatedId === tabId && info.status === "complete") {
        finish(true);
      }
    };
    const onRemoved = (removedId: number) => {
      if (removedId === tabId) {
        finish(false);
      }
    };
    const onAbort = () => finish(false);
    const timer = setTimeout(() => finish(true), timeoutMs);

    chrome.tabs.onUpdated?.addListener(onUpdated);
    chrome.tabs.onRemoved?.addListener(onRemoved);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function shouldWaitForChapters(work: Work, platform: PlatformId): boolean {
  const chapters = work.common?.chapters;
  if (!Array.isArray(chapters) || chapters.length === 0) return false;

  const durationSecs = work.common?.video?.durationSecs;
  const hasKnownDuration = typeof durationSecs === "number" && Number.isFinite(durationSecs) && durationSecs > 0;

  if (platform === "douyin") {
    if (work.platforms?.douyin?.enableChapters === false) return false;
    if (hasKnownDuration && durationSecs < 30) return false;
    return true;
  }
  if (platform === "xiaohongshu") {
    if (work.platforms?.xiaohongshu?.enableChapters === false) return false;
    return true;
  }
  if (platform === "kuaishou") {
    if (work.platforms?.kuaishou?.enableChapters === false) return false;
    if (hasKnownDuration && durationSecs < 60) return false;
    return true;
  }
  return false;
}

export interface UploadWaitStageEvent {
  stage: "probing" | "uploading" | "waiting_upload" | "waiting_chapters";
  jobStatus: "uploading" | "waiting_parse";
  message: string;
  uploadProgress?: number | null;
  uploadPhase?: VideoUploadPhase;
  canSkipWait?: boolean;
}

export type UploadWaitOutcome =
  | {
      outcome: "ready";
      state: PageAutomationState;
      uploadedVideo: boolean;
      skippedWait?: boolean;
      /** Document that received this run's upload. Fill and publish must target the same one. */
      uploadDocumentId?: string;
    }
  | {
      outcome: "needs_attention";
      stageMessage: string;
      attentionReason: string;
      state?: PageAutomationState;
    }
  | {
      outcome: "failed";
      stageMessage: string;
      errorMessage: string;
      state?: PageAutomationState;
    }
  | {
      outcome: "cancelled";
      stageMessage: string;
      state?: PageAutomationState;
    };

export interface UploadWaitTimingOptions {
  pollIntervalMs?: number;
  inputWaitTimeoutMs?: number;
  inputWaitPollMs?: number;
  loginGraceMs?: number;
  loginGracePollMs?: number;
  wakeTabAfterMs?: number;
  postInjectSettleMs?: number;
  uploadStartTimeoutMs?: number;
  stallTimeoutMs?: number;
  hardCapMs?: number;
  chapterGraceMs?: number;
  consecutiveReadyRequired?: number;
  maxConsecutiveProbeErrors?: number;
  progressThrottleMs?: number;
  postReadySettleMs?: number;
}

export interface RunUploadThenWaitParams {
  tabId: number;
  platform: PlatformId;
  work: Work;
  settings: ExtensionSettings;
  customSelectors?: Record<string, string>;
  sendToTab: <TResponse>(tabId: number, message: ContentRequest, injectIfMissing?: boolean) => Promise<TResponse>;
  streamVideo?: (
    settings: ExtensionSettings,
    work: Work,
    sendToTab: <TResp>(msg: ContentRequest) => Promise<TResp>,
    onProgress?: (sentBytes: number, totalBytes: number) => void,
  ) => Promise<StreamVideoToTabResult>;
  checkTabExists?: (tabId: number) => Promise<boolean>;
  waitForTabLoad?: (tabId: number, timeoutMs?: number, signal?: AbortSignal) => Promise<boolean>;
  wakeTab?: (tabId: number) => Promise<void>;
  sleepImpl?: (ms: number, signal?: AbortSignal, skipWaitSignal?: AbortSignal) => Promise<void>;
  nowImpl?: () => number;
  streamSemaphore?: AsyncSemaphore;
  signal?: AbortSignal;
  skipWaitSignal?: AbortSignal;
  onStage?: (event: UploadWaitStageEvent) => void;
  /** Only for a form that appeared during this run's own upload. */
  onBilibiliFormReady?: () => void;
  timings?: UploadWaitTimingOptions;
}

// Both review jobs and the side panel use the existing content script only.
// Neither a failed prefill nor its cancellation should trigger injection or delay upload polling.
export function startBilibiliPrefill(
  send: RunUploadThenWaitParams["sendToTab"],
  tabId: number,
  signal: AbortSignal,
  request: Extract<ContentRequest, { type: "PREFILL_BILIBILI" }>,
) {
  const { fillTitle, fillDescription, fillTags } = request.options;
  if (signal.aborted || !(fillTitle || fillDescription || fillTags)) return;
  let active = true;
  const finish = () => {
    active = false;
    signal.removeEventListener("abort", cancel);
  };
  const cancel = () => {
    if (!active) return;
    finish();
    void send(tabId, { type: "CANCEL_BILIBILI_PREFILL", runId: request.runId }, false).catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  void send(tabId, request, false).catch(() => {});
  return { cancel, finish };
}

const DEFAULT_TIMINGS: Required<UploadWaitTimingOptions> = {
  pollIntervalMs: 2_000,
  inputWaitTimeoutMs: 25_000,
  inputWaitPollMs: 500,
  loginGraceMs: 6_000,
  loginGracePollMs: 1_500,
  wakeTabAfterMs: 10_000,
  postInjectSettleMs: 1_500,
  uploadStartTimeoutMs: 45_000,
  stallTimeoutMs: 180_000,
  hardCapMs: 900_000,
  chapterGraceMs: 18_000,
  consecutiveReadyRequired: 2,
  maxConsecutiveProbeErrors: 5,
  progressThrottleMs: 2_000,
  postReadySettleMs: 800,
};

function isTransientTabChannelError(errOrMsg: unknown): boolean {
  const msg = errOrMsg instanceof Error ? errOrMsg.message : String(errOrMsg ?? "");
  return /(Receiving end does not exist|Could not establish connection|message port closed|Frame with ID|frame was removed|视频分片传输会话不存在|初始化视频分片传输失败)/i.test(
    msg,
  );
}

function normalizeAutomationState(raw: PageAutomationState): PageAutomationState {
  const uploadPhase: VideoUploadPhase =
    raw.uploadPhase ?? (raw.videoReady ? "ready" : raw.uploading ? "uploading" : "idle");
  const uploading =
    typeof raw.uploading === "boolean"
      ? raw.uploading
      : uploadPhase === "uploading" || uploadPhase === "processing";
  const videoReady =
    typeof raw.videoReady === "boolean" ? raw.videoReady : uploadPhase === "ready";
  return {
    ...raw,
    uploadPhase,
    uploading,
    videoReady,
    uploadProgress:
      typeof raw.uploadProgress === "number" && Number.isFinite(raw.uploadProgress)
        ? Math.max(0, Math.min(100, raw.uploadProgress))
        : null,
    hasVideoInput: raw.hasVideoInput ?? uploadPhase === "idle",
    coverReady: raw.coverReady ?? videoReady,
    chaptersReady: raw.chaptersReady ?? false,
  };
}

function formatDiagnosticSnapshot(state?: PageAutomationState): string {
  if (!state) return "";
  const parts = [
    `phase=${state.uploadPhase}`,
    `progress=${state.uploadProgress !== null ? `${Math.round(state.uploadProgress)}%` : "未知"}`,
    `coverReady=${state.coverReady ? "是" : "否"}`,
    `chaptersReady=${state.chaptersReady ? "是" : "否"}`,
  ];
  if (state.uploadStatusText) {
    parts.push(`status="${state.uploadStatusText}"`);
  }
  return `（诊断：${parts.join("，")}）`;
}

function formatWaitingStageMessage(shortName: string, state: PageAutomationState): string {
  if (state.uploadPhase === "uploading") {
    if (state.uploadProgress !== null) {
      return `正在上传视频至 ${shortName}（${Math.round(state.uploadProgress)}%）…`;
    }
    if (state.uploadStatusText) {
      return `正在上传视频至 ${shortName}（${state.uploadStatusText}）…`;
    }
    return `正在上传视频至 ${shortName}，等待上传完成…`;
  }
  if (state.uploadPhase === "processing") {
    return `视频上传已 100%，等待 ${shortName} 解析与封面生成…`;
  }
  return `视频已提交至 ${shortName}，等待平台开始上传…`;
}

/**
 * Shared stateless Upload-First-Wait-Then-Ready orchestrator used by BOTH
 * `AccountRunnerController` (multi-platform concurrent queue) and Side Panel (`BG_UPLOAD_AND_FILL`).
 *
 * Strictly guarantees: video upload -> wait for 100% upload + cover/form ready (2x stable polls)
 * -> optional chapter-unlock grace window -> returns `ready` so caller runs `EXECUTE_FILL`.
 */
export async function runUploadThenWaitForReady(
  params: RunUploadThenWaitParams,
): Promise<UploadWaitOutcome> {
  const {
    tabId,
    platform,
    work,
    settings,
    customSelectors,
    sendToTab,
    streamSemaphore,
    signal,
    skipWaitSignal,
    onStage,
  } = params;

  const streamVideo = params.streamVideo ?? streamWorkVideoToTab;
  const checkTabExists = params.checkTabExists ?? defaultCheckTabExists;
  const waitForTabLoad = params.waitForTabLoad ?? waitForTabComplete;
  const sleep = params.sleepImpl ?? sleepWithSignals;
  const now = params.nowImpl ?? (() => Date.now());
  const t: Required<UploadWaitTimingOptions> = {
    ...DEFAULT_TIMINGS,
    ...(params.timings ?? {}),
  };

  const rule = PLATFORM_RULES[platform];
  const shortName = rule.shortName;

  const cancelled = (state?: PageAutomationState): UploadWaitOutcome => ({
    outcome: "cancelled",
    stageMessage: "任务已取消",
    state,
  });

  const tabClosed = (): UploadWaitOutcome => ({
    outcome: "failed",
    stageMessage: "该平台标签页已被关闭",
    errorMessage: `${shortName} 发布标签页已被关闭`,
  });

  const probeOnce = async (): Promise<PageAutomationState> => {
    const res = await sendToTab<
      { ok: true; state: PageAutomationState } | { ok: false; error: string }
    >(tabId, { type: "CHECK_PAGE_STATE", platform });
    if (!res.ok) {
      throw new Error(res.error);
    }
    return normalizeAutomationState(res.state);
  };

  type TransientLoginResult =
    | { kind: "state"; state: PageAutomationState }
    | { kind: "cancelled"; state: PageAutomationState }
    | { kind: "tab_closed" };

  const waitOutTransientLogin = async (
    initialState: PageAutomationState,
  ): Promise<TransientLoginResult> => {
    let cur = initialState;
    if (!cur.needsLogin || t.loginGraceMs <= 0) {
      return { kind: "state", state: cur };
    }

    const graceDeadline = now() + t.loginGraceMs;
    const pollDelay = Math.min(t.loginGracePollMs, Math.max(10, t.pollIntervalMs));
    let emittedGrace = false;

    for (let attempt = 0; attempt < 4 && now() < graceDeadline; attempt++) {
      if (signal?.aborted) return { kind: "cancelled", state: cur };
      if (!emittedGrace) {
        emittedGrace = true;
        onStage?.({
          stage: "probing",
          jobStatus: "uploading",
          message: `正在确认 ${shortName} 登录会话状态…`,
        });
      }
      await waitForTabLoad(tabId, Math.min(5_000, t.loginGraceMs), signal);
      if (signal?.aborted) return { kind: "cancelled", state: cur };
      await sleep(pollDelay, signal, skipWaitSignal);
      if (signal?.aborted) return { kind: "cancelled", state: cur };
      try {
        cur = await probeOnce();
        if (signal?.aborted) return { kind: "cancelled", state: cur };
        if (!cur.needsLogin) {
          return { kind: "state", state: cur };
        }
      } catch {
        if (signal?.aborted) return { kind: "cancelled", state: cur };
        if (!(await checkTabExists(tabId))) {
          return { kind: "tab_closed" };
        }
      }
    }
    return { kind: "state", state: cur };
  };

  if (signal?.aborted) {
    return cancelled();
  }

  // 1. Pre-flight probe (tolerate brief SPA hydration / post-load redirect)
  onStage?.({
    stage: "probing",
    jobStatus: "uploading",
    message: `正在检测 ${shortName} 页面状态…`,
  });

  let state: PageAutomationState | null = null;
  let preflightErrors = 0;
  while (state === null) {
    if (signal?.aborted) return cancelled();
    try {
      state = await probeOnce();
      if (signal?.aborted) return cancelled(state);
    } catch (err) {
      if (signal?.aborted) return cancelled();
      if (!(await checkTabExists(tabId))) {
        return tabClosed();
      }
      preflightErrors += 1;
      if (preflightErrors > t.maxConsecutiveProbeErrors) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          outcome: "needs_attention",
          stageMessage: "检测发布页状态失败",
          attentionReason: `无法读取 ${shortName} 页面状态（${msg}），请确认页面已加载完成后点击「继续执行」。`,
        };
      }
      await waitForTabLoad(tabId, 10_000, signal);
      await sleep(Math.min(1_500, t.pollIntervalMs), signal);
    }
  }

  // Tolerate brief initial auth-check redirect / login skeleton flash on freshly opened background tabs
  if (state.needsLogin) {
    const settled = await waitOutTransientLogin(state);
    if (settled.kind === "cancelled") return cancelled(settled.state);
    if (settled.kind === "tab_closed") return tabClosed();
    state = settled.state;
  }

  if (state.needsLogin || state.hasCaptcha) {
    return {
      outcome: "needs_attention",
      stageMessage: state.needsLogin ? "需要登录创作后台" : "需要人工安全验证",
      attentionReason:
        state.reason ?? "请先在浏览器中完成登录或安全验证，随后点击「继续执行」。",
      state,
    };
  }

  if (state.uploadPhase === "failed") {
    return {
      outcome: "needs_attention",
      stageMessage: "视频上传失败",
      attentionReason:
        state.uploadError ??
        state.reason ??
        `${shortName} 提示视频上传失败，请在浏览器确认并重新上传后点击「继续执行」。`,
      state,
    };
  }

  // 2A. Already ready -> idempotent skip upload & wait (resumed tab or already uploaded)
  if (state.uploadPhase === "ready" && !state.uploading && state.videoReady) {
    return {
      outcome: "ready",
      state,
      uploadedVideo: false,
    };
  }

  // 2B. Phase-aware upload injection
  let uploadedVideo = false;
  let uploadDocumentId: string | undefined;
  let startPrefill: (() => void) | undefined;
  let wokeTabForInput = false;
  if (state.uploadPhase === "idle") {
    // Wait up to inputWaitTimeoutMs (default 25s) for <input type="file"> SPA hydration.
    // On throttled background tabs, briefly wake the tab halfway through if still hydrating.
    if (!state.hasVideoInput && t.inputWaitTimeoutMs > 0) {
      const inputWaitStart = now();
      const inputDeadline = inputWaitStart + t.inputWaitTimeoutMs;
      const wakeThresholdMs = Math.min(t.wakeTabAfterMs, Math.floor(t.inputWaitTimeoutMs / 2));
      const maxInputPolls = Math.max(
        4,
        Math.ceil(t.inputWaitTimeoutMs / Math.max(50, t.inputWaitPollMs)) + 2,
      );
      let inputPolls = 0;

      onStage?.({
        stage: "probing",
        jobStatus: "uploading",
        message: `正在等待 ${shortName} 上传控件加载…`,
      });

      while (now() < inputDeadline && inputPolls < maxInputPolls) {
        if (signal?.aborted) return cancelled(state);
        if (skipWaitSignal?.aborted) {
          return { outcome: "ready", state, uploadedVideo: false, skippedWait: true };
        }

        if (
          !wokeTabForInput &&
          params.wakeTab &&
          (now() - inputWaitStart >= wakeThresholdMs ||
            inputPolls >= Math.max(2, Math.floor(maxInputPolls / 2)))
        ) {
          wokeTabForInput = true;
          await params.wakeTab(tabId).catch(() => {});
          if (signal?.aborted) return cancelled(state);
        }

        await sleep(t.inputWaitPollMs, signal, skipWaitSignal);
        inputPolls += 1;
        if (signal?.aborted) return cancelled(state);
        try {
          state = await probeOnce();
        } catch {
          if (signal?.aborted) return cancelled(state);
          if (!(await checkTabExists(tabId))) return tabClosed();
          await waitForTabLoad(tabId, 5_000, signal);
          continue;
        }
        if (state.needsLogin) {
          const settled = await waitOutTransientLogin(state);
          if (settled.kind === "cancelled") return cancelled(settled.state);
          if (settled.kind === "tab_closed") return tabClosed();
          state = settled.state;
        }
        if (state.needsLogin || state.hasCaptcha) {
          return {
            outcome: "needs_attention",
            stageMessage: state.needsLogin ? "需要登录创作后台" : "需要人工安全验证",
            attentionReason:
              state.reason ?? "请先在浏览器中完成登录或安全验证，随后点击「继续执行」。",
            state,
          };
        }
        if (state.uploadPhase === "failed") {
          return {
            outcome: "needs_attention",
            stageMessage: "视频上传失败",
            attentionReason:
              state.uploadError ?? state.reason ?? `${shortName} 提示视频上传失败。`,
            state,
          };
        }
        if (state.uploadPhase === "ready" && !state.uploading && state.videoReady) {
          return { outcome: "ready", state, uploadedVideo: false };
        }
        if (state.uploadPhase === "uploading" || state.uploadPhase === "processing") {
          break;
        }
        if (state.hasVideoInput) {
          break;
        }
      }
    }

    if (state.uploadPhase === "idle") {
      if (signal?.aborted) return cancelled(state);

      type RetryProbeDecision =
        | { kind: "retry" }
        | { kind: "already_uploading"; state: PageAutomationState }
        | { kind: "return"; outcome: UploadWaitOutcome };

      const reprobeBeforeInjectRetry = async (opts: {
        waitMs: number;
        afterInject: boolean;
      }): Promise<RetryProbeDecision> => {
        await waitForTabLoad(tabId, opts.waitMs, signal);
        await sleep(Math.min(1_500, t.pollIntervalMs), signal, skipWaitSignal);
        if (signal?.aborted) {
          return { kind: "return", outcome: cancelled(state!) };
        }
        try {
          const reprobed = await probeOnce();
          state = reprobed;
          if (reprobed.needsLogin || reprobed.hasCaptcha) {
            return {
              kind: "return",
              outcome: {
                outcome: "needs_attention",
                stageMessage: reprobed.needsLogin ? "需要登录创作后台" : "需要人工安全验证",
                attentionReason:
                  reprobed.reason ?? "请先在浏览器中完成登录或安全验证，随后点击「继续执行」。",
                state: reprobed,
              },
            };
          }
          if (reprobed.uploadPhase === "failed") {
            return {
              kind: "return",
              outcome: {
                outcome: "needs_attention",
                stageMessage: "视频上传失败",
                attentionReason:
                  reprobed.uploadError ??
                  reprobed.reason ??
                  `${shortName} 提示视频上传失败，请在浏览器确认并重新上传后点击「继续执行」。`,
                state: reprobed,
              },
            };
          }
          if (reprobed.uploadPhase === "ready" && !reprobed.uploading && reprobed.videoReady) {
            if (opts.afterInject) {
              return { kind: "already_uploading", state: reprobed };
            }
            return {
              kind: "return",
              outcome: { outcome: "ready", state: reprobed, uploadedVideo: false },
            };
          }
          if (reprobed.uploadPhase === "uploading" || reprobed.uploadPhase === "processing") {
            return { kind: "already_uploading", state: reprobed };
          }
        } catch {
          if (signal?.aborted) {
            return { kind: "return", outcome: cancelled(state!) };
          }
          if (!(await checkTabExists(tabId))) {
            return { kind: "return", outcome: tabClosed() };
          }
        }
        return { kind: "retry" };
      };

      for (let injectAttempt = 0; injectAttempt < 2; injectAttempt++) {
        if (signal?.aborted) return cancelled(state);

        onStage?.({
          stage: "uploading",
          jobStatus: "uploading",
          message: `正在分片传输本地视频至 ${shortName}…`,
          uploadPhase: "idle",
          uploadProgress: null,
        });

        const doStream = () =>
          streamVideo(
            settings,
            work,
            (msg) => sendToTab(tabId, msg),
            (sentBytes, totalBytes) => {
              if (signal?.aborted) return;
              const sentMb = (sentBytes / (1024 * 1024)).toFixed(0);
              const totalMb = (totalBytes / (1024 * 1024)).toFixed(0);
              const pct =
                totalBytes > 0 ? Math.min(99, Math.round((sentBytes / totalBytes) * 100)) : null;
              onStage?.({
                stage: "uploading",
                jobStatus: "uploading",
                message: `正在传输视频至 ${shortName}（${sentMb} / ${totalMb} MB）…`,
                uploadPhase: "idle",
                uploadProgress: pct,
              });
            },
          );

        let streamed: StreamVideoToTabResult;
        try {
          streamed = streamSemaphore
            ? await streamSemaphore.run(doStream, signal)
            : await doStream();
        } catch (err) {
          if (isAbortError(err) || signal?.aborted) {
            return cancelled(state);
          }
          if (!(await checkTabExists(tabId))) return tabClosed();
          if (injectAttempt === 0 && isTransientTabChannelError(err)) {
            const decision = await reprobeBeforeInjectRetry({
              waitMs: 10_000,
              afterInject: false,
            });
            if (decision.kind === "return") return decision.outcome;
            if (decision.kind === "already_uploading") break;
            continue;
          }
          const msg = err instanceof Error ? err.message : String(err);
          return {
            outcome: "needs_attention",
            stageMessage: "视频传输失败",
            attentionReason: `${msg}。请在浏览器手动拖入视频后点击「继续执行」。`,
            state,
          };
        }

        if (signal?.aborted) {
          if (streamed.ok) {
            await sendToTab(tabId, {
              type: "VIDEO_TRANSFER_ABORT",
              transferId: streamed.transferId,
            }).catch(() => {});
          }
          return cancelled(state);
        }

        if (!streamed.ok) {
          if (injectAttempt === 0 && isTransientTabChannelError(streamed.warning)) {
            if (!(await checkTabExists(tabId))) return tabClosed();
            const decision = await reprobeBeforeInjectRetry({
              waitMs: 10_000,
              afterInject: false,
            });
            if (decision.kind === "return") return decision.outcome;
            if (decision.kind === "already_uploading") break;
            continue;
          }
          return {
            outcome: "needs_attention",
            stageMessage: "需要手动上传视频",
            attentionReason: `${streamed.warning}。请在浏览器手动拖入视频后点击「继续执行」。`,
            state,
          };
        }

        let uploadRes:
          | { ok: true; step: FillStepResult; documentId?: string }
          | { ok: false; error: string };
        try {
          uploadRes = await sendToTab<
            { ok: true; step: FillStepResult; documentId?: string } | { ok: false; error: string }
          >(tabId, {
            type: "EXECUTE_UPLOAD_VIDEO",
            work,
            platform,
            videoAsset: null,
            videoTransferId: streamed.transferId,
            customSelectors,
          });
        } catch (err) {
          if (signal?.aborted) return cancelled(state);
          if (!(await checkTabExists(tabId))) return tabClosed();
          if (injectAttempt === 0 && isTransientTabChannelError(err)) {
            const decision = await reprobeBeforeInjectRetry({
              waitMs: 10_000,
              afterInject: true,
            });
            if (decision.kind === "return") return decision.outcome;
            if (decision.kind === "already_uploading") {
              // Injection already triggered upload right before SPA navigation
              uploadedVideo = true;
              break;
            }
            continue;
          }
          const msg = err instanceof Error ? err.message : String(err);
          return {
            outcome: "needs_attention",
            stageMessage: "视频自动注入未就绪",
            attentionReason: `${msg}。请确认当前在 ${shortName} 视频上传页，手动选好视频后点击「继续执行」。`,
            state,
          };
        }

        if (signal?.aborted) return cancelled(state);

        if (
          !uploadRes.ok ||
          uploadRes.step.status === "error" ||
          uploadRes.step.status === "warning"
        ) {
          const detail = !uploadRes.ok ? uploadRes.error : uploadRes.step.message;
          const retryableMissingInput =
            detail.includes("未找到视频上传") && !wokeTabForInput && Boolean(params.wakeTab);
          if (injectAttempt === 0 && (isTransientTabChannelError(detail) || retryableMissingInput)) {
            if (retryableMissingInput) {
              wokeTabForInput = true;
              await params.wakeTab!(tabId).catch(() => {});
            }
            const decision = await reprobeBeforeInjectRetry({
              waitMs: 5_000,
              afterInject: true,
            });
            if (decision.kind === "return") return decision.outcome;
            if (decision.kind === "already_uploading") {
              uploadedVideo = true;
              break;
            }
            continue;
          }
          return {
            outcome: "needs_attention",
            stageMessage: "视频自动注入未就绪",
            attentionReason: `${detail}。请确认当前在 ${shortName} 视频上传页，手动选好视频后点击「继续执行」。`,
            state,
          };
        }

        uploadedVideo = true;
        // Bilibili keeps the upload in the page that received the file. Other platforms may
        // hand it to a new document (e.g. Douyin /upload -> /post/video), so they are not bound.
        if (platform === "bilibili") uploadDocumentId = uploadRes.documentId;
        // Never arm this for a pre-existing upload or an ambiguous injection retry.
        if (platform === "bilibili" && uploadRes.step.status === "success" && !state.bilibiliMetadataReady) {
          startPrefill = params.onBilibiliFormReady;
        }
        await sleep(t.postInjectSettleMs, signal, skipWaitSignal);
        if (signal?.aborted) return cancelled(state);
        break;
      }
    }
  }

  // 3. Strict Wait Loop until platform upload & cover/form readiness completes
  const waitStartedAt = now();
  let lastProgressAt = waitStartedAt;
  let lastProgressValue: number | null =
    typeof state.uploadProgress === "number" ? state.uploadProgress : null;
  let lastPhase: VideoUploadPhase = state.uploadPhase;
  let sawUploadActivity =
    state.uploadPhase === "uploading" || state.uploadPhase === "processing";
  let wokeTabForUploadStart = false;
  let consecutiveReadyCount = 0;
  let consecutiveProbeErrors = 0;
  let lastStageEmitAt = 0;
  let lastStageMessage = "";

  const emitWaitingStage = (
    message: string,
    phase: VideoUploadPhase,
    progress: number | null,
    force = false,
  ) => {
    const currentNow = now();
    if (
      !force &&
      message === lastStageMessage &&
      currentNow - lastStageEmitAt < t.progressThrottleMs
    ) {
      return;
    }
    if (!force && lastStageEmitAt > 0 && currentNow - lastStageEmitAt < t.progressThrottleMs) {
      return;
    }
    lastStageEmitAt = currentNow;
    lastStageMessage = message;
    onStage?.({
      stage: "waiting_upload",
      jobStatus: "waiting_parse",
      message,
      uploadPhase: phase,
      uploadProgress: progress,
      canSkipWait: true,
    });
  };

  // Emit initial waiting stage message
  emitWaitingStage(
    uploadedVideo
      ? `视频已提交至 ${shortName}，等待视频上传完成…`
      : formatWaitingStageMessage(shortName, state),
    state.uploadPhase,
    state.uploadProgress,
    true,
  );

  // If we jumped directly from pre-flight `uploading`/`processing` without injecting, wait one poll interval first
  if (!uploadedVideo) {
    await sleep(t.pollIntervalMs, signal, skipWaitSignal);
  }

  while (true) {
    if (signal?.aborted) return cancelled(state);
    if (skipWaitSignal?.aborted) {
      return { outcome: "ready", state, uploadedVideo, skippedWait: true, uploadDocumentId };
    }

    let polled: PageAutomationState;
    try {
      polled = await probeOnce();
      if (signal?.aborted) return cancelled(polled);
      consecutiveProbeErrors = 0;
    } catch (err) {
      if (signal?.aborted) return cancelled(state);
      if (!(await checkTabExists(tabId))) {
        return tabClosed();
      }
      consecutiveProbeErrors += 1;
      const errMsg = err instanceof Error ? err.message : String(err);
      if (consecutiveProbeErrors > t.maxConsecutiveProbeErrors) {
        return {
          outcome: "needs_attention",
          stageMessage: "检测上传页面状态失败",
          attentionReason: `连续 ${consecutiveProbeErrors} 次无法读取 ${shortName} 页面状态（${errMsg}），请确认页面正常后点击「继续执行」。`,
          state,
        };
      }
      // Tolerate transient SPA route transition (e.g. Douyin /upload -> /post/video)
      const tabOk = await waitForTabLoad(tabId, 10_000, signal);
      if (signal?.aborted) return cancelled(state);
      if (!tabOk && !(await checkTabExists(tabId))) {
        return tabClosed();
      }
      const elapsedOnErr = now() - waitStartedAt;
      if (elapsedOnErr >= t.hardCapMs) {
        return {
          outcome: "needs_attention",
          stageMessage: "等待视频上传超时",
          attentionReason: `视频上传/解析总耗时超过 ${Math.round(t.hardCapMs / 60_000)} 分钟${formatDiagnosticSnapshot(state)}，请在浏览器确认状态后点击「继续执行」。`,
          state,
        };
      }
      await sleep(t.pollIntervalMs, signal, skipWaitSignal);
      continue;
    }

    state = polled;

    // A reload or navigation drops the upload. Never treat another page's form as ours.
    if (uploadDocumentId && state.documentId && state.documentId !== uploadDocumentId) {
      return {
        outcome: "failed",
        stageMessage: "投稿页已刷新或跳转",
        errorMessage: `上传期间 ${shortName} 投稿页被刷新或跳转，原视频上传已中断。为避免把资料填到其他稿件，已停止本次任务，请重新执行。`,
        state,
      };
    }

    if (state.needsLogin || state.hasCaptcha) {
      return {
        outcome: "needs_attention",
        stageMessage: state.needsLogin ? "上传期间会话失效需登录" : "检测到安全验证",
        attentionReason:
          state.reason ?? "请在浏览器中完成登录或验证，然后点击「继续执行」。",
        state,
      };
    }

    if (state.uploadPhase === "failed") {
      return {
        outcome: "needs_attention",
        stageMessage: "视频上传失败",
        attentionReason:
          state.uploadError ??
          state.reason ??
          `${shortName} 提示视频上传失败，请在浏览器确认并重新上传后点击「继续执行」。`,
        state,
      };
    }

    const currentNow = now();
    const phaseChanged = state.uploadPhase !== lastPhase;
    if (phaseChanged) {
      lastPhase = state.uploadPhase;
      lastProgressAt = currentNow;
    }

    if (
      state.uploadPhase === "uploading" ||
      state.uploadPhase === "processing" ||
      state.uploadPhase === "ready"
    ) {
      sawUploadActivity = true;
    }

    let progressAdvanced = false;
    if (state.uploadProgress !== null) {
      if (lastProgressValue === null || state.uploadProgress > lastProgressValue) {
        lastProgressValue = state.uploadProgress;
        lastProgressAt = currentNow;
        progressAdvanced = true;
      }
    }

    // Consecutive-stable ready gate: require N consecutive polls returning ready
    if (state.uploadPhase === "ready" && !state.uploading && state.videoReady) {
      consecutiveReadyCount += 1;
      if (consecutiveReadyCount >= t.consecutiveReadyRequired) {
        break;
      }
      emitWaitingStage(
        `视频上传已完成，正在确认 ${shortName} 封面与表单就绪…`,
        "ready",
        100,
        true,
      );
      await sleep(t.pollIntervalMs, signal, skipWaitSignal);
      continue;
    }

    // Reset ready stability counter on any non-ready poll (prevents 100% -> transcode flicker!)
    consecutiveReadyCount = 0;

    const elapsed = currentNow - waitStartedAt;
    const stalled = currentNow - lastProgressAt;

    // If a throttled background tab hasn't shown upload activity halfway through uploadStartTimeoutMs,
    // briefly wake it once so Chrome unthrottles its file-hash / upload worker.
    if (
      !sawUploadActivity &&
      uploadedVideo &&
      !wokeTabForUploadStart &&
      params.wakeTab &&
      elapsed >= Math.min(12_000, Math.floor(t.uploadStartTimeoutMs / 2))
    ) {
      wokeTabForUploadStart = true;
      await params.wakeTab(tabId).catch(() => {});
      if (signal?.aborted) return cancelled(state);
    }

    if (!sawUploadActivity && elapsed >= t.uploadStartTimeoutMs) {
      return {
        outcome: "needs_attention",
        stageMessage: "未检测到平台开始上传",
        attentionReason: `提交视频后超过 ${Math.round(t.uploadStartTimeoutMs / 1000)} 秒仍未检测到 ${shortName} 开始上传${formatDiagnosticSnapshot(state)}，请在浏览器手动拖入视频后点击「继续执行」。`,
        state,
      };
    }

    if (elapsed >= t.hardCapMs) {
      return {
        outcome: "needs_attention",
        stageMessage: "等待视频上传超时",
        attentionReason: `视频上传与解析总耗时超过 ${Math.round(t.hardCapMs / 60_000)} 分钟${formatDiagnosticSnapshot(state)}，请在浏览器确认上传状态后点击「继续执行」。`,
        state,
      };
    }

    if (stalled >= t.stallTimeoutMs) {
      return {
        outcome: "needs_attention",
        stageMessage: "视频上传进度长时间停滞",
        attentionReason: `视频上传/解析连续 ${Math.round(t.stallTimeoutMs / 1000)} 秒无进展${formatDiagnosticSnapshot(state)}，请在浏览器确认上传状态，待编辑表单与封面就绪后点击「继续执行」。`,
        state,
      };
    }

    if (
      startPrefill &&
      state.platform === "bilibili" &&
      /^https:\/\/member\.bilibili\.com\/platform\/upload\/video(?:[/?#]|$)/i.test(state.url) &&
      state.uploadPhase === "uploading" &&
      state.uploading &&
      state.bilibiliMetadataReady &&
      !skipWaitSignal?.aborted
    ) {
      startPrefill();
      startPrefill = undefined;
    }

    emitWaitingStage(
      formatWaitingStageMessage(shortName, state),
      state.uploadPhase,
      state.uploadProgress,
      phaseChanged || progressAdvanced,
    );

    await sleep(t.pollIntervalMs, signal, skipWaitSignal);
  }

  // 4. Optional chapter-unlock grace window (Douyin / Xiaohongshu / Kuaishou)
  if (
    !skipWaitSignal?.aborted &&
    shouldWaitForChapters(work, platform) &&
    !state.chaptersReady &&
    t.chapterGraceMs > 0
  ) {
    onStage?.({
      stage: "waiting_chapters",
      jobStatus: "waiting_parse",
      message: `视频已传完，等待 ${shortName} 章节入口解锁…`,
      uploadPhase: "ready",
      uploadProgress: 100,
      canSkipWait: true,
    });

    const graceDeadline = now() + t.chapterGraceMs;
    while (now() < graceDeadline) {
      await sleep(t.pollIntervalMs, signal, skipWaitSignal);
      if (signal?.aborted) return cancelled(state);
      if (skipWaitSignal?.aborted) break;

      try {
        const nextState = await probeOnce();
        if (signal?.aborted) return cancelled(nextState);
        state = nextState;
        if (state.needsLogin || state.hasCaptcha) {
          return {
            outcome: "needs_attention",
            stageMessage: state.needsLogin ? "上传期间会话失效需登录" : "检测到安全验证",
            attentionReason:
              state.reason ?? "请在浏览器中完成登录或验证，然后点击「继续执行」。",
            state,
          };
        }
        if (state.chaptersReady) {
          break;
        }
      } catch {
        if (signal?.aborted) return cancelled(state);
        if (!(await checkTabExists(tabId))) {
          return tabClosed();
        }
        // Grace window is best-effort; continue to fill if probe fails transiently
        break;
      }
    }
  }

  if (signal?.aborted) return cancelled(state);

  // Brief settle pause after becoming ready before metadata fill begins
  if (!skipWaitSignal?.aborted && t.postReadySettleMs > 0) {
    await sleep(t.postReadySettleMs, signal, skipWaitSignal);
    if (signal?.aborted) return cancelled(state);
  }

  return {
    outcome: "ready",
    state,
    uploadedVideo,
    skippedWait: Boolean(skipWaitSignal?.aborted),
    uploadDocumentId,
  };
}
