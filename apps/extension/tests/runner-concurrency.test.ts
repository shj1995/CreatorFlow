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
import type { ContentRequest, PageAutomationState } from "../src/shared/messages";
import { createDefaultExtensionSettings } from "../src/shared/storage";

class MockWebSocket {
  static OPEN = 1;
  static CLOSED = 3;
  readyState = MockWebSocket.OPEN;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  sent: Array<{ type: string; payload: unknown }> = [];

  constructor(public readonly url: string) {}

  send(raw: string): void {
    if (this.readyState !== MockWebSocket.OPEN) {
      throw new Error("WebSocket not open");
    }
    this.sent.push(JSON.parse(raw) as { type: string; payload: unknown });
  }

  close(): void {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.();
  }

  triggerOpen(): void {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.();
  }

  triggerDisconnect(): void {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.();
  }

  receive(msg: unknown): void {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }

  jobProgressFrames(): JobProgressFramePayload[] {
    return this.sent
      .filter((m) => m.type === "job.progress")
      .map((m) => m.payload as JobProgressFramePayload);
  }
}

function makeWork(id = "work-1"): Work {
  const now = new Date().toISOString();
  return {
    id,
    accountId: "acc-test",
    status: "ready",
    common: createDefaultWorkCommon({
      title: "多平台并发测试视频",
      shortTitle: "并发测试短标题",
      description: "并发测试简介",
      tags: ["测试"],
      video: {
        localPath: "/tmp/video.mp4",
        fileName: "video.mp4",
        sizeBytes: 10 * 1024 * 1024,
        durationSecs: 120,
      },
    }),
    platforms: createDefaultWorkPlatforms(),
    publishStates: createDefaultPublishStates(),
    createdAt: now,
    updatedAt: now,
  };
}

function makeJob(
  id: string,
  platform: PlatformId,
  overrides: Partial<PublishJob> = {},
): PublishJob {
  const now = new Date().toISOString();
  return {
    id,
    accountId: "acc-test",
    workId: "work-1",
    workTitle: "多平台并发测试视频",
    platform,
    mode: "review",
    dispatchMode: "concurrent",
    status: "uploading",
    stageMessage: "",
    staggerSeconds: 0,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeState(
  platform: PlatformId,
  overrides: Partial<PageAutomationState> = {},
): PageAutomationState {
  return {
    platform,
    url: `https://example.com/${platform}`,
    needsLogin: false,
    hasCaptcha: false,
    uploading: false,
    videoReady: true,
    uploadPhase: "ready",
    uploadProgress: 100,
    hasVideoInput: false,
    coverReady: true,
    chaptersReady: true,
    ...overrides,
  };
}

function makeReport(workId: string, platform: PlatformId): FillReport {
  const now = new Date().toISOString();
  return {
    workId,
    platform,
    startedAt: now,
    finishedAt: now,
    successCount: 5,
    warningCount: 0,
    errorCount: 0,
    steps: [
      { step: "title", label: "标题", status: "success", message: "ok", durationMs: 5 },
      { step: "cover", label: "封面", status: "success", message: "ok", durationMs: 5 },
      { step: "description", label: "简介", status: "success", message: "ok", durationMs: 5 },
    ],
  };
}

async function waitUntil(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("waitUntil timed out");
}

describe("AccountRunnerController — Multi-Platform Concurrency & Resilience", () => {
  const activeRunners: AccountRunnerController[] = [];

  afterEach(() => {
    while (activeRunners.length > 0) {
      activeRunners.pop()?.dispose();
    }
    vi.restoreAllMocks();
  });

  it("1. runs 3 different platforms concurrently in separate tabs in the same Chrome window and tracks RunnerStatusSnapshot.activeJobs", async () => {
    const sockets: MockWebSocket[] = [];
    const createdTabs: Array<{ id: number; url: string; active: boolean; windowId?: number }> = [];
    let nextTabId = 100;
    const pollGate: Record<number, { count: number; resolveReady?: () => void }> = {};
    const statusSnapshots: Array<ReturnType<AccountRunnerController["getStatus"]>> = [];

    const settings = {
      ...createDefaultExtensionSettings(),
      accountId: "acc-test",
      accountName: "测试号",
    };

    const runner = new AccountRunnerController({
      getSettings: async () => settings,
      createWebSocket: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws as unknown as WebSocket;
      },
      inspectActiveTab: async () => ({ platform: null, url: "" }),
      syncSidePanelForTab: async () => {},
      broadcastEvent: (ev) => {
        if (ev.type === "RUNNER_STATUS_UPDATE") {
          statusSnapshots.push(ev.status);
        }
      },
      getTargetWindowId: async () => 77,
      createTab: async (opts) => {
        const id = nextTabId++;
        createdTabs.push({ id, ...opts });
        pollGate[id] = { count: 0 };
        return { id, windowId: opts.windowId ?? 77 };
      },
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
      streamVideo: async (_s, _w, _send) => ({
        ok: true,
        transferId: `tx-${Math.random()}`,
        fileName: "video.mp4",
        mimeType: "video/mp4",
        sizeBytes: 1024,
      }),
      tabPostLoadSettleMs: 1,
      fillFocusSettleMs: 1,
      uploadWaitTimings: {
        pollIntervalMs: 10,
        postInjectSettleMs: 1,
        postReadySettleMs: 1,
        progressThrottleMs: 0,
      },
      sendToTabWithInjection: async (tabId, msg: ContentRequest) => {
        if (msg.type === "CHECK_PAGE_STATE") {
          const entry = pollGate[tabId];
          entry.count += 1;
          if (entry.count === 1) {
            return {
              ok: true,
              state: makeState(msg.platform, {
                uploadPhase: "idle",
                uploading: false,
                videoReady: false,
                hasVideoInput: true,
                uploadProgress: null,
              }),
            } as never;
          }
          if (entry.count === 2) {
            return {
              ok: true,
              state: makeState(msg.platform, {
                uploadPhase: "uploading",
                uploading: true,
                videoReady: false,
                uploadProgress: 50,
              }),
            } as never;
          }
          return { ok: true, state: makeState(msg.platform) } as never;
        }
        if (msg.type === "EXECUTE_UPLOAD_VIDEO") {
          return {
            ok: true,
            step: { step: "video", label: "上传视频", status: "success", message: "ok", durationMs: 2 },
          } as never;
        }
        if (msg.type === "EXECUTE_FILL") {
          return { ok: true, report: makeReport(msg.work.id, msg.platform) } as never;
        }
        return { ok: true } as never;
      },
    });
    activeRunners.push(runner);

    await runner.syncWithSettings(false);
    const ws = sockets[0];
    ws.triggerOpen();

    const work = makeWork();
    const platforms: PlatformId[] = ["bilibili", "douyin", "xiaohongshu"];
    // Dispatch 3 platforms back-to-back in the same event-loop turn!
    for (let i = 0; i < platforms.length; i++) {
      ws.receive({
        type: "job.dispatch",
        payload: { job: makeJob(`job-${i + 1}`, platforms[i]), work },
      });
    }

    // Immediately after synchronous dispatch, all 3 active jobs must be tracked in status!
    const snap = runner.getStatus();
    expect(snap.activeJobs).toHaveLength(3);
    expect(snap.activeJobs.map((j) => j.platform).sort()).toEqual([
      "bilibili",
      "douyin",
      "xiaohongshu",
    ]);

    // Wait for all 3 jobs to reach ready_to_publish
    await waitUntil(() => {
      const done = ws
        .jobProgressFrames()
        .filter((f) => f.status === "ready_to_publish");
      return done.length === 3;
    });

    // All 3 tabs created in the SAME window (windowId = 77), with ONLY the first tab active
    expect(createdTabs).toHaveLength(3);
    expect(createdTabs.every((t) => t.windowId === 77)).toBe(true);
    expect(createdTabs[0].active).toBe(true);
    expect(createdTabs.slice(1).every((t) => t.active === false)).toBe(true);
    // Max activeJobs seen in status broadcasts reached 3
    expect(Math.max(...statusSnapshots.map((s) => s.activeJobs.length))).toBe(3);
    // After completion, activeJobs is cleanly empty
    expect(runner.getStatus().activeJobs).toHaveLength(0);
    expect(runner.getStatus().activeJobId).toBeNull();
  });

  it("never requests an automatic click with unresolved Bilibili reprint rights", async () => {
    const ws = new MockWebSocket("ws://local");
    const seen: string[] = [];
    const runner = new AccountRunnerController({
      getSettings: async () => ({ ...createDefaultExtensionSettings(), accountId: "acc-test" }),
      createWebSocket: () => ws as unknown as WebSocket,
      inspectActiveTab: async () => ({ platform: null, url: "" }),
      syncSidePanelForTab: async () => {},
      broadcastEvent: () => {},
      createTab: async () => ({ id: 500, windowId: 1 }),
      waitForTabLoad: async () => true,
      checkTabExists: async () => true,
      focusTab: async () => {},
      fetchAppSettings: async () => null,
      prepareAssets: async () => ({
        coverAsset: null, fourByThreeCoverAsset: null, landscapeCoverAsset: null,
        portraitCoverAsset: null, videoAsset: null, warnings: [],
      }),
      tabPostLoadSettleMs: 1,
      fillFocusSettleMs: 1,
      publishJitterRangeMs: [1, 1],
      uploadWaitTimings: { pollIntervalMs: 5, postReadySettleMs: 1 },
      sendToTabWithInjection: async (_id, msg) => {
        if (msg.type === "CHECK_PAGE_STATE") return { ok: true, state: makeState("bilibili", {
          url: "https://member.bilibili.com/platform/upload/video/frame",
        }) } as never;
        seen.push(msg.type);
        if (msg.type === "EXECUTE_FILL") {
          const report = makeReport(msg.work.id, msg.platform);
          report.warningCount = 1;
          report.steps.push(
            { step: "copyright", label: "设置创作声明", status: "success", message: "已核对创作声明「含AI生成内容」", durationMs: 1 },
            { step: "interactions", label: "配置互动与声明选项", status: "success", message: "已配置：开启水印", durationMs: 1 },
            { step: "reprintRights", label: "设置转载权限", status: "warning", message: "页面没有可用的独立转载开关，未能确认「禁止转载」，请手动核对转载权限", durationMs: 1 },
          );
          return { ok: true, report } as never;
        }
        return { ok: false, error: "unexpected action" } as never;
      },
    });
    activeRunners.push(runner);
    await runner.syncWithSettings(false);
    ws.triggerOpen();
    const job = makeJob("review-rights", "bilibili", { mode: "auto_publish" });
    ws.receive({ type: "job.dispatch", payload: { job, work: makeWork() } });
    await waitUntil(() => runner.getStatus().activeJobs.length === 0);
    expect(seen).toEqual(["EXECUTE_FILL"]);
    expect(ws.jobProgressFrames().at(-1)?.status).toBe("needs_attention");
  });

  it.each(["during upload", "before publish"] as const)(
    "never fills or clicks on a Bilibili page that replaced the upload document (%s)", async when => {
      const ws = new MockWebSocket("ws://local");
      const seen: ContentRequest[] = [];
      let probes = 0;
      const runner = new AccountRunnerController({
        getSettings: async () => ({ ...createDefaultExtensionSettings(), accountId: "acc-test" }),
        createWebSocket: () => ws as unknown as WebSocket,
        inspectActiveTab: async () => ({ platform: null, url: "" }),
        syncSidePanelForTab: async () => {},
        broadcastEvent: () => {},
        createTab: async () => ({ id: 500, windowId: 1 }),
        waitForTabLoad: async () => true,
        checkTabExists: async () => true,
        focusTab: async () => {},
        fetchAppSettings: async () => null,
        prepareAssets: async () => ({
          coverAsset: null, fourByThreeCoverAsset: null, landscapeCoverAsset: null,
          portraitCoverAsset: null, videoAsset: null, warnings: [],
        }),
        streamVideo: async () => ({
          ok: true, transferId: "tx", fileName: "video.mp4", mimeType: "video/mp4", sizeBytes: 1024,
        }),
        tabPostLoadSettleMs: 1,
        fillFocusSettleMs: 1,
        publishJitterRangeMs: [1, 1],
        uploadWaitTimings: { pollIntervalMs: 5, postInjectSettleMs: 1, postReadySettleMs: 1, progressThrottleMs: 0 },
        sendToTabWithInjection: async (_id, msg) => {
          if (msg.type === "CHECK_PAGE_STATE") {
            probes++;
            const idle = probes === 1;
            const ready = probes > 2;
            const replaced = when === "during upload"
              ? probes >= 3
              : seen.some(m => m.type === "EXECUTE_FILL");
            return { ok: true, state: makeState("bilibili", {
              url: "https://member.bilibili.com/platform/upload/video/frame",
              uploadPhase: idle ? "idle" : ready ? "ready" : "uploading",
              uploading: !idle && !ready, videoReady: ready, hasVideoInput: idle,
              uploadProgress: idle ? null : ready ? 100 : 30,
              documentId: replaced ? "doc-b" : "doc-a",
            }) } as never;
          }
          seen.push(msg);
          if (msg.type === "EXECUTE_UPLOAD_VIDEO") {
            return { ok: true, step: { status: "success" }, documentId: "doc-a" } as never;
          }
          if (msg.type === "EXECUTE_FILL") return { ok: true, report: makeReport(msg.work.id, msg.platform) } as never;
          return { ok: true, result: { clicked: true, published: true, needsVerification: false } } as never;
        },
      });
      activeRunners.push(runner);
      await runner.syncWithSettings(false);
      ws.triggerOpen();
      const job = makeJob("job-replaced", "bilibili", { mode: "auto_publish" });
      ws.receive({ type: "job.dispatch", payload: { job, work: makeWork() } });
      await waitUntil(() => runner.getStatus().activeJobs.length === 0);
      const actions = seen.map(m => m.type);
      if (when === "during upload") {
        expect(actions).toEqual(["EXECUTE_UPLOAD_VIDEO"]);
        expect(ws.jobProgressFrames().at(-1)?.status).toBe("failed");
        return;
      }
      expect(actions).toEqual(["EXECUTE_UPLOAD_VIDEO", "EXECUTE_FILL"]);
      expect(seen[1]).toMatchObject({ expectedDocumentId: "doc-a" });
      expect(ws.jobProgressFrames().at(-1)?.status).toBe("needs_attention");
    },
  );

  it.each(["review", "cancel", "captcha", "auto_publish", "copyright", "reprintRights", "topic", "tags"])(
    "binds one Bilibili review prefill to the final fill or cancellation (%s)", async mode => {
      const ws = new MockWebSocket("ws://local");
      const seen: ContentRequest[] = [];
      const noInjection: string[] = [];
      const warning = ["copyright", "reprintRights", "topic", "tags"].includes(mode);
      let probes = 0;
      const runner = new AccountRunnerController({
        getSettings: async () => ({ ...createDefaultExtensionSettings(), accountId: "acc-test" }),
        createWebSocket: () => ws as unknown as WebSocket,
        inspectActiveTab: async () => ({ platform: null, url: "" }),
        syncSidePanelForTab: async () => {},
        broadcastEvent: () => {},
        createTab: async () => ({ id: 500, windowId: 1 }),
        waitForTabLoad: async () => true,
        checkTabExists: async () => true,
        focusTab: async () => {},
        fetchAppSettings: async () => null,
        prepareAssets: async () => ({
          coverAsset: null, fourByThreeCoverAsset: null, landscapeCoverAsset: null,
          portraitCoverAsset: null, videoAsset: null, warnings: [],
        }),
        streamVideo: async () => ({
          ok: true, transferId: "tx", fileName: "video.mp4", mimeType: "video/mp4", sizeBytes: 1024,
        }),
        tabPostLoadSettleMs: 1,
        fillFocusSettleMs: 1,
        uploadWaitTimings: { pollIntervalMs: 5, postInjectSettleMs: 1, postReadySettleMs: 1, progressThrottleMs: 0 },
        sendToTabWithInjection: async (_id, msg, inject) => {
          if (msg.type === "CHECK_PAGE_STATE") {
            probes++;
            const idle = probes === 1;
            const ready = probes > 3 && (mode === "review" || warning);
            return { ok: true, state: makeState("bilibili", {
              url: "https://member.bilibili.com/platform/upload/video/frame",
              uploadPhase: idle ? "idle" : ready ? "ready" : "uploading",
              uploading: !idle && !ready, videoReady: ready, hasVideoInput: idle,
              uploadProgress: idle ? null : ready ? 100 : 30,
              bilibiliMetadataReady: !idle,
              hasCaptcha: probes > 3 && (mode === "captcha" || mode === "auto_publish"),
            }) } as never;
          }
          seen.push(msg);
          if (inject === false) noInjection.push(msg.type);
          if (msg.type === "EXECUTE_UPLOAD_VIDEO") return { ok: true, step: { status: "success" } } as never;
          if (msg.type === "EXECUTE_FILL") {
            const report = makeReport(msg.work.id, msg.platform);
            if (warning) {
              report.warningCount++;
              report.steps.push({ step: mode, label: mode, status: "warning", message: "请核对", durationMs: 1 });
            }
            return { ok: true, report } as never;
          }
          return { ok: true } as never;
        },
      });
      activeRunners.push(runner);
      await runner.syncWithSettings(false);
      ws.triggerOpen();
      const job = makeJob("job-review", "bilibili", { mode: mode === "auto_publish" || warning ? "auto_publish" : "review" });
      ws.receive({ type: "job.dispatch", payload: { job, work: makeWork() } });
      if (mode === "cancel") {
        await waitUntil(() => seen.some(m => m.type === "PREFILL_BILIBILI"));
        ws.receive({ type: "job.updated", payload: { job: { ...job, status: "cancelled" } } });
      }
      await waitUntil(() => runner.getStatus().activeJobs.length === 0);
      const actions = seen.filter(m => m.type !== "EXECUTE_UPLOAD_VIDEO");
      if (warning) {
        expect(actions.map(m => m.type)).toEqual(["EXECUTE_FILL"]);
        expect(ws.jobProgressFrames().at(-1)?.status).toBe("needs_attention");
        return;
      }
      if (mode === "auto_publish") {
        expect(actions).toEqual([]);
        return;
      }
      const expected = ["PREFILL_BILIBILI", mode === "review" ? "EXECUTE_FILL" : "CANCEL_BILIBILI_PREFILL"];
      expect(actions.map(m => m.type)).toEqual(expected);
      expect(noInjection).toEqual(expected);
      expect(new Set(actions.map(m => "runId" in m && m.runId)).size).toBe(1);
      expect(ws.jobProgressFrames().some(f => f.status === "ready_to_publish")).toBe(mode === "review");
    },
  );

  it("2. synchronously blocks duplicate same-platform dispatch and rolls it back to queued instead of silently dropping", async () => {
    const sockets: MockWebSocket[] = [];
    let releaseFirstFill!: () => void;
    const firstFillGate = new Promise<void>((r) => {
      releaseFirstFill = r;
    });

    const settings = {
      ...createDefaultExtensionSettings(),
      accountId: "acc-test",
    };

    const runner = new AccountRunnerController({
      getSettings: async () => settings,
      createWebSocket: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws as unknown as WebSocket;
      },
      inspectActiveTab: async () => ({ platform: null, url: "" }),
      syncSidePanelForTab: async () => {},
      broadcastEvent: () => {},
      createTab: async () => ({ id: 201, windowId: 1 }),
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
      uploadWaitTimings: { pollIntervalMs: 5, postReadySettleMs: 1 },
      sendToTabWithInjection: async (_tabId, msg: ContentRequest) => {
        if (msg.type === "CHECK_PAGE_STATE") {
          return { ok: true, state: makeState(msg.platform) } as never;
        }
        if (msg.type === "EXECUTE_FILL") {
          await firstFillGate;
          return { ok: true, report: makeReport(msg.work.id, msg.platform) } as never;
        }
        return { ok: true } as never;
      },
    });
    activeRunners.push(runner);

    await runner.syncWithSettings(false);
    const ws = sockets[0];
    ws.triggerOpen();

    const work = makeWork();
    // Back-to-back same-platform dispatches BEFORE getSettings resolves!
    ws.receive({
      type: "job.dispatch",
      payload: { job: makeJob("job-bili-1", "bilibili"), work },
    });
    ws.receive({
      type: "job.dispatch",
      payload: { job: makeJob("job-bili-2", "bilibili"), work },
    });

    // job-bili-2 must immediately send a `queued` rollback progress frame (never silently dropped!)
    const rollbacks = ws
      .jobProgressFrames()
      .filter((f) => f.jobId === "job-bili-2" && f.status === "queued");
    expect(rollbacks).toHaveLength(1);
    expect(runner.getStatus().activeJobs).toHaveLength(1);
    expect(runner.getStatus().activeJobs[0].jobId).toBe("job-bili-1");

    releaseFirstFill();
    await waitUntil(() =>
      ws.jobProgressFrames().some((f) => f.jobId === "job-bili-1" && f.status === "ready_to_publish"),
    );
  });

  it("3. caps concurrent video streams via semaphore (max=2) while polling wait concurrently and serializing foreground EXECUTE_FILL", async () => {
    const sockets: MockWebSocket[] = [];
    let currentStreams = 0;
    let peakStreams = 0;
    let currentFills = 0;
    let peakFills = 0;
    let currentWaitingPolls = 0;
    let peakWaitingPolls = 0;
    let nextTabId = 300;
    const pollCounts = new Map<number, number>();
    const focusedTabs: number[] = [];

    const settings = { ...createDefaultExtensionSettings(), accountId: "acc-test" };

    const runner = new AccountRunnerController({
      getSettings: async () => settings,
      createWebSocket: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws as unknown as WebSocket;
      },
      inspectActiveTab: async () => ({ platform: null, url: "" }),
      syncSidePanelForTab: async () => {},
      broadcastEvent: () => {},
      maxConcurrentStreams: 2,
      createTab: async () => {
        const id = nextTabId++;
        pollCounts.set(id, 0);
        return { id, windowId: 10 };
      },
      waitForTabLoad: async () => true,
      checkTabExists: async () => true,
      focusTab: async (tabId) => {
        focusedTabs.push(tabId);
      },
      fetchAppSettings: async () => null,
      prepareAssets: async () => ({
        coverAsset: null,
        fourByThreeCoverAsset: null,
        landscapeCoverAsset: null,
        portraitCoverAsset: null,
        videoAsset: null,
        warnings: [],
      }),
      streamVideo: async () => {
        currentStreams += 1;
        peakStreams = Math.max(peakStreams, currentStreams);
        await new Promise((r) => setTimeout(r, 35));
        currentStreams -= 1;
        return {
          ok: true,
          transferId: `tx-${Math.random()}`,
          fileName: "video.mp4",
          mimeType: "video/mp4",
          sizeBytes: 1024,
        };
      },
      tabPostLoadSettleMs: 1,
      fillFocusSettleMs: 1,
      uploadWaitTimings: {
        pollIntervalMs: 15,
        postInjectSettleMs: 1,
        postReadySettleMs: 1,
        progressThrottleMs: 0,
      },
      sendToTabWithInjection: async (tabId, msg: ContentRequest) => {
        if (msg.type === "CHECK_PAGE_STATE") {
          const n = (pollCounts.get(tabId) ?? 0) + 1;
          pollCounts.set(tabId, n);
          if (n === 1) {
            return {
              ok: true,
              state: makeState(msg.platform, {
                uploadPhase: "idle",
                uploading: false,
                videoReady: false,
                hasVideoInput: true,
                uploadProgress: null,
              }),
            } as never;
          }
          if (n <= 3) {
            currentWaitingPolls += 1;
            peakWaitingPolls = Math.max(peakWaitingPolls, currentWaitingPolls);
            await new Promise((r) => setTimeout(r, 25));
            currentWaitingPolls -= 1;
            return {
              ok: true,
              state: makeState(msg.platform, {
                uploadPhase: "uploading",
                uploading: true,
                videoReady: false,
                uploadProgress: n * 30,
              }),
            } as never;
          }
          return { ok: true, state: makeState(msg.platform) } as never;
        }
        if (msg.type === "EXECUTE_UPLOAD_VIDEO") {
          return {
            ok: true,
            step: { step: "video", label: "上传视频", status: "success", message: "ok", durationMs: 1 },
          } as never;
        }
        if (msg.type === "EXECUTE_FILL") {
          currentFills += 1;
          peakFills = Math.max(peakFills, currentFills);
          await new Promise((r) => setTimeout(r, 25));
          currentFills -= 1;
          return { ok: true, report: makeReport(msg.work.id, msg.platform) } as never;
        }
        return { ok: true } as never;
      },
    });
    activeRunners.push(runner);

    await runner.syncWithSettings(false);
    const ws = sockets[0];
    ws.triggerOpen();

    const work = makeWork();
    const platforms: PlatformId[] = ["bilibili", "douyin", "xiaohongshu", "channels"];
    platforms.forEach((p, idx) => {
      ws.receive({
        type: "job.dispatch",
        payload: { job: makeJob(`job-sem-${idx}`, p), work },
      });
    });

    await waitUntil(
      () => ws.jobProgressFrames().filter((f) => f.status === "ready_to_publish").length === 4,
      5_000,
    );

    // Video streaming capped at <= 2 concurrent streams
    expect(peakStreams).toBeLessThanOrEqual(2);
    expect(peakStreams).toBe(2);
    // Wait polling ran truly concurrently (> 1 tab polling simultaneously)
    expect(peakWaitingPolls).toBeGreaterThanOrEqual(2);
    // Foreground EXECUTE_FILL strictly serialized by fillFocusMutex (peak === 1)
    expect(peakFills).toBe(1);
    // Every tab was brought to focus for its fill turn
    expect(new Set(focusedTabs).size).toBe(4);
  });

  it("4. buffers terminal job.progress during WS disconnect and flushes on reconnect", async () => {
    const sockets: MockWebSocket[] = [];
    let releaseFill!: () => void;
    const fillGate = new Promise<void>((r) => {
      releaseFill = r;
    });

    const settings = { ...createDefaultExtensionSettings(), accountId: "acc-test" };

    const runner = new AccountRunnerController({
      getSettings: async () => settings,
      createWebSocket: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws as unknown as WebSocket;
      },
      inspectActiveTab: async () => ({ platform: null, url: "" }),
      syncSidePanelForTab: async () => {},
      broadcastEvent: () => {},
      createTab: async () => ({ id: 401, windowId: 1 }),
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
      reconnectDelayMs: 60_000,
      tabPostLoadSettleMs: 1,
      fillFocusSettleMs: 1,
      uploadWaitTimings: { pollIntervalMs: 5, postReadySettleMs: 1 },
      sendToTabWithInjection: async (_tabId, msg: ContentRequest) => {
        if (msg.type === "CHECK_PAGE_STATE") {
          return { ok: true, state: makeState(msg.platform) } as never;
        }
        if (msg.type === "EXECUTE_FILL") {
          await fillGate;
          return { ok: true, report: makeReport(msg.work.id, msg.platform) } as never;
        }
        return { ok: true } as never;
      },
    });
    activeRunners.push(runner);

    await runner.syncWithSettings(false);
    const ws1 = sockets[0];
    ws1.triggerOpen();

    ws1.receive({
      type: "job.dispatch",
      payload: { job: makeJob("job-ws-buf", "douyin"), work: makeWork() },
    });

    // Wait until job reaches filling stage
    await waitUntil(() =>
      ws1.jobProgressFrames().some((f) => f.jobId === "job-ws-buf" && f.status === "filling"),
    );

    // Drop WS BEFORE fill completes!
    ws1.triggerDisconnect();
    releaseFill();

    // Wait until runner finishes job locally (activeJobs drops to 0)
    await waitUntil(() => runner.getStatus().activeJobs.length === 0);

    // Terminal ready_to_publish was NOT sent on closed ws1
    expect(ws1.jobProgressFrames().some((f) => f.status === "ready_to_publish")).toBe(false);

    // Reconnect WS -> buffered terminal progress MUST flush immediately on open!
    await runner.syncWithSettings(false);
    const ws2 = sockets[1];
    ws2.triggerOpen();

    const flushed = ws2
      .jobProgressFrames()
      .filter((f) => f.jobId === "job-ws-buf" && f.status === "ready_to_publish");
    expect(flushed).toHaveLength(1);
    expect(flushed[0].fillReport?.platform).toBe("douyin");
  });

  it("5. aborts an in-flight job cleanly on WS job.updated (cancelled) without invoking EXECUTE_FILL", async () => {
    const sockets: MockWebSocket[] = [];
    let fillCalled = false;

    const settings = { ...createDefaultExtensionSettings(), accountId: "acc-test" };

    const runner = new AccountRunnerController({
      getSettings: async () => settings,
      createWebSocket: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws as unknown as WebSocket;
      },
      inspectActiveTab: async () => ({ platform: null, url: "" }),
      syncSidePanelForTab: async () => {},
      broadcastEvent: () => {},
      createTab: async () => ({ id: 501, windowId: 1 }),
      waitForTabLoad: async () => true,
      checkTabExists: async () => true,
      focusTab: async () => {},
      fetchAppSettings: async () => null,
      tabPostLoadSettleMs: 1,
      uploadWaitTimings: { pollIntervalMs: 30, progressThrottleMs: 0 },
      sendToTabWithInjection: async (_tabId, msg: ContentRequest) => {
        if (msg.type === "CHECK_PAGE_STATE") {
          return {
            ok: true,
            state: makeState(msg.platform, {
              uploadPhase: "uploading",
              uploading: true,
              videoReady: false,
              uploadProgress: 20,
            }),
          } as never;
        }
        if (msg.type === "EXECUTE_FILL") {
          fillCalled = true;
          return { ok: true, report: makeReport(msg.work.id, msg.platform) } as never;
        }
        return { ok: true } as never;
      },
    });
    activeRunners.push(runner);

    await runner.syncWithSettings(false);
    const ws = sockets[0];
    ws.triggerOpen();

    ws.receive({
      type: "job.dispatch",
      payload: { job: makeJob("job-cancel-1", "channels"), work: makeWork() },
    });

    await waitUntil(() =>
      ws.jobProgressFrames().some((f) => f.jobId === "job-cancel-1" && f.status === "waiting_parse"),
    );

    // Backend broadcasts job.updated with status === "cancelled"
    ws.receive({
      type: "job.updated",
      payload: { job: makeJob("job-cancel-1", "channels", { status: "cancelled" }) },
    });

    await waitUntil(() => runner.getStatus().activeJobs.length === 0);

    expect(fillCalled).toBe(false);
    // Must not overwrite backend cancelled status with failed/ready_to_publish
    const postCancelFrames = ws
      .jobProgressFrames()
      .filter((f) => f.status === "failed" || f.status === "ready_to_publish");
    expect(postCancelFrames).toHaveLength(0);
  });

  it("6. aborts an in-flight job cleanly when its tab is closed (handleTabRemoved) and reports tab-closed error", async () => {
    const sockets: MockWebSocket[] = [];
    let tabOpen = true;

    const settings = { ...createDefaultExtensionSettings(), accountId: "acc-test" };

    const runner = new AccountRunnerController({
      getSettings: async () => settings,
      createWebSocket: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws as unknown as WebSocket;
      },
      inspectActiveTab: async () => ({ platform: null, url: "" }),
      syncSidePanelForTab: async () => {},
      broadcastEvent: () => {},
      createTab: async () => ({ id: 601, windowId: 1 }),
      waitForTabLoad: async () => true,
      checkTabExists: async () => tabOpen,
      focusTab: async () => {},
      fetchAppSettings: async () => null,
      tabPostLoadSettleMs: 1,
      uploadWaitTimings: { pollIntervalMs: 40, progressThrottleMs: 0 },
      sendToTabWithInjection: async (_tabId, msg: ContentRequest) => {
        if (msg.type === "CHECK_PAGE_STATE") {
          return {
            ok: true,
            state: makeState(msg.platform, {
              uploadPhase: "uploading",
              uploading: true,
              videoReady: false,
              uploadProgress: 40,
            }),
          } as never;
        }
        return { ok: true } as never;
      },
    });
    activeRunners.push(runner);

    await runner.syncWithSettings(false);
    const ws = sockets[0];
    ws.triggerOpen();

    ws.receive({
      type: "job.dispatch",
      payload: { job: makeJob("job-tab-close", "kuaishou"), work: makeWork() },
    });

    await waitUntil(() =>
      ws.jobProgressFrames().some((f) => f.jobId === "job-tab-close" && f.status === "waiting_parse"),
    );

    // User closes tab 601
    tabOpen = false;
    runner.handleTabRemoved(601);

    await waitUntil(() =>
      ws.jobProgressFrames().some((f) => f.jobId === "job-tab-close" && f.status === "failed"),
    );

    const failed = ws
      .jobProgressFrames()
      .find((f) => f.jobId === "job-tab-close" && f.status === "failed");
    expect(failed?.stageMessage).toContain("该平台标签页已被关闭");
    expect(runner.getStatus().activeJobs).toHaveLength(0);
  });

  it("7. Issue #5b regression: recovers a concurrent background Kuaishou tab across post-load redirect, transient needsLogin, delayed input hydration (wakeTab), and transient EXECUTE_FILL disconnect", async () => {
    const sockets: MockWebSocket[] = [];
    let nextTabId = 700;
    const waitLoadCounts = new Map<number, number>();
    const tabStatuses = new Map<number, string>();
    const ksState = {
      probes: 0,
      woken: false,
      uploaded: false,
      fillAttempts: 0,
    };

    const settings = { ...createDefaultExtensionSettings(), accountId: "acc-test" };

    const runner = new AccountRunnerController({
      getSettings: async () => settings,
      createWebSocket: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws as unknown as WebSocket;
      },
      inspectActiveTab: async () => ({ platform: null, url: "" }),
      syncSidePanelForTab: async () => {},
      broadcastEvent: () => {},
      createTab: async (opts) => {
        const id = nextTabId++;
        // Simulate Kuaishou background tab triggering a secondary redirect right after initial load
        tabStatuses.set(id, opts.url.includes("kuaishou") ? "loading" : "complete");
        return { id, windowId: 77 };
      },
      getTab: async (tabId) => {
        const status = tabStatuses.get(tabId) ?? "complete";
        tabStatuses.set(tabId, "complete");
        return { id: tabId, status, windowId: 77 };
      },
      waitForTabLoad: async (tabId) => {
        waitLoadCounts.set(tabId, (waitLoadCounts.get(tabId) ?? 0) + 1);
        return true;
      },
      checkTabExists: async () => true,
      focusTab: async (tabId) => {
        if (tabId === 701) {
          ksState.woken = true;
        }
      },
      fetchAppSettings: async () => null,
      prepareAssets: async () => ({
        coverAsset: null,
        fourByThreeCoverAsset: null,
        landscapeCoverAsset: null,
        portraitCoverAsset: null,
        videoAsset: null,
        warnings: [],
      }),
      streamVideo: async () => ({
        ok: true,
        transferId: `tx-${Math.random()}`,
        fileName: "video.mp4",
        mimeType: "video/mp4",
        sizeBytes: 1024,
      }),
      tabPostLoadSettleMs: 1,
      fillFocusSettleMs: 1,
      uploadWaitTimings: {
        pollIntervalMs: 10,
        inputWaitTimeoutMs: 400,
        inputWaitPollMs: 15,
        wakeTabAfterMs: 30,
        loginGraceMs: 200,
        loginGracePollMs: 10,
        postInjectSettleMs: 1,
        postReadySettleMs: 1,
        progressThrottleMs: 0,
      },
      sendToTabWithInjection: async (tabId, msg: ContentRequest) => {
        if (tabId === 701 || ("platform" in msg && msg.platform === "kuaishou")) {
          if (msg.type === "CHECK_PAGE_STATE") {
            ksState.probes += 1;
            if (ksState.probes === 1) {
              throw new Error("Could not establish connection. Receiving end does not exist.");
            }
            if (ksState.probes === 2) {
              return {
                ok: true,
                state: makeState("kuaishou", {
                  needsLogin: true,
                  uploadPhase: "idle",
                  uploading: false,
                  videoReady: false,
                  hasVideoInput: false,
                }),
              } as never;
            }
            if (!ksState.uploaded) {
              // Hydrate <input type="file"> once wakeTab unthrottles the background tab
              return {
                ok: true,
                state: makeState("kuaishou", {
                  uploadPhase: "idle",
                  uploading: false,
                  videoReady: false,
                  hasVideoInput: ksState.woken,
                }),
              } as never;
            }
            return { ok: true, state: makeState("kuaishou") } as never;
          }
          if (msg.type === "EXECUTE_UPLOAD_VIDEO") {
            ksState.uploaded = true;
            return {
              ok: true,
              step: { step: "video", label: "上传视频", status: "success", message: "ok", durationMs: 1 },
            } as never;
          }
          if (msg.type === "EXECUTE_FILL") {
            ksState.fillAttempts += 1;
            if (ksState.fillAttempts === 1) {
              throw new Error("Could not establish connection. Receiving end does not exist.");
            }
            return { ok: true, report: makeReport(msg.work.id, "kuaishou") } as never;
          }
        }

        if (msg.type === "CHECK_PAGE_STATE") {
          return { ok: true, state: makeState(msg.platform) } as never;
        }
        if (msg.type === "EXECUTE_FILL") {
          return { ok: true, report: makeReport(msg.work.id, msg.platform) } as never;
        }
        return { ok: true } as never;
      },
    });
    activeRunners.push(runner);

    await runner.syncWithSettings(false);
    const ws = sockets[0];
    ws.triggerOpen();

    const work = makeWork();
    ws.receive({ type: "job.dispatch", payload: { job: makeJob("job-bili-ok", "bilibili"), work } });
    ws.receive({ type: "job.dispatch", payload: { job: makeJob("job-ks-bg", "kuaishou"), work } });

    await waitUntil(
      () => ws.jobProgressFrames().filter((f) => f.status === "ready_to_publish").length === 2,
      4_000,
    );

    // Kuaishou waited for its secondary redirect load (>= 2 waitForTabLoad calls), woke tab, uploaded, and retried EXECUTE_FILL
    expect(waitLoadCounts.get(701)).toBeGreaterThanOrEqual(2);
    expect(ksState.woken).toBe(true);
    expect(ksState.uploaded).toBe(true);
    expect(ksState.fillAttempts).toBe(2);
    expect(
      ws.jobProgressFrames().some((f) => f.jobId === "job-ks-bg" && f.status === "needs_attention"),
    ).toBe(false);
  });

  it("8. does NOT steal foreground tab focus when a background job hits needs_attention while another platform holds fillFocusMutex", async () => {
    const sockets: MockWebSocket[] = [];
    let nextTabId = 800;
    const focusedTabs: number[] = [];
    let xhsFillStarted!: () => void;
    const xhsFillStartedPromise = new Promise<void>((r) => {
      xhsFillStarted = r;
    });
    let releaseXhsFill!: () => void;
    const xhsFillGate = new Promise<void>((r) => {
      releaseXhsFill = r;
    });

    const settings = { ...createDefaultExtensionSettings(), accountId: "acc-test" };

    const runner = new AccountRunnerController({
      getSettings: async () => settings,
      createWebSocket: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws as unknown as WebSocket;
      },
      inspectActiveTab: async () => ({ platform: null, url: "" }),
      syncSidePanelForTab: async () => {},
      broadcastEvent: () => {},
      createTab: async () => ({ id: nextTabId++, windowId: 88 }),
      waitForTabLoad: async () => true,
      checkTabExists: async () => true,
      focusTab: async (tabId) => {
        focusedTabs.push(tabId);
      },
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
      uploadWaitTimings: { pollIntervalMs: 5, postReadySettleMs: 1 },
      sendToTabWithInjection: async (_tabId, msg: ContentRequest) => {
        if (msg.type === "CHECK_PAGE_STATE") {
          if (msg.platform === "xiaohongshu") {
            return { ok: true, state: makeState("xiaohongshu") } as never;
          }
          // Channels hits a genuine CAPTCHA while XHS is actively inside EXECUTE_FILL
          await xhsFillStartedPromise;
          return {
            ok: true,
            state: makeState("channels", {
              hasCaptcha: true,
              uploadPhase: "idle",
              videoReady: false,
              reason: "检测到平台验证弹窗",
            }),
          } as never;
        }
        if (msg.type === "EXECUTE_FILL") {
          xhsFillStarted();
          await xhsFillGate;
          return { ok: true, report: makeReport(msg.work.id, msg.platform) } as never;
        }
        return { ok: true } as never;
      },
    });
    activeRunners.push(runner);

    await runner.syncWithSettings(false);
    const ws = sockets[0];
    ws.triggerOpen();

    const work = makeWork();
    ws.receive({ type: "job.dispatch", payload: { job: makeJob("job-xhs-fill", "xiaohongshu"), work } });
    ws.receive({ type: "job.dispatch", payload: { job: makeJob("job-wx-attn", "channels"), work } });

    // Wait until channels reports needs_attention WHILE XHS is still blocked inside EXECUTE_FILL!
    await waitUntil(() =>
      ws.jobProgressFrames().some((f) => f.jobId === "job-wx-attn" && f.status === "needs_attention"),
    );

    // XHS tab (800) was focused for EXECUTE_FILL, and channels tab (801) MUST NOT have stolen focus mid-fill!
    expect(focusedTabs).toContain(800);
    expect(focusedTabs).not.toContain(801);

    releaseXhsFill();
    await waitUntil(() =>
      ws.jobProgressFrames().some((f) => f.jobId === "job-xhs-fill" && f.status === "ready_to_publish"),
    );
    expect(focusedTabs).not.toContain(801);
  });
});
