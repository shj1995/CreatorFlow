import {
  countGraphemes,
  PLATFORM_RULES,
  resolvePlatformPayload,
  truncateGraphemes,
  type BinaryAssetPayload,
  type Chapter,
  type FillContext,
  type FillReport,
  type FillStepResult,
  type PlatformAdapter,
  type TagPlacement,
} from "@creatorflow/shared";
import {
  humanDelay,
  injectFileToInput,
  inputSequentialTags,
  isDomEngineFastMode,
  isElementVisible,
  normalizeText,
  queryAllDeep,
  queryDeep,
  runStep,
  setNativeInputValue,
  setRichTextValue,
  sleep,
  waitForElement,
  type StepCallbackReturn,
} from "../core/dom-engine";
import {
  buildFillReport,
  fillChaptersSection,
  fillCoverUpload,
  fillOriginalDeclaration,
  fillScheduleField,
  fillSelectOrSearchField,
  fillSmallVideoUpload,
  fillToggleSetting,
  fillVisibilitySetting,
  findControl,
  getRootDocument,
  measureImageDifference,
  probeImageOrientation,
  probeImageSize,
  readPreviewImageSrc,
  RICH_EDITOR_SELECTOR,
  TEXT_INPUT_SELECTOR,
} from "./shared";

const PLATFORM_ID = "douyin" as const;
const DOUYIN_MAX_TAGS = 5;

const DOUYIN_EDITOR_SELECTORS = [
  '.zone-container[contenteditable="true"]',
  '.zone-container [contenteditable="true"]',
  '.zone-container',
  '.ProseMirror[contenteditable="true"]',
  '.public-DraftEditor-content[contenteditable="true"]',
  '[data-placeholder*="添加作品简介"]',
  '[placeholder*="添加作品简介"]',
  'textarea[placeholder*="添加作品简介"]',
  '[aria-placeholder*="添加作品简介"]',
  '[contenteditable="true"]',
];

function parseChapterTime(timeStr: string): number {
  const parts = timeStr
    .trim()
    .split(":")
    .map((p) => parseInt(p.trim(), 10) || 0);
  if (parts.length === 3) {
    return Math.max(0, parts[0] * 3600 + parts[1] * 60 + Math.min(59, Math.max(0, parts[2])));
  }
  const min = Math.max(0, parts[0] ?? 0);
  const sec = Math.max(0, Math.min(59, parts[1] ?? 0));
  return min * 60 + sec;
}

function formatDouyinTime(totalSecs: number, includeHours: boolean): string {
  const safe = Math.max(0, Math.floor(totalSecs));
  if (includeHours) {
    const h = Math.floor(safe / 3600);
    const m = Math.floor((safe % 3600) / 60);
    const s = safe % 60;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/**
 * Truncates text cleanly on grapheme boundaries so BOTH grapheme count AND UTF-16 `.length`
 * stay <= `maxLen`. Douyin's chapter title (`0/12`) & description (`0/100`) count UTF-16 `.length`
 * and disable the confirm button if `.length > limit` (e.g. emoji = 2 UTF-16 units).
 */
function truncateUtf16Safe(text: string, maxLen: number): { value: string; truncated: boolean } {
  let res = truncateGraphemes(text, maxLen).value;
  let truncated = res !== text;
  while (res.length > maxLen) {
    const nextGraphemes = Math.max(0, countGraphemes(res) - 1);
    res = truncateGraphemes(res, nextGraphemes).value;
    truncated = true;
    if (nextGraphemes === 0) break;
  }
  return { value: res, truncated };
}

function takeTopUniqueTags(tags: string[], limit: number): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of tags) {
    const clean = raw.replace(/^#+/, "").trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= limit) break;
  }
  return out;
}

function isBtnDisabled(el: HTMLElement | null | undefined): boolean {
  if (!el) return true;
  if ((el as HTMLButtonElement).disabled) return true;
  if (el.getAttribute("aria-disabled") === "true") return true;
  const cls = typeof el.className === "string" ? el.className : "";
  return /(^|\s|[-_])disabled(\s|[-_]|$)/i.test(cls);
}

/**
 * Dedicated handler for Douyin's live `.content-upload-new` dual-cover modal (`.dy-creator-content-modal-body`):
 * - Uses 4:3 cover (`fourByThreeCoverAsset`, fallback `landscapeCoverAsset`) for `横封面4:3`,
 *   and 3:4 cover (`portraitCoverAsset`) for `竖封面3:4`.
 * - Avoids the hidden paid-video `商品封面` file input and the AI-cover reference upload input.
 * - Handles BOTH Douyin modal modes seamlessly:
 *   - Fresh mode (`选择封面`): 2-step wizard with `设置竖封面` button/tab inside the same modal.
 *   - Edit mode (`编辑封面`): single-cover modal with only `取消` + `完成` (closes first modal, then opens `竖封面3:4` modal!).
 * Returns `null` when `.content-upload-new [class*="coverControl-"]` is absent so legacy/test DOMs fall back cleanly.
 */
async function fillDouyinCoverModal(ctx: FillContext, doc: Document): Promise<StepCallbackReturn | null> {
  if (!ctx.options.uploadCover) {
    return { status: "skipped", message: "已跳过封面上传" };
  }

  const queryCoverCards = () =>
    queryAllDeep<HTMLElement>(
      '.content-upload-new [class*="coverControl-"], [class*="coverControl-"]',
      doc,
    ).filter((el) => isElementVisible(el) && !el.closest('[class*="payVideo"]'));

  const initialCards = queryCoverCards();
  if (initialCards.length === 0) {
    return null;
  }

  // Douyin uses slot #1 (4:3) + slot #3 (3:4); gracefully falls back to 16:9 when 4:3 is unset
  const horizAsset: BinaryAssetPayload | null =
    ctx.fourByThreeCoverAsset ?? ctx.landscapeCoverAsset ?? null;
  const horizLabel = ctx.fourByThreeCoverAsset ? "横封面4:3" : "横封面4:3(16:9回退)";
  const portraitAsset: BinaryAssetPayload | null = ctx.portraitCoverAsset ?? null;
  const singleFallback: BinaryAssetPayload | null = ctx.coverAsset ?? portraitAsset ?? horizAsset;

  if (!horizAsset && !portraitAsset && !singleFallback) {
    return { status: "skipped", message: "未配置封面图片" };
  }

  const fast = isDomEngineFastMode();

  const findCardTrigger = (kind: "horiz" | "vert"): HTMLElement | null => {
    const cards = queryCoverCards();
    const card =
      kind === "horiz"
        ? (cards.find((c) => normalizeText(c.textContent).includes("横封面")) ?? cards[0])
        : (cards.find((c) => normalizeText(c.textContent).includes("竖封面")) ?? cards[1] ?? cards[0]);
    if (!card) return null;
    return card.querySelector<HTMLElement>('[class*="cover-"]') ?? card;
  };

  const findCoverFileInput = (
    modalBody: HTMLElement,
    avoid?: HTMLInputElement | null,
  ): HTMLInputElement | null => {
    const scoped = queryAllDeep<HTMLInputElement>(
      '[class*="selectArea-"] input.semi-upload-hidden-input, [class*="selectArea-"] input[type="file"]',
      modalBody,
    );
    if (avoid) {
      // Step 2 of the wizard: step 1's selectArea can stay mounted (hidden) next to step 2's.
      // Prefer an input that is NOT step 1's and sits in a visible selectArea.
      const fresh = scoped.filter((i) => {
        if (i === avoid) return false;
        const area = i.closest<HTMLElement>('[class*="selectArea-"]');
        return !area || isElementVisible(area);
      });
      const freshPrimary = fresh.find((i) => !i.className.includes("replace")) ?? fresh[0];
      if (freshPrimary) return freshPrimary;
    }
    const primary = scoped.find((i) => !i.className.includes("replace")) ?? scoped[0];
    if (primary) return primary;
    // Fallback: match the upload container containing "点击上传文件" (never the AI reference upload!)
    const all = queryAllDeep<HTMLInputElement>('input[type="file"][accept*="image"]', modalBody);
    return (
      all.find((i) => normalizeText(i.parentElement?.textContent).includes("上传文件")) ??
      all[all.length - 1] ??
      null
    );
  };

  const findModalButton = (modalBody: HTMLElement, label: string): HTMLButtonElement | null =>
    queryAllDeep<HTMLButtonElement>("button", modalBody).find(
      (b) => isElementVisible(b) && normalizeText(b.textContent) === label,
    ) ?? null;

  const findModalStep = (modalBody: HTMLElement, label: string): HTMLElement | null =>
    queryAllDeep<HTMLElement>('[class*="steps-"] [class*="step-"]', modalBody).find(
      (s) => isElementVisible(s) && normalizeText(s.textContent) === label,
    ) ?? null;

  const openCoverModal = async (kind: "horiz" | "vert"): Promise<HTMLElement | null> => {
    const trigger = findCardTrigger(kind);
    if (!trigger) return null;
    trigger.click();
    return waitForElement<HTMLElement>(".dy-creator-content-modal-body", {
      root: doc,
      timeoutMs: fast ? 250 : 2500,
      visibleOnly: true,
    });
  };

  /** Spinner / upload-progress shown around the cover upload area while Douyin processes it. */
  const isUploadAreaBusy = (scope: HTMLElement): boolean =>
    queryAllDeep<HTMLElement>(
      '.semi-spin-spinning, [class*="uploading"], [class*="loading-"], [class*="-loading"]',
      scope,
    ).some((el) => isElementVisible(el));

  /**
   * `slow` is used for the redo after a failed check: the first attempt most likely moved on
   * before Douyin had applied the image.
   */
  const waitAndInject = async (
    modalBody: HTMLElement,
    asset: BinaryAssetPayload,
    avoid?: HTMLInputElement | null,
    slow = false,
  ): Promise<HTMLInputElement | null> => {
    const deadline = Date.now() + (fast ? 150 : 1500);
    let input = findCoverFileInput(modalBody, avoid);
    while (!input && Date.now() < deadline) {
      await sleep(fast ? 15 : 80);
      input = findCoverFileInput(modalBody, avoid);
    }
    if (!input) return null;
    const scope =
      input.closest<HTMLElement>('[class*="selectArea-"]')?.parentElement ?? modalBody;
    // A loader that is already showing before the upload is unrelated to it: don't wait on it.
    const busyBefore = isUploadAreaBusy(scope);
    const ok = injectFileToInput(input, asset.bytes, asset.fileName, asset.mimeType);
    if (!ok) return null;
    // Give Fabric.js cover canvas time to decode & render image before switching steps or
    // clicking 完成, then keep waiting while the upload area still shows a spinner: moving on
    // mid-upload makes Douyin keep the auto-picked video frame for this cover.
    await sleep(fast ? 30 : slow ? 2500 : 1200);
    if (!busyBefore) {
      const busyDeadline = Date.now() + (fast ? 50 : 6000);
      while (isUploadAreaBusy(scope) && Date.now() < busyDeadline) {
        await sleep(fast ? 10 : 150);
      }
    }
    return input;
  };

  /** Waits until the wizard's `设置竖封面` control is clickable (it stays disabled while step 1 uploads). */
  const waitForNextStepEnabled = async (
    modalBody: HTMLElement,
    fallback: HTMLElement,
  ): Promise<HTMLElement> => {
    const deadline = Date.now() + (fast ? 100 : 8000);
    for (;;) {
      const current =
        findModalButton(modalBody, "设置竖封面") ?? findModalStep(modalBody, "设置竖封面") ?? fallback;
      if (!isBtnDisabled(current) || Date.now() >= deadline) return current;
      await sleep(fast ? 10 : 150);
    }
  };

  /**
   * After clicking `设置竖封面`, wait until the wizard has really switched to step 2 before
   * injecting the 3:4 file (otherwise it lands in step 1's still-mounted upload area and the
   * vertical cover stays auto-derived from the landscape image).
   */
  const waitForVerticalStep = async (
    modalBody: HTMLElement,
    step1Input: HTMLInputElement | null,
  ): Promise<void> => {
    const isActiveStep = (el: HTMLElement | null): boolean => {
      if (!el) return false;
      const node = el.closest<HTMLElement>('[class*="step-"]') ?? el;
      const cls = typeof node.className === "string" ? node.className : "";
      return (
        /(active|current|process|selected)/i.test(cls) ||
        node.getAttribute("aria-current") === "step" ||
        node.getAttribute("aria-selected") === "true"
      );
    };
    const deadline = Date.now() + (fast ? 30 : 3000);
    while (Date.now() < deadline) {
      if (!modalBody.isConnected) return;
      const btn = findModalButton(modalBody, "设置竖封面");
      if (!btn || isBtnDisabled(btn)) break;
      if (isActiveStep(findModalStep(modalBody, "设置竖封面"))) break;
      const current = findCoverFileInput(modalBody, step1Input);
      if (current && current !== step1Input) break;
      await sleep(fast ? 10 : 100);
    }
    await sleep(fast ? 10 : 400);
  };

  /** Finds the visible cover card (横封面 / 竖封面) on the upload page. */
  const findCard = (kind: "horiz" | "vert"): HTMLElement | null => {
    const cards = queryCoverCards();
    return kind === "horiz"
      ? (cards.find((c) => normalizeText(c.textContent).includes("横封面")) ?? cards[0] ?? null)
      : (cards.find((c) => normalizeText(c.textContent).includes("竖封面")) ?? cards[1] ?? null);
  };

  /**
   * Checks what the 竖封面3:4 card actually shows after the modal closed:
   * - "bad": shows the same image as the horizontal card, or a landscape image
   * - "ok": shows a portrait image
   * - "unknown": no preview image / could not decode it (never triggers a retry)
   */
  const verifyVerticalCard = async (): Promise<"ok" | "bad" | "unknown"> => {
    const vCard = findCard("vert");
    const hCard = findCard("horiz");
    const vSrc = readPreviewImageSrc(vCard);
    if (!vSrc) return "unknown";
    const hSrc = hCard && hCard !== vCard ? readPreviewImageSrc(hCard) : "";
    if (hSrc && hSrc === vSrc) return "bad";
    const orientation = await probeImageOrientation(vSrc, doc, fast ? 20 : 4000);
    if (orientation === "landscape") return "bad";
    if (orientation === "portrait") return "ok";
    return "unknown";
  };

  const clickFinishAndWaitClose = async (modalBody: HTMLElement): Promise<boolean> => {
    const finishDeadline = Date.now() + (fast ? 200 : 2500);
    let clickedFinish = false;
    while (Date.now() < finishDeadline) {
      const finishBtn = findModalButton(modalBody, "完成");
      if (finishBtn && !isBtnDisabled(finishBtn)) {
        finishBtn.click();
        clickedFinish = true;
        break;
      }
      await sleep(fast ? 20 : 120);
    }
    if (!clickedFinish) return false;

    // Uploading full-res covers to Douyin TOS can take 5–12s
    const closeDeadline = Date.now() + (fast ? 150 : 15000);
    while (Date.now() < closeDeadline) {
      if (!modalBody.isConnected || !isElementVisible(modalBody)) {
        return true;
      }
      await sleep(fast ? 15 : 150);
    }
    return false;
  };

  /**
   * Checks what the 横封面4:3 card shows after the modal closed (only when a real 4:3 cover was
   * uploaded; a 16:9 fallback is expected to look different):
   * - pixels readable: "ok" when they match the uploaded 4:3 image, else "bad"
   * - pixels not readable: "bad" when the card still shows the pre-upload image or a 16:9-ish /
   *   portrait picture (Douyin kept its auto-picked frame of the 16:9 video), "ok" for ~4:3
   * - "unknown": no preview / cannot decode (never triggers a retry)
   */
  const verifyHorizontalCard = async (
    initialSrc: string,
  ): Promise<"ok" | "bad" | "unknown"> => {
    const expected = ctx.fourByThreeCoverAsset;
    if (!expected) return "unknown";
    const hCard = findCard("horiz");
    const vCard = findCard("vert");
    if (!hCard || hCard === vCard) return "unknown";
    const hSrc = readPreviewImageSrc(hCard);
    if (!hSrc) return "unknown";
    const timeout = fast ? 20 : 4000;
    const diff = await measureImageDifference(hSrc, expected, doc, timeout);
    if (diff !== null) return diff <= 20 ? "ok" : "bad";
    if (initialSrc && hSrc === initialSrc) return "bad";
    const size = await probeImageSize(hSrc, doc, timeout);
    if (!size) return "unknown";
    const ratio = size.width / size.height;
    return ratio > 1.55 || ratio < 1.15 ? "bad" : "ok";
  };

  const wantBoth = Boolean(horizAsset && portraitAsset);
  const startWithHoriz = wantBoth || Boolean(horizAsset && !portraitAsset);

  /** Uploads every configured cover through `modalBody` (and the vertical card in edit mode). */
  const uploadThroughModal = async (
    modalBody: HTMLElement,
    slow: boolean,
  ): Promise<{ labels: string[]; closed: boolean }> => {
    const labels: string[] = [];
    let closed = true;

    if (wantBoth && horizAsset && portraitAsset) {
      // Step 1: 横封面 (4:3 preferred, 16:9 fallback)
      const okH = await waitAndInject(modalBody, horizAsset, undefined, slow);
      if (okH) labels.push(`${horizLabel}(${horizAsset.fileName})`);

      // Check if we're in Fresh 2-step wizard mode (`设置竖封面` button/tab exists) OR Edit single-cover mode!
      const nextStepBtn =
        findModalButton(modalBody, "设置竖封面") ?? findModalStep(modalBody, "设置竖封面");

      if (nextStepBtn) {
        // Mode A: 2-step wizard in the same modal. `设置竖封面` stays disabled while step 1 is
        // still processing; a click then is ignored and the 3:4 file would land in step 1.
        (await waitForNextStepEnabled(modalBody, nextStepBtn)).click();
        await waitForVerticalStep(modalBody, okH);
        const okV = await waitAndInject(modalBody, portraitAsset, okH, slow);
        if (okV) labels.push(`竖封面3:4(${portraitAsset.fileName})`);
        closed = await clickFinishAndWaitClose(modalBody);
      } else {
        // Mode B: Edit mode (`编辑封面`) — single-cover modal! Save & close horizontal first, then open vertical card!
        const closedH = await clickFinishAndWaitClose(modalBody);
        if (!closedH) {
          closed = false;
        } else {
          await sleep(fast ? 25 : 400);
          const vertModal = await openCoverModal("vert");
          if (vertModal) {
            const okV = await waitAndInject(vertModal, portraitAsset, undefined, slow);
            if (okV) labels.push(`竖封面3:4(${portraitAsset.fileName})`);
            closed = await clickFinishAndWaitClose(vertModal);
          } else {
            closed = false;
          }
        }
      }
    } else {
      const asset = (startWithHoriz ? horizAsset : portraitAsset) ?? singleFallback!;
      const ok = await waitAndInject(modalBody, asset, undefined, slow);
      if (ok) {
        labels.push(`${startWithHoriz ? horizLabel : "竖封面3:4"}(${asset.fileName})`);
      }
      if (labels.length > 0) {
        closed = await clickFinishAndWaitClose(modalBody);
      }
    }
    return { labels, closed };
  };

  const initialHorizSrc = readPreviewImageSrc(findCard("horiz"));
  const modalBody = await openCoverModal(startWithHoriz ? "horiz" : "vert");
  if (!modalBody) {
    return null;
  }

  const firstRun = await uploadThroughModal(modalBody, false);
  const uploadedLabels = firstRun.labels;
  let allClosed = firstRun.closed;

  if (uploadedLabels.length === 0) {
    return {
      status: "warning",
      message: "已打开抖音封面设置弹窗，但未找到封面上传控件（[class*=\"selectArea-\"] input[type=\"file\"]）",
      selectorUsed: ".dy-creator-content-modal-body",
    };
  }

  const missingVert = wantBoth && !uploadedLabels.some((l) => l.startsWith("竖封面"));

  // Verify the 横封面4:3 card really shows the uploaded 4:3 image. When Douyin did not take the
  // step-1 upload it keeps its auto-picked frame of the (16:9) video there, which looks like the
  // 16:9 cover squeezed into 4:3. Redo the whole modal once, slower; the 竖封面 check below then
  // covers the vertical cover again.
  let horizNote = "";
  const horizUploaded = uploadedLabels.some((l) => l.startsWith("横封面"));
  if (ctx.fourByThreeCoverAsset && horizUploaded && allClosed) {
    await sleep(fast ? 10 : 800);
    let verdict = await verifyHorizontalCard(initialHorizSrc);
    if (verdict === "bad") {
      const retryModal = await openCoverModal("horiz");
      if (retryModal) {
        const retry = await uploadThroughModal(retryModal, true);
        allClosed = retry.closed;
        if (retry.closed) {
          await sleep(fast ? 10 : 800);
          verdict = await verifyHorizontalCard(initialHorizSrc);
        }
      }
      horizNote =
        verdict === "bad"
          ? "；⚠️ 横封面4:3 卡片显示的仍不是上传的 4:3 封面（多半是视频截帧），请手动点「横封面」重新上传"
          : "（横封面首次未生效，已自动重传）";
    }
  }

  // Verify the 竖封面3:4 card really shows the portrait image (not the landscape cover squeezed
  // into 3:4). If it doesn't, redo ONLY the vertical cover once through its own card.
  let vertNote = "";
  if (portraitAsset && allClosed && !missingVert) {
    await sleep(fast ? 10 : 800);
    let verdict = await verifyVerticalCard();
    if (verdict === "bad") {
      const vertModal = await openCoverModal("vert");
      if (vertModal) {
        let avoid: HTMLInputElement | null = null;
        const stepBtn =
          findModalButton(vertModal, "设置竖封面") ?? findModalStep(vertModal, "设置竖封面");
        if (stepBtn) {
          avoid = findCoverFileInput(vertModal);
          (await waitForNextStepEnabled(vertModal, stepBtn)).click();
          await waitForVerticalStep(vertModal, avoid);
        }
        const okV = await waitAndInject(vertModal, portraitAsset, avoid, true);
        const closedV = okV ? await clickFinishAndWaitClose(vertModal) : false;
        if (closedV) {
          await sleep(fast ? 10 : 800);
          verdict = await verifyVerticalCard();
        }
      }
      vertNote =
        verdict === "bad"
          ? "；⚠️ 竖封面3:4 卡片仍显示横版图片，请手动点「竖封面」重新上传"
          : "（竖封面首次未生效，已自动重传）";
    }
  }

  const horizStillBad = horizNote.startsWith("；⚠️");
  const vertStillBad = vertNote.startsWith("；⚠️");
  return {
    status: allClosed && !missingVert && !vertStillBad && !horizStillBad ? "success" : "warning",
    message:
      allClosed && !missingVert
        ? `已上传并确认抖音封面：${uploadedLabels.join(" + ")}${horizNote}${vertNote}`
        : `已注入抖音封面（${uploadedLabels.join(" + ")}），${missingVert ? "竖封面未完成，请手动补充" : "弹窗尚未自动关闭，请点击「完成」确认"}`,
    selectorUsed: ".dy-creator-content-modal-body",
  };
}

function stripDouyinZeroWidth(text: string): string {
  return text.replace(/[\u200B\u200C\u200D\uFEFF]/g, "").replace(/\u00A0/g, " ");
}

function getDouyinLastAceLine(editor: HTMLElement): HTMLElement {
  const lines = editor.querySelectorAll<HTMLElement>(".ace-line");
  return lines.length > 0 ? lines[lines.length - 1] : editor;
}

function getDouyinLastLineCleanText(editor: HTMLElement): string {
  return stripDouyinZeroWidth(getDouyinLastAceLine(editor).textContent ?? "");
}

/**
 * Finds the exact collapsed DOM caret point at the very END of the last `.ace-line`
 * inside ByteDance's `editor-kit` (`data-slate-editor="true"`):
 * - Skips `<span data-enter="true">\u200B</span>` sentinels so caret is NEVER placed after `\u200B`.
 * - NEVER descends inside atomic `[data-mention="#"]` pills or `contenteditable="false"` nodes.
 * - On an empty `.ace-line` (or right after a mention pill), anchors at offset 0 of the trailing
 *   enter sentinel's text node so Slate resolves a valid leaf point at the line's end.
 */
function findDouyinEndAnchor(editor: HTMLElement): { container: Node; offset: number } {
  const lastLine = getDouyinLastAceLine(editor);
  let enterSpanFallback: HTMLElement | null = null;

  const findLastEditableIn = (
    container: HTMLElement,
  ): { container: Node; offset: number } | null => {
    const children = container.childNodes;
    const hasElementChild = container.children.length > 0;

    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i];
      if (child.nodeType === Node.COMMENT_NODE) continue;
      if (child.nodeType === Node.TEXT_NODE) {
        const raw = child.textContent ?? "";
        if (raw.length === 0) continue;
        // Skip pretty-printed newline indentation between elements, never real inline spaces
        if (hasElementChild && /[\r\n]/.test(raw) && /^[\r\n\t ]+$/.test(raw)) continue;
        if (/^[\u200B\u200C\u200D\uFEFF]+$/.test(raw)) {
          return { container: child, offset: 0 };
        }
        return { container: child, offset: raw.length };
      }
      if (child.nodeType === Node.ELEMENT_NODE) {
        const el = child as HTMLElement;
        if (el.getAttribute("data-enter") === "true") {
          if (!enterSpanFallback) enterSpanFallback = el;
          continue;
        }
        if (el.hasAttribute("data-mention") || el.getAttribute("contenteditable") === "false") {
          if (
            enterSpanFallback &&
            enterSpanFallback.firstChild &&
            enterSpanFallback.firstChild.nodeType === Node.TEXT_NODE
          ) {
            return { container: enterSpanFallback.firstChild, offset: 0 };
          }
          return { container, offset: i + 1 };
        }
        if (el.tagName === "BR") {
          continue;
        }
        const nested = findLastEditableIn(el);
        if (nested) return nested;
      }
    }
    return null;
  };

  const found = findLastEditableIn(lastLine);
  if (found) return found;

  const fallbackEl = enterSpanFallback as HTMLElement | null;
  if (fallbackEl && fallbackEl.firstChild && fallbackEl.firstChild.nodeType === Node.TEXT_NODE) {
    return { container: fallbackEl.firstChild, offset: 0 };
  }

  return { container: lastLine, offset: lastLine.childNodes.length };
}

function isDouyinCaretAtEnd(editor: HTMLElement): boolean {
  const doc = editor.ownerDocument ?? document;
  const win = doc.defaultView ?? window;
  const sel = win.getSelection?.();
  if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return false;

  const anchor = sel.anchorNode;
  if (!anchor || !editor.contains(anchor)) return false;

  const anchorEl =
    anchor.nodeType === Node.ELEMENT_NODE ? (anchor as Element) : anchor.parentElement;
  if (anchorEl?.closest("[data-mention]")) return false;

  const lastLine = getDouyinLastAceLine(editor);
  if (!lastLine.contains(anchor)) return false;

  try {
    const afterRange = doc.createRange();
    afterRange.setStart(anchor, sel.anchorOffset);
    afterRange.setEnd(lastLine, lastLine.childNodes.length);
    const trailing = afterRange.toString().replace(/[\u200B\u200C\u200D\uFEFF]/g, "");
    return trailing.length === 0;
  } catch {
    return false;
  }
}

function moveDouyinCaretToEnd(editor: HTMLElement): void {
  const doc = editor.ownerDocument ?? document;
  const win = doc.defaultView ?? window;
  editor.focus();

  try {
    const sel = win.getSelection?.();
    if (!sel) return;
    const { container, offset } = findDouyinEndAnchor(editor);
    const range = doc.createRange();
    range.setStart(container, offset);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
    doc.dispatchEvent(new Event("selectionchange"));
  } catch {
    // ignore selection failures in restricted contexts
  }
}

async function ensureDouyinCaretAtEnd(
  editor: HTMLElement,
  fast: boolean,
  forceSync = false,
): Promise<boolean> {
  const doc = editor.ownerDocument ?? document;
  if (!forceSync && doc.activeElement === editor && isDouyinCaretAtEnd(editor)) {
    return true;
  }
  moveDouyinCaretToEnd(editor);
  await sleep(fast ? 10 : 85);
  if (isDouyinCaretAtEnd(editor)) {
    return true;
  }
  moveDouyinCaretToEnd(editor);
  await sleep(fast ? 10 : 60);
  return isDouyinCaretAtEnd(editor);
}

function dispatchDouyinKey(
  editor: HTMLElement,
  key: string,
  code: string,
  keyCode: number,
): void {
  const init: KeyboardEventInit = {
    key,
    code,
    keyCode,
    which: keyCode,
    bubbles: true,
    cancelable: true,
  };
  editor.dispatchEvent(new KeyboardEvent("keydown", init));
  editor.dispatchEvent(new KeyboardEvent("keyup", init));
}

function pasteTextToDouyinEditor(editor: HTMLElement, text: string): boolean {
  if (typeof ClipboardEvent !== "undefined" && typeof DataTransfer !== "undefined") {
    try {
      const dt = new DataTransfer();
      dt.setData("text/plain", text);
      editor.dispatchEvent(
        new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData: dt,
        }),
      );
      return true;
    } catch {
      // fall through
    }
  }
  return setRichTextValue(editor, text, { append: true });
}

function readDouyinMentionPills(editor: HTMLElement): string[] {
  return Array.from(editor.querySelectorAll<HTMLElement>('[data-mention="#"]'))
    .map((el) => normalizeText(el.textContent).replace(/^#+/, "").trim())
    .filter(Boolean);
}

/**
 * Cleanly appends ONE new empty `.ace-line` at the very end of Douyin's `editor-kit`:
 * - ByteDance `editor-kit` frequently ignores a lone synthetic `paste("\n")`, whereas `Enter`
 *   reliably splits the last `.ace-line` once Slate's selection is synced to the line's end.
 * - Verifies after each method that a clean empty `.ace-line` was created so we never emit
 *   duplicate blank lines or splice mid-paragraph.
 */
async function appendDouyinNewlineAtEnd(
  editor: HTMLElement,
  doc: Document,
  fast: boolean,
): Promise<boolean> {
  await ensureDouyinCaretAtEnd(editor, fast, true);

  const linesBefore = editor.querySelectorAll(".ace-line").length;
  const didCreateCleanNewLine = (): boolean => {
    const lines = editor.querySelectorAll<HTMLElement>(".ace-line");
    if (linesBefore > 0) {
      return (
        lines.length > linesBefore &&
        stripDouyinZeroWidth(lines[lines.length - 1].textContent ?? "").trim().length === 0
      );
    }
    return stripDouyinZeroWidth(editor.textContent ?? "").endsWith("\n");
  };

  if (linesBefore > 0 && getDouyinLastLineCleanText(editor).trim().length === 0) {
    return true;
  }

  // 1. Primary: Enter keydown/keyup at verified end of last `.ace-line`
  dispatchDouyinKey(editor, "Enter", "Enter", 13);
  await sleep(fast ? 15 : 95);
  if (didCreateCleanNewLine()) {
    await ensureDouyinCaretAtEnd(editor, fast, true);
    return true;
  }

  // 2. Fallback: execCommand("insertParagraph") if supported
  if (typeof doc.execCommand === "function") {
    try {
      await ensureDouyinCaretAtEnd(editor, fast, true);
      doc.execCommand("insertParagraph", false);
      await sleep(fast ? 15 : 80);
      if (didCreateCleanNewLine()) {
        await ensureDouyinCaretAtEnd(editor, fast, true);
        return true;
      }
    } catch {
      // ignore in restricted contexts
    }
  }

  // 3. Fallback: synthetic paste("\n") (also covers test mocks & editors that split on paste)
  await ensureDouyinCaretAtEnd(editor, fast, true);
  pasteTextToDouyinEditor(editor, "\n");
  await sleep(fast ? 15 : 95);
  const created = didCreateCleanNewLine();
  await ensureDouyinCaretAtEnd(editor, fast, true);
  return created;
}

/**
 * Safely deletes ONLY uncommitted trailing tag text inserted during a failed attempt,
 * verifying the ENTIRE editor returns to `expectedEditorClean` (never touching existing
 * description text or previously committed pills, and refusing retry if uncommitted text
 * remains stranded on a prior `.ace-line`!).
 */
async function cleanupUncommittedTagTail(
  editor: HTMLElement,
  doc: Document,
  expectedPrefix: string,
  expectedEditorClean: string,
  expectedLineCount: number,
  fast: boolean,
): Promise<boolean> {
  const getEditorClean = () => stripDouyinZeroWidth(editor.textContent ?? "");

  if (getEditorClean() === expectedEditorClean) return true;

  // If a failed attempt split off an extra empty `.ace-line`, collapse it first
  if (expectedLineCount > 0 && editor.querySelectorAll(".ace-line").length > expectedLineCount) {
    if (
      getDouyinLastLineCleanText(editor).trim().length === 0 &&
      getDouyinLastAceLine(editor).querySelectorAll('[data-mention="#"]').length === 0
    ) {
      await ensureDouyinCaretAtEnd(editor, fast, false);
      dispatchDouyinKey(editor, "Backspace", "Backspace", 8);
      await sleep(fast ? 10 : 45);
    }
    if (editor.querySelectorAll(".ace-line").length !== expectedLineCount) {
      return false;
    }
  }

  const current = getDouyinLastLineCleanText(editor);
  if (current === expectedPrefix) {
    return getEditorClean() === expectedEditorClean;
  }
  if (!current.startsWith(expectedPrefix)) {
    return false;
  }

  const tail = current.slice(expectedPrefix.length);
  const charsToDelete = Array.from(tail).length;
  if (charsToDelete === 0) {
    return getEditorClean() === expectedEditorClean;
  }
  if (charsToDelete > 60) return false;

  await ensureDouyinCaretAtEnd(editor, fast, true);

  // Fast path: select exact uncommitted tail in the final text node and delete once
  const anchor = findDouyinEndAnchor(editor);
  if (
    anchor.container.nodeType === Node.TEXT_NODE &&
    anchor.offset >= tail.length &&
    (anchor.container.textContent ?? "").slice(anchor.offset - tail.length, anchor.offset) ===
      tail &&
    typeof doc.execCommand === "function"
  ) {
    try {
      const win = doc.defaultView ?? window;
      const sel = win.getSelection?.();
      if (sel) {
        const range = doc.createRange();
        range.setStart(anchor.container, anchor.offset - tail.length);
        range.setEnd(anchor.container, anchor.offset);
        sel.removeAllRanges();
        sel.addRange(range);
        doc.dispatchEvent(new Event("selectionchange"));
        await sleep(fast ? 10 : 45);
        doc.execCommand("delete", false);
        await sleep(fast ? 15 : 65);
        if (
          getDouyinLastLineCleanText(editor) === expectedPrefix &&
          getEditorClean() === expectedEditorClean
        ) {
          return true;
        }
      }
    } catch {
      // fall through to Backspace fallback
    }
  }

  // Fallback: single-character Backspace loop, stopping immediately if editor ignores Backspace
  let prevLen = getDouyinLastLineCleanText(editor).length;
  for (let i = 0; i < charsToDelete; i++) {
    const now = getDouyinLastLineCleanText(editor);
    if (now === expectedPrefix || !now.startsWith(expectedPrefix)) break;
    dispatchDouyinKey(editor, "Backspace", "Backspace", 8);
    await sleep(fast ? 5 : 20);
    const afterLen = getDouyinLastLineCleanText(editor).length;
    if (afterLen >= prevLen) break;
    prevLen = afterLen;
  }

  return (
    getDouyinLastLineCleanText(editor) === expectedPrefix &&
    getEditorClean() === expectedEditorClean
  );
}

/**
 * Asynchronously clears ByteDance's `editor-kit` (`data-slate-editor="true"`) including all
 * existing text and `[data-mention="#"]` hashtag pills.
 * Waiting briefly after `focus()` + `selectAll` is essential when focus just moved from Title / Cover
 * so Slate synchronizes its internal selection before `delete` executes (preventing duplicated descriptions
 * and stale `#话题` pills occupying Douyin's 5-tag limit!).
 */
async function clearDouyinSlateEditor(
  editor: HTMLElement,
  doc: Document,
  fast: boolean,
): Promise<boolean> {
  const isEmpty = () =>
    (editor.textContent ?? "").replace(/[\u200B\u200C\u200D\uFEFF\u00A0\s]/g, "").length === 0 &&
    editor.querySelectorAll('[data-mention="#"]').length === 0;

  if (isEmpty()) return true;
  if (typeof doc.execCommand !== "function") return false;

  for (let attempt = 0; attempt < 3 && !isEmpty(); attempt++) {
    try {
      editor.click();
      editor.focus();
      await sleep(fast ? 10 : 70);
      doc.execCommand("selectAll", false);
      await sleep(fast ? 10 : 50);
      doc.execCommand("delete", false);
      await sleep(fast ? 15 : 90);
      if (!isEmpty()) {
        editor.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Backspace",
            code: "Backspace",
            keyCode: 8,
            which: 8,
            bubbles: true,
            cancelable: true,
          }),
        );
        await sleep(fast ? 10 : 70);
      }
    } catch {
      // ignore in restricted contexts
    }
  }
  return isEmpty();
}

/**
 * Dedicated handler for Douyin's `editor-kit` (`data-slate-editor="true"`) `#话题` pills:
 * - Strictly takes ONLY the first 5 unique tags (`DOUYIN_MAX_TAGS = 5`).
 * - Creates a verified newline/space separator strictly AFTER the description before Tag 1.
 * - Guards against ByteDance `editor-kit` selection collapse after clicking `#添加话题`:
 *   always verifies caret sits strictly AFTER the inserted `#` before pasting the tag text
 *   (preventing plain `<tag>` from splicing at offset 0 of the last paragraph or before `#`).
 * - Waits for `.mention-suggest-mount-dom` exact match (with early exit when popup is closed),
 *   commits inline via real Space key fallback (avoiding unwanted newlines & double spaces),
 *   and never blindly retries on top of dirty uncommitted text (zero duplicate `<tag> #<tag>`!).
 */
async function fillDouyinSlateTags(opts: {
  doc: Document;
  editor: HTMLElement;
  tags: string[];
  originalTagCount: number;
  tagPlacement: TagPlacement;
  selectorUsed?: string;
}): Promise<StepCallbackReturn | null> {
  const { doc, editor, tags, originalTagCount, tagPlacement, selectorUsed } = opts;
  const toolbarBtn =
    queryAllDeep<HTMLElement>('[class*="toolbar-button-"]', doc).find(
      (el) => isElementVisible(el) && normalizeText(el.textContent).includes("添加话题"),
    ) ?? null;

  const isDouyinSlate =
    editor.hasAttribute("data-slate-editor") ||
    editor.className.includes("editor-kit-container") ||
    Boolean(toolbarBtn);

  if (!isDouyinSlate) {
    return null;
  }

  const topTags = takeTopUniqueTags(tags, DOUYIN_MAX_TAGS);
  if (topTags.length === 0) {
    return { status: "skipped", message: "未配置话题标签" };
  }

  const fast = isDomEngineFastMode();
  const existingPills = readDouyinMentionPills(editor);
  const existingLower = new Set(existingPills.map((t) => t.toLowerCase()));
  const remainingSlots = Math.max(0, DOUYIN_MAX_TAGS - existingPills.length);

  const tagsToInsert = topTags
    .filter((t) => !existingLower.has(t.toLowerCase()))
    .slice(0, remainingSlots);

  if (tagsToInsert.length === 0) {
    const matched = topTags.filter((t) => existingLower.has(t.toLowerCase()));
    if (matched.length === topTags.length) {
      return {
        status: "success",
        message: `前 ${matched.length} 个 #话题均已存在（${matched.map((t) => `#${t}`).join(" ")}）`,
        selectorUsed,
      };
    }
    return {
      status: "warning",
      message: `编辑区已有 ${existingPills.length}/${DOUYIN_MAX_TAGS} 个 #话题上限，未继续追加`,
      selectorUsed,
    };
  }

  // Ensure clean separator strictly AFTER existing description before adding tags
  const rawEditorText = stripDouyinZeroWidth(editor.textContent ?? "");
  if (rawEditorText.trim().length > 0) {
    if (tagPlacement === "append_newline") {
      if (getDouyinLastLineCleanText(editor).trim().length > 0) {
        await appendDouyinNewlineAtEnd(editor, doc, fast);
      } else {
        await ensureDouyinCaretAtEnd(editor, fast, true);
      }
    } else {
      await ensureDouyinCaretAtEnd(editor, fast, true);
      const lastLineText = getDouyinLastLineCleanText(editor);
      if (lastLineText.length > 0 && !/\s$/.test(lastLineText)) {
        pasteTextToDouyinEditor(editor, " ");
        await sleep(fast ? 15 : 65);
      }
    }
  }

  const getVisibleSuggestMounts = (): HTMLElement[] =>
    queryAllDeep<HTMLElement>(".mention-suggest-mount-dom", doc).filter((el) =>
      isElementVisible(el),
    );

  const hasVisibleSuggestPopup = (): boolean => {
    for (const mount of getVisibleSuggestMounts()) {
      const items = mount.querySelectorAll<HTMLElement>(
        '[class*="tag-hash-"], [class*="mention-item"], [role="option"], li',
      );
      if (Array.from(items).some((el) => isElementVisible(el))) {
        return true;
      }
    }
    return false;
  };

  /**
   * Text fingerprint of every visible suggest item. Used to tell Douyin's stale list (the generic
   * 热点 list shown right after `#`, or the previous tag's results) apart from the list returned by
   * the hashtag search RPC for the tag that was just typed.
   */
  const readSuggestSignature = (): string =>
    getVisibleSuggestMounts()
      .map((mount) =>
        Array.from(
          mount.querySelectorAll<HTMLElement>(
            '[class*="tag-hash-"], [class*="mention-item"], [role="option"], li',
          ),
        )
          .filter((el) => isElementVisible(el))
          .map((el) => normalizeText(el.textContent))
          .join("|"),
      )
      .filter(Boolean)
      .join("||");

  const isSuggestLoading = (): boolean =>
    getVisibleSuggestMounts().some((mount) => {
      if (/加载中|搜索中|loading/i.test(normalizeText(mount.textContent))) return true;
      return Array.from(
        mount.querySelectorAll<HTMLElement>('.semi-spin, [class*="loading"], [class*="spin-"]'),
      ).some((el) => isElementVisible(el));
    });

  const waitForSuggestPopupClosed = async (timeoutMs: number): Promise<void> => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline && hasVisibleSuggestPopup()) {
      await sleep(fast ? 10 : 50);
    }
  };

  const findExactSuggestItem = (tag: string): HTMLElement | null => {
    const targetLower = tag.toLowerCase();
    for (const mount of getVisibleSuggestMounts()) {
      // Primary: Douyin's live `[class*="tag-hash-"]` + `[class*="tag-hash-view-name-"]`
      const hashItems = Array.from(mount.querySelectorAll<HTMLElement>('[class*="tag-hash-"]')).filter(
        (el) => Boolean(el.querySelector('[class*="tag-hash-view-name-"]')) && isElementVisible(el),
      );
      const exactHash = hashItems.find((it) => {
        const name = normalizeText(
          it.querySelector('[class*="tag-hash-view-name-"]')?.textContent,
        ).replace(/^#+/, "");
        return name.toLowerCase() === targetLower;
      });
      if (exactHash) return exactHash;

      // Fallback: resilient match if Douyin updates CSS module hashes inside `.mention-suggest-mount-dom`
      const genericItems = Array.from(
        mount.querySelectorAll<HTMLElement>(
          '[class*="tag-hash-"], [class*="mention-item"], [role="option"], li',
        ),
      ).filter((el) => isElementVisible(el));
      const exactGeneric = genericItems.find((it) => {
        const label = normalizeText(it.textContent)
          .replace(/^#+\s*/, "")
          .replace(/\s*(新话题|热|[\d.]+\s*[万亿]?次?播放).*$/i, "")
          .trim();
        return label.toLowerCase() === targetLower;
      });
      if (exactGeneric) return exactGeneric;
    }
    return null;
  };

  const waitForPillIncrease = async (pillsBefore: number, timeoutMs: number): Promise<boolean> => {
    if (readDouyinMentionPills(editor).length > pillsBefore) return true;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await sleep(fast ? 10 : 40);
      if (readDouyinMentionPills(editor).length > pillsBefore) return true;
    }
    return readDouyinMentionPills(editor).length > pillsBefore;
  };

  const commitHashtagWithSpace = async (pillsBefore: number): Promise<boolean> => {
    await ensureDouyinCaretAtEnd(editor, fast, false);
    const lenBefore = getDouyinLastLineCleanText(editor).length;
    editor.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: " ",
        code: "Space",
        keyCode: 32,
        which: 32,
        bubbles: true,
        cancelable: true,
      }),
    );
    await sleep(fast ? 10 : 35);
    if (readDouyinMentionPills(editor).length > pillsBefore) {
      editor.dispatchEvent(
        new KeyboardEvent("keyup", {
          key: " ",
          code: "Space",
          keyCode: 32,
          which: 32,
          bubbles: true,
          cancelable: true,
        }),
      );
      return true;
    }

    const lineNow = getDouyinLastLineCleanText(editor);
    if (lineNow.length <= lenBefore && !lineNow.endsWith(" ")) {
      pasteTextToDouyinEditor(editor, " ");
    }
    editor.dispatchEvent(
      new KeyboardEvent("keyup", {
        key: " ",
        code: "Space",
        keyCode: 32,
        which: 32,
        bubbles: true,
        cancelable: true,
      }),
    );
    return waitForPillIncrease(pillsBefore, fast ? 40 : 280);
  };

  const insertSingleTag = async (
    tag: string,
  ): Promise<{ ok: boolean; lineBefore: string; editorCleanBefore: string; lineCountBefore: number }> => {
    const pillsBeforeList = readDouyinMentionPills(editor);
    const initialLineBefore = getDouyinLastLineCleanText(editor);
    const initialEditorClean = stripDouyinZeroWidth(editor.textContent ?? "");
    const initialLineCount = editor.querySelectorAll(".ace-line").length;
    if (pillsBeforeList.some((p) => p.toLowerCase() === tag.toLowerCase())) {
      return {
        ok: true,
        lineBefore: initialLineBefore,
        editorCleanBefore: initialEditorClean,
        lineCountBefore: initialLineCount,
      };
    }
    const pillsBefore = pillsBeforeList.length;

    await ensureDouyinCaretAtEnd(editor, fast, true);
    const lineBefore = getDouyinLastLineCleanText(editor);
    const editorCleanBefore = stripDouyinZeroWidth(editor.textContent ?? "");
    const lineCountBefore = editor.querySelectorAll(".ace-line").length;
    const makeRes = (ok: boolean) => ({
      ok,
      lineBefore,
      editorCleanBefore,
      lineCountBefore,
    });
    let pastedWithHash = false;

    if (toolbarBtn) {
      const alreadyHasTrailingHash = lineBefore.trimEnd().endsWith("#");
      if (!alreadyHasTrailingHash) {
        toolbarBtn.click();
        const btnDeadline = Date.now() + (fast ? 35 : 600);
        while (Date.now() < btnDeadline) {
          const curLine = getDouyinLastLineCleanText(editor);
          if (
            (curLine.endsWith("#") && curLine.length > lineBefore.length) ||
            hasVisibleSuggestPopup()
          ) {
            break;
          }
          await sleep(fast ? 10 : 30);
        }
      }

      const lineAfterBtn = getDouyinLastLineCleanText(editor);
      const hasTrailingHash =
        lineAfterBtn.endsWith("#") &&
        (alreadyHasTrailingHash || lineAfterBtn.length > lineBefore.length);
      const popupOpened = hasVisibleSuggestPopup();

      if (hasTrailingHash) {
        // CRITICAL: `#添加话题` can re-render `.ace-line` and collapse DOM/Slate selection to
        // offset 0 (before existing text or before `#`). Always rescue caret STRICTLY AFTER `#`!
        if (!isDouyinCaretAtEnd(editor) || doc.activeElement !== editor) {
          await ensureDouyinCaretAtEnd(editor, fast, true);
        } else {
          doc.dispatchEvent(new Event("selectionchange"));
          await sleep(fast ? 5 : 45);
        }
        pasteTextToDouyinEditor(editor, tag);
        pastedWithHash = true;
      } else if (popupOpened) {
        // Popup opened without exposing `#` in textContent (e.g. virtual trigger or test mock)
        if (!isDouyinCaretAtEnd(editor) || doc.activeElement !== editor) {
          await ensureDouyinCaretAtEnd(editor, fast, true);
        }
        pasteTextToDouyinEditor(editor, tag);
        pastedWithHash = true;
      } else {
        // `#添加话题` had no observable effect: NEVER paste bare `tag` without `#`!
        await ensureDouyinCaretAtEnd(editor, fast, true);
        pasteTextToDouyinEditor(editor, `#${tag}`);
        pastedWithHash = true;
      }
    } else {
      pasteTextToDouyinEditor(editor, `#${tag}`);
      pastedWithHash = true;
    }

    await sleep(fast ? 10 : 40);
    if (readDouyinMentionPills(editor).length > pillsBefore) {
      return makeRes(true);
    }

    // Detect if a broken Slate handler still pasted `tag` BEFORE `#` instead of AFTER `#`:
    // abort suggest polling immediately rather than burning 2.2s on an empty `#` query!
    const lineAfterPaste = getDouyinLastLineCleanText(editor);
    const misplacedBeforeHash =
      lineAfterPaste.endsWith("#") &&
      lineAfterPaste.includes(tag) &&
      !lineAfterPaste.endsWith(`#${tag}`);

    if (!misplacedBeforeHash && pastedWithHash) {
      // Wait for Douyin's hashtag search RPC (~1s live, several seconds on slow networks) to
      // actually replace the stale list before falling back to Space / Enter. Pressing Enter
      // while the generic 热点 list (or a loading list) is showing commits the wrong topic or
      // plain text, which is how tags ended up "not loaded".
      const pollStart = Date.now();
      const hardDeadline = pollStart + (fast ? 150 : 6000);
      const noPopupGraceMs = fast ? 50 : 2000;
      const stableMs = fast ? 20 : 450;
      const staleGraceMs = fast ? 80 : 3500;
      const tagLower = tag.toLowerCase();
      const sigAtPaste = readSuggestSignature();
      let lastSig = sigAtPaste;
      let lastChangeAt = pollStart;
      let exactItem: HTMLElement | null = null;

      while (Date.now() < hardDeadline) {
        if (readDouyinMentionPills(editor).length > pillsBefore) {
          return makeRes(true);
        }
        exactItem = findExactSuggestItem(tag);
        if (exactItem) break;

        const now = Date.now();
        const elapsed = now - pollStart;
        const sig = readSuggestSignature();
        if (sig !== lastSig) {
          lastSig = sig;
          lastChangeAt = now;
        }
        if (!sig) {
          // No popup at all: give the RPC time to open one before treating the tag as custom
          if (elapsed >= noPopupGraceMs) break;
        } else if (!isSuggestLoading() && now - lastChangeAt >= stableMs) {
          const refreshedForTag = sig !== sigAtPaste && sig.toLowerCase().includes(tagLower);
          // Settled: results for this tag are in (no exact match), or the list has been
          // stable for a long time without ever mentioning the tag.
          if (refreshedForTag || elapsed >= staleGraceMs) break;
        }
        await sleep(fast ? 15 : 60);
      }

      if (exactItem) {
        exactItem.click();
        if (await waitForPillIncrease(pillsBefore, fast ? 50 : 800)) {
          return makeRes(true);
        }
      }

      // Fallback 1: Real Space keystroke commits `#tag` inline (without inserting a newline!)
      if (await commitHashtagWithSpace(pillsBefore)) {
        return makeRes(true);
      }

      // Fallback 2: Late exact dropdown click if RPC resolved right after Space
      const lateExact = findExactSuggestItem(tag);
      if (lateExact) {
        lateExact.click();
        if (await waitForPillIncrease(pillsBefore, fast ? 50 : 350)) {
          return makeRes(true);
        }
      }

      // Fallback 3: Enter key ONLY when `#tag` is actually uncommitted or popup is still open.
      // If Enter also splits a stray empty `.ace-line`, immediately collapse that extra newline
      // so subsequent tags remain cleanly inline on the tag line.
      const lineNow = getDouyinLastLineCleanText(editor);
      if (hasVisibleSuggestPopup() || lineNow.includes(`#${tag}`)) {
        const linesBeforeEnter = editor.querySelectorAll(".ace-line").length;
        dispatchDouyinKey(editor, "Enter", "Enter", 13);
        const committedByEnter = await waitForPillIncrease(pillsBefore, fast ? 40 : 250);
        const linesAfterEnter = editor.querySelectorAll(".ace-line").length;
        if (
          linesBeforeEnter > 0 &&
          linesAfterEnter > linesBeforeEnter &&
          getDouyinLastLineCleanText(editor).trim().length === 0 &&
          getDouyinLastAceLine(editor).querySelectorAll('[data-mention="#"]').length === 0
        ) {
          dispatchDouyinKey(editor, "Backspace", "Backspace", 8);
          await sleep(fast ? 10 : 45);
        }
        if (committedByEnter) {
          return makeRes(true);
        }
      }
    }

    return makeRes(readDouyinMentionPills(editor).length > pillsBefore);
  };

  for (const tag of tagsToInsert) {
    const first = await insertSingleTag(tag);
    if (!first.ok) {
      // Retry ONCE only if pill still doesn't exist AND any uncommitted tail from attempt 1 was
      // cleanly removed (strictly prevents duplicate plain-text `<tag>  #<tag>`!).
      const nowLower = new Set(readDouyinMentionPills(editor).map((p) => p.toLowerCase()));
      if (!nowLower.has(tag.toLowerCase()) && nowLower.size < DOUYIN_MAX_TAGS) {
        const cleaned = await cleanupUncommittedTagTail(
          editor,
          doc,
          first.lineBefore,
          first.editorCleanBefore,
          first.lineCountBefore,
          fast,
        );
        if (cleaned) {
          await waitForSuggestPopupClosed(fast ? 30 : 800);
          await sleep(fast ? 15 : 300);
          await insertSingleTag(tag);
        }
      }
    }
    // Let the previous tag's suggest popup close before `#添加话题` opens the next one, so the
    // next tag never reads (or Enter-selects from) the previous tag's leftover list.
    await waitForSuggestPopupClosed(fast ? 30 : 800);
    await humanDelay(150, 280);
  }

  const finalPills = readDouyinMentionPills(editor);
  const finalLower = new Set(finalPills.map((p) => p.toLowerCase()));
  const verified = topTags.filter((t) => finalLower.has(t.toLowerCase()));
  const missed = topTags.filter((t) => !finalLower.has(t.toLowerCase()));
  const extraTrimNote =
    originalTagCount > DOUYIN_MAX_TAGS
      ? `（原 ${originalTagCount} 个标签，抖音上限 ${DOUYIN_MAX_TAGS} 个，已只取前 ${DOUYIN_MAX_TAGS} 个）`
      : "";

  if (missed.length === 0) {
    return {
      status: "success",
      message: `已保证设置前 ${verified.length} 个 #话题标签：${verified.map((t) => `#${t}`).join(" ")}${extraTrimNote}`,
      selectorUsed,
    };
  }

  return {
    status: "warning",
    message: `已成功设置 ${verified.length}/${topTags.length} 个 #话题（未转成蓝色话题标签：${missed.map((t) => `#${t}`).join(" ")}）${extraTrimNote}`,
    selectorUsed,
  };
}

/**
 * Waits for `<video>` inside Douyin's chapter modal to finish seeking and match `.timeTextBase-*`.
 */
async function seekDouyinVideo(
  videoEl: HTMLVideoElement,
  modal: HTMLElement,
  targetSecs: number,
  fast: boolean,
): Promise<boolean> {
  if (fast) {
    try {
      videoEl.currentTime = targetSecs;
      videoEl.dispatchEvent(new Event("timeupdate"));
    } catch {
      // ignore in jsdom
    }
    await sleep(10);
    return true;
  }

  const includeHours =
    Number.isFinite(videoEl.duration) && videoEl.duration >= 3600;
  const expectedDisp = formatDouyinTime(targetSecs, includeHours);

  const assignSeek = () => {
    try {
      if (!videoEl.paused) videoEl.pause();
      videoEl.currentTime = targetSecs;
    } catch {
      // ignore
    }
  };

  assignSeek();

  const deadline = Date.now() + 2200;
  let stableSince: number | null = null;
  let lastReissue = Date.now();

  while (Date.now() < deadline) {
    if (!videoEl.paused) {
      try {
        videoEl.pause();
      } catch {
        // ignore
      }
    }

    const diff = Math.abs((videoEl.currentTime || 0) - targetSecs);
    const disp = normalizeText(modal.querySelector('[class*="timeTextBase-"]')?.textContent);
    const dispMatches = !disp || disp === expectedDisp;

    if (diff < 0.5 && !videoEl.seeking) {
      if (!dispMatches) {
        try {
          videoEl.dispatchEvent(new Event("timeupdate"));
        } catch {
          // ignore
        }
      }
      if (dispMatches) {
        if (stableSince === null) stableSince = Date.now();
        if (Date.now() - stableSince >= 110) {
          return true;
        }
      }
    } else if (diff >= 0.5) {
      stableSince = null;
      if (Date.now() - lastReissue >= 160) {
        assignSeek();
        lastReissue = Date.now();
      }
    } else {
      stableSince = null;
    }

    await sleep(30);
  }

  try {
    videoEl.dispatchEvent(new Event("timeupdate"));
  } catch {
    // ignore
  }
  await sleep(60);
  return Math.abs((videoEl.currentTime || 0) - targetSecs) < 1.0;
}

/**
 * Dedicated handler for Douyin's live `视频章节` modal (`.dy-creator-content-modal-content` containing
 * `[class*="chapter-info-"]`, `<video>`, `手动添加`, `[class*="input-mode-"]` with 12-char `输入章节名`
 * + 100-char `输入章节简介` + `确定`, `添加全文总结` 200-char abstract, `清空`, and `保存`).
 * Enforces Douyin's live-verified 5-second minimum spacing and UTF-16 `.length <= 12` title limit.
 * Returns `null` when the live `视频章节` entry card is absent so legacy/test DOMs fall back cleanly.
 */
async function fillDouyinChaptersModal(opts: {
  doc: Document;
  chapters: Chapter[];
  chaptersText: string;
  description: string;
}): Promise<StepCallbackReturn | null> {
  const { doc, chapters, chaptersText, description } = opts;

  const chapterRow = queryAllDeep<HTMLElement>(".content-obt4oA, [class*='content-obt4oA']", doc).find(
    (row) =>
      isElementVisible(row) &&
      normalizeText(row.querySelector('[class*="title-content-"]')?.textContent) === "视频章节",
  );
  if (!chapterRow) {
    return null;
  }

  const trigger =
    chapterRow.querySelector<HTMLElement>('[class*="content-pfjQLZ"], [class*="container-"] > div') ??
    chapterRow;
  if (!isElementVisible(trigger)) {
    return null;
  }

  const fast = isDomEngineFastMode();
  trigger.click();

  const chapterInfo = await waitForElement<HTMLElement>('[class*="chapter-info-"]', {
    root: doc,
    timeoutMs: fast ? 250 : 2000,
    visibleOnly: true,
  });
  if (!chapterInfo) {
    return null;
  }

  const modal =
    chapterInfo.closest<HTMLElement>(
      '.dy-creator-content-modal-content, .dy-creator-content-modal, .semi-modal, [role="dialog"]',
    ) ??
    chapterInfo.parentElement?.parentElement ??
    chapterInfo;

  // `<video>` inside Douyin's chapter modal mounts asynchronously after `[class*="chapter-info-"]`
  const videoEl = await waitForElement<HTMLVideoElement>("video", {
    root: modal,
    timeoutMs: fast ? 200 : 4000,
    visibleOnly: false,
  });
  if (videoEl) {
    try {
      videoEl.pause();
    } catch {
      // ignore in jsdom
    }
    if (!fast && videoEl.readyState < 1) {
      const metaDeadline = Date.now() + 3000;
      while (videoEl.readyState < 1 && Date.now() < metaDeadline) {
        try {
          videoEl.pause();
        } catch {
          // ignore
        }
        await sleep(50);
      }
      try {
        videoEl.pause();
      } catch {
        // ignore
      }
    }
  }

  // Clear previously added chapters if `清空` is enabled (confirm strictly inside modal/popover!)
  const clearBtn = queryDeep<HTMLElement>('[class*="clear-btn-"]', modal);
  if (clearBtn && isElementVisible(clearBtn) && !isBtnDisabled(clearBtn)) {
    clearBtn.click();
    await sleep(fast ? 25 : 260);
    // Douyin pops up a secondary confirm dialog for `清空` with 取消 / 确定
    const confirmDialogs = queryAllDeep<HTMLElement>(
      '.semi-modal, .dy-creator-content-modal, .semi-popover, [role="dialog"]',
      doc,
    ).filter((d) => isElementVisible(d) && d !== modal && !modal.contains(d) && !d.contains(modal));
    for (const dlg of confirmDialogs) {
      const okBtn = Array.from(dlg.querySelectorAll<HTMLButtonElement>("button")).find(
        (b) => isElementVisible(b) && /^(确定|确认|清空)$/.test(normalizeText(b.textContent)),
      );
      if (okBtn) {
        okBtn.click();
        await sleep(fast ? 25 : 260);
        break;
      }
    }
  }

  // Fill optional 全文总结 (max 200 UTF-16 chars) if empty
  if (description.trim()) {
    let abstractTextarea = queryDeep<HTMLTextAreaElement>('[class*="abstract-content-"] textarea', modal);
    if (!abstractTextarea) {
      const addAbstractBtn = queryDeep<HTMLButtonElement>('[class*="add-abstract-button-"]', modal);
      if (addAbstractBtn && isElementVisible(addAbstractBtn) && !isBtnDisabled(addAbstractBtn)) {
        addAbstractBtn.click();
        abstractTextarea = await waitForElement<HTMLTextAreaElement>(
          '[class*="abstract-content-"] textarea',
          { root: modal, timeoutMs: fast ? 150 : 600, visibleOnly: true },
        );
      }
    }
    if (abstractTextarea && !abstractTextarea.value.trim()) {
      const cleanSummary = truncateUtf16Safe(description.replace(/\s+/g, " ").trim(), 200).value;
      setNativeInputValue(abstractTextarea, cleanSummary);
      await sleep(fast ? 15 : 80);
    }
  }

  const maxVideoSec =
    videoEl && Number.isFinite(videoEl.duration) && videoEl.duration > 2
      ? Math.max(0, Math.floor(videoEl.duration) - 1)
      : Number.MAX_SAFE_INTEGER;
  const maxChapters = PLATFORM_RULES.douyin.limits.maxChapters ?? 20;

  // Enforce Douyin's live-verified 5-second minimum spacing ("5秒内最多添加一个章节") & 20-chapter hard cap
  const planned: Array<{ ch: Chapter; targetSecs: number }> = [];
  const plannedSecs: number[] = [];
  let skippedConflictCount = 0;
  let cappedByPlatformLimit = false;

  for (const ch of chapters) {
    const rawSec = parseChapterTime(ch.time);
    const clampedSec = Math.min(rawSec, maxVideoSec);
    if (plannedSecs.some((s) => Math.abs(s - clampedSec) < 5)) {
      skippedConflictCount++;
      continue;
    }
    if (planned.length >= maxChapters) {
      cappedByPlatformLimit = true;
      break;
    }
    plannedSecs.push(clampedSec);
    planned.push({ ch, targetSecs: clampedSec });
  }

  const findManualAddBtn = (): HTMLButtonElement | null =>
    queryAllDeep<HTMLButtonElement>("button", modal).find(
      (b) => isElementVisible(b) && normalizeText(b.textContent) === "手动添加",
    ) ?? null;

  const parseCounterMax = (el: Element | null, fallback: number): number => {
    const txt = normalizeText(el?.textContent);
    const m = txt.match(/\/\s*(\d+)/);
    return m ? parseInt(m[1], 10) || fallback : fallback;
  };

  let filledCount = 0;
  let truncatedCount = 0;
  let hitPlatformLimit = false;

  for (const { ch, targetSecs } of planned) {
    if (videoEl) {
      await seekDouyinVideo(videoEl, modal, targetSecs, fast);
    }

    let manualBtn = findManualAddBtn();
    if (!manualBtn) break;

    if (isBtnDisabled(manualBtn)) {
      // Give React one chance to process `timeupdate` and re-enable `手动添加`
      if (videoEl) {
        try {
          videoEl.dispatchEvent(new Event("timeupdate"));
        } catch {
          // ignore
        }
      }
      const enableDeadline = Date.now() + (fast ? 60 : 400);
      while (Date.now() < enableDeadline) {
        await sleep(fast ? 15 : 60);
        manualBtn = findManualAddBtn();
        if (manualBtn && !isBtnDisabled(manualBtn)) break;
      }
    }

    if (!manualBtn || isBtnDisabled(manualBtn)) {
      // If we already added many chapters and button stays disabled even after moving far, treat as platform limit
      if (filledCount >= 10) {
        const currentItems = modal.querySelectorAll('ul[class*="list-"] > li').length;
        if (currentItems >= filledCount) {
          // Could be either 5s spacing or platform cap; check if we already skipped or if count hit cap
          skippedConflictCount++;
          continue;
        }
      }
      skippedConflictCount++;
      continue;
    }

    const beforeRows = modal.querySelectorAll('ul[class*="list-"] > li').length;
    manualBtn.click();

    const inputMode = await waitForElement<HTMLElement>('[class*="input-mode-"]', {
      root: modal,
      timeoutMs: fast ? 200 : 1000,
      visibleOnly: true,
    });
    if (!inputMode) {
      if (filledCount > 0) {
        hitPlatformLimit = true;
      }
      break;
    }

    const titleEl = queryDeep<HTMLInputElement>('input[placeholder*="章节名"]', inputMode);
    const descEl = queryDeep<HTMLTextAreaElement>('textarea[placeholder*="章节简介"]', inputMode);
    const maxTitleLen = parseCounterMax(inputMode.querySelector('[class*="input-suffix-"]'), 12);
    const maxDescLen = parseCounterMax(inputMode.querySelector('[class*="textarea-suffix-"]'), 100);

    const cleanTitle = ch.title.trim();
    const titleRes = truncateUtf16Safe(cleanTitle, maxTitleLen);
    if (titleRes.truncated) {
      truncatedCount++;
    }

    if (titleEl) {
      setNativeInputValue(titleEl, titleRes.value, { blur: false });
    }

    if (descEl) {
      const explicitDesc = ch.description?.trim() ?? "";
      if (explicitDesc) {
        setNativeInputValue(descEl, truncateUtf16Safe(explicitDesc, maxDescLen).value, {
          blur: false,
        });
      } else if (titleRes.truncated) {
        setNativeInputValue(descEl, truncateUtf16Safe(cleanTitle, maxDescLen).value, {
          blur: false,
        });
      }
    }

    await sleep(fast ? 20 : 120);

    const confirmInline =
      queryDeep<HTMLElement>('[class*="confirm-btn-"]', inputMode) ??
      Array.from(inputMode.querySelectorAll<HTMLElement>("div, button")).find(
        (el) => normalizeText(el.textContent) === "确定",
      );

    if (!confirmInline || isBtnDisabled(confirmInline)) {
      queryDeep<HTMLElement>('[class*="cancel-btn-"]', inputMode)?.click();
      await sleep(fast ? 15 : 150);
      continue;
    }

    confirmInline.click();

    // Wait for inline editor to close & chapter list to increment
    const commitDeadline = Date.now() + (fast ? 150 : 1000);
    let committed = false;
    while (Date.now() < commitDeadline) {
      const stillEditing = queryDeep<HTMLElement>('[class*="input-mode-"]', modal);
      const afterRows = modal.querySelectorAll('ul[class*="list-"] > li').length;
      if ((!stillEditing || !isElementVisible(stillEditing)) && afterRows > beforeRows) {
        committed = true;
        break;
      }
      if (!stillEditing || !isElementVisible(stillEditing)) {
        committed = true;
        break;
      }
      await sleep(fast ? 15 : 50);
    }

    if (committed) {
      filledCount++;
    }
    await humanDelay(30, 70);
  }

  if (filledCount === 0) {
    const cancelBtn = queryAllDeep<HTMLButtonElement>("button", modal).find(
      (b) => isElementVisible(b) && normalizeText(b.textContent) === "取消",
    );
    cancelBtn?.click();
    return {
      status: "warning",
      message: `已打开抖音视频章节弹窗但未能添加章节。可手动复制：\n${chaptersText}`,
      selectorUsed: '[class*="chapter-info-"]',
    };
  }

  // Click modal `保存` button and wait for close
  const saveBtn =
    queryAllDeep<HTMLButtonElement>('button[class*="confirm-btn-"], button', modal).find(
      (b) => isElementVisible(b) && normalizeText(b.textContent) === "保存",
    ) ?? null;

  let saved = false;
  if (saveBtn && !isBtnDisabled(saveBtn)) {
    saveBtn.click();
    const saveDeadline = Date.now() + (fast ? 150 : 2500);
    while (Date.now() < saveDeadline) {
      if (!chapterInfo.isConnected || !isElementVisible(chapterInfo)) {
        saved = true;
        break;
      }
      await sleep(fast ? 15 : 100);
    }
  }

  const truncNote =
    truncatedCount > 0
      ? `（其中 ${truncatedCount} 条超过抖音 12 字上限，已自动精简章节名并将完整标题写入章节简介）`
      : "";
  const conflictNote =
    skippedConflictCount > 0
      ? `（已自动跳过 ${skippedConflictCount} 条间隔不足 5 秒的冲突章节）`
      : "";
  const capNote =
    cappedByPlatformLimit || hitPlatformLimit
      ? `（已达抖音最多 ${maxChapters} 个视频章节上限）`
      : "";

  if (filledCount < planned.length && !hitPlatformLimit) {
    return {
      status: "warning",
      message: `已填充${saved ? "并保存" : ""} ${filledCount}/${chapters.length} 个抖音视频章节${capNote}${conflictNote}${truncNote}`,
      selectorUsed: '[class*="chapter-info-"]',
    };
  }

  const countDisplay =
    cappedByPlatformLimit || hitPlatformLimit
      ? `${filledCount}/${chapters.length}`
      : `${filledCount}`;

  return {
    status: saved ? "success" : "warning",
    message: saved
      ? `已填充并保存 ${countDisplay} 个抖音视频章节${capNote}${conflictNote}${truncNote}`
      : `已填充 ${countDisplay} 个抖音视频章节，请手动点击弹窗右下角「保存」${capNote}${conflictNote}${truncNote}`,
    selectorUsed: '[class*="chapter-info-"]',
  };
}

export const douyinAdapter: PlatformAdapter = {
  id: PLATFORM_ID,
  name: PLATFORM_RULES.douyin.name,

  matchUrl(url: string): boolean {
    return PLATFORM_RULES.douyin.urlPatterns.some((pattern) => pattern.test(url));
  },

  async fill(ctx: FillContext): Promise<FillReport> {
    const startedAt = new Date().toISOString();
    const doc = getRootDocument(ctx);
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

    // 1. Optional small video direct upload
    if (ctx.options.uploadVideoSmallOnly) {
      await executeStep("video", "上传视频文件", () =>
        fillSmallVideoUpload(PLATFORM_ID, ctx),
      );
    }

    // 2. Cover upload (live 2-step 横封面4:3 + 竖封面3:4 modal, fallback to generic cover upload)
    await executeStep("cover", "上传作品封面", async () => {
      const liveCoverRes = await fillDouyinCoverModal(ctx, doc);
      if (liveCoverRes) {
        return liveCoverRes;
      }

      const coverAsset =
        ctx.coverAsset ??
        ctx.fourByThreeCoverAsset ??
        ctx.portraitCoverAsset ??
        ctx.landscapeCoverAsset;
      return fillCoverUpload({
        platform: PLATFORM_ID,
        ctx,
        asset: coverAsset,
        triggerTexts: ["选择封面", "上传封面", "更换封面", "设置封面"],
        defaultInputSelectors: [
          '[class*="selectArea-"] input[type="file"][accept*="image"]',
          '[class*="cover"] input[type="file"][accept*="image"]',
          'input[type="file"][accept*="image"]:not([class*="upload-btn-input-"])',
          'input[type="file"][accept*=".png"]',
          'input[type="file"][accept*=".jpg"]',
        ],
        defaultTriggerSelectors: [
          '[class*="coverControl-"] [class*="cover-"]',
          '[class*="select-cover"]',
          '[class*="cover-upload"]',
          '[class*="upload-cover"]',
          '[class*="cover"] button',
        ],
        confirmTexts: ["完成", "确定", "确认"],
        labelPrefix: "抖音封面",
      });
    });

    // 3. Title (max 30 chars)
    await executeStep("title", "填充作品标题", async () => {
      if (!ctx.options.fillTitle) {
        return { status: "skipped", message: "已跳过标题填充" };
      }
      if (!resolved.title) {
        return { status: "warning", message: "作品标题为空" };
      }

      const match = await findControl<HTMLInputElement>({
        platform: PLATFORM_ID,
        fieldKey: "title",
        defaultSelectors: [
          'input[placeholder*="填写作品标题"]',
          'input[placeholder*="好的作品标题可获得更多浏览"]',
          'input[placeholder*="作品标题"]',
          '.semi-input[placeholder*="标题"]',
          'input[placeholder*="标题"]',
        ],
        labelKeywords: ["作品标题", "标题"],
        labelInputSelector: TEXT_INPUT_SELECTOR,
        customSelectors: ctx.customSelectors,
        doc,
        timeoutMs: 600,
      });

      if (!match) {
        return {
          status: "warning",
          message: "未找到抖音标题输入框（可在设置中配置 douyin.title 选择器）",
        };
      }

      setNativeInputValue(match.element, resolved.title);
      const truncatedNote = resolved.adjustments.find((a) => a.includes("标题"));
      return {
        status: truncatedNote ? "warning" : "success",
        message: truncatedNote
          ? `${truncatedNote}，已填入：${resolved.title}`
          : `已填入作品标题（${resolved.title.length} 字）`,
        selectorUsed: match.selector,
      };
    });

    // 4. Description (ByteDance editor-kit Slate / ProseMirror / Draft.js / contenteditable)
    await executeStep("description", "填充作品描述", async () => {
      if (!ctx.options.fillDescription) {
        return { status: "skipped", message: "已跳过作品描述填充" };
      }
      if (!resolved.description) {
        return { status: "skipped", message: "作品描述为空" };
      }

      const match = await findControl<HTMLElement>({
        platform: PLATFORM_ID,
        fieldKey: "description",
        defaultSelectors: DOUYIN_EDITOR_SELECTORS,
        labelKeywords: ["作品简介", "作品描述", "简介"],
        labelInputSelector: RICH_EDITOR_SELECTOR,
        customSelectors: ctx.customSelectors,
        doc,
        timeoutMs: 500,
      });

      if (!match) {
        return {
          status: "warning",
          message: "未找到抖音描述编辑器（可在设置中配置 douyin.description 选择器）",
        };
      }

      sharedEditorEl = match.element;
      sharedEditorSelector = match.selector;
      const isSlateEditor =
        match.element.hasAttribute("data-slate-editor") ||
        match.element.className.includes("editor-kit-container");
      if (isSlateEditor) {
        await clearDouyinSlateEditor(match.element, doc, isDomEngineFastMode());
      }
      setRichTextValue(match.element, resolved.description);
      if (isSlateEditor) {
        await sleep(isDomEngineFastMode() ? 10 : 100);
        moveDouyinCaretToEnd(match.element);
      }
      return {
        status: "success",
        message: `已填入作品描述（${resolved.description.length} 字）`,
        selectorUsed: match.selector,
      };
    });

    // 5. #Hashtag topics (strictly top 5 unique tags; guaranteed real Douyin mention pills on live editor-kit)
    await executeStep("tags", "添加 #话题 标签 (前5个)", async () => {
      if (!ctx.options.fillTags) {
        return { status: "skipped", message: "已跳过话题标签" };
      }
      const topTags = takeTopUniqueTags(resolved.tags, DOUYIN_MAX_TAGS);
      if (topTags.length === 0) {
        return { status: "skipped", message: "未配置话题标签" };
      }

      let targetEl: HTMLElement | null = null;
      let selectorUsed: string | undefined;

      // Check if user configured a custom `tags` selector first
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
          defaultSelectors: DOUYIN_EDITOR_SELECTORS,
          labelKeywords: ["作品简介", "话题", "标签"],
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
          message: `未找到话题输入区，建议手动输入前 5 个话题：${topTags.map((t) => `#${t}`).join(" ")}`,
        };
      }

      const rawTagSource =
        ctx.work.platforms.douyin.tagsOverride && ctx.work.platforms.douyin.tagsOverride.length > 0
          ? ctx.work.platforms.douyin.tagsOverride
          : ctx.work.common.tags;

      // Live Douyin editor-kit (Slate) dedicated pill handler with RPC wait + verification + retry
      const slateRes = await fillDouyinSlateTags({
        doc,
        editor: targetEl,
        tags: topTags,
        originalTagCount: rawTagSource.length,
        tagPlacement,
        selectorUsed,
      });
      if (slateRes) {
        return slateRes;
      }

      // Legacy / custom selector fallback
      const added = await inputSequentialTags(targetEl, topTags, {
        trigger: "dropdown",
        prefixHash: true,
        maxTags: DOUYIN_MAX_TAGS,
        placement: tagPlacement,
        dropdownItemSelector:
          '.mention-suggest-mount-dom [class*="tag-hash-"], [class*="hashtag-item"], [class*="topic-item"], [class*="mention-item"], [role="option"], [class*="suggest"] li, [class*="dropdown"] li',
        root: doc,
      });

      return {
        status: "success",
        message: `已依次添加前 ${added} 个 #话题（上限 ${DOUYIN_MAX_TAGS} 个）`,
        selectorUsed,
      };
    });

    // 6. Original declaration (声明原创)
    await executeStep("original", "设置原创声明", () =>
      fillOriginalDeclaration({
        platform: PLATFORM_ID,
        ctx,
        desiredState: resolved.isOriginal,
        labelKeywords: ["声明原创", "原创声明", "原创"],
        defaultSelectors: [
          '[class*="original"] .semi-switch',
          '[class*="original"] [role="switch"]',
          '[class*="original-switch"]',
          '[class*="original"] input[type="checkbox"]',
        ],
        platformLabel: "声明原创",
        // 抖音网页版发布页目前没有原创声明开关：找不到时记为跳过，不再每次报警告。
        // 页面上若出现开关/「去声明」入口，上面的查找仍会照常处理。
        whenMissing: {
          status: "skipped",
          message: "抖音网页发布页没有「声明原创」开关，已跳过",
        },
      }),
    );

    // 7. Collection (合集)
    await executeStep("collection", "选择作品合集", async () => {
      if (!ctx.options.fillExtra) {
        return { status: "skipped", message: "已跳过合集选择" };
      }
      if (!resolved.collection) {
        return { status: "skipped", message: "未配置合集" };
      }

      const res = await fillSelectOrSearchField({
        platform: PLATFORM_ID,
        fieldKey: "collection",
        labelKeywords: ["添加到合集", "添加合集", "合集", "选择合集"],
        targetValues: [resolved.collection],
        defaultSelectors: [
          '[class*="select-collection-"]',
          '[class*="collection"] [class*="select"]',
          '[class*="collection-select"]',
          '[class*="mix-select"]',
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

    // 8. Location / POI (地理位置)
    await executeStep("location", "设置地理位置 (POI)", async () => {
      if (!ctx.options.fillExtra) {
        return { status: "skipped", message: "已跳过地理位置" };
      }
      if (!resolved.location) {
        return { status: "skipped", message: "未配置地理位置" };
      }

      const res = await fillSelectOrSearchField({
        platform: PLATFORM_ID,
        fieldKey: "location",
        labelKeywords: ["添加位置", "地理位置", "位置", "所在位置"],
        targetValues: [resolved.location],
        defaultSelectors: [
          'input[placeholder*="输入地理位置"]',
          'input[placeholder*="添加位置"]',
          'input[placeholder*="搜索位置"]',
          'input[placeholder*="地理位置"]',
          '[class*="poi"] input',
          '[class*="location"] input',
        ],
        customSelectors: ctx.customSelectors,
        doc,
        searchable: true,
      });

      if (!res.ok) {
        return {
          status: "warning",
          message: `未找到地理位置选择器（目标：${resolved.location}）`,
          selectorUsed: res.selectorUsed,
        };
      }

      return {
        status: "success",
        message: res.note
          ? `已设置位置「${resolved.location}」（${res.note}）`
          : `已选择地理位置：${resolved.location}`,
        selectorUsed: res.selectorUsed,
      };
    });

    // 9. Permissions (允许下载 & 谁可以看)
    await executeStep("permissions", "配置观看与下载权限", async () => {
      if (!ctx.options.fillExtra) {
        return { status: "skipped", message: "已跳过权限设置" };
      }

      const applied: string[] = [];
      const missed: string[] = [];

      const allowDownload = resolved.extra.allowDownload as boolean | undefined;
      if (allowDownload !== undefined) {
        const dlRes = await fillToggleSetting({
          platform: PLATFORM_ID,
          labelKeywords: ["允许他人保存视频", "允许下载", "保存权限", "下载"],
          desiredState: allowDownload,
          doc,
        });
        if (dlRes.ok) {
          applied.push(allowDownload ? "允许下载" : "禁止下载");
        } else {
          missed.push("允许下载");
        }
      }

      const visibility = resolved.extra.visibility as
        | "public"
        | "friends"
        | "private"
        | undefined;
      if (visibility) {
        const visRes = await fillVisibilitySetting({
          platform: PLATFORM_ID,
          visibility,
          customSelectors: ctx.customSelectors,
          doc,
        });
        if (visRes.ok) {
          applied.push(`可见范围:${visRes.matchedText ?? visibility}`);
        } else {
          missed.push("谁可以看");
        }
      }

      if (applied.length === 0) {
        return {
          status: "warning",
          message: `未在页面定位到权限控件（${missed.join("、")}）`,
        };
      }

      return {
        status: "success",
        message: `已配置：${applied.join("、")}`,
      };
    });

    // 10. Chapters (live 视频章节 modal -> fallback to generic fillChaptersSection)
    await executeStep("chapters", "填充视频章节", async () => {
      if (!ctx.options.fillChapters) {
        return { status: "skipped", message: "已跳过章节填充" };
      }
      if (resolved.extra.enableChapters === false) {
        return { status: "skipped", message: "已在平台设置中关闭章节填充" };
      }
      if (resolved.chapters.length === 0) {
        return { status: "skipped", message: "未配置章节信息" };
      }

      const liveChaptersRes = await fillDouyinChaptersModal({
        doc,
        chapters: resolved.chapters,
        chaptersText: resolved.chaptersText,
        description: resolved.description,
      });
      if (liveChaptersRes) {
        return liveChaptersRes;
      }

      return fillChaptersSection({
        platform: PLATFORM_ID,
        ctx,
        chapters: resolved.chapters,
        chaptersText: resolved.chaptersText,
        enabled: resolved.extra.enableChapters !== false,
        sectionTriggerTexts: ["添加章节", "视频章节", "章节看点", "分段看点", "章节"],
        addRowButtonTexts: ["手动添加", "添加章节", "新增章节", "添加看点", "+ 添加"],
      });
    });

    // 11. Scheduled publish (定时发布)
    await executeStep("schedule", "设置定时发布", () =>
      fillScheduleField(PLATFORM_ID, ctx, resolved.scheduledAt, {
        toggleKeywords: ["定时发布"],
      }),
    );

    return buildFillReport(ctx.work.id, PLATFORM_ID, startedAt, steps);
  },
};
