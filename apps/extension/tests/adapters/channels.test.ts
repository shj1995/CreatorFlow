import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { countGraphemes } from "@creatorflow/shared";
import { channelsAdapter } from "../../src/content/adapters/channels";
import { inspectPlatformPageState } from "../../src/content/core/automation-probes";
import { setDomEngineFastMode } from "../../src/content/core/dom-engine";
import {
  createDummyImageAsset,
  createDummyVideoAsset,
  createFullFillOptions,
  createTestWork,
} from "../fixtures/mock-work";
import { mountChannelsDom } from "../fixtures/platform-doms";

/**
 * Mounts a realistic 2026 live WeChat Channels `<wujie-app>` Shadow DOM (plus hidden `empty.html` proxy iframe):
 * - `.cover-preview-wrap` with `.vertical-cover-wrap` (3:4 个人主页卡片) + `.horizon-cover-wrap` (4:3 分享卡片)
 *   + `.edit-cover-dialog` + cross-card recommendation popover (`.img-recommend-wrap .btn-directly-edit`)
 *   + optional nested `裁剪封面图` inner cropper
 * - `.declare-original-checkbox` (with desynced native `input.checked` vs `.ant-checkbox-checked`)
 *   + duplicate `.declare-original-dialog` wrappers
 * - `.post-album-wrap` collection dropdown (`.option-item .name`)
 */
function mountChannels2026WujieDom(
  doc: Document,
  opts: {
    coverPreviewReady?: boolean;
    popInnerCropOnShareCard?: boolean;
    autoPopRecommendAfterVertical?: boolean;
  } = {},
) {
  const coverPreviewReady = opts.coverPreviewReady ?? true;
  const popInnerCropOnShareCard = opts.popInnerCropOnShareCard ?? true;
  const autoPopRecommendAfterVertical = opts.autoPopRecommendAfterVertical ?? false;

  const state = {
    uploadedVideo: "",
    activeCoverSlot: "" as "" | "vertical" | "horizon",
    verticalCoverFile: "",
    horizonCoverFile: "",
    innerCropHiddenClicks: 0,
    innerCropVisibleClicks: 0,
    directEditClicks: 0,
    originalDeclared: false,
    protoAgreed: false,
    selectedAlbum: "",
    publishClicks: 0,
  };

  // Hidden Wujie proxy iframe that must be ignored by dom-engine
  const proxyIframe = doc.createElement("iframe");
  proxyIframe.setAttribute("src", "about:blank");
  proxyIframe.style.display = "none";
  doc.body.appendChild(proxyIframe);

  const wujieHost = doc.createElement("wujie-app");
  wujieHost.className = "wujie_iframe";
  const sr = wujieHost.attachShadow({ mode: "open" });
  doc.body.appendChild(wujieHost);

  sr.innerHTML = `
    <div class="channels-app">
      <div class="ant-upload-drag">
        <input type="file" accept="video/mp4,video/*" />
      </div>

      ${
        coverPreviewReady
          ? `
      <div class="cover-preview-wrap">
        <div class="vertical-cover-wrap img-popover-wrap">
          <div class="vertical-img-wrap">
            <img class="vertical-img-size" src="https://finder.video.qq.com/default-frame.jpg" />
            <div class="edit-btn">编辑</div>
          </div>
          <div class="tips-wrap"><div class="cover-tips">个人主页卡片</div><div class="cover-tips">3:4</div></div>
        </div>
        <div class="horizon-cover-wrap img-popover-wrap">
          <div class="horizon-img-wrap">
            <img class="horizon-img-size" src="https://finder.video.qq.com/default-frame.jpg" />
            <div class="edit-btn">编辑</div>
          </div>
          <div class="tips-wrap"><div class="cover-tips">分享卡片</div><div class="cover-tips">4:3</div></div>
        </div>
      </div>`
          : ""
      }

      <div class="ant-popover recommend-popover" style="display: none;">
        <div class="img-recommend-wrap">
          <div class="title">使用此素材作为封面？</div>
          <div class="btn-wrap">
            <div class="weui-desktop-btn_wrp btn-directly-edit">
              <button type="button" class="weui-desktop-btn weui-desktop-btn_default">直接编辑</button>
            </div>
            <div class="weui-desktop-btn_wrp">
              <button type="button" class="weui-desktop-btn weui-desktop-btn_primary">使用素材</button>
            </div>
          </div>
        </div>
      </div>

      <div class="finder-common-dialog edit-cover-dialog">
        <div class="weui-desktop-dialog__wrp" style="display: none;">
          <div class="weui-desktop-dialog">
            <div class="weui-desktop-dialog__hd">
              <h3 class="weui-desktop-dialog__title">编辑封面</h3>
              <button type="button" class="weui-desktop-dialog__close-btn">×</button>
            </div>
            <div class="weui-desktop-dialog__bd">
              <div class="single-cover-uploader-wrap">
                <input type="file" accept="image/jpeg,image/jpg,image/png" />
                <div class="weui-desktop-dialog__wrp inner-crop-wrp" style="display: none;">
                  <div class="weui-desktop-dialog">
                    <div class="weui-desktop-dialog__hd"><h3 class="weui-desktop-dialog__title">裁剪封面图</h3></div>
                    <div class="weui-desktop-dialog__ft">
                      <button type="button" class="weui-desktop-btn weui-desktop-btn_default">取消</button>
                      <button type="button" class="weui-desktop-btn weui-desktop-btn_primary inner-crop-ok">确定</button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
            <div class="weui-desktop-dialog__ft">
              <button type="button" class="weui-desktop-btn weui-desktop-btn_default">取消</button>
              <button type="button" class="weui-desktop-btn weui-desktop-btn_primary outer-cover-confirm">确认</button>
            </div>
          </div>
        </div>
      </div>

      <div class="post-desc-box">
        <div class="input-editor" contenteditable="true" data-placeholder="添加描述"></div>
      </div>

      <div class="post-short-title-wrap">
        <input type="text" placeholder="填写短标题有机会获得更多流量" />
      </div>

      <div class="form-item">
        <div class="label">添加到合集</div>
        <div class="post-album-wrap">
          <div class="post-album-display">
            <div class="post-album-display-wrap">
              <div class="display-text">选择合集</div>
            </div>
          </div>
          <div class="filter-wrap" style="display: none;">
            <div class="option-item"><div class="name">七年级地理</div><div class="desc">共22个内容</div></div>
            <div class="option-item"><div class="name">七年级历史</div><div class="desc">共1个内容</div></div>
          </div>
        </div>
      </div>

      <div class="form-item">
        <div class="label">声明原创</div>
        <div class="declare-original-checkbox">
          <label class="ant-checkbox-wrapper">
            <span class="ant-checkbox"><input type="checkbox" class="ant-checkbox-input" checked /></span>
            <span>声明后，作品将展示原创标记，有机会获得广告收入。</span>
          </label>
        </div>
        <div class="declare-original-dialog live-orig-dialog">
          <div class="weui-desktop-dialog__wrp" style="display: none;">
            <div class="weui-desktop-dialog">
              <div class="weui-desktop-dialog__hd"><h3 class="weui-desktop-dialog__title">原创权益</h3></div>
              <div class="weui-desktop-dialog__bd">
                <div class="original-proto-wrapper">
                  <label class="ant-checkbox-wrapper">
                    <span class="ant-checkbox"><input type="checkbox" class="ant-checkbox-input" /></span>
                  </label>
                  <div class="protocol-text">我已阅读并同意《原创声明须知》</div>
                </div>
              </div>
              <div class="weui-desktop-dialog__ft">
                <button type="button" class="weui-desktop-btn weui-desktop-btn_default">取消</button>
                <button type="button" class="weui-desktop-btn weui-desktop-btn_primary weui-desktop-btn_disabled orig-confirm-btn">声明原创</button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Second hidden duplicate declare-original-dialog (as in live WeChat Channels DOM) -->
      <div class="declare-original-dialog duplicate-hidden-dialog">
        <div class="weui-desktop-dialog__wrp" style="display: none;">
          <div class="weui-desktop-dialog">
            <div class="weui-desktop-dialog__ft">
              <button type="button" class="weui-desktop-btn weui-desktop-btn_primary weui-desktop-btn_disabled">声明原创</button>
            </div>
          </div>
        </div>
      </div>

      <button type="button" id="wx-publish-2026">发表</button>
    </div>
  `;

  sr.getElementById("wx-publish-2026")!.addEventListener("click", () => {
    state.publishClicks++;
  });

  // Video upload
  const videoInput = sr.querySelector<HTMLInputElement>('input[type="file"][accept*="video"]')!;
  videoInput.addEventListener("change", () => {
    state.uploadedVideo = videoInput.files?.[0]?.name ?? "";
  });

  // Cover modal + cross-card recommendation popover wiring
  const editDialogWrp = sr.querySelector<HTMLElement>(".edit-cover-dialog > .weui-desktop-dialog__wrp")!;
  const editDialogTitle = editDialogWrp.querySelector<HTMLElement>(".weui-desktop-dialog__title")!;
  const innerCropWrp = editDialogWrp.querySelector<HTMLElement>(".inner-crop-wrp")!;
  const innerCropOk = editDialogWrp.querySelector<HTMLButtonElement>(".inner-crop-ok")!;
  const outerConfirm = editDialogWrp.querySelector<HTMLButtonElement>(".outer-cover-confirm")!;
  const coverFi = editDialogWrp.querySelector<HTMLInputElement>('.single-cover-uploader-wrap input[type="file"]')!;
  const recommendPop = sr.querySelector<HTMLElement>(".recommend-popover")!;
  let pendingFileName = "";

  const openEditDialogFor = (slot: "vertical" | "horizon") => {
    state.activeCoverSlot = slot;
    pendingFileName = "";
    editDialogTitle.textContent = slot === "vertical" ? "编辑个人主页卡片" : "编辑分享卡片";
    recommendPop.style.display = "none";
    editDialogWrp.style.display = "block";
  };

  sr.querySelector<HTMLElement>(".vertical-img-wrap")?.addEventListener("click", () => {
    openEditDialogFor("vertical");
  });

  sr.querySelector<HTMLElement>(".horizon-img-wrap")?.addEventListener("click", () => {
    // Mirror live Ant Popover toggle: if recommend popover is ALREADY open, clicking horizon card DISMISSES it!
    if (recommendPop.style.display === "block") {
      recommendPop.style.display = "none";
      return;
    }
    if (state.verticalCoverFile && !autoPopRecommendAfterVertical) {
      recommendPop.style.display = "block";
    } else {
      openEditDialogFor("horizon");
    }
  });

  recommendPop.querySelector<HTMLButtonElement>(".btn-directly-edit button")!.addEventListener("click", () => {
    state.directEditClicks++;
    openEditDialogFor("horizon");
  });

  coverFi.addEventListener("change", () => {
    pendingFileName = coverFi.files?.[0]?.name ?? "";
    if (state.activeCoverSlot === "horizon" && popInnerCropOnShareCard) {
      innerCropWrp.style.display = "block";
    }
  });

  innerCropOk.addEventListener("click", () => {
    if (innerCropWrp.style.display === "none") {
      state.innerCropHiddenClicks++;
    } else {
      state.innerCropVisibleClicks++;
      innerCropWrp.style.display = "none";
    }
  });

  outerConfirm.addEventListener("click", () => {
    if (state.activeCoverSlot === "vertical") {
      state.verticalCoverFile = pendingFileName;
      sr.querySelector<HTMLImageElement>(".vertical-img-size")?.setAttribute(
        "src",
        `https://finder.video.qq.com/uploaded-${pendingFileName}`,
      );
      editDialogWrp.style.display = "none";
      if (autoPopRecommendAfterVertical) {
        recommendPop.style.display = "block";
      }
      return;
    } else if (state.activeCoverSlot === "horizon") {
      state.horizonCoverFile = pendingFileName;
      sr.querySelector<HTMLImageElement>(".horizon-img-size")?.setAttribute(
        "src",
        `https://finder.video.qq.com/uploaded-${pendingFileName}`,
      );
    }
    editDialogWrp.style.display = "none";
  });

  // Collection dropdown wiring
  const albumDisplay = sr.querySelector<HTMLElement>(".post-album-display-wrap")!;
  const albumFilter = sr.querySelector<HTMLElement>(".post-album-wrap .filter-wrap")!;
  albumDisplay.addEventListener("click", () => {
    albumFilter.style.display = albumFilter.style.display === "none" ? "block" : "none";
  });
  sr.querySelectorAll<HTMLElement>(".post-album-wrap .option-item").forEach((opt) => {
    opt.addEventListener("click", () => {
      const name = (opt.querySelector(".name")?.textContent ?? "").trim();
      state.selectedAlbum = name;
      albumDisplay.innerHTML = `<div class="collection-text"><span>${name}</span></div>`;
      albumFilter.style.display = "none";
    });
  });

  // Original declaration wiring
  const outerOrigLabel = sr.querySelector<HTMLElement>(".declare-original-checkbox label")!;
  const outerOrigSpan = sr.querySelector<HTMLElement>(".declare-original-checkbox .ant-checkbox")!;
  const origDialogWrp = sr.querySelector<HTMLElement>(".live-orig-dialog > .weui-desktop-dialog__wrp")!;
  const protoLabel = origDialogWrp.querySelector<HTMLElement>(".original-proto-wrapper label")!;
  const protoSpan = origDialogWrp.querySelector<HTMLElement>(".original-proto-wrapper .ant-checkbox")!;
  const origConfirmBtn = origDialogWrp.querySelector<HTMLButtonElement>(".orig-confirm-btn")!;

  outerOrigLabel.addEventListener("click", (ev) => {
    ev.preventDefault();
    if (state.originalDeclared) {
      state.originalDeclared = false;
      outerOrigSpan.classList.remove("ant-checkbox-checked");
    } else {
      origDialogWrp.style.display = "block";
    }
  });

  protoLabel.addEventListener("click", (ev) => {
    ev.preventDefault();
    state.protoAgreed = !state.protoAgreed;
    protoSpan.classList.toggle("ant-checkbox-checked", state.protoAgreed);
    origConfirmBtn.classList.toggle("weui-desktop-btn_disabled", !state.protoAgreed);
  });

  origConfirmBtn.addEventListener("click", () => {
    if (origConfirmBtn.classList.contains("weui-desktop-btn_disabled")) return;
    state.originalDeclared = true;
    outerOrigSpan.classList.add("ant-checkbox-checked");
    origDialogWrp.style.display = "none";
  });

  return { state, sr };
}

describe("channelsAdapter (微信视频号)", () => {
  beforeEach(() => {
    setDomEngineFastMode(true);
    document.body.innerHTML = "";
  });

  afterEach(() => {
    setDomEngineFastMode(false);
    document.body.innerHTML = "";
  });

  it("fills all WeChat Channels fields end-to-end (dual 3:4 + 16:9 covers, description + #topics, 6-16 char shortTitle, original declaration modal with category & agreement, collection, location, extLink, schedule) and NEVER clicks publish", async () => {
    const domState = mountChannelsDom(document, { dualCover: true });
    const work = createTestWork();
    const progressSteps: string[] = [];

    const report = await channelsAdapter.fill({
      work,
      options: createFullFillOptions(),
      portraitCoverAsset: createDummyImageAsset("wx-3x4.png"),
      landscapeCoverAsset: createDummyImageAsset("wx-16x9.png"),
      onStepProgress: (s) => progressSteps.push(s.step),
      doc: document,
    });

    expect(report.platform).toBe("channels");
    expect(report.errorCount).toBe(0);
    expect(report.steps.filter((s) => s.status === "warning")).toEqual([]);
    expect(report.warningCount).toBe(0);
    expect(progressSteps).toEqual(report.steps.map((s) => s.step));

    // Dual covers both uploaded & both crop modals confirmed!
    expect(domState.uploadedPortraitCoverName).toBe("wx-3x4.png");
    expect(domState.uploadedLandscapeCoverName).toBe("wx-16x9.png");
    expect(domState.cropConfirms).toBe(2);

    // Description & #topics
    expect(domState.getEditorText()).toContain(work.common.description);
    expect(domState.selectedTopics).toEqual(work.common.tags);

    // Short title (6-16 chars)
    expect(domState.shortTitleTracker.getReactState()).toBe("多平台一键发布神器");
    expect(countGraphemes(domState.getShortTitle())).toBeGreaterThanOrEqual(6);
    expect(countGraphemes(domState.getShortTitle())).toBeLessThanOrEqual(16);

    // Original declaration modal fully automated (category + checkbox + confirm!)
    expect(domState.originalModalOpened).toBe(true);
    expect(domState.originalCategorySelected).toBe("科技数码");
    expect(domState.originalAgreementChecked).toBe(true);
    expect(domState.originalConfirmed).toBe(true);

    // Extra fields & schedule
    expect(domState.selectedCollection).toBe("效率工具分享");
    expect(domState.selectedLocation).toBe("上海市");
    expect(domState.getExtLink()).toBe("https://mp.weixin.qq.com/s/example-creatorflow-guide");
    expect(domState.scheduleEnabled).toBe(true);
    expect(domState.getScheduleValue()).toBe("2026-12-05T18:30");

    // NEVER click 发表!
    expect(domState.publishClicks).toBe(0);
  });

  it("warns when shortTitle is outside 6-16 char window (too short or truncated) and handles single-cover / partial DOM gracefully", async () => {
    // Too short (< 6 chars)
    const domState1 = mountChannelsDom(document, { dualCover: false, partialDom: true });
    const shortWork = createTestWork({
      platforms: {
        ...createTestWork().platforms,
        channels: {
          ...createTestWork().platforms.channels,
          shortTitleOverride: "短标题测试", // 5 chars < 6
        },
      },
    });

    const report1 = await channelsAdapter.fill({
      work: shortWork,
      options: createFullFillOptions(),
      portraitCoverAsset: createDummyImageAsset("single-3x4.png"),
      doc: document,
    });

    expect(report1.errorCount).toBe(0);
    expect(domState1.uploadedPortraitCoverName).toBe("single-3x4.png");
    expect(domState1.cropConfirms).toBe(1);
    expect(domState1.getShortTitle()).toBe("短标题测试");
    const stStep1 = report1.steps.find((s) => s.step === "shortTitle");
    expect(stStep1?.status).toBe("warning");
    expect(stStep1?.message).toContain("6-16 字");
    expect(domState1.publishClicks).toBe(0);

    // Too long (> 16 chars) -> safely truncated to 16 with warning
    const domState2 = mountChannelsDom(document, { dualCover: false, partialDom: true });
    const longWork = createTestWork({
      platforms: {
        ...createTestWork().platforms,
        channels: {
          ...createTestWork().platforms.channels,
          shortTitleOverride: "这是一个远远超过十六个字限制的微信视频号短标题文本测试",
        },
      },
    });

    const report2 = await channelsAdapter.fill({
      work: longWork,
      options: createFullFillOptions({ uploadCover: false }),
      doc: document,
    });

    expect(countGraphemes(domState2.getShortTitle())).toBe(16);
    expect(report2.steps.find((s) => s.step === "shortTitle")?.status).toBe("warning");
    expect(domState2.publishClicks).toBe(0);
  });

  it("supports customSelectors override cleanly", async () => {
    document.body.innerHTML = `
      <input id="wx-short-override" />
      <div id="wx-desc-override" contenteditable="true"></div>
      <input id="wx-ext-override" />
      <button type="button" id="wx-pub">发表</button>
    `;
    const pubSpy = vi.fn();
    document.getElementById("wx-pub")!.addEventListener("click", pubSpy);

    const work = createTestWork();
    const report = await channelsAdapter.fill({
      work,
      options: createFullFillOptions({
        uploadCover: false,
        fillOriginal: false,
        fillSchedule: false,
      }),
      customSelectors: {
        shortTitle: "#wx-short-override",
        description: "#wx-desc-override",
        extLink: "#wx-ext-override",
      },
      doc: document,
    });

    expect(document.querySelector<HTMLInputElement>("#wx-short-override")!.value).toBe(
      "多平台一键发布神器",
    );
    expect(document.querySelector<HTMLElement>("#wx-desc-override")!.textContent).toContain(
      work.common.description,
    );
    expect(document.querySelector<HTMLInputElement>("#wx-ext-override")!.value).toBe(
      work.platforms.channels.extLink,
    );
    expect(report.steps.find((s) => s.step === "shortTitle")?.selectorUsed).toBe("#wx-short-override");
    expect(report.steps.find((s) => s.step === "extLink")?.selectorUsed).toBe("#wx-ext-override");
    expect(pubSpy).not.toHaveBeenCalled();
  });

  it("ALWAYS appends #tags strictly at the END on multi-paragraph editors and handles already-checked original idempotency", async () => {
    const domState = mountChannelsDom(document, { dualCover: false, partialDom: true });
    const editor = document.querySelector<HTMLElement>(".input-editor")!;
    editor.innerHTML = `<p>初始</p>`;

    // Already-checked original declaration control
    const origWrap = document.createElement("div");
    origWrap.className = "original-declaration-wrap";
    origWrap.innerHTML = `<label><input type="checkbox" checked />声明原创</label>`;
    const clickSpy = vi.fn();
    origWrap.querySelector("input")!.addEventListener("click", clickSpy);
    document.body.appendChild(origWrap);

    const work = createTestWork({
      common: {
        ...createTestWork().common,
        description: "视频号第一段\n视频号第二段",
        tags: ["视频号", "效率神器"],
      },
    });

    const report = await channelsAdapter.fill({
      work,
      options: createFullFillOptions({
        uploadCover: false,
        fillExtra: false,
        fillSchedule: false,
      }),
      doc: document,
    });

    const paragraphs = Array.from(editor.querySelectorAll("p")).map((p) => p.textContent ?? "");
    expect(paragraphs[0]).toBe("视频号第一段");
    expect(paragraphs[1]).toBe("视频号第二段");
    expect(paragraphs[2]).toContain("#视频号");
    expect(paragraphs[2]).toContain("#效率神器");
    expect(domState.getEditorText().startsWith("#")).toBe(false);
    expect(report.steps.find((s) => s.step === "original")?.status).toBe("success");
    expect(clickSpy).not.toHaveBeenCalled();
    expect(domState.publishClicks).toBe(0);
  });

  it("fills live 2026 WeChat Channels Wujie Shadow DOM end-to-end (3:4 + 4:3 dual cover via 直接编辑 popover, 声明原创 modal, .post-album-wrap collection) without touching hidden inner cropper or proxy iframe", async () => {
    const live = mountChannels2026WujieDom(document, {
      coverPreviewReady: true,
      popInnerCropOnShareCard: true,
    });
    const baseWork = createTestWork();
    const work = createTestWork({
      platforms: {
        ...baseWork.platforms,
        channels: {
          ...baseWork.platforms.channels,
          collection: "七年级历史",
          isOriginal: true,
          location: undefined,
          extLink: undefined,
        },
      },
      common: {
        ...baseWork.common,
        location: "",
        scheduledAt: null,
      },
    });

    const report = await channelsAdapter.fill({
      work,
      options: createFullFillOptions({ fillSchedule: false }),
      portraitCoverAsset: createDummyImageAsset("wx-3x4.png"),
      fourByThreeCoverAsset: createDummyImageAsset("wx-4x3.jpg"),
      doc: document,
    });

    expect(report.errorCount).toBe(0);
    expect(report.steps.filter((s) => s.status === "warning")).toEqual([]);
    expect(report.warningCount).toBe(0);

    // 1. Both covers uploaded independently via edit dialogs + 直接编辑 popover
    expect(live.state.verticalCoverFile).toBe("wx-3x4.png");
    expect(live.state.horizonCoverFile).toBe("wx-4x3.jpg");
    expect(live.state.directEditClicks).toBe(1);
    expect(live.state.innerCropHiddenClicks).toBe(0);
    expect(live.state.innerCropVisibleClicks).toBe(1);

    // 2. Original declaration completed (even when native input.checked started desynced)
    expect(live.state.protoAgreed).toBe(true);
    expect(live.state.originalDeclared).toBe(true);
    expect(report.steps.find((s) => s.step === "original")?.status).toBe("success");

    // 3. Collection selected via .post-album-wrap
    expect(live.state.selectedAlbum).toBe("七年级历史");
    expect(report.steps.find((s) => s.step === "collection")?.status).toBe("success");

    // 4. NEVER click 发表
    expect(live.state.publishClicks).toBe(0);
  });

  it("defers cover upload after metadata when video was just uploaded and honestly warns if cover preview is not ready yet", async () => {
    const live = mountChannels2026WujieDom(document, { coverPreviewReady: false });
    const baseWork = createTestWork();
    const work = createTestWork({
      common: {
        ...baseWork.common,
        location: "",
        scheduledAt: null,
      },
      platforms: {
        ...baseWork.platforms,
        channels: {
          ...baseWork.platforms.channels,
          collection: "七年级历史",
          location: undefined,
          extLink: undefined,
        },
      },
    });

    const report = await channelsAdapter.fill({
      work,
      options: createFullFillOptions({ uploadVideoSmallOnly: true, fillSchedule: false }),
      videoAsset: createDummyVideoAsset("lesson02.mp4"),
      portraitCoverAsset: createDummyImageAsset("wx-3x4.png"),
      fourByThreeCoverAsset: createDummyImageAsset("wx-4x3.jpg"),
      doc: document,
    });

    expect(live.state.uploadedVideo).toBe("lesson02.mp4");
    // Cover step was deferred to run AFTER metadata steps
    const stepNames = report.steps.map((s) => s.step);
    expect(stepNames.indexOf("cover")).toBeGreaterThan(stepNames.indexOf("collection"));
    // Honestly warns instead of faking success on hidden closed dialog
    const coverStep = report.steps.find((s) => s.step === "cover");
    expect(coverStep?.status).toBe("warning");
    expect(coverStep?.message).toContain("封面预览");
    expect(live.state.verticalCoverFile).toBe("");
    expect(live.state.publishClicks).toBe(0);
  });

  it("handles auto-popped '使用此素材作为封面？' popover after Card 1 AND skips re-uploading video on re-fill", async () => {
    const live = mountChannels2026WujieDom(document, {
      coverPreviewReady: true,
      autoPopRecommendAfterVertical: true,
    });
    const baseWork = createTestWork();
    const work = createTestWork({
      common: {
        ...baseWork.common,
        location: "",
        scheduledAt: null,
      },
      platforms: {
        ...baseWork.platforms,
        channels: {
          ...baseWork.platforms.channels,
          collection: "七年级历史",
          location: undefined,
          extLink: undefined,
        },
      },
    });

    const report = await channelsAdapter.fill({
      work,
      options: createFullFillOptions({ uploadVideoSmallOnly: true, fillSchedule: false }),
      videoAsset: createDummyVideoAsset("lesson02.mp4"),
      portraitCoverAsset: createDummyImageAsset("wx-3x4.png"),
      fourByThreeCoverAsset: createDummyImageAsset("wx-4x3.jpg"),
      doc: document,
    });

    // Video already exists on page (cover preview loaded) -> MUST skip re-injecting video!
    expect(live.state.uploadedVideo).toBe("");
    expect(report.steps.find((s) => s.step === "video")?.status).toBe("skipped");

    // Both 3:4 AND 4:3 covers uploaded cleanly without dismissing the auto-popped popover!
    expect(report.errorCount).toBe(0);
    expect(report.steps.filter((s) => s.status === "warning")).toEqual([]);
    expect(report.warningCount).toBe(0);
    expect(live.state.verticalCoverFile).toBe("wx-3x4.png");
    expect(live.state.horizonCoverFile).toBe("wx-4x3.jpg");
    expect(live.state.directEditClicks).toBe(1);
    expect(live.state.publishClicks).toBe(0);
  });

  it("Issue #2 regression: ignores pre-mounted hidden '管理员本人验证' modal in Wujie Shadow DOM so probe reports idle/ready and full video+metadata fill succeeds cleanly", async () => {
    const live = mountChannels2026WujieDom(document, { coverPreviewReady: false });

    // Inject the exact live WeChat Channels hidden admin-verify modal inside <wujie-app>.shadowRoot
    const hiddenVerify = document.createElement("div");
    hiddenVerify.className = "finder-common-dialog admin-verify-dialog";
    hiddenVerify.innerHTML = `
      <div class="weui-desktop-dialog__wrp" style="display: none;">
        <div class="weui-desktop-dialog">
          <div class="weui-desktop-dialog__hd"><h3 class="weui-desktop-dialog__title">管理员本人验证</h3></div>
          <div class="weui-desktop-dialog__bd">为保障账号安全，需管理员扫码验证通过后可继续发表作品 使用手机微信</div>
        </div>
      </div>
    `;
    live.sr.querySelector(".channels-app")!.appendChild(hiddenVerify);

    const url = "https://channels.weixin.qq.com/platform/post/create";

    // Before video upload: NO false-positive CAPTCHA, video input detected, phase=idle
    const preUploadState = inspectPlatformPageState("channels", document, url);
    expect(preUploadState.hasCaptcha).toBe(false);
    expect(preUploadState.needsLogin).toBe(false);
    expect(preUploadState.hasVideoInput).toBe(true);
    expect(preUploadState.uploadPhase).toBe("idle");

    // Mount loaded cover preview cards (simulating upload completion) -> probe reports ready with hasCaptcha=false
    const coverWrap = document.createElement("div");
    coverWrap.className = "cover-preview-wrap";
    coverWrap.innerHTML = `
      <div class="vertical-cover-wrap"><div class="vertical-img-wrap"><img class="vertical-img-size" src="https://finder.video.qq.com/frame.jpg" /><div class="edit-btn">编辑</div></div></div>
      <div class="horizon-cover-wrap"><div class="horizon-img-wrap"><img class="horizon-img-size" src="https://finder.video.qq.com/frame.jpg" /><div class="edit-btn">编辑</div></div></div>
    `;
    live.sr.querySelector(".channels-app")!.prepend(coverWrap);

    const readyState = inspectPlatformPageState("channels", document, url);
    expect(readyState.hasCaptcha).toBe(false);
    expect(readyState.uploadPhase).toBe("ready");
    expect(readyState.videoReady).toBe(true);
    expect(readyState.coverReady).toBe(true);
  });
  it("re-uploads the 3:4 个人主页卡片 when the 4:3 share-card save overwrites it with the landscape image", async () => {
    const live = mountChannels2026WujieDom(document, { coverPreviewReady: true, popInnerCropOnShareCard: false });
    // Simulate WeChat syncing the share-card material onto the vertical card the first time
    let overwrites = 0;
    live.sr.querySelector<HTMLButtonElement>(".outer-cover-confirm")!.addEventListener("click", () => {
      if (live.state.activeCoverSlot === "horizon" && overwrites === 0) {
        overwrites++;
        live.state.verticalCoverFile = live.state.horizonCoverFile;
        live.sr
          .querySelector<HTMLImageElement>(".vertical-img-size")!
          .setAttribute("src", `https://finder.video.qq.com/synced-${live.state.horizonCoverFile}`);
      }
    });

    const baseWork = createTestWork();
    const report = await channelsAdapter.fill({
      work: createTestWork({
        common: { ...baseWork.common, location: "", scheduledAt: null },
        platforms: {
          ...baseWork.platforms,
          channels: { ...baseWork.platforms.channels, location: undefined, extLink: undefined },
        },
      }),
      options: createFullFillOptions({
        fillSchedule: false,
        fillDescription: false,
        fillTags: false,
        fillOriginal: false,
        fillExtra: false,
      }),
      portraitCoverAsset: createDummyImageAsset("wx-3x4.png"),
      fourByThreeCoverAsset: createDummyImageAsset("wx-4x3.jpg"),
      doc: document,
    });

    const coverStep = report.steps.find((s) => s.step === "cover");
    expect(overwrites).toBe(1);
    expect(live.state.verticalCoverFile).toBe("wx-3x4.png");
    expect(live.state.horizonCoverFile).toBe("wx-4x3.jpg");
    expect(coverStep?.status).toBe("success");
    expect(coverStep?.message).toContain("已自动重传");
    expect(live.state.publishClicks).toBe(0);
  });
});
