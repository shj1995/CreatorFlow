import {
  countGraphemes,
  PLATFORM_RULES,
  resolvePlatformPayload,
  truncateGraphemes,
  type BinaryAssetPayload,
  type FillContext,
  type FillReport,
  type FillStepResult,
  type PlatformAdapter,
} from "@creatorflow/shared";
import {
  findInputByLabel,
  handleCropConfirmModal,
  humanDelay,
  injectFileToInput,
  inputSequentialTags,
  isDomEngineFastMode,
  isElementVisible,
  isForbiddenPublishText,
  normalizeText,
  queryAllDeep,
  queryDeep,
  runStep,
  setNativeInputValue,
  setRichTextValue,
  sleep,
  waitForElementWithSelector,
  type QueryRoot,
} from "../core/dom-engine";
import {
  buildFillReport,
  fillCoverUpload,
  fillOriginalDeclaration,
  fillScheduleField,
  fillSelectOrSearchField,
  fillSmallVideoUpload,
  findControl,
  getRootDocument,
  probeImageOrientation,
  resolveFieldSelectors,
  RICH_EDITOR_SELECTOR,
  TEXT_INPUT_SELECTOR,
} from "./shared";

const PLATFORM_ID = "channels" as const;

const CHANNELS_EDITOR_SELECTORS = [
  '.input-editor[contenteditable="true"]',
  ".input-editor",
  '[data-placeholder*="添加描述"]',
  '[placeholder*="添加描述"]',
  '[aria-placeholder*="添加描述"]',
  '.post-desc-box [contenteditable="true"]',
  '.desc-editor [contenteditable="true"]',
  '[contenteditable="true"]',
];

/**
 * Resolves the live WeChat Channels DOM root: prefers `<wujie-app>.shadowRoot`
 * (the actual rendered Vue micro-app) and falls back to `doc` for unit tests.
 */
function getChannelsRoot(doc: Document): QueryRoot {
  const wujie = doc.querySelector("wujie-app");
  if (wujie?.shadowRoot) {
    return wujie.shadowRoot;
  }
  return doc;
}

function isDialogWrpVisible(el: HTMLElement | null | undefined): boolean {
  if (!el || !el.isConnected) return false;
  if (el.style?.display === "none") return false;
  return isElementVisible(el);
}

function hasLiveChannelsShell(doc: Document, root: QueryRoot): boolean {
  if (doc.querySelector("wujie-app")) return true;
  return Boolean(
    queryDeep(".cover-preview-wrap, .edit-cover-dialog, .post-album-wrap, .declare-original-checkbox", root),
  );
}

function hasLoadedCoverImg(card: HTMLElement | null): boolean {
  if (!card || !isElementVisible(card)) return false;
  const imgs = Array.from(card.querySelectorAll<HTMLImageElement>("img"));
  return imgs.some((img) => {
    const src = (img.getAttribute("src") ?? "").trim();
    return Boolean(src && /^(https?:|blob:|data:image\/)/i.test(src));
  });
}

function isLiveCoverPreviewReady(root: QueryRoot): boolean {
  const preview = queryDeep<HTMLElement>(".cover-preview-wrap", root);
  if (!preview || !isElementVisible(preview)) return false;
  const vertical = preview.querySelector<HTMLElement>(".vertical-cover-wrap");
  const horizon = preview.querySelector<HTMLElement>(".horizon-cover-wrap");
  return hasLoadedCoverImg(vertical) || hasLoadedCoverImg(horizon);
}

/**
 * Detects whether WeChat Channels already has a video loaded (or actively uploading)
 * so re-running one-click fill with `uploadVideoSmallOnly` enabled NEVER re-injects
 * and wipes the user's already-uploaded video.
 */
function hasExistingChannelsVideo(root: QueryRoot): boolean {
  if (isLiveCoverPreviewReady(root)) return true;
  if (queryAllDeep<HTMLVideoElement>("video", root).some((v) => isElementVisible(v))) {
    return true;
  }
  // Uploaded video preview renders a visible "删除" action tag (`.finder-tag-wrap .tag-inner`)
  const deleteTag = queryAllDeep<HTMLElement>(".finder-tag-wrap .tag-inner", root).find(
    (el) => isElementVisible(el) && normalizeText(el.textContent) === "删除",
  );
  if (deleteTag) return true;

  // Active upload progress bar/text
  const uploading = queryAllDeep<HTMLElement>('[class*="upload-progress"], [class*="progress"]', root).some(
    (el) => isElementVisible(el) && /(\d+%|上传中|解析中|转码中)/.test(normalizeText(el.textContent)),
  );
  return uploading;
}

function findVisibleEditCoverDialogWrp(root: QueryRoot): HTMLElement | null {
  const all = queryAllDeep<HTMLElement>(".edit-cover-dialog .weui-desktop-dialog__wrp", root);
  return all.find((wrp) => isDialogWrpVisible(wrp)) ?? null;
}

function findVisibleDirectEditButton(doc: Document, root: QueryRoot): HTMLButtonElement | null {
  const roots: QueryRoot[] = root === doc ? [doc] : [root, doc];
  for (const r of roots) {
    const byClass = queryAllDeep<HTMLButtonElement>(
      ".img-recommend-wrap .btn-directly-edit button, .ant-popover .btn-directly-edit button",
      r,
    ).find((b) => isElementVisible(b));
    if (byClass) return byClass;

    const byText = queryAllDeep<HTMLButtonElement>(".ant-popover button, .img-recommend-wrap button", r).find(
      (b) => isElementVisible(b) && normalizeText(b.textContent) === "直接编辑",
    );
    if (byText) return byText;
  }
  return null;
}

/**
 * Uploads one cover card in live WeChat Channels (`.vertical-cover-wrap` 3:4 个人主页卡片
 * OR `.horizon-cover-wrap` 4:3 分享卡片):
 * 1. First checks if WeChat Channels ALREADY auto-popped the cross-card recommendation popover
 *    ("使用此素材作为封面？" -> "直接编辑") after saving Card 1 — if so, clicks "直接编辑" directly
 *    instead of clicking the card (which would toggle/dismiss the popover!).
 * 2. Otherwise clicks the card and waits for `.edit-cover-dialog` OR "直接编辑" popover
 *    (with one retry click in case an animating popover was dismissed on the first click).
 * 3. Injects image file into `.single-cover-uploader-wrap input[type="file"]`.
 * 4. Only clicks nested inner cropper ("裁剪封面图" -> "确定") if it actually becomes visible.
 * 5. Clicks outer dialog footer's "确认" button and waits for dialog closure + preview img update.
 */
async function uploadLiveChannelsCoverCard(
  doc: Document,
  root: QueryRoot,
  opts: {
    wrapSelector: string;
    imgSelector: string;
    asset: BinaryAssetPayload;
    label: string;
  },
): Promise<{ ok: boolean; changed: boolean; reason?: string }> {
  const fast = isDomEngineFastMode();
  const wrap = queryDeep<HTMLElement>(opts.wrapSelector, root);
  if (!wrap || !isElementVisible(wrap)) {
    return { ok: false, changed: false, reason: `未找到${opts.label}预览卡片` };
  }

  const imgBefore = wrap.querySelector<HTMLImageElement>(opts.imgSelector)?.getAttribute("src") ?? "";

  const clickTarget =
    wrap.querySelector<HTMLElement>(".vertical-img-wrap, .horizon-img-wrap") ??
    wrap.querySelector<HTMLElement>(".edit-btn") ??
    wrap;
  try {
    clickTarget.scrollIntoView?.({ block: "center", behavior: "instant" as ScrollBehavior });
  } catch {
    // ignore in jsdom
  }

  const waitForEditDialogAfterDirectEdit = async (
    directBtn: HTMLButtonElement,
  ): Promise<HTMLElement | null> => {
    directBtn.click();
    const deadline = Date.now() + (fast ? 120 : 2200);
    while (Date.now() < deadline) {
      await sleep(fast ? 15 : 80);
      const found = findVisibleEditCoverDialogWrp(root);
      if (found) return found;
    }
    return null;
  };

  let dlgWrp: HTMLElement | null = findVisibleEditCoverDialogWrp(root);

  // Step A: Handle already-open (or mid-fade-in `.ant-popover-open`) auto-popped
  // "使用此素材作为封面？" popover BEFORE clicking card (clicking card would toggle/dismiss it!)
  if (!dlgWrp) {
    let preDirectEdit = findVisibleDirectEditButton(doc, root);
    if (!preDirectEdit && wrap.classList.contains("ant-popover-open")) {
      const popWait = Date.now() + (fast ? 60 : 800);
      while (!preDirectEdit && Date.now() < popWait) {
        await sleep(fast ? 15 : 60);
        preDirectEdit = findVisibleDirectEditButton(doc, root);
      }
    }
    if (preDirectEdit) {
      dlgWrp = await waitForEditDialogAfterDirectEdit(preDirectEdit);
    }
  }

  // Step B & C: Click card to open dialog or popover (up to 2 attempts in case 1st click dismissed an animating popover)
  for (let attempt = 0; attempt < 2 && !dlgWrp; attempt++) {
    clickTarget.click();
    const waitDeadline = Date.now() + (fast ? 100 : attempt === 0 ? 1500 : 2000);
    while (Date.now() < waitDeadline) {
      await sleep(fast ? 15 : 80);
      dlgWrp = findVisibleEditCoverDialogWrp(root);
      if (dlgWrp) break;

      const directEditBtn = findVisibleDirectEditButton(doc, root);
      if (directEditBtn) {
        dlgWrp = await waitForEditDialogAfterDirectEdit(directEditBtn);
        break;
      }
    }
    if (!dlgWrp && attempt === 0) {
      await sleep(fast ? 15 : 260);
    }
  }

  if (!dlgWrp) {
    return { ok: false, changed: false, reason: `点击${opts.label}后未弹出编辑封面弹窗` };
  }

  // The edit-cover dialog is shared by both cards and its title says which card it edits.
  // If the cross-card "直接编辑" popover opened the OTHER card's editor, cancel and open ours
  // directly — otherwise the 4:3 image overwrites the 3:4 个人主页卡片 (or vice versa).
  const dialogEditsOtherCard = (wrp: HTMLElement): boolean => {
    const title = normalizeText(
      wrp.querySelector<HTMLElement>(".weui-desktop-dialog__title")?.textContent,
    );
    if (!title) return false;
    return opts.wrapSelector.includes("vertical")
      ? /分享/.test(title) && !/个人主页/.test(title)
      : /个人主页/.test(title) && !/分享/.test(title);
  };
  if (dialogEditsOtherCard(dlgWrp)) {
    const cancelBtn =
      Array.from(dlgWrp.querySelectorAll<HTMLButtonElement>(".weui-desktop-dialog__ft button")).find(
        (b) => normalizeText(b.textContent) === "取消",
      ) ?? dlgWrp.querySelector<HTMLElement>(".weui-desktop-dialog__close-btn");
    cancelBtn?.click();
    const cancelDeadline = Date.now() + (fast ? 100 : 2000);
    while (Date.now() < cancelDeadline && isDialogWrpVisible(dlgWrp)) {
      await sleep(fast ? 15 : 80);
    }
    clickTarget.click();
    dlgWrp = null;
    const reopenDeadline = Date.now() + (fast ? 100 : 2000);
    while (Date.now() < reopenDeadline) {
      await sleep(fast ? 15 : 80);
      dlgWrp = findVisibleEditCoverDialogWrp(root);
      if (dlgWrp) break;
    }
    if (!dlgWrp || dialogEditsOtherCard(dlgWrp)) {
      dlgWrp?.querySelector<HTMLElement>(".weui-desktop-dialog__close-btn")?.click();
      return { ok: false, changed: false, reason: `${opts.label}的编辑弹窗打开成了另一张卡片，已取消以免覆盖` };
    }
  }

  const uploaderWrap =
    dlgWrp.querySelector<HTMLElement>(".single-cover-uploader-wrap") ?? dlgWrp;
  const fileInput = uploaderWrap.querySelector<HTMLInputElement>('input[type="file"]');
  if (!fileInput) {
    dlgWrp.querySelector<HTMLElement>(".weui-desktop-dialog__close-btn")?.click();
    return { ok: false, changed: false, reason: `${opts.label}弹窗中未找到文件上传控件` };
  }

  try {
    fileInput.value = "";
  } catch {
    // ignore
  }
  const injected = injectFileToInput(
    fileInput,
    opts.asset.bytes,
    opts.asset.fileName,
    opts.asset.mimeType,
  );
  if (!injected) {
    dlgWrp.querySelector<HTMLElement>(".weui-desktop-dialog__close-btn")?.click();
    return { ok: false, changed: false, reason: `${opts.label}文件注入失败` };
  }

  // Wait briefly to see if nested inner cropper ("裁剪封面图") becomes visible
  let innerCropWrp: HTMLElement | null = null;
  const innerDeadline = Date.now() + (fast ? 45 : 1400);
  while (Date.now() < innerDeadline) {
    await sleep(fast ? 12 : 100);
    const candidates = Array.from(
      uploaderWrap.querySelectorAll<HTMLElement>(".weui-desktop-dialog__wrp"),
    );
    const visibleInner = candidates.find((d) => isDialogWrpVisible(d));
    if (visibleInner) {
      innerCropWrp = visibleInner;
      break;
    }
  }

  // ONLY click inner "确定" if the inner cropper dialog actually opened!
  if (innerCropWrp) {
    const innerOkBtn = Array.from(
      innerCropWrp.querySelectorAll<HTMLButtonElement>("button.weui-desktop-btn_primary, button"),
    ).find(
      (b) =>
        isElementVisible(b) &&
        normalizeText(b.textContent) === "确定" &&
        !isForbiddenPublishText(normalizeText(b.textContent)),
    );
    if (innerOkBtn) {
      innerOkBtn.click();
      const innerCloseDeadline = Date.now() + (fast ? 100 : 3000);
      while (Date.now() < innerCloseDeadline) {
        await sleep(fast ? 12 : 100);
        if (!isDialogWrpVisible(innerCropWrp)) break;
      }
    }
  }

  // Give Croppie canvas a brief moment to settle before clicking outer "确认"
  await sleep(fast ? 20 : 350);

  const outerFooter =
    dlgWrp.querySelector<HTMLElement>(":scope > .weui-desktop-dialog > .weui-desktop-dialog__ft") ??
    dlgWrp.querySelector<HTMLElement>(".weui-desktop-dialog__ft");
  const outerConfirmBtn = Array.from(
    outerFooter?.querySelectorAll<HTMLButtonElement>("button.weui-desktop-btn_primary, button") ?? [],
  ).find((b) => {
    const txt = normalizeText(b.textContent);
    return (
      (txt === "确认" || txt === "完成" || txt === "确定") &&
      !b.disabled &&
      !b.classList.contains("weui-desktop-btn_disabled") &&
      !isForbiddenPublishText(txt)
    );
  });

  if (!outerConfirmBtn) {
    return { ok: false, changed: false, reason: `${opts.label}编辑弹窗未找到可用的「确认」按钮` };
  }

  outerConfirmBtn.click();

  let closed = false;
  const closeDeadline = Date.now() + (fast ? 150 : 6000);
  while (Date.now() < closeDeadline) {
    await sleep(fast ? 15 : 120);
    if (!isDialogWrpVisible(dlgWrp)) {
      closed = true;
      break;
    }
  }

  // The card thumbnail updates only after WeChat finishes uploading the cropped image
  const readImgNow = () =>
    queryDeep<HTMLElement>(opts.wrapSelector, root)
      ?.querySelector<HTMLImageElement>(opts.imgSelector)
      ?.getAttribute("src") ?? "";
  let imgAfter = readImgNow();
  const changeDeadline = Date.now() + (fast ? 15 : 4000);
  while (closed && !(imgAfter && imgAfter !== imgBefore) && Date.now() < changeDeadline) {
    await sleep(fast ? 10 : 150);
    imgAfter = readImgNow();
  }
  await sleep(fast ? 5 : 200);
  imgAfter = readImgNow();
  const changed = Boolean(imgAfter && imgAfter !== imgBefore);

  return {
    ok: closed,
    changed,
    reason: closed ? undefined : `${opts.label}点击「确认」后弹窗未关闭`,
  };
}

/**
 * Live WeChat Channels Dual Cover handler:
 * - Card 1: `个人主页卡片` (3:4 portrait) -> `portraitCoverAsset`
 * - Card 2: `分享卡片` (4:3) -> `fourByThreeCoverAsset` (falls back to `landscapeCoverAsset`)
 */
async function fillChannelsLiveDualCover(
  ctx: FillContext,
  doc: Document,
  root: QueryRoot,
  waitedAfterVideoUpload: boolean,
): Promise<{
  handled: boolean;
  result?: { status: "success" | "warning" | "skipped"; message: string; selectorUsed?: string };
}> {
  if (ctx.customSelectors?.coverInput) {
    return { handled: false };
  }

  const isLiveShell = hasLiveChannelsShell(doc, root);
  if (!isLiveShell) {
    return { handled: false };
  }

  if (!ctx.options.uploadCover) {
    return { handled: true, result: { status: "skipped", message: "已跳过封面上传" } };
  }

  const portraitAsset = ctx.portraitCoverAsset ?? ctx.coverAsset ?? null;
  const shareCardAsset = ctx.fourByThreeCoverAsset ?? ctx.landscapeCoverAsset ?? null;

  if (!portraitAsset && !shareCardAsset) {
    return {
      handled: true,
      result: {
        status: "warning",
        message: "未提供视频号封面素材，请在桌面端设置 3:4 / 4:3 封面后重试",
      },
    };
  }

  // Wait for `.cover-preview-wrap` to load real preview frames (especially when video was just injected)
  const fast = isDomEngineFastMode();
  if (!isLiveCoverPreviewReady(root)) {
    const waitMs = waitedAfterVideoUpload ? (fast ? 80 : 6000) : fast ? 40 : 1200;
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
      await sleep(fast ? 15 : 150);
      if (isLiveCoverPreviewReady(root)) break;
    }
  }

  if (!isLiveCoverPreviewReady(root)) {
    return {
      handled: true,
      result: {
        status: "warning",
        message:
          "视频仍在上传或生成封面预览中（需视频上传完成并加载出「封面预览」图后再设置 3:4 / 4:3 封面）；请待封面预览出现后再次点击「一键填充」（不会重复上传视频）",
        selectorUsed: ".cover-preview-wrap",
      },
    };
  }

  const uploaded: string[] = [];
  const failed: string[] = [];
  const notes: string[] = [];

  const verticalOpts = {
    wrapSelector: ".vertical-cover-wrap",
    imgSelector: "img.vertical-img-size, img",
    label: "个人主页卡片 3:4",
  };
  const readVerticalSrc = () =>
    queryDeep<HTMLElement>(verticalOpts.wrapSelector, root)
      ?.querySelector<HTMLImageElement>(verticalOpts.imgSelector)
      ?.getAttribute("src") ?? "";

  let verticalSrcAfterOwnUpload = "";
  let verticalOk = false;
  if (portraitAsset) {
    const vRes = await uploadLiveChannelsCoverCard(doc, root, { ...verticalOpts, asset: portraitAsset });
    verticalOk = vRes.ok;
    verticalSrcAfterOwnUpload = readVerticalSrc();
    if (!vRes.ok) {
      failed.push(vRes.reason ?? "个人主页卡片 3:4 上传未生效");
    }
    // Give WeChat Channels ~500ms to finish saving Card 1 & auto-popping "使用此素材作为封面？" on Card 2
    await sleep(fast ? 20 : 500);
  }

  if (shareCardAsset) {
    const hRes = await uploadLiveChannelsCoverCard(doc, root, {
      wrapSelector: ".horizon-cover-wrap",
      imgSelector: "img.horizon-img-size, img",
      asset: shareCardAsset,
      label: "分享卡片 4:3",
    });
    if (hRes.ok) {
      uploaded.push(`分享卡片 4:3（${shareCardAsset.fileName}）`);
    } else {
      failed.push(hRes.reason ?? "分享卡片 4:3 上传未生效");
    }
  }

  // Verify the 3:4 个人主页卡片 still shows the portrait image: the share-card upload must not have
  // replaced it, and it must not be a landscape picture (the default 16:9 video frame or the 4:3
  // cover). Re-upload the vertical card once if either check fails.
  if (portraitAsset && verticalOk) {
    const verticalLooksWrong = async (): Promise<boolean> => {
      const src = readVerticalSrc();
      if (!src) return false;
      if (verticalSrcAfterOwnUpload && src !== verticalSrcAfterOwnUpload) return true;
      return (await probeImageOrientation(src, doc, fast ? 20 : 4000)) === "landscape";
    };
    if (await verticalLooksWrong()) {
      const readHorizonSrc = () =>
        queryDeep<HTMLElement>(".horizon-cover-wrap", root)
          ?.querySelector<HTMLImageElement>("img.horizon-img-size, img")
          ?.getAttribute("src") ?? "";
      const horizonBeforeRetry = readHorizonSrc();
      await sleep(fast ? 20 : 500);
      const retry = await uploadLiveChannelsCoverCard(doc, root, { ...verticalOpts, asset: portraitAsset });
      verticalSrcAfterOwnUpload = readVerticalSrc();
      const stillWrong =
        !retry.ok ||
        (await probeImageOrientation(verticalSrcAfterOwnUpload, doc, fast ? 20 : 4000)) === "landscape";
      if (stillWrong) {
        verticalOk = false;
        failed.push("个人主页卡片 3:4 仍显示横版图片，请手动点「个人主页卡片」重新上传");
      } else {
        notes.push("个人主页卡片首次被覆盖/未生效，已自动重传");
      }
      if (shareCardAsset && horizonBeforeRetry && readHorizonSrc() !== horizonBeforeRetry) {
        failed.push("重传个人主页卡片后分享卡片 4:3 也发生了变化，请检查分享卡片");
      }
    }
  }
  if (portraitAsset && verticalOk) {
    uploaded.unshift(`个人主页卡片 3:4（${portraitAsset.fileName}）`);
  }

  if (uploaded.length === 0) {
    return {
      handled: true,
      result: {
        status: "warning",
        message: `视频号封面上传未生效（${failed.join("；")}）`,
        selectorUsed: ".cover-preview-wrap -> .edit-cover-dialog",
      },
    };
  }

  if (failed.length > 0) {
    return {
      handled: true,
      result: {
        status: "warning",
        message: `已上传 ${uploaded.join(" + ")}；部分失败：${failed.join("；")}`,
        selectorUsed: ".cover-preview-wrap -> .edit-cover-dialog",
      },
    };
  }

  return {
    handled: true,
    result: {
      status: "success",
      message: `已上传视频号双封面：${uploaded.join(" + ")}${notes.length > 0 ? `（${notes.join("；")}）` : ""}`,
      selectorUsed: ".cover-preview-wrap (.vertical-cover-wrap + .horizon-cover-wrap)",
    },
  };
}

/**
 * Live WeChat Channels `声明原创` (`.declare-original-checkbox` + `.declare-original-dialog`):
 * - Uses `.ant-checkbox.ant-checkbox-checked` as ground truth (never fooled by stale native `input.checked`).
 * - Locates the actually visible `.declare-original-dialog .weui-desktop-dialog__wrp` (avoiding duplicate hidden dialogs).
 * - Checks `.original-proto-wrapper label.ant-checkbox-wrapper`, waits for `声明原创` button to lose
 *   `weui-desktop-btn_disabled`, clicks confirm, and verifies modal closure + outer `.ant-checkbox-checked`.
 */
async function fillChannelsLiveOriginal(
  ctx: FillContext,
  root: QueryRoot,
  desiredState: boolean,
): Promise<{
  handled: boolean;
  result?: { status: "success" | "warning" | "skipped"; message: string; selectorUsed?: string };
}> {
  const customOriginal = resolveFieldSelectors(PLATFORM_ID, "original", [], ctx.customSelectors);
  if (customOriginal.length > 0) {
    return { handled: false };
  }

  const origWrap = queryDeep<HTMLElement>(".declare-original-checkbox", root);
  const origLabel = origWrap?.querySelector<HTMLElement>("label.ant-checkbox-wrapper");
  if (!origWrap || !origLabel || !isElementVisible(origLabel)) {
    return { handled: false };
  }

  if (!ctx.options.fillOriginal) {
    return { handled: true, result: { status: "skipped", message: "已跳过原创声明" } };
  }

  const fast = isDomEngineFastMode();
  const isOuterDeclared = () =>
    Boolean(origWrap.querySelector(".ant-checkbox.ant-checkbox-checked"));

  const findVisibleOriginalDialogWrp = () =>
    queryAllDeep<HTMLElement>(".declare-original-dialog .weui-desktop-dialog__wrp", root).find((w) =>
      isDialogWrpVisible(w),
    ) ?? null;

  if (!desiredState) {
    if (!isOuterDeclared()) {
      return {
        handled: true,
        result: {
          status: "success",
          message: "「声明原创」已处于关闭状态",
          selectorUsed: ".declare-original-checkbox",
        },
      };
    }
    origLabel.click();
    await sleep(fast ? 20 : 300);
    return {
      handled: true,
      result: {
        status: isOuterDeclared() ? "warning" : "success",
        message: isOuterDeclared() ? "未能取消「声明原创」，请手动确认" : "已取消「声明原创」",
        selectorUsed: ".declare-original-checkbox",
      },
    };
  }

  // desiredState === true
  if (isOuterDeclared()) {
    return {
      handled: true,
      result: {
        status: "success",
        message: "「声明原创」已开启",
        selectorUsed: ".declare-original-checkbox",
      },
    };
  }

  // Click outer checkbox to open `.declare-original-dialog`
  // (If native input.checked was left desynced without `.ant-checkbox-checked`, a second click opens it)
  origLabel.click();
  let dialogWrp: HTMLElement | null = null;
  const openDeadline = Date.now() + (fast ? 80 : 1200);
  while (Date.now() < openDeadline) {
    await sleep(fast ? 15 : 80);
    if (isOuterDeclared()) {
      return {
        handled: true,
        result: {
          status: "success",
          message: "已开启「声明原创」",
          selectorUsed: ".declare-original-checkbox",
        },
      };
    }
    dialogWrp = findVisibleOriginalDialogWrp();
    if (dialogWrp) break;
  }

  if (!dialogWrp && !isOuterDeclared()) {
    origLabel.click();
    const retryDeadline = Date.now() + (fast ? 80 : 1200);
    while (Date.now() < retryDeadline) {
      await sleep(fast ? 15 : 80);
      if (isOuterDeclared()) {
        return {
          handled: true,
          result: {
            status: "success",
            message: "已开启「声明原创」",
            selectorUsed: ".declare-original-checkbox",
          },
        };
      }
      dialogWrp = findVisibleOriginalDialogWrp();
      if (dialogWrp) break;
    }
  }

  if (!dialogWrp) {
    return {
      handled: true,
      result: {
        status: "warning",
        message: "点击「声明原创」后未弹出协议确认弹窗，请手动完成声明",
        selectorUsed: ".declare-original-checkbox",
      },
    };
  }

  // 1. Check agreement checkbox inside `.original-proto-wrapper`
  const protoWrap = dialogWrp.querySelector<HTMLElement>(".original-proto-wrapper");
  const protoLabel = protoWrap?.querySelector<HTMLElement>("label.ant-checkbox-wrapper");
  const isProtoChecked = () =>
    Boolean(protoWrap?.querySelector(".ant-checkbox.ant-checkbox-checked"));

  if (protoLabel && !isProtoChecked()) {
    protoLabel.click();
    const agreeDeadline = Date.now() + (fast ? 60 : 1000);
    while (Date.now() < agreeDeadline) {
      await sleep(fast ? 12 : 60);
      if (isProtoChecked()) break;
    }
  }

  // 2. Wait for `声明原创` confirm button to unlock from `weui-desktop-btn_disabled`
  const findConfirmBtn = () =>
    Array.from(
      dialogWrp!.querySelectorAll<HTMLButtonElement>("button.weui-desktop-btn_primary, button"),
    ).find((b) => {
      const txt = normalizeText(b.textContent);
      return (
        (txt === "声明原创" || txt === "确认声明" || txt === "确定" || txt === "确认") &&
        !isForbiddenPublishText(txt)
      );
    }) ?? null;

  let confirmBtn = findConfirmBtn();
  const unlockDeadline = Date.now() + (fast ? 60 : 1000);
  while (
    confirmBtn &&
    (confirmBtn.disabled || confirmBtn.classList.contains("weui-desktop-btn_disabled")) &&
    Date.now() < unlockDeadline
  ) {
    await sleep(fast ? 12 : 60);
    confirmBtn = findConfirmBtn();
  }

  if (!confirmBtn) {
    return {
      handled: true,
      result: {
        status: "warning",
        message: "已打开「声明原创」弹窗，但未找到确认按钮，请手动完成声明",
        selectorUsed: ".declare-original-dialog",
      },
    };
  }

  if (confirmBtn.disabled || confirmBtn.classList.contains("weui-desktop-btn_disabled")) {
    return {
      handled: true,
      result: {
        status: "warning",
        message: "已打开「声明原创」弹窗，但协议勾选未解锁确认按钮，请手动完成声明",
        selectorUsed: ".declare-original-dialog",
      },
    };
  }

  confirmBtn.click();

  const closeDeadline = Date.now() + (fast ? 100 : 2500);
  while (Date.now() < closeDeadline) {
    await sleep(fast ? 15 : 80);
    if (!isDialogWrpVisible(dialogWrp) && isOuterDeclared()) {
      break;
    }
  }

  if (!isDialogWrpVisible(dialogWrp) || isOuterDeclared()) {
    return {
      handled: true,
      result: {
        status: "success",
        message: "已完成「声明原创」弹窗确认（已勾选协议、已确认声明）",
        selectorUsed: ".declare-original-checkbox -> .declare-original-dialog",
      },
    };
  }

  return {
    handled: true,
    result: {
      status: "warning",
      message: "点击「声明原创」确认按钮后弹窗未关闭，请手动确认",
      selectorUsed: ".declare-original-dialog",
    },
  };
}

/**
 * Live WeChat Channels `添加到合集` (`.post-album-wrap`):
 * - Opens `.post-album-display-wrap` -> `.filter-wrap` -> matches `.option-item .name`
 *   (exact match first, then bidirectional prefix/contains fallback).
 */
async function fillChannelsLiveCollection(
  ctx: FillContext,
  root: QueryRoot,
  targetCollection: string,
): Promise<{
  handled: boolean;
  result?: { status: "success" | "warning"; message: string; selectorUsed?: string };
}> {
  const customCollection = resolveFieldSelectors(PLATFORM_ID, "collection", [], ctx.customSelectors);
  if (customCollection.length > 0) {
    return { handled: false };
  }

  const albumWrap = queryDeep<HTMLElement>(".post-album-wrap", root);
  const trigger =
    albumWrap?.querySelector<HTMLElement>(".post-album-display-wrap") ??
    albumWrap?.querySelector<HTMLElement>(".post-album-display");
  if (!albumWrap || !trigger || !isElementVisible(trigger)) {
    return { handled: false };
  }

  const fast = isDomEngineFastMode();
  const targetNorm = normalizeText(targetCollection);

  // Check if already selected
  const existingSelected = normalizeText(
    albumWrap.querySelector(".collection-text span, .collection-text")?.textContent,
  );
  if (existingSelected && existingSelected === targetNorm) {
    return {
      handled: true,
      result: {
        status: "success",
        message: `已选择合集：${existingSelected}`,
        selectorUsed: ".post-album-wrap .post-album-display-wrap",
      },
    };
  }

  const filterWrap = albumWrap.querySelector<HTMLElement>(".filter-wrap");
  const isFilterOpen = () => Boolean(filterWrap && isDialogWrpVisible(filterWrap));

  if (!isFilterOpen()) {
    trigger.click();
    const openDeadline = Date.now() + (fast ? 80 : 1200);
    while (Date.now() < openDeadline) {
      await sleep(fast ? 15 : 60);
      if (isFilterOpen() && albumWrap.querySelectorAll(".option-item").length > 0) {
        break;
      }
    }
  }

  const options = Array.from(albumWrap.querySelectorAll<HTMLElement>(".option-item"));
  const getOptionName = (item: HTMLElement) =>
    normalizeText(item.querySelector(".name")?.textContent ?? item.textContent);

  const matched =
    options.find((item) => getOptionName(item) === targetNorm) ??
    options.find((item) => {
      const name = getOptionName(item);
      return Boolean(name) && (name.includes(targetNorm) || targetNorm.includes(name));
    });

  if (matched) {
    const pickedName = getOptionName(matched);
    matched.click();
    const closeDeadline = Date.now() + (fast ? 60 : 800);
    while (Date.now() < closeDeadline) {
      await sleep(fast ? 12 : 60);
      if (!isFilterOpen()) break;
    }
    return {
      handled: true,
      result: {
        status: "success",
        message: `已选择合集：${pickedName}`,
        selectorUsed: ".post-album-wrap .option-item",
      },
    };
  }

  // Close dropdown cleanly if target collection doesn't exist
  if (isFilterOpen()) {
    trigger.click();
    await sleep(fast ? 10 : 120);
  }
  const available = options.map(getOptionName).filter(Boolean);
  return {
    handled: true,
    result: {
      status: "warning",
      message:
        available.length > 0
          ? `未找到合集「${targetCollection}」（当前视频号合集：${available.join("、")}）`
          : `未找到合集「${targetCollection}」（请先在视频号创建对应合集）`,
      selectorUsed: ".post-album-wrap",
    },
  };
}

async function findOrientationFileInput(
  doc: Document,
  orientation: "portrait" | "landscape",
): Promise<{ input: HTMLInputElement; selector: string } | null> {
  const selectors =
    orientation === "portrait"
      ? [
          'input[type="file"][data-orientation="portrait"]',
          'input[type="file"][data-cover-type="portrait"]',
          '[data-orientation="portrait"] input[type="file"]',
          '[class*="portrait"] input[type="file"]',
          '[class*="vertical-cover"] input[type="file"]',
          '[class*="cover-3-4"] input[type="file"]',
        ]
      : [
          'input[type="file"][data-orientation="landscape"]',
          'input[type="file"][data-cover-type="landscape"]',
          '[data-orientation="landscape"] input[type="file"]',
          '[class*="landscape"] input[type="file"]',
          '[class*="horizontal-cover"] input[type="file"]',
          '[class*="cover-16-9"] input[type="file"]',
        ];

  const match = await waitForElementWithSelector<HTMLInputElement>(selectors, {
    root: doc,
    timeoutMs: 120,
    visibleOnly: false,
  });
  if (match) {
    return { input: match.element, selector: match.selector };
  }

  const labelKeywords =
    orientation === "portrait"
      ? ["竖版封面", "3:4封面", "竖屏封面", "3:4"]
      : ["横版封面", "16:9封面", "横屏封面", "16:9"];
  const byLabel = findInputByLabel(labelKeywords, 'input[type="file"]', doc);
  if (byLabel && byLabel.tagName === "INPUT") {
    return {
      input: byLabel as HTMLInputElement,
      selector: `label:${labelKeywords[0]}`,
    };
  }

  return null;
}

async function uploadSingleChannelsCoverSlot(
  doc: Document,
  inputEl: HTMLInputElement,
  asset: BinaryAssetPayload,
): Promise<{ ok: boolean; confirmed: boolean }> {
  const ok = injectFileToInput(inputEl, asset.bytes, asset.fileName, asset.mimeType);
  if (!ok) return { ok: false, confirmed: false };
  await humanDelay(60, 120);
  const confirmed = await handleCropConfirmModal(["确认", "完成", "确定"], 450, doc);
  return { ok: true, confirmed };
}

export const channelsAdapter: PlatformAdapter = {
  id: PLATFORM_ID,
  name: PLATFORM_RULES.channels.name,

  matchUrl(url: string): boolean {
    return PLATFORM_RULES.channels.urlPatterns.some((pattern) => pattern.test(url));
  },

  async fill(ctx: FillContext): Promise<FillReport> {
    const startedAt = new Date().toISOString();
    const doc = getRootDocument(ctx);
    const root = getChannelsRoot(doc);
    const tagPlacement = ctx.options.tagPlacement ?? "append_newline";
    const resolved = resolvePlatformPayload(ctx.work, PLATFORM_ID, { tagPlacement });
    const steps: FillStepResult[] = [];
    let sharedEditorEl: HTMLElement | null = null;
    let sharedEditorSelector: string | undefined;

    const executeStep = async (
      step: string,
      label: string,
      fn: Parameters<typeof runStep>[2],
    ) => {
      const res = await runStep(step, label, fn, ctx.onStepProgress);
      steps.push(res);
      return res;
    };

    // 1. Optional small video direct upload (skip if page already has a video to prevent wiping on re-fill!)
    let injectedVideoThisRun = false;
    if (ctx.options.uploadVideoSmallOnly) {
      const vidStep = await executeStep("video", "上传视频文件", async () => {
        if (hasLiveChannelsShell(doc, root) && hasExistingChannelsVideo(root)) {
          return {
            status: "skipped",
            message: "页面已存在视频文件，已跳过重复上传（避免覆盖）",
          };
        }
        return fillSmallVideoUpload(PLATFORM_ID, ctx);
      });
      injectedVideoThisRun = vidStep.status === "success";
    }

    const runCoverStep = async (waitedAfterVideo: boolean) => {
      await executeStep("cover", "上传封面（竖版 3:4 & 分享卡片 4:3）", async () => {
        // Live WeChat Channels Wujie dual-card cover flow
        const liveRes = await fillChannelsLiveDualCover(ctx, doc, root, waitedAfterVideo);
        if (liveRes.handled && liveRes.result) {
          return liveRes.result;
        }

        if (!ctx.options.uploadCover) {
          return { status: "skipped", message: "已跳过封面上传" };
        }

        const portraitAsset = ctx.portraitCoverAsset ?? ctx.coverAsset ?? null;
        const landscapeAsset = ctx.fourByThreeCoverAsset ?? ctx.landscapeCoverAsset ?? null;

        if (!portraitAsset && !landscapeAsset) {
          return {
            status: "warning",
            message: "未提供视频号封面素材，请在桌面端设置封面后重试",
          };
        }

        if (ctx.customSelectors?.coverInput) {
          return fillCoverUpload({
            platform: PLATFORM_ID,
            ctx,
            asset: portraitAsset ?? landscapeAsset,
            triggerTexts: ["更换封面", "上传封面", "编辑封面", "设置封面"],
            confirmTexts: ["确认", "完成", "确定"],
            labelPrefix: "视频号封面",
          });
        }

        // Legacy dual-slot fallback (for synthetic unit test DOMs)
        let portraitSlot = await findOrientationFileInput(doc, "portrait");
        let landscapeSlot = await findOrientationFileInput(doc, "landscape");

        if (!portraitSlot && !landscapeSlot) {
          const allImageInputs = queryAllDeep<HTMLInputElement>(
            'input[type="file"][accept*="image"]',
            doc,
          );
          if (allImageInputs.length >= 2) {
            portraitSlot = {
              input: allImageInputs[0],
              selector: 'input[type="file"][accept*="image"]:nth(0)',
            };
            landscapeSlot = {
              input: allImageInputs[1],
              selector: 'input[type="file"][accept*="image"]:nth(1)',
            };
          }
        }

        if (portraitSlot && landscapeSlot && portraitSlot.input !== landscapeSlot.input) {
          const uploadedLabels: string[] = [];
          const usedSelectors: string[] = [];
          let anyConfirmed = false;

          if (portraitAsset) {
            const res = await uploadSingleChannelsCoverSlot(
              doc,
              portraitSlot.input,
              portraitAsset,
            );
            if (res.ok) {
              uploadedLabels.push(`竖版 3:4 (${portraitAsset.fileName})`);
              usedSelectors.push(portraitSlot.selector);
              anyConfirmed = anyConfirmed || res.confirmed;
            }
          }

          if (landscapeAsset) {
            const res = await uploadSingleChannelsCoverSlot(
              doc,
              landscapeSlot.input,
              landscapeAsset,
            );
            if (res.ok) {
              uploadedLabels.push(`横版 (${landscapeAsset.fileName})`);
              usedSelectors.push(landscapeSlot.selector);
              anyConfirmed = anyConfirmed || res.confirmed;
            }
          }

          if (uploadedLabels.length > 0) {
            return {
              status: "success",
              message: anyConfirmed
                ? `已上传双槽位封面：${uploadedLabels.join(" + ")}，并自动确认裁剪`
                : `已上传封面：${uploadedLabels.join(" + ")}`,
              selectorUsed: usedSelectors.join(", "),
            };
          }
        }

        const primaryAsset = portraitAsset ?? landscapeAsset;
        return fillCoverUpload({
          platform: PLATFORM_ID,
          ctx,
          asset: primaryAsset,
          triggerTexts: ["更换封面", "上传封面", "编辑封面", "竖版封面", "设置封面"],
          defaultInputSelectors: [
            '[class*="cover"] input[type="file"][accept*="image"]',
            'input[type="file"][accept*="image"]',
            'input[type="file"][accept*=".jpg"]',
            'input[type="file"][accept*=".png"]',
          ],
          defaultTriggerSelectors: [
            '[class*="cover-edit"]',
            '[class*="change-cover"]',
            '[class*="upload-cover"]',
            '[class*="cover"] button',
          ],
          confirmTexts: ["确认", "完成", "确定"],
          labelPrefix: "视频号封面",
        });
      });
    };

    // If video was JUST injected on live WeChat Channels and cover preview cards aren't mounted yet,
    // defer cover upload until AFTER filling description/tags/shortTitle/original/collection so the
    // video upload gets ~8+ extra seconds to finish generating `.cover-preview-wrap` in parallel!
    const deferCoverAfterMetadata =
      injectedVideoThisRun && hasLiveChannelsShell(doc, root) && !isLiveCoverPreviewReady(root);

    if (!deferCoverAfterMetadata) {
      await runCoverStep(false);
    }

    // 3. Video description (max 1000 chars)
    await executeStep("description", "填充视频描述", async () => {
      if (!ctx.options.fillDescription) {
        return { status: "skipped", message: "已跳过视频描述填充" };
      }
      if (!resolved.description) {
        return { status: "skipped", message: "视频描述为空" };
      }

      const match = await findControl<HTMLElement>({
        platform: PLATFORM_ID,
        fieldKey: "description",
        defaultSelectors: CHANNELS_EDITOR_SELECTORS,
        labelKeywords: ["视频描述", "描述", "添加描述"],
        labelInputSelector: RICH_EDITOR_SELECTOR,
        customSelectors: ctx.customSelectors,
        doc,
        timeoutMs: 500,
      });

      if (!match) {
        return {
          status: "warning",
          message: "未找到视频号描述编辑区（可在设置中配置 channels.description 选择器）",
        };
      }

      sharedEditorEl = match.element;
      sharedEditorSelector = match.selector;
      setRichTextValue(match.element, resolved.description);
      return {
        status: "success",
        message: `已填入视频描述（${countGraphemes(resolved.description)} 字）`,
        selectorUsed: match.selector,
      };
    });

    // 4. #Topic tags
    await executeStep("tags", "添加 #话题 标签", async () => {
      if (!ctx.options.fillTags) {
        return { status: "skipped", message: "已跳过话题标签" };
      }
      if (resolved.tags.length === 0) {
        return { status: "skipped", message: "未配置话题标签" };
      }

      let targetEl: HTMLElement | null = null;
      let selectorUsed: string | undefined;

      if (ctx.customSelectors?.tags) {
        const customMatch = await findControl<HTMLElement>({
          platform: PLATFORM_ID,
          fieldKey: "tags",
          defaultSelectors: [],
          customSelectors: ctx.customSelectors,
          doc,
          timeoutMs: 300,
        });
        if (customMatch) {
          targetEl = customMatch.element;
          selectorUsed = customMatch.selector;
        }
      }

      if (!targetEl && sharedEditorEl) {
        targetEl = sharedEditorEl;
        selectorUsed = sharedEditorSelector;
      }

      if (!targetEl) {
        const editorMatch = await findControl<HTMLElement>({
          platform: PLATFORM_ID,
          fieldKey: ["tags", "description"],
          defaultSelectors: CHANNELS_EDITOR_SELECTORS,
          labelKeywords: ["视频描述", "描述", "话题"],
          labelInputSelector: RICH_EDITOR_SELECTOR,
          customSelectors: ctx.customSelectors,
          doc,
          timeoutMs: 400,
        });
        if (editorMatch) {
          targetEl = editorMatch.element;
          selectorUsed = editorMatch.selector;
        }
      }

      if (!targetEl) {
        return {
          status: "warning",
          message: `未找到视频号描述/话题编辑区，建议手动添加：${resolved.hashtagsText}`,
        };
      }

      const added = await inputSequentialTags(targetEl, resolved.tags, {
        trigger: "dropdown",
        prefixHash: true,
        maxTags: 10,
        placement: tagPlacement,
        dropdownItemSelector:
          '[class*="topic-item"], [class*="tag-item"], [role="option"], [class*="suggest"] li, [class*="dropdown"] li',
        root: doc,
      });

      return {
        status: "success",
        message: `已依次添加 ${added} 个 #话题 标签`,
        selectorUsed,
      };
    });

    // 5. Short title (6-16 chars validated!)
    await executeStep("shortTitle", "填充短标题 (6-16字)", async () => {
      if (!ctx.options.fillTitle) {
        return { status: "skipped", message: "已跳过短标题填充" };
      }

      const rawShortTitle =
        ctx.work.platforms.channels.shortTitleOverride?.trim() ||
        ctx.work.common.shortTitle.trim() ||
        ctx.work.common.title.trim();

      if (!rawShortTitle) {
        return { status: "warning", message: "短标题为空（微信视频号建议 6-16 字）" };
      }

      const safeShortTitle = truncateGraphemes(
        resolved.shortTitle || rawShortTitle,
        16,
      ).value;
      const rawLen = countGraphemes(rawShortTitle);
      const finalLen = countGraphemes(safeShortTitle);

      const match = await findControl<HTMLInputElement>({
        platform: PLATFORM_ID,
        fieldKey: ["shortTitle", "title"],
        defaultSelectors: [
          'input[placeholder*="概括视频主要内容"]',
          'input[placeholder*="短标题"]',
          ".post-short-title-wrap input",
          ".short-title-wrap input",
          ".short-title input",
          '[class*="short-title"] input',
        ],
        labelKeywords: ["短标题"],
        labelInputSelector: TEXT_INPUT_SELECTOR,
        customSelectors: ctx.customSelectors,
        doc,
        timeoutMs: 500,
      });

      if (!match) {
        return {
          status: "warning",
          message: "未找到视频号短标题输入框（可在设置中配置 channels.shortTitle 选择器）",
        };
      }

      setNativeInputValue(match.element, safeShortTitle);

      if (finalLen < 6) {
        return {
          status: "warning",
          message: `已填入短标题「${safeShortTitle}」，但仅 ${finalLen} 字（视频号要求 6-16 字，请补充）`,
          selectorUsed: match.selector,
        };
      }

      if (rawLen > 16) {
        return {
          status: "warning",
          message: `原短标题共 ${rawLen} 字，已安全截断至 16 字并填入：${safeShortTitle}`,
          selectorUsed: match.selector,
        };
      }

      return {
        status: "success",
        message: `已填入短标题（${finalLen}/16 字）`,
        selectorUsed: match.selector,
      };
    });

    // 6. Original declaration (live `.declare-original-checkbox` + `.declare-original-dialog`, with legacy fallback)
    await executeStep("original", "设置原创声明（含协议弹窗）", async () => {
      const liveRes = await fillChannelsLiveOriginal(ctx, root, resolved.isOriginal);
      if (liveRes.handled && liveRes.result) {
        return liveRes.result;
      }

      return fillOriginalDeclaration({
        platform: PLATFORM_ID,
        ctx,
        desiredState: resolved.isOriginal,
        labelKeywords: ["声明原创", "原创声明", "原创"],
        defaultSelectors: [
          '[class*="original"] .weui-desktop-form__check',
          '[class*="original"] .weui-desktop-switch',
          '[class*="original"] [role="switch"]',
          '[class*="original-switch"]',
          '[class*="original"] input[type="checkbox"]',
        ],
        originalCategory: resolved.extra.originalCategory as string | undefined,
        platformLabel: "声明原创",
      });
    });

    // 7. Collection (live `.post-album-wrap` -> `.option-item .name`, with legacy fallback)
    await executeStep("collection", "选择合集", async () => {
      if (!ctx.options.fillExtra) {
        return { status: "skipped", message: "已跳过合集选择" };
      }
      if (!resolved.collection) {
        return { status: "skipped", message: "未配置合集" };
      }

      const liveRes = await fillChannelsLiveCollection(ctx, root, resolved.collection);
      if (liveRes.handled && liveRes.result) {
        return liveRes.result;
      }

      const res = await fillSelectOrSearchField({
        platform: PLATFORM_ID,
        fieldKey: "collection",
        labelKeywords: ["添加到合集", "合集", "视频合集"],
        targetValues: [resolved.collection],
        defaultSelectors: [
          ".post-album-wrap .post-album-display-wrap",
          '[class*="collection"] [class*="select"]',
          '[class*="collection-select"]',
        ],
        customSelectors: ctx.customSelectors,
        doc,
      });

      if (!res.ok) {
        return {
          status: "warning",
          message: `未找到合集「${resolved.collection}」`,
          selectorUsed: res.selectorUsed,
        };
      }

      return {
        status: "success",
        message: `已选择合集：${resolved.collection}`,
        selectorUsed: res.selectorUsed,
      };
    });

    // 8. Location (位置)
    await executeStep("location", "设置位置", async () => {
      if (!ctx.options.fillExtra) {
        return { status: "skipped", message: "已跳过位置设置" };
      }
      if (!resolved.location) {
        return { status: "skipped", message: "未配置位置" };
      }

      const res = await fillSelectOrSearchField({
        platform: PLATFORM_ID,
        fieldKey: "location",
        labelKeywords: ["位置", "所在位置", "添加位置"],
        targetValues: [resolved.location],
        defaultSelectors: [
          'input[placeholder*="搜索位置"]',
          'input[placeholder*="位置"]',
          '[class*="location"] input',
          '[class*="position"] input',
        ],
        customSelectors: ctx.customSelectors,
        doc,
        searchable: true,
      });

      if (!res.ok) {
        return {
          status: "warning",
          message: `未找到位置选择器（目标：${resolved.location}）`,
          selectorUsed: res.selectorUsed,
        };
      }

      return {
        status: "success",
        message: res.note
          ? `已设置位置「${resolved.location}」（${res.note}）`
          : `已选择位置：${resolved.location}`,
        selectorUsed: res.selectorUsed,
      };
    });

    // 9. Extended link (扩展链接)
    await executeStep("extLink", "填充扩展链接", async () => {
      if (!ctx.options.fillExtra) {
        return { status: "skipped", message: "已跳过扩展链接" };
      }
      const extLink = resolved.extra.extLink as string | undefined;
      if (!extLink) {
        return { status: "skipped", message: "未配置扩展链接" };
      }

      const match = await findControl<HTMLInputElement>({
        platform: PLATFORM_ID,
        fieldKey: "extLink",
        defaultSelectors: [
          'input[placeholder*="扩展链接"]',
          'input[placeholder*="公众号文章链接"]',
          'input[placeholder*="粘贴链接"]',
          'input[placeholder*="链接"]',
          '[class*="ext-link"] input',
        ],
        labelKeywords: ["扩展链接", "文章链接", "链接"],
        labelInputSelector: TEXT_INPUT_SELECTOR,
        customSelectors: ctx.customSelectors,
        doc,
        timeoutMs: 300,
      });

      if (!match) {
        return {
          status: "warning",
          message: `未找到扩展链接输入框，可手动粘贴：${extLink}`,
        };
      }

      setNativeInputValue(match.element, extLink);
      return {
        status: "success",
        message: `已填入扩展链接：${extLink}`,
        selectorUsed: match.selector,
      };
    });

    // 10. Scheduled publish (定时发表 / 定时发布)
    await executeStep("schedule", "设置定时发表", () =>
      fillScheduleField(PLATFORM_ID, ctx, resolved.scheduledAt, {
        toggleKeywords: ["定时发表", "定时发布"],
      }),
    );

    // Run deferred cover upload after video had time to finish uploading during metadata steps
    if (deferCoverAfterMetadata) {
      await runCoverStep(true);
    }

    return buildFillReport(ctx.work.id, PLATFORM_ID, startedAt, steps);
  },
};
