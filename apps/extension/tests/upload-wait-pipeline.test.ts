import {
  createDefaultPublishStates,
  createDefaultWorkCommon,
  createDefaultWorkPlatforms,
  type FillReport,
  type PlatformId,
  type PublishJob,
  type Work,
} from "@creatorflow/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AccountRunnerController,
  type JobProgressFramePayload,
} from "../src/background/runner";
import {
  runUploadThenWaitForReady,
  shouldWaitForChapters,
  type UploadWaitStageEvent,
} from "../src/background/upload-wait";
import type { ContentRequest, PageAutomationState } from "../src/shared/messages";
import { createDefaultExtensionSettings } from "../src/shared/storage";

function makeWork(overrides: Partial<Work["common"]> = {}): Work {
  const now = new Date().toISOString();
  return {
    id: "work-pipe-1",
    accountId: "acc-pipe",
    status: "ready",
    common: createDefaultWorkCommon({
      title: "先传视频再填表测试",
      shortTitle: "视频上传测试",
      description: "详细简介",
      tags: ["测试"],
      video: {
        localPath: "/tmp/demo.mp4",
        fileName: "demo.mp4",
        sizeBytes: 20 * 1024 * 1024,
        durationSecs: 120,
      },
      chapters: [
        { time: "00:00", title: "开场" },
        { time: "00:45", title: "核心" },
      ],
      ...overrides,
    }),
    platforms: createDefaultWorkPlatforms(),
    publishStates: createDefaultPublishStates(),
    createdAt: now,
    updatedAt: now,
  };
}

function makeState(
  platform: PlatformId,
  overrides: Partial<PageAutomationState> = {},
): PageAutomationState {
  const uploadPhase = overrides.uploadPhase ?? "ready";
  return {
    platform,
    url: `https://example.com/${platform}`,
    needsLogin: false,
    hasCaptcha: false,
    uploading: uploadPhase === "uploading" || uploadPhase === "processing",
    videoReady: uploadPhase === "ready",
    uploadPhase,
    uploadProgress: uploadPhase === "ready" ? 100 : uploadPhase === "processing" ? 100 : null,
    hasVideoInput: uploadPhase === "idle",
    coverReady: uploadPhase === "ready",
    chaptersReady: uploadPhase === "ready",
    ...overrides,
  };
}

class MockWebSocket {
  static OPEN = 1;
  readyState = MockWebSocket.OPEN;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  sent: Array<{ type: string; payload: unknown }> = [];

  send(raw: string): void {
    this.sent.push(JSON.parse(raw) as { type: string; payload: unknown });
  }
  close(): void {}
  receive(msg: unknown): void {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  jobProgressFrames(): JobProgressFramePayload[] {
    return this.sent
      .filter((m) => m.type === "job.progress")
      .map((m) => m.payload as JobProgressFramePayload);
  }
}

async function waitUntil(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("waitUntil timed out");
}

describe("Upload-First-Wait-Then-Fill Pipeline Orchestrator", () => {
  const activeRunners: AccountRunnerController[] = [];

  afterEach(() => {
    while (activeRunners.length > 0) {
      activeRunners.pop()?.dispose();
    }
    vi.restoreAllMocks();
  });

  it("enforces strict order: EXECUTE_UPLOAD_VIDEO -> idle -> uploading(0%,50%) -> processing(100%) -> ready(1) -> transient processing reset -> ready(1) -> ready(2) -> ready outcome, emitting live % stages", async () => {
    const callOrder: string[] = [];
    const stages: UploadWaitStageEvent[] = [];

    const probeQueue: PageAutomationState[] = [
      // Pre-flight probe: idle with input ready
      makeState("channels", { uploadPhase: "idle", hasVideoInput: true }),
      // Wait loop polls after EXECUTE_UPLOAD_VIDEO:
      makeState("channels", { uploadPhase: "uploading", uploadProgress: 0 }),
      makeState("channels", { uploadPhase: "uploading", uploadProgress: 50 }),
      makeState("channels", { uploadPhase: "processing", uploadProgress: 100 }),
      // Single ready poll followed by flicker back to processing -> must NOT finish early!
      makeState("channels", { uploadPhase: "ready", uploadProgress: 100, coverReady: true }),
      makeState("channels", { uploadPhase: "processing", uploadProgress: 100, coverReady: false }),
      // Finally 2 consecutive ready polls -> complete!
      makeState("channels", { uploadPhase: "ready", uploadProgress: 100, coverReady: true }),
      makeState("channels", { uploadPhase: "ready", uploadProgress: 100, coverReady: true }),
    ];

    let probeIdx = 0;
    const outcome = await runUploadThenWaitForReady({
      tabId: 1,
      platform: "channels",
      work: makeWork({ chapters: [] }),
      settings: createDefaultExtensionSettings(),
      streamVideo: async () => {
        callOrder.push("STREAM_VIDEO");
        return {
          ok: true,
          transferId: "tx-1",
          fileName: "demo.mp4",
          mimeType: "video/mp4",
          sizeBytes: 1024,
        };
      },
      sendToTab: async (_tabId, msg: ContentRequest) => {
        if (msg.type === "EXECUTE_UPLOAD_VIDEO") {
          callOrder.push("EXECUTE_UPLOAD_VIDEO");
          return {
            ok: true,
            step: { step: "video", label: "上传视频", status: "success", message: "ok", durationMs: 1 },
          } as never;
        }
        if (msg.type === "CHECK_PAGE_STATE") {
          const st = probeQueue[Math.min(probeIdx, probeQueue.length - 1)];
          probeIdx += 1;
          callOrder.push(`PROBE:${st.uploadPhase}:${st.uploadProgress ?? "null"}`);
          return { ok: true, state: st } as never;
        }
        return { ok: true } as never;
      },
      checkTabExists: async () => true,
      waitForTabLoad: async () => true,
      sleepImpl: async () => {},
      onStage: (ev) => stages.push(ev),
      timings: {
        pollIntervalMs: 5,
        postInjectSettleMs: 1,
        postReadySettleMs: 1,
        progressThrottleMs: 0,
        consecutiveReadyRequired: 2,
      },
    });

    expect(outcome.outcome).toBe("ready");
    if (outcome.outcome === "ready") {
      expect(outcome.uploadedVideo).toBe(true);
    }

    // Verify exact sequence including transient flicker recovery
    expect(callOrder).toEqual([
      "PROBE:idle:null",
      "STREAM_VIDEO",
      "EXECUTE_UPLOAD_VIDEO",
      "PROBE:uploading:0",
      "PROBE:uploading:50",
      "PROBE:processing:100",
      "PROBE:ready:100",
      "PROBE:processing:100",
      "PROBE:ready:100",
      "PROBE:ready:100",
    ]);

    // Verify live % and processing stage messages were emitted
    const msgs = stages.map((s) => s.message);
    expect(msgs.some((m) => m.includes("0%"))).toBe(true);
    expect(msgs.some((m) => m.includes("50%"))).toBe(true);
    expect(msgs.some((m) => m.includes("100%") && m.includes("解析"))).toBe(true);
  });

  it("resets stall timeout whenever uploadProgress advances, and triggers stall timeout when stuck without progress", async () => {
    let fakeNow = 0;
    let pollIdx = 0;

    // Upload advances at t=60s, t=120s, t=180s (well past 100s stallTimeout!), then finishes at t=210s
    const advancingStates: PageAutomationState[] = [
      makeState("bilibili", { uploadPhase: "uploading", uploadProgress: 10 }),
      makeState("bilibili", { uploadPhase: "uploading", uploadProgress: 30 }),
      makeState("bilibili", { uploadPhase: "uploading", uploadProgress: 60 }),
      makeState("bilibili", { uploadPhase: "uploading", uploadProgress: 90 }),
      makeState("bilibili", { uploadPhase: "ready", uploadProgress: 100 }),
      makeState("bilibili", { uploadPhase: "ready", uploadProgress: 100 }),
    ];

    const resAdvancing = await runUploadThenWaitForReady({
      tabId: 1,
      platform: "bilibili",
      work: makeWork({ chapters: [] }),
      settings: createDefaultExtensionSettings(),
      sendToTab: async (_tabId, msg: ContentRequest) => {
        if (msg.type === "CHECK_PAGE_STATE") {
          const st = advancingStates[Math.min(pollIdx++, advancingStates.length - 1)];
          return { ok: true, state: st } as never;
        }
        return { ok: true } as never;
      },
      nowImpl: () => fakeNow,
      sleepImpl: async (ms) => {
        fakeNow += ms;
      },
      checkTabExists: async () => true,
      timings: {
        pollIntervalMs: 60_000,
        stallTimeoutMs: 100_000, // 100s stall timeout — total elapsed 240s succeeds because progress advances every 60s!
        hardCapMs: 900_000,
        postReadySettleMs: 0,
        progressThrottleMs: 0,
      },
    });
    expect(resAdvancing.outcome).toBe("ready");

    // Now test stuck at 40% past stallTimeoutMs -> returns needs_attention with diagnostic snapshot!
    fakeNow = 0;
    const resStalled = await runUploadThenWaitForReady({
      tabId: 1,
      platform: "bilibili",
      work: makeWork({ chapters: [] }),
      settings: createDefaultExtensionSettings(),
      sendToTab: async (_tabId, msg: ContentRequest) => {
        if (msg.type === "CHECK_PAGE_STATE") {
          return {
            ok: true,
            state: makeState("bilibili", { uploadPhase: "uploading", uploadProgress: 40 }),
          } as never;
        }
        return { ok: true } as never;
      },
      nowImpl: () => fakeNow,
      sleepImpl: async (ms) => {
        fakeNow += ms;
      },
      checkTabExists: async () => true,
      timings: {
        pollIntervalMs: 30_000,
        stallTimeoutMs: 100_000,
        hardCapMs: 900_000,
        progressThrottleMs: 0,
      },
    });
    expect(resStalled.outcome).toBe("needs_attention");
    if (resStalled.outcome === "needs_attention") {
      expect(resStalled.stageMessage).toContain("停滞");
      expect(resStalled.attentionReason).toContain("phase=uploading");
      expect(resStalled.attentionReason).toContain("40%");
    }
  });

  it("fast-fails immediately on uploadPhase === 'failed' and fast-fails on idle past uploadStartTimeoutMs", async () => {
    // 1. uploadPhase === 'failed'
    let polls = 0;
    const failedOutcome = await runUploadThenWaitForReady({
      tabId: 2,
      platform: "douyin",
      work: makeWork({ chapters: [] }),
      settings: createDefaultExtensionSettings(),
      sendToTab: async (_tabId, msg: ContentRequest) => {
        if (msg.type === "CHECK_PAGE_STATE") {
          polls += 1;
          if (polls === 1) {
            return {
              ok: true,
              state: makeState("douyin", { uploadPhase: "uploading", uploadProgress: 15 }),
            } as never;
          }
          return {
            ok: true,
            state: makeState("douyin", {
              uploadPhase: "failed",
              uploadError: "视频编码格式不支持",
            }),
          } as never;
        }
        return { ok: true } as never;
      },
      sleepImpl: async () => {},
      checkTabExists: async () => true,
      timings: { pollIntervalMs: 10 },
    });

    expect(failedOutcome.outcome).toBe("needs_attention");
    if (failedOutcome.outcome === "needs_attention") {
      expect(failedOutcome.attentionReason).toContain("视频编码格式不支持");
    }
    expect(polls).toBe(2);

    // 2. Stuck in idle after injection -> fast-fail at uploadStartTimeoutMs (30s)
    let fakeNow = 0;
    const idleOutcome = await runUploadThenWaitForReady({
      tabId: 2,
      platform: "douyin",
      work: makeWork({ chapters: [] }),
      settings: createDefaultExtensionSettings(),
      streamVideo: async () => ({
        ok: true,
        transferId: "tx-idle",
        fileName: "demo.mp4",
        mimeType: "video/mp4",
        sizeBytes: 1024,
      }),
      sendToTab: async (_tabId, msg: ContentRequest) => {
        if (msg.type === "EXECUTE_UPLOAD_VIDEO") {
          return {
            ok: true,
            step: { step: "video", label: "上传视频", status: "success", message: "ok", durationMs: 1 },
          } as never;
        }
        if (msg.type === "CHECK_PAGE_STATE") {
          return {
            ok: true,
            state: makeState("douyin", { uploadPhase: "idle", hasVideoInput: true }),
          } as never;
        }
        return { ok: true } as never;
      },
      nowImpl: () => fakeNow,
      sleepImpl: async (ms) => {
        fakeNow += ms;
      },
      checkTabExists: async () => true,
      timings: {
        pollIntervalMs: 10_000,
        postInjectSettleMs: 1_000,
        uploadStartTimeoutMs: 30_000,
        stallTimeoutMs: 180_000,
      },
    });

    expect(idleOutcome.outcome).toBe("needs_attention");
    if (idleOutcome.outcome === "needs_attention") {
      expect(idleOutcome.stageMessage).toContain("未检测到平台开始上传");
    }
    expect(fakeNow).toBeLessThan(60_000); // Fast-failed around 30s, NOT 180s!
  });

  it("recovers cleanly from transient SPA navigation probe errors (e.g. Douyin /upload -> /post/video)", async () => {
    let attempt = 0;
    let waitForLoadCalls = 0;

    const outcome = await runUploadThenWaitForReady({
      tabId: 3,
      platform: "douyin",
      work: makeWork({ chapters: [] }),
      settings: createDefaultExtensionSettings(),
      streamVideo: async () => ({
        ok: true,
        transferId: "tx-nav",
        fileName: "demo.mp4",
        mimeType: "video/mp4",
        sizeBytes: 1024,
      }),
      sendToTab: async (_tabId, msg: ContentRequest) => {
        if (msg.type === "EXECUTE_UPLOAD_VIDEO") {
          return {
            ok: true,
            step: { step: "video", label: "上传视频", status: "success", message: "ok", durationMs: 1 },
          } as never;
        }
        if (msg.type === "CHECK_PAGE_STATE") {
          attempt += 1;
          if (attempt === 1) {
            return {
              ok: true,
              state: makeState("douyin", { uploadPhase: "idle", hasVideoInput: true }),
            } as never;
          }
          // 3 transient disconnects during route transition
          if (attempt >= 2 && attempt <= 4) {
            throw new Error("Could not establish connection. Receiving end does not exist.");
          }
          return {
            ok: true,
            state: makeState("douyin", { uploadPhase: "ready", coverReady: true }),
          } as never;
        }
        return { ok: true } as never;
      },
      checkTabExists: async () => true,
      waitForTabLoad: async () => {
        waitForLoadCalls += 1;
        return true;
      },
      sleepImpl: async () => {},
      timings: {
        pollIntervalMs: 5,
        postInjectSettleMs: 1,
        postReadySettleMs: 1,
        maxConsecutiveProbeErrors: 5,
      },
    });

    expect(outcome.outcome).toBe("ready");
    expect(waitForLoadCalls).toBe(3);
  });

  it.each(["bilibili", "douyin"] as const)(
    "binds only a Bilibili upload to the document that received it (%s)", async (platform) => {
      let probes = 0;
      const outcome = await runUploadThenWaitForReady({
        tabId: 3,
        platform,
        work: makeWork({ chapters: [] }),
        settings: createDefaultExtensionSettings(),
        streamVideo: async () => ({
          ok: true, transferId: "tx-doc", fileName: "demo.mp4", mimeType: "video/mp4", sizeBytes: 1024,
        }),
        sendToTab: async (_tabId, msg: ContentRequest) => {
          if (msg.type === "EXECUTE_UPLOAD_VIDEO") {
            return {
              ok: true, documentId: "doc-a",
              step: { step: "video", label: "上传视频", status: "success", message: "ok", durationMs: 1 },
            } as never;
          }
          if (msg.type === "CHECK_PAGE_STATE") {
            probes += 1;
            return {
              ok: true,
              state: probes === 1
                ? makeState(platform, { uploadPhase: "idle", hasVideoInput: true, documentId: "doc-a" })
                : makeState(platform, { uploadPhase: "ready", coverReady: true, documentId: "doc-b" }),
            } as never;
          }
          return { ok: true } as never;
        },
        checkTabExists: async () => true,
        waitForTabLoad: async () => true,
        sleepImpl: async () => {},
        timings: { pollIntervalMs: 5, postInjectSettleMs: 1, postReadySettleMs: 1 },
      });
      if (platform === "bilibili") {
        expect(outcome.outcome).toBe("failed");
      } else {
        expect(outcome).toMatchObject({ outcome: "ready", uploadDocumentId: undefined });
      }
    },
  );

  it("handles chapter-unlock grace window: waits for chaptersReady on eligible videos, exits immediately when unlocked, and gracefully proceeds after grace expires", async () => {
    // Duration eligibility checks
    expect(shouldWaitForChapters(makeWork({ video: { localPath: "/a.mp4", durationSecs: 25 } }), "douyin")).toBe(false);
    expect(shouldWaitForChapters(makeWork({ video: { localPath: "/a.mp4", durationSecs: 45 } }), "douyin")).toBe(true);
    expect(shouldWaitForChapters(makeWork({ video: { localPath: "/a.mp4", durationSecs: 45 } }), "kuaishou")).toBe(false);
    expect(shouldWaitForChapters(makeWork({ video: { localPath: "/a.mp4", durationSecs: 70 } }), "kuaishou")).toBe(true);
    expect(shouldWaitForChapters(makeWork({ video: { localPath: "/a.mp4", durationSecs: 20 } }), "xiaohongshu")).toBe(true);
    expect(shouldWaitForChapters(makeWork({ chapters: [] }), "douyin")).toBe(false);

    // 1. Exits grace window immediately once chaptersReady flips true
    let fakeNow = 0;
    let pollNum = 0;
    const stages: UploadWaitStageEvent[] = [];
    const unlockedOutcome = await runUploadThenWaitForReady({
      tabId: 4,
      platform: "douyin",
      work: makeWork(),
      settings: createDefaultExtensionSettings(),
      sendToTab: async (_tabId, msg: ContentRequest) => {
        if (msg.type === "CHECK_PAGE_STATE") {
          pollNum += 1;
          if (pollNum === 1) {
            return {
              ok: true,
              state: makeState("douyin", {
                uploadPhase: "uploading",
                uploadProgress: 90,
                chaptersReady: false,
              }),
            } as never;
          }
          // Polls 2 & 3: ready(x2) with chaptersReady=false; Poll 4 (inside grace): chaptersReady=true!
          return {
            ok: true,
            state: makeState("douyin", {
              uploadPhase: "ready",
              coverReady: true,
              chaptersReady: pollNum >= 4,
            }),
          } as never;
        }
        return { ok: true } as never;
      },
      nowImpl: () => fakeNow,
      sleepImpl: async (ms) => {
        fakeNow += ms;
      },
      checkTabExists: async () => true,
      onStage: (ev) => stages.push(ev),
      timings: {
        pollIntervalMs: 2_000,
        chapterGraceMs: 18_000,
        postReadySettleMs: 0,
        progressThrottleMs: 0,
      },
    });

    expect(unlockedOutcome.outcome).toBe("ready");
    if (unlockedOutcome.outcome === "ready") {
      expect(unlockedOutcome.state.chaptersReady).toBe(true);
    }
    expect(stages.some((s) => s.stage === "waiting_chapters")).toBe(true);
    // Exited on first grace poll (2s), NOT full 18s!
    expect(fakeNow).toBeLessThan(12_000);

    // 2. Grace window expires cleanly when chapters never unlock -> still returns ready (no deadlock!)
    fakeNow = 0;
    pollNum = 0;
    const expiredOutcome = await runUploadThenWaitForReady({
      tabId: 4,
      platform: "douyin",
      work: makeWork(),
      settings: createDefaultExtensionSettings(),
      sendToTab: async (_tabId, msg: ContentRequest) => {
        if (msg.type === "CHECK_PAGE_STATE") {
          pollNum += 1;
          if (pollNum === 1) {
            return {
              ok: true,
              state: makeState("douyin", { uploadPhase: "processing", chaptersReady: false }),
            } as never;
          }
          return {
            ok: true,
            state: makeState("douyin", {
              uploadPhase: "ready",
              coverReady: true,
              chaptersReady: false,
            }),
          } as never;
        }
        return { ok: true } as never;
      },
      nowImpl: () => fakeNow,
      sleepImpl: async (ms) => {
        fakeNow += ms;
      },
      checkTabExists: async () => true,
      timings: {
        pollIntervalMs: 2_000,
        chapterGraceMs: 6_000,
        postReadySettleMs: 0,
      },
    });

    expect(expiredOutcome.outcome).toBe("ready");
    if (expiredOutcome.outcome === "ready") {
      expect(expiredOutcome.state.chaptersReady).toBe(false);
    }
  });

  it("skips EXECUTE_UPLOAD_VIDEO on resumed tabs when already ready or already uploading, and supports skipWaitSignal escape hatch", async () => {
    let streamCalled = false;
    let uploadCalled = false;

    // 1. Resumed tab already ready -> immediate ready, no stream/upload
    const readyRes = await runUploadThenWaitForReady({
      tabId: 5,
      platform: "xiaohongshu",
      work: makeWork(),
      settings: createDefaultExtensionSettings(),
      streamVideo: async () => {
        streamCalled = true;
        return { ok: true, transferId: "tx", fileName: "a.mp4", mimeType: "video/mp4", sizeBytes: 1 };
      },
      sendToTab: async (_tabId, msg: ContentRequest) => {
        if (msg.type === "EXECUTE_UPLOAD_VIDEO") uploadCalled = true;
        if (msg.type === "CHECK_PAGE_STATE") {
          return { ok: true, state: makeState("xiaohongshu", { uploadPhase: "ready" }) } as never;
        }
        return { ok: true } as never;
      },
      checkTabExists: async () => true,
    });
    expect(readyRes.outcome).toBe("ready");
    expect(streamCalled).toBe(false);
    expect(uploadCalled).toBe(false);

    // 2. Resumed tab mid-upload + skipWaitSignal triggered -> skips injection and breaks wait cleanly
    const skipController = new AbortController();
    let polls = 0;
    const skippedRes = await runUploadThenWaitForReady({
      tabId: 5,
      platform: "xiaohongshu",
      work: makeWork(),
      settings: createDefaultExtensionSettings(),
      skipWaitSignal: skipController.signal,
      streamVideo: async () => {
        streamCalled = true;
        return { ok: true, transferId: "tx", fileName: "a.mp4", mimeType: "video/mp4", sizeBytes: 1 };
      },
      sendToTab: async (_tabId, msg: ContentRequest) => {
        if (msg.type === "EXECUTE_UPLOAD_VIDEO") uploadCalled = true;
        if (msg.type === "CHECK_PAGE_STATE") {
          polls += 1;
          if (polls === 2) skipController.abort();
          return {
            ok: true,
            state: makeState("xiaohongshu", { uploadPhase: "uploading", uploadProgress: 55 }),
          } as never;
        }
        return { ok: true } as never;
      },
      sleepImpl: async () => {},
      checkTabExists: async () => true,
      timings: { pollIntervalMs: 5 },
    });
    expect(skippedRes.outcome).toBe("ready");
    if (skippedRes.outcome === "ready") {
      expect(skippedRes.skippedWait).toBe(true);
      expect(skippedRes.uploadedVideo).toBe(false);
    }
    expect(streamCalled).toBe(false);
    expect(uploadCalled).toBe(false);
  });

  it("enforces review & auto_publish guards in AccountRunnerController: blocks auto_publish on shortTitle warning and on pre-publish !videoReady", async () => {
    const sockets: MockWebSocket[] = [];
    let publishClicked = false;
    let modeCase: "shortTitleWarning" | "notVideoReadyBeforePublish" = "shortTitleWarning";

    const settings = { ...createDefaultExtensionSettings(), accountId: "acc-pipe" };

    const runner = new AccountRunnerController({
      getSettings: async () => settings,
      createWebSocket: () => {
        const ws = new MockWebSocket();
        sockets.push(ws);
        return ws as unknown as WebSocket;
      },
      inspectActiveTab: async () => ({ platform: null, url: "" }),
      syncSidePanelForTab: async () => {},
      broadcastEvent: () => {},
      createTab: async () => ({ id: 701, windowId: 1 }),
      waitForTabLoad: async () => true,
      checkTabExists: async () => true,
      focusTab: async () => {},
      fetchAppSettings: async () => null,
      prepareAssets: async () => ({
        coverAsset: null,
        fourByThreeCoverAsset: null,
        landscapeCoverAsset: null,
        portraitCoverAsset: null,
        videoAsset: null,
        warnings: [],
      }),
      tabPostLoadSettleMs: 1,
      fillFocusSettleMs: 1,
      publishJitterRangeMs: [1, 1],
      uploadWaitTimings: { pollIntervalMs: 5, postReadySettleMs: 1 },
      sendToTabWithInjection: async (_tabId, msg: ContentRequest) => {
        if (msg.type === "CHECK_PAGE_STATE") {
          if (modeCase === "notVideoReadyBeforePublish" && fillDone) {
            return {
              ok: true,
              state: makeState("channels", {
                uploadPhase: "processing",
                uploading: true,
                videoReady: false,
              }),
            } as never;
          }
          return { ok: true, state: makeState("channels", { uploadPhase: "ready" }) } as never;
        }
        if (msg.type === "EXECUTE_FILL") {
          fillDone = true;
          const now = new Date().toISOString();
          const report: FillReport =
            modeCase === "shortTitleWarning"
              ? {
                  workId: msg.work.id,
                  platform: "channels",
                  startedAt: now,
                  finishedAt: now,
                  successCount: 3,
                  warningCount: 1,
                  errorCount: 0,
                  steps: [
                    {
                      step: "shortTitle",
                      label: "短标题",
                      status: "warning",
                      message: "未找到短标题输入框",
                      durationMs: 5,
                    },
                  ],
                }
              : {
                  workId: msg.work.id,
                  platform: "channels",
                  startedAt: now,
                  finishedAt: now,
                  successCount: 4,
                  warningCount: 0,
                  errorCount: 0,
                  steps: [
                    { step: "shortTitle", label: "短标题", status: "success", message: "ok", durationMs: 5 },
                  ],
                };
          return { ok: true, report } as never;
        }
        if (msg.type === "EXECUTE_PUBLISH_CLICK") {
          publishClicked = true;
          return {
            ok: true,
            result: { clicked: true, published: true, needsVerification: false, message: "ok" },
          } as never;
        }
        return { ok: true } as never;
      },
    });
    activeRunners.push(runner);

    let fillDone = false;
    await runner.syncWithSettings(false);
    const ws = sockets[0];
    ws.onopen?.();

    const makeAutoJob = (id: string): PublishJob => ({
      id,
      accountId: "acc-pipe",
      workId: "work-pipe-1",
      workTitle: "测试",
      platform: "channels",
      mode: "auto_publish",
      dispatchMode: "concurrent",
      status: "uploading",
      stageMessage: "",
      staggerSeconds: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    // Case A: shortTitle warning intercepts auto_publish
    ws.receive({
      type: "job.dispatch",
      payload: { job: makeAutoJob("job-auto-1"), work: makeWork() },
    });
    await waitUntil(() =>
      ws.jobProgressFrames().some((f) => f.jobId === "job-auto-1" && f.status === "needs_attention"),
    );
    expect(publishClicked).toBe(false);
    const attn1 = ws.jobProgressFrames().find((f) => f.jobId === "job-auto-1" && f.status === "needs_attention");
    expect(attn1?.attentionReason).toContain("短标题");

    // Case B: pre-publish probe reports uploading / !videoReady -> intercepts auto_publish
    modeCase = "notVideoReadyBeforePublish";
    fillDone = false;
    ws.receive({
      type: "job.dispatch",
      payload: { job: makeAutoJob("job-auto-2"), work: makeWork() },
    });
    await waitUntil(() =>
      ws.jobProgressFrames().some((f) => f.jobId === "job-auto-2" && f.status === "needs_attention"),
    );
    expect(publishClicked).toBe(false);
    const attn2 = ws.jobProgressFrames().find((f) => f.jobId === "job-auto-2" && f.status === "needs_attention");
    expect(attn2?.stageMessage).toContain("视频尚未完全就绪");
  });

  it("returns cancelled (not needs_attention) when aborted while EXECUTE_UPLOAD_VIDEO is in flight", async () => {
    // Case A: sendToTab rejects after AbortController.abort() while EXECUTE_UPLOAD_VIDEO is in flight
    const abortReject = new AbortController();
    const resReject = await runUploadThenWaitForReady({
      tabId: 11,
      platform: "douyin",
      work: makeWork({ chapters: [] }),
      settings: createDefaultExtensionSettings(),
      signal: abortReject.signal,
      streamVideo: async () => ({
        ok: true,
        transferId: "tx-abort-1",
        fileName: "demo.mp4",
        mimeType: "video/mp4",
        sizeBytes: 1024,
      }),
      sendToTab: async (_tabId, msg: ContentRequest) => {
        if (msg.type === "CHECK_PAGE_STATE") {
          return {
            ok: true,
            state: makeState("douyin", { uploadPhase: "idle", hasVideoInput: true }),
          } as never;
        }
        if (msg.type === "EXECUTE_UPLOAD_VIDEO") {
          abortReject.abort();
          throw new Error("Message channel closed due to cancellation");
        }
        return { ok: true } as never;
      },
      checkTabExists: async () => true,
      sleepImpl: async () => {},
    });
    expect(resReject.outcome).toBe("cancelled");

    // Case B: sendToTab resolves with error response after AbortController.abort() while EXECUTE_UPLOAD_VIDEO is in flight
    const abortResolve = new AbortController();
    const resResolve = await runUploadThenWaitForReady({
      tabId: 12,
      platform: "douyin",
      work: makeWork({ chapters: [] }),
      settings: createDefaultExtensionSettings(),
      signal: abortResolve.signal,
      streamVideo: async () => ({
        ok: true,
        transferId: "tx-abort-2",
        fileName: "demo.mp4",
        mimeType: "video/mp4",
        sizeBytes: 1024,
      }),
      sendToTab: async (_tabId, msg: ContentRequest) => {
        if (msg.type === "CHECK_PAGE_STATE") {
          return {
            ok: true,
            state: makeState("douyin", { uploadPhase: "idle", hasVideoInput: true }),
          } as never;
        }
        if (msg.type === "EXECUTE_UPLOAD_VIDEO") {
          abortResolve.abort();
          return { ok: false, error: "interrupted" } as never;
        }
        return { ok: true } as never;
      },
      checkTabExists: async () => true,
      sleepImpl: async () => {},
    });
    expect(resResolve.outcome).toBe("cancelled");
  });

  it("Issue #5b regression: waits past 8s for slow background-tab Kuaishou <input type=file> hydration, wakes tab once, and succeeds", async () => {
    let fakeNow = 0;
    let wokeCalls = 0;
    let probeCount = 0;
    let uploadCalled = false;

    const outcome = await runUploadThenWaitForReady({
      tabId: 21,
      platform: "kuaishou",
      work: makeWork({ chapters: [] }),
      settings: createDefaultExtensionSettings(),
      streamVideo: async () => ({
        ok: true,
        transferId: "tx-ks-bg",
        fileName: "demo.mp4",
        mimeType: "video/mp4",
        sizeBytes: 1024,
      }),
      wakeTab: async () => {
        wokeCalls += 1;
      },
      sendToTab: async (_tabId, msg: ContentRequest) => {
        if (msg.type === "CHECK_PAGE_STATE") {
          probeCount += 1;
          // Stay unhydrated for 14s (well past the old 8s timeout); hydrate after wakeTab fires at ~10s!
          if (!uploadCalled && fakeNow < 14_000) {
            return {
              ok: true,
              state: makeState("kuaishou", {
                uploadPhase: "idle",
                hasVideoInput: false,
              }),
            } as never;
          }
          if (!uploadCalled) {
            return {
              ok: true,
              state: makeState("kuaishou", {
                uploadPhase: "idle",
                hasVideoInput: true,
              }),
            } as never;
          }
          return {
            ok: true,
            state: makeState("kuaishou", {
              uploadPhase: "ready",
              coverReady: true,
            }),
          } as never;
        }
        if (msg.type === "EXECUTE_UPLOAD_VIDEO") {
          uploadCalled = true;
          return {
            ok: true,
            step: { step: "video", label: "上传视频", status: "success", message: "ok", durationMs: 2 },
          } as never;
        }
        return { ok: true } as never;
      },
      nowImpl: () => fakeNow,
      sleepImpl: async (ms) => {
        fakeNow += ms;
      },
      checkTabExists: async () => true,
      waitForTabLoad: async () => true,
      timings: {
        inputWaitPollMs: 1_000,
        pollIntervalMs: 1_000,
        postInjectSettleMs: 100,
        postReadySettleMs: 0,
      },
    });

    expect(outcome.outcome).toBe("ready");
    if (outcome.outcome === "ready") {
      expect(outcome.uploadedVideo).toBe(true);
    }
    expect(uploadCalled).toBe(true);
    expect(wokeCalls).toBe(1);
    expect(probeCount).toBeGreaterThanOrEqual(14);
  });

  it("Issue #5b regression: tolerates transient initial needsLogin flash during Kuaishou SSO hydration, while still pausing on persistent login wall", async () => {
    // 1. Transient needsLogin for 2 polls -> recovers and completes cleanly
    let fakeNow = 0;
    let poll = 0;
    let uploaded = false;
    const recovered = await runUploadThenWaitForReady({
      tabId: 22,
      platform: "kuaishou",
      work: makeWork({ chapters: [] }),
      settings: createDefaultExtensionSettings(),
      streamVideo: async () => ({
        ok: true,
        transferId: "tx-ks-login",
        fileName: "demo.mp4",
        mimeType: "video/mp4",
        sizeBytes: 1024,
      }),
      sendToTab: async (_tabId, msg: ContentRequest) => {
        if (msg.type === "CHECK_PAGE_STATE") {
          poll += 1;
          if (poll <= 2) {
            return {
              ok: true,
              state: makeState("kuaishou", {
                needsLogin: true,
                uploadPhase: "idle",
                hasVideoInput: false,
                reason: "创作后台未登录",
              }),
            } as never;
          }
          if (!uploaded) {
            return {
              ok: true,
              state: makeState("kuaishou", {
                needsLogin: false,
                uploadPhase: "idle",
                hasVideoInput: true,
              }),
            } as never;
          }
          return {
            ok: true,
            state: makeState("kuaishou", { uploadPhase: "ready", coverReady: true }),
          } as never;
        }
        if (msg.type === "EXECUTE_UPLOAD_VIDEO") {
          uploaded = true;
          return {
            ok: true,
            step: { step: "video", label: "上传视频", status: "success", message: "ok", durationMs: 2 },
          } as never;
        }
        return { ok: true } as never;
      },
      nowImpl: () => fakeNow,
      sleepImpl: async (ms) => {
        fakeNow += ms;
      },
      checkTabExists: async () => true,
      waitForTabLoad: async () => true,
      timings: {
        loginGraceMs: 6_000,
        loginGracePollMs: 1_500,
        pollIntervalMs: 1_500,
        postInjectSettleMs: 10,
        postReadySettleMs: 0,
      },
    });
    expect(recovered.outcome).toBe("ready");
    expect(uploaded).toBe(true);

    // 2. Persistent needsLogin across grace window -> returns needs_attention
    fakeNow = 0;
    const persistent = await runUploadThenWaitForReady({
      tabId: 23,
      platform: "kuaishou",
      work: makeWork({ chapters: [] }),
      settings: createDefaultExtensionSettings(),
      sendToTab: async (_tabId, msg: ContentRequest) => {
        if (msg.type === "CHECK_PAGE_STATE") {
          return {
            ok: true,
            state: makeState("kuaishou", {
              needsLogin: true,
              uploadPhase: "idle",
              reason: "页面已跳转至登录页，请在浏览器中完成登录",
            }),
          } as never;
        }
        return { ok: true } as never;
      },
      nowImpl: () => fakeNow,
      sleepImpl: async (ms) => {
        fakeNow += ms;
      },
      checkTabExists: async () => true,
      waitForTabLoad: async () => true,
      timings: {
        loginGraceMs: 4_500,
        loginGracePollMs: 1_500,
        pollIntervalMs: 1_500,
      },
    });
    expect(persistent.outcome).toBe("needs_attention");
    if (persistent.outcome === "needs_attention") {
      expect(persistent.stageMessage).toContain("登录");
    }
  });

  it("Issue #5b regression: retries once on transient channel disconnect during streamVideo, and avoids double-upload if EXECUTE_UPLOAD_VIDEO triggers immediate navigation", async () => {
    // Case A: First streamVideo fails with transient disconnect -> retries once and succeeds
    let streamAttempts = 0;
    let uploadedA = false;
    const resA = await runUploadThenWaitForReady({
      tabId: 24,
      platform: "kuaishou",
      work: makeWork({ chapters: [] }),
      settings: createDefaultExtensionSettings(),
      streamVideo: async () => {
        streamAttempts += 1;
        if (streamAttempts === 1) {
          return {
            ok: false,
            warning: "视频传输失败: Could not establish connection. Receiving end does not exist.",
          };
        }
        return {
          ok: true,
          transferId: "tx-retry-ok",
          fileName: "demo.mp4",
          mimeType: "video/mp4",
          sizeBytes: 1024,
        };
      },
      sendToTab: async (_tabId, msg: ContentRequest) => {
        if (msg.type === "CHECK_PAGE_STATE") {
          return {
            ok: true,
            state: makeState("kuaishou", {
              uploadPhase: uploadedA ? "ready" : "idle",
              hasVideoInput: !uploadedA,
            }),
          } as never;
        }
        if (msg.type === "EXECUTE_UPLOAD_VIDEO") {
          uploadedA = true;
          return {
            ok: true,
            step: { step: "video", label: "上传视频", status: "success", message: "ok", durationMs: 2 },
          } as never;
        }
        return { ok: true } as never;
      },
      checkTabExists: async () => true,
      waitForTabLoad: async () => true,
      sleepImpl: async () => {},
      timings: { pollIntervalMs: 10, postInjectSettleMs: 1, postReadySettleMs: 0 },
    });
    expect(resA.outcome).toBe("ready");
    expect(streamAttempts).toBe(2);

    // Case B: EXECUTE_UPLOAD_VIDEO throws "message port closed" right as page transitions to uploading ->
    // re-probe sees upload already started -> MUST NOT double-stream/double-upload!
    let streamCallsB = 0;
    let injectCallsB = 0;
    let postInjectProbes = 0;
    const resB = await runUploadThenWaitForReady({
      tabId: 25,
      platform: "kuaishou",
      work: makeWork({ chapters: [] }),
      settings: createDefaultExtensionSettings(),
      streamVideo: async () => {
        streamCallsB += 1;
        return {
          ok: true,
          transferId: "tx-nav-once",
          fileName: "demo.mp4",
          mimeType: "video/mp4",
          sizeBytes: 1024,
        };
      },
      sendToTab: async (_tabId, msg: ContentRequest) => {
        if (msg.type === "EXECUTE_UPLOAD_VIDEO") {
          injectCallsB += 1;
          throw new Error("The message port closed before a response was received.");
        }
        if (msg.type === "CHECK_PAGE_STATE") {
          if (injectCallsB === 0) {
            return {
              ok: true,
              state: makeState("kuaishou", { uploadPhase: "idle", hasVideoInput: true }),
            } as never;
          }
          postInjectProbes += 1;
          return {
            ok: true,
            state: makeState("kuaishou", {
              uploadPhase: postInjectProbes === 1 ? "uploading" : "ready",
              uploadProgress: postInjectProbes === 1 ? 30 : 100,
              coverReady: postInjectProbes > 1,
            }),
          } as never;
        }
        return { ok: true } as never;
      },
      checkTabExists: async () => true,
      waitForTabLoad: async () => true,
      sleepImpl: async () => {},
      timings: { pollIntervalMs: 10, postInjectSettleMs: 1, postReadySettleMs: 0 },
    });
    expect(resB.outcome).toBe("ready");
    expect(streamCallsB).toBe(1);
    expect(injectCallsB).toBe(1);

    // Case C: streamVideo disconnect caused by redirect to login -> re-probe catches needsLogin and pauses immediately without re-streaming!
    let streamCallsC = 0;
    let probeCallsC = 0;
    const resC = await runUploadThenWaitForReady({
      tabId: 26,
      platform: "kuaishou",
      work: makeWork({ chapters: [] }),
      settings: createDefaultExtensionSettings(),
      streamVideo: async () => {
        streamCallsC += 1;
        return {
          ok: false,
          warning: "视频传输失败: Could not establish connection. Receiving end does not exist.",
        };
      },
      sendToTab: async (_tabId, msg: ContentRequest) => {
        if (msg.type === "CHECK_PAGE_STATE") {
          probeCallsC += 1;
          if (probeCallsC === 1) {
            return {
              ok: true,
              state: makeState("kuaishou", { uploadPhase: "idle", hasVideoInput: true }),
            } as never;
          }
          return {
            ok: true,
            state: makeState("kuaishou", {
              needsLogin: true,
              uploadPhase: "idle",
              reason: "页面已跳转至登录页",
            }),
          } as never;
        }
        return { ok: true } as never;
      },
      checkTabExists: async () => true,
      waitForTabLoad: async () => true,
      sleepImpl: async () => {},
      timings: { pollIntervalMs: 10, postInjectSettleMs: 1, postReadySettleMs: 0 },
    });
    expect(resC.outcome).toBe("needs_attention");
    expect(streamCallsC).toBe(1);
    if (resC.outcome === "needs_attention") {
      expect(resC.stageMessage).toContain("登录");
    }
  });
});
