/// <reference types="vitest/jsdom" />
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as bilibili from "../src/content/adapters/bilibili";
import { douyinAdapter } from "../src/content/adapters/registry";
import type { ContentRequest, PageAutomationState } from "../src/shared/messages";
import { createFullFillOptions, createTestWork } from "./fixtures/mock-work";

type Response = { ok: boolean; state?: PageAutomationState; error?: string };
let listener: (message: ContentRequest, sender: object, respond: (data: Response) => void) => boolean;
const work = createTestWork();
work.common.tags = ["视频创作"];
const options = createFullFillOptions({
  fillTitle: true, fillDescription: true, fillTags: true,
  uploadCover: false, uploadVideoSmallOnly: false, fillOriginal: false,
  fillExtra: false, fillSchedule: false, fillChapters: false,
});
const prefill = { type: "PREFILL_BILIBILI", work, options, runId: "upload" } as const;
const fill = { ...prefill, type: "EXECUTE_FILL", platform: "bilibili" } as const;
const cancel = { type: "CANCEL_BILIBILI_PREFILL", runId: prefill.runId } as const;
const probe = { type: "CHECK_PAGE_STATE", platform: "bilibili" } as const;
const initialUrl = window.location.href;
const otherSite = "https://example.org/editor";
const otherPlatform = "https://creator.douyin.com/creator-micro/content/post/video";

function send(message: ContentRequest) {
  return new Promise<Response>((resolve) => listener(message, {}, resolve));
}

const title = () => document.querySelector<HTMLInputElement>(".video-title input")!;
const tag = () => document.querySelector<HTMLInputElement>(".tag-input-wrp input")!;
function setUploadStatus(text: string) {
  document.querySelector(".upload-status-intro")!.textContent = text;
}

describe("B 站内容脚本上传预填消息", () => {
  beforeAll(async () => {
    const onMessage = { addListener: vi.fn() };
    vi.stubGlobal("chrome", { runtime: { onMessage, sendMessage: async () => {} } });
    await import("../src/content/index");
    expect(onMessage.addListener).toHaveBeenCalledTimes(1);
    listener = onMessage.addListener.mock.calls[0][0];
  });
  beforeEach(() => {
    vi.useFakeTimers();
    jsdom.reconfigure({ url: "https://member.bilibili.com/platform/upload/video/frame" });
    document.body.innerHTML = `
      <div class="file-item">demo.mp4 <span class="upload-status-intro">已上传 35% 12MB/s</span></div>
      <div class="cover-slot"></div>
      <div class="video-title"><input class="input-val" placeholder="请输入稿件标题" value="demo"></div>
      <textarea placeholder="填写更全面的简介"></textarea>
      <div class="tag-input-wrp"><div class="tag-pre-wrp"></div><input class="input-val"></div>
      <button>立即投稿</button>`;
  });
  afterEach(async () => {
    await send(cancel);
    await vi.runAllTimersAsync();
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });
  afterAll(() => {
    delete window.__CREATORFLOW_CONTENT_LOADED__;
    jsdom.reconfigure({ url: initialUrl });
    vi.unstubAllGlobals();
  });

  it("refuses to fill or click on a document other than the one that received the upload", async () => {
    const submit = vi.fn();
    document.querySelector("button")!.addEventListener("click", submit);
    const own = (await send(probe)).state?.documentId;
    expect(own).toEqual(expect.any(String));
    const refused = await send({ ...fill, expectedDocumentId: "another-page" });
    expect(refused).toMatchObject({ ok: false, error: expect.stringContaining("刷新或跳转") });
    expect(title().value).toBe("demo");
    const click = await send({ type: "EXECUTE_PUBLISH_CLICK", platform: "bilibili", expectedDocumentId: "another-page" });
    expect(click).toMatchObject({ ok: false, error: expect.stringContaining("刷新或跳转") });
    expect(submit).not.toHaveBeenCalled();
    expect((await send(probe)).state?.documentId).toBe(own);
  });

  it("uses the live probe and honors the requested fields without touching submit", async () => {
    const submit = vi.fn();
    document.querySelector("button")!.addEventListener("click", submit);
    expect((await send(probe)).state).toMatchObject({
      uploadPhase: "uploading", uploadProgress: 35, bilibiliMetadataReady: true,
    });
    const response = await send({ ...prefill, options: { ...options, fillTags: false } });
    expect(response.ok).toBe(true);
    expect(title().value).toBe(work.common.title);
    expect(document.querySelector("textarea")!.value).toBe(work.common.description);
    expect(tag().value).toBe("");
    expect(submit).not.toHaveBeenCalled();
  });

  it.each(["readonly", "disabled", "hidden"])("does not arm for a %s title", async (attribute) => {
    title().setAttribute(attribute, "");
    const { state } = await send(probe);
    expect(state?.uploadPhase).toBe("uploading");
    expect(state?.bilibiliMetadataReady).not.toBe(true);
    expect((await send(prefill)).ok).toBe(false);
    expect(title().value).toBe("demo");
  });

  it.each([
    ["captcha", '<div class="geetest_panel">安全验证</div>'],
    ["login", '<div class="bili-mini-login-wrapper">扫码登录</div>'],
  ])("refuses a %s challenge even if upload progress is still visible", async (_, modal) => {
    document.body.insertAdjacentHTML("beforeend", modal);
    expect((await send(prefill)).ok).toBe(false);
    expect(title().value).toBe("demo");
  });

  it("rechecks the upload phase if processing starts between probe and dispatch", async () => {
    setUploadStatus("已上传 100% 等待转码");
    expect((await send(probe)).state?.uploadPhase).toBe("processing");
    expect((await send(prefill)).ok).toBe(false);
    expect(title().value).toBe("demo");
  });

  it.each([otherSite, otherPlatform])("refuses early writes on %s", async (url) => {
    jsdom.reconfigure({ url });
    expect((await send(prefill)).ok).toBe(false);
    expect(title().value).toBe("demo");
  });

  it("deduplicates the run, joins a pending tag insertion and reuses it during final fill", async () => {
    const early = vi.spyOn(bilibili, "prefillBilibiliMetadata");
    const final = vi.spyOn(bilibili.bilibiliAdapter, "fill");
    const submitted: string[] = [];
    tag().addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      submitted.push(tag().value);
      const chip = document.createElement("div");
      chip.className = "label-item-v2-container";
      chip.textContent = tag().value;
      document.querySelector(".tag-pre-wrp")!.append(chip);
      tag().value = "";
    });
    expect((await send(prefill)).ok).toBe(true);
    await send({ ...cancel, runId: "older" });
    expect((await send(prefill)).ok).toBe(true);
    expect(early).toHaveBeenCalledTimes(1);
    expect(tag().value).toBe(work.common.tags[0]);
    setUploadStatus("已上传 100% 上传完成");
    const pending = send(fill);
    expect(final).not.toHaveBeenCalled();
    await vi.runAllTimersAsync();
    expect((await pending).ok).toBe(true);
    expect(final).toHaveBeenCalledTimes(1);
    expect(submitted).toEqual(work.common.tags);
  });

  it.each(["cancel", "captcha", "upload failure", "navigation", "other platform", "other work"])(
    "aborts the joined final fill on %s", async (reason) => {
      const final = vi.spyOn(bilibili.bilibiliAdapter, "fill");
      const other = vi.spyOn(douyinAdapter, "fill");
      expect((await send(prefill)).ok).toBe(true);
      setUploadStatus("已上传 100% 上传完成");
      if (reason === "other platform") jsdom.reconfigure({ url: otherPlatform });
      const pending = send(reason === "other work" ? { ...fill, work: { ...work, id: "another" } } : fill);
      if (reason === "cancel") await send(cancel);
      if (reason === "captcha") document.body.insertAdjacentHTML("beforeend", '<div class="geetest_panel">安全验证</div>');
      if (reason === "upload failure") setUploadStatus("42% 视频上传失败，点击重试");
      if (reason === "navigation") jsdom.reconfigure({ url: otherSite });
      await vi.runAllTimersAsync();
      expect((await pending).ok).toBe(false);
      expect(final).not.toHaveBeenCalled();
      expect(other).not.toHaveBeenCalled();
    },
  );
});
