import { createDefaultFillOptions, type PlatformId } from "@creatorflow/shared";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { updatePublishState } from "../../src/shared/api-gateway";
import type { BackgroundRequest, ContentRequest, PageAutomationState } from "../../src/shared/messages";
import { createTestWork } from "../fixtures/mock-work";

vi.mock("../../src/background/runner", () => ({
  AccountRunnerController: class {
    async syncWithSettings() {}
  },
}));
vi.mock("../../src/shared/api-gateway", () => ({
  fetchLocalAppSettings: async () => ({ customSelectors: { bilibili: { title: "#title" } } }),
  prepareFillAssets: async () => ({ warnings: [], coverAsset: { fileName: "cover.jpg" } }),
  streamWorkVideoToTab: async () => ({ ok: true, transferId: "video" }),
  updatePublishState: vi.fn(async () => {}),
}));

const onMessage = { addListener: vi.fn() };
const onUpdated = { addListener: vi.fn() };
const sendMessage = vi.fn<(tabId: number, message: ContentRequest) => Promise<unknown>>();
const work = createTestWork();
const idle = { uploadPhase: "idle", hasVideoInput: true } as const;
const uploading = { uploadPhase: "uploading", uploading: true, bilibiliMetadataReady: true } as const;
const ready = { uploadPhase: "ready", videoReady: true } as const;

function request(message: BackgroundRequest) {
  return new Promise((resolve) => onMessage.addListener.mock.calls[0][0](message, {}, resolve));
}

function run(
  probes: Partial<PageAutomationState>[],
  {
    platform = "bilibili" as PlatformId, options = createDefaultFillOptions(),
    status = "success", documentId = undefined as string | undefined,
  } = {},
) {
  sendMessage.mockImplementation(async (_, message) => {
    switch (message.type) {
      case "CHECK_PAGE_STATE":
        return { ok: true, state: {
          platform, url: "https://member.bilibili.com/platform/upload/video/frame",
          ...(probes.shift() ?? ready),
        } };
      case "EXECUTE_UPLOAD_VIDEO":
        return { ok: true, step: { status }, documentId };
      case "PREFILL_BILIBILI":
        // A slow content script must never stall progress polling or cancellation.
        return new Promise(() => {});
      case "EXECUTE_FILL":
        return { ok: true, report: { successCount: 1, warningCount: 0, errorCount: 0, steps: [] } };
      default:
        return { ok: true };
    }
  });
  return request({
    type: "BG_UPLOAD_AND_FILL", runId: "run", tabId: 3, workId: work.id, work, platform, options,
  });
}

const messages = () => sendMessage.mock.calls.map(([, message]) => message);
const types = () => messages().map((message) => message.type);

describe("B 站侧栏上传期间预填", () => {
  beforeAll(async () => {
    const event = { addListener: vi.fn() };
    vi.stubGlobal("chrome", {
      runtime: { onMessage, onConnect: event, onInstalled: event, onStartup: event, sendMessage: async () => {} },
      tabs: { onUpdated, onCreated: event, onActivated: event, onRemoved: event, query: async () => [], sendMessage },
    });
    await import("../../src/background/index");
  });
  beforeEach(() => {
    vi.useFakeTimers();
    sendMessage.mockClear();
    vi.mocked(updatePublishState).mockClear();
  });
  afterEach(() => { vi.useRealTimers(); });
  afterAll(() => { vi.unstubAllGlobals(); });

  it("waits for the form, prefills once, keeps polling and finishes on the same run without reuploading", async () => {
    const options = { ...createDefaultFillOptions(), fillDescription: false, uploadVideoSmallOnly: true };
    const result = run([idle, { ...uploading, bilibiliMetadataReady: false }, uploading, uploading], { options });
    await vi.runAllTimersAsync();
    expect(await result).toMatchObject({ data: { outcome: "done" } });
    expect(types()).toEqual([
      "CHECK_PAGE_STATE", "EXECUTE_UPLOAD_VIDEO", "CHECK_PAGE_STATE", "CHECK_PAGE_STATE",
      "PREFILL_BILIBILI", "CHECK_PAGE_STATE", "CHECK_PAGE_STATE", "CHECK_PAGE_STATE", "EXECUTE_FILL",
    ]);
    const shared = {
      runId: "run", work, options: { fillDescription: false, uploadVideoSmallOnly: false },
      customSelectors: { title: "#title" },
    };
    expect(messages()[4]).toMatchObject(shared);
    expect(messages().at(-1)).toMatchObject({ ...shared, videoAsset: null, coverAsset: { fileName: "cover.jpg" } });
  });

  it("rejects duplicate submissions and runs the final fill once after a manual skip", async () => {
    const result = run([idle, uploading]);
    await vi.advanceTimersByTimeAsync(1600);
    expect(await request({
      type: "BG_UPLOAD_AND_FILL", tabId: 3, platform: "bilibili", work, workId: work.id,
    })).toMatchObject({ ok: false });
    await request({ type: "BG_SKIP_UPLOAD_WAIT", tabId: 3 });
    await vi.runAllTimersAsync();
    expect(await result).toMatchObject({ data: { outcome: "done" } });
    expect(updatePublishState).toHaveBeenCalledOnce();
    expect(types().filter(t => t !== "CHECK_PAGE_STATE")).toEqual([
      "EXECUTE_UPLOAD_VIDEO", "PREFILL_BILIBILI", "EXECUTE_FILL",
    ]);
  });

  it.each([
    ["existing upload", [uploading, uploading], {}],
    ["existing form", [{ ...idle, bilibiliMetadataReady: true }, uploading], {}],
    ["upload step skipped", [idle, uploading], { status: "skipped" }],
    ["another platform", [idle, uploading], { platform: "douyin" as const }],
    ["manager page", [idle, { ...uploading, url: "https://member.bilibili.com/platform/upload-manager" }], {}],
    ["processing only", [idle, { ...uploading, uploadPhase: "processing" as const }], {}],
    ["all fields disabled", [idle, uploading], {
      options: { ...createDefaultFillOptions(), fillTitle: false, fillDescription: false, fillTags: false },
    }],
  ] as const)("does not prefill for %s", async (_, probes, params) => {
    const result = run([...probes], params);
    await vi.runAllTimersAsync();
    expect(await result).toMatchObject({ data: { outcome: "done" } });
    expect(types()).not.toContain("PREFILL_BILIBILI");
  });

  it("stops after navigation even if the next poll is already ready", async () => {
    const result = run([{ ...idle, documentId: "doc-a" }, { ...ready, documentId: "doc-b" }], { documentId: "doc-a" });
    await vi.advanceTimersByTimeAsync(200);
    expect(types().at(-1)).toBe("EXECUTE_UPLOAD_VIDEO");
    onUpdated.addListener.mock.calls[0][0](3, { status: "loading" }, {});
    await vi.runAllTimersAsync();
    expect(types()).not.toContain("EXECUTE_FILL");
    expect(await result).toMatchObject({ data: { outcome: "failed" } });
    expect(updatePublishState).not.toHaveBeenCalled();
  });

  it("binds the final fill to the document that received the upload", async () => {
    const result = run([{ ...idle, documentId: "doc-a" }, { ...ready, documentId: "doc-a" }], { documentId: "doc-a" });
    await vi.runAllTimersAsync();
    expect(await result).toMatchObject({ data: { outcome: "done" } });
    expect(messages().find((message) => message.type === "EXECUTE_FILL"))
      .toMatchObject({ expectedDocumentId: "doc-a" });
  });

  it("does not touch a new document opened between video injection and the first progress poll", async () => {
    const result = run([idle, uploading]);
    await vi.advanceTimersByTimeAsync(200);
    expect(types().at(-1)).toBe("EXECUTE_UPLOAD_VIDEO");
    onUpdated.addListener.mock.calls[0][0](3, { status: "loading" }, {});
    await vi.runAllTimersAsync();
    expect(await result).toMatchObject({ data: { outcome: "cancelled" } });
    expect(types()).not.toContain("PREFILL_BILIBILI");
    expect(types()).not.toContain("EXECUTE_FILL");
  });

  it.each(["cancel", "navigation", "failure", "captcha", "stall"])("stops on %s and never starts final fill", async (reason) => {
    const probes: Partial<PageAutomationState>[] = [idle, uploading];
    if (reason === "failure") probes.push({ uploadPhase: "failed" });
    if (reason === "captcha") probes.push({ ...uploading, hasCaptcha: true });
    if (reason === "stall") probes.push(...Array(100).fill(uploading));
    const result = run(probes);
    await vi.advanceTimersByTimeAsync(1600);
    expect(types().at(-1)).toBe("PREFILL_BILIBILI");
    if (reason === "cancel") await request({ type: "BG_CANCEL_UPLOAD_AND_FILL", tabId: 3 });
    if (reason === "navigation") onUpdated.addListener.mock.calls[0][0](3, { status: "loading" }, {});
    await vi.runAllTimersAsync();
    const outcome = reason === "cancel" || reason === "navigation" ? "cancelled" : "needs_attention";
    expect(await result).toMatchObject({ data: { outcome } });
    expect(messages().at(-1)).toEqual({ type: "CANCEL_BILIBILI_PREFILL", runId: "run" });
    expect(types()).not.toContain("EXECUTE_FILL");
    expect(updatePublishState).not.toHaveBeenCalled();
  });
});
