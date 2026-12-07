import {
  countGraphemes,
  parseTimestampToSecs,
  PLATFORM_RULES,
  resolvePlatformPayload,
  type BinaryAssetPayload,
  type Chapter,
  type FillContext,
  type FillReport,
  type FillStepResult,
  type PlatformAdapter,
} from "@creatorflow/shared";
import {
  humanDelay,
  injectFileToInput,
  inputSequentialTags,
  isDomEngineFastMode,
  isElementVisible,
  moveCaretToEnd,
  normalizeText,
  queryAllDeep,
  runStep,
  setNativeInputValue,
  setRichTextValue,
  type StepCallbackReturn,
} from "../core/dom-engine";
import {
  buildFillReport,
  fillCoverUpload,
  fillOriginalDeclaration,
  fillScheduleField,
  fillSelectOrSearchField,
  fillSmallVideoUpload,
  fillToggleSetting,
  fillVisibilitySetting,
  findControl,
  getRootDocument,
  RICH_EDITOR_SELECTOR,
} from "./shared";

const PLATFORM_ID = "kuaishou" as const;

const KUAISHOU_MAX_TAGS = PLATFORM_RULES.kuaishou.limits.maxTags;
const KUAISHOU_MAX_CHAPTERS = 10;
const KUAISHOU_MAX_CHAPTER_TITLE_UTF16 = 12;
const KUAISHOU_MIN_CHAPTER_GAP_SECS = 6; // Kuaishou enforces strictly > 5s (Math.abs(t2 - t1) <= 5 rejected)

const KUAISHOU_EDITOR_SELECTORS = [
  "#work-description-edit",
  '[placeholder*="作品描述不会写"]',
  '[placeholder*="添加合适的话题和描述"]',
  '[data-placeholder*="添加合适的话题和描述"]',
  '[aria-placeholder*="添加合适的话题和描述"]',
  '.description-editor [contenteditable="true"]',
  '.publish-desc [contenteditable="true"]',
  'textarea[placeholder*="添加合适的话题和描述"]',
  'textarea[placeholder*="描述"]',
  '[contenteditable="true"]',
  "textarea",
];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clampUtf16(input: string, maxLen: number): { value: string; truncated: boolean } {
  if (input.length <= maxLen) return { value: input, truncated: false };
  // Avoid splitting surrogate pairs (e.g. emoji) at the boundary
  let end = maxLen;
  const lastCode = input.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  return { value: input.slice(0, Math.max(0, end)).trim(), truncated: true };
}

function isButtonDisabled(el: HTMLElement | null): boolean {
  if (!el) return true;
  if ((el as HTMLButtonElement).disabled) return true;
  if (el.getAttribute("aria-disabled") === "true") return true;
  const cls = typeof el.className === "string" ? el.className : "";
  return /(^|\s|[-_])disabled(\s|$|_)/i.test(cls);
}

function pickKuaishouCoverAsset(ctx: FillContext): {
  asset: BinaryAssetPayload | null;
  label: string;
} {
  if (ctx.portraitCoverAsset && ctx.portraitCoverAsset.bytes.byteLength > 0) {
    return { asset: ctx.portraitCoverAsset, label: "竖版封面 (3:4)" };
  }
  if (ctx.coverAsset && ctx.coverAsset.bytes.byteLength > 0) {
    return { asset: ctx.coverAsset, label: "封面" };
  }
  if (ctx.fourByThreeCoverAsset && ctx.fourByThreeCoverAsset.bytes.byteLength > 0) {
    return { asset: ctx.fourByThreeCoverAsset, label: "4:3 封面" };
  }
  if (ctx.landscapeCoverAsset && ctx.landscapeCoverAsset.bytes.byteLength > 0) {
    return { asset: ctx.landscapeCoverAsset, label: "横版封面 (16:9)" };
  }
  return { asset: null, label: "封面" };
}

function findVisibleAntModals(doc: Document): HTMLElement[] {
  return queryAllDeep<HTMLElement>(".ant-modal", doc).filter((m) => isElementVisible(m));
}

function findLiveCoverModal(doc: Document): HTMLElement | null {
  const modals = findVisibleAntModals(doc);
  for (let i = modals.length - 1; i >= 0; i--) {
    const m = modals[i];
    if (
      m.querySelector('[class*="_header-title-item_"]') ||
      m.querySelector('[class*="_cropper-upload"]') ||
      m.querySelector('[class*="_ratio-main_"]')
    ) {
      return m;
    }
  }
  return null;
}

function findLiveChapterModal(doc: Document): HTMLElement | null {
  const modals = findVisibleAntModals(doc);
  for (let i = modals.length - 1; i >= 0; i--) {
    const m = modals[i];
    if (
      m.querySelector('input[class*="_seek_"], input[type="range"]') &&
      (m.querySelector('[class*="_list_"]') || normalizeText(m.textContent).includes("添加章节"))
    ) {
      return m;
    }
  }
  return null;
}

function collectVisibleErrorToasts(doc: Document): string[] {
  const nodes = queryAllDeep<HTMLElement>(
    ".ant-message-error, .ant-message-warning, .ant-message-notice-content",
    doc,
  ).filter((el) => isElementVisible(el));
  return nodes
    .map((el) => normalizeText(el.textContent))
    .filter((t) => t.length > 0);
}

/**
 * Live 2026 Kuaishou Cover Upload Flow (`_high-cover-editor_*`):
 * The outer page contains an unrelated hidden `div#main-tours > input[type="file"]` image input
 * that traps generic cover finders. Real cover upload MUST:
 * 1. Click `[class*="_cover-full-editor_"]` ("封面设置") to open the cover `.ant-modal`.
 * 2. Switch to the `"上传封面"` header tab (`[class*="_header-title-item_"]`).
 * 3. If a previous upload is already in the cropper, click `"清空上传"` (`[class*="_cropper-upload-clear_"]`).
 * 4. Inject into `[class*="_cropper-upload-upload_"] input[type="file"]` STRICTLY inside the modal.
 * 5. Wait for cropper `[class*="_cutter_"]` to mount (keeping `原始比例` to preserve exact 3:4 / 4:3 framing).
 * 6. Click footer `"确认"` button (NEVER `"去编辑"`) and verify modal closes.
 */
async function fillKuaishouLiveCover(
  ctx: FillContext,
  doc: Document,
): Promise<{ handled: boolean; result?: StepCallbackReturn }> {
  if (ctx.customSelectors?.coverInput) {
    return { handled: false };
  }

  const coverTrigger =
    doc.querySelector<HTMLElement>('[class*="_cover-full-editor_"]') ??
    doc.querySelector<HTMLElement>('[class*="_high-cover-editor_"] [class*="_default-cover_"]');
  if (!coverTrigger) {
    return { handled: false };
  }

  if (!ctx.options.uploadCover) {
    return { handled: true, result: { status: "skipped", message: "已跳过快手封面上传" } };
  }

  const { asset, label } = pickKuaishouCoverAsset(ctx);
  if (!asset) {
    return {
      handled: true,
      result: {
        status: "warning",
        message: "未提供快手封面素材，请在桌面端设置 3:4 或 4:3 封面后重试",
      },
    };
  }

  const fast = isDomEngineFastMode();
  const previewImgBefore = doc.querySelector<HTMLImageElement>('[class*="_default-cover_"] img');
  const prevSrc = previewImgBefore?.getAttribute("src") ?? "";

  // 1. Open cover editor modal if not already open
  let modal = findLiveCoverModal(doc);
  if (!modal) {
    coverTrigger.click();
    const openDeadline = Date.now() + (fast ? 200 : 3000);
    while (Date.now() < openDeadline) {
      await sleep(fast ? 15 : 80);
      modal = findLiveCoverModal(doc);
      if (modal) break;
    }
  }

  if (!modal) {
    return {
      handled: true,
      result: {
        status: "warning",
        message: "已点击「封面设置」，但未弹出快手封面编辑弹窗",
        selectorUsed: '[class*="_cover-full-editor_"]',
      },
    };
  }

  // 2. Switch to "上传封面" tab
  const uploadTab = Array.from(
    modal.querySelectorAll<HTMLElement>('[class*="_header-title-item_"]'),
  ).find((el) => normalizeText(el.textContent) === "上传封面");
  if (uploadTab && !uploadTab.className.includes("active")) {
    uploadTab.click();
    await sleep(fast ? 25 : 280);
  }

  // 3. If a previous cover image is already loaded in the cropper, click "清空上传" first
  const clearBtn = modal.querySelector<HTMLElement>('[class*="_cropper-upload-clear_"]');
  if (clearBtn && isElementVisible(clearBtn)) {
    clearBtn.click();
    const clearDeadline = Date.now() + (fast ? 150 : 1500);
    while (Date.now() < clearDeadline) {
      await sleep(fast ? 15 : 60);
      if (modal.querySelector('input[type="file"]')) break;
    }
  }

  // 4. Find file input STRICTLY inside the cover modal
  let fileInput: HTMLInputElement | null = null;
  const inputDeadline = Date.now() + (fast ? 200 : 2000);
  while (Date.now() < inputDeadline) {
    fileInput =
      modal.querySelector<HTMLInputElement>('[class*="_cropper-upload-upload_"] input[type="file"]') ??
      modal.querySelector<HTMLInputElement>('input[type="file"][accept*="image"]') ??
      modal.querySelector<HTMLInputElement>('input[type="file"]');
    if (fileInput) break;
    await sleep(fast ? 15 : 60);
  }

  if (!fileInput) {
    return {
      handled: true,
      result: {
        status: "warning",
        message: "已打开快手「上传封面」弹窗，但未找到图片上传控件",
        selectorUsed: '.ant-modal [class*="_cropper-upload-upload_"] input[type="file"]',
      },
    };
  }

  // 5. Inject cover file into modal's upload input
  const injected = injectFileToInput(fileInput, asset.bytes, asset.fileName, asset.mimeType);
  if (!injected) {
    return {
      handled: true,
      result: {
        status: "warning",
        message: `快手${label}注入失败，请手动上传 ${asset.fileName}`,
        selectorUsed: '.ant-modal [class*="_cropper-upload-upload_"] input[type="file"]',
      },
    };
  }

  // 6. Wait for cropper canvas (`_cutter_`) or `"清空上传"` button to confirm Kuaishou accepted the image
  let cropperReady = false;
  let errorToast = "";
  const cropperDeadline = Date.now() + (fast ? 250 : 5000);
  while (Date.now() < cropperDeadline) {
    await sleep(fast ? 15 : 100);
    if (
      modal.querySelector('[class*="_cutter_"]') ||
      modal.querySelector('[class*="_cropper-upload-clear_"]')
    ) {
      cropperReady = true;
      break;
    }
    const toasts = collectVisibleErrorToasts(doc);
    const bad = toasts.find((t) => /失败|不支持|超过|尺寸|分辨率|格式|过大|过小/.test(t));
    if (bad) {
      errorToast = bad;
      break;
    }
  }

  if (!cropperReady) {
    return {
      handled: true,
      result: {
        status: "warning",
        message: errorToast
          ? `快手拒绝了封面图片：${errorToast}`
          : `已注入快手${label}（${asset.fileName}），但裁剪预览未加载（可能图片尺寸不满足平台最低要求）`,
        selectorUsed: '.ant-modal [class*="_cropper-upload-upload_"] input[type="file"]',
      },
    };
  }

  await humanDelay(120, 260);

  // 7. Click footer "确认" button (explicitly avoid clicking "去编辑"!)
  const findConfirmBtn = (): HTMLButtonElement | null => {
    const scope = modal?.querySelector('[class*="_footer_"]') ?? modal;
    if (!scope) return null;
    const btns = Array.from(scope.querySelectorAll<HTMLButtonElement>("button"));
    return (
      btns.find((b) => normalizeText(b.textContent) === "确认" && !isButtonDisabled(b)) ??
      btns.find((b) => normalizeText(b.textContent) === "确定" && !isButtonDisabled(b)) ??
      null
    );
  };

  let confirmBtn = findConfirmBtn();
  const confirmWaitDeadline = Date.now() + (fast ? 200 : 3000);
  while (!confirmBtn && Date.now() < confirmWaitDeadline) {
    await sleep(fast ? 15 : 80);
    confirmBtn = findConfirmBtn();
  }

  if (!confirmBtn) {
    return {
      handled: true,
      result: {
        status: "warning",
        message: `已加载快手${label}（${asset.fileName}），但未找到可用的「确认」按钮，请手动点「确认」`,
        selectorUsed: '.ant-modal [class*="_footer_"] button',
      },
    };
  }

  confirmBtn.click();

  // 8. Wait for modal to close and verify preview image settled
  let modalClosed = false;
  const closeDeadline = Date.now() + (fast ? 250 : 6000);
  while (Date.now() < closeDeadline) {
    await sleep(fast ? 15 : 100);
    if (!modal.isConnected || !isElementVisible(modal) || !findLiveCoverModal(doc)) {
      modalClosed = true;
      break;
    }
  }

  if (!modalClosed) {
    return {
      handled: true,
      result: {
        status: "warning",
        message: `已点击快手封面「确认」，但弹窗尚未关闭（可能正在上传封面图片），请稍候确认`,
        selectorUsed: '.ant-modal [class*="_footer_"] button',
      },
    };
  }

  const previewImgAfter = doc.querySelector<HTMLImageElement>('[class*="_default-cover_"] img');
  const nextSrc = previewImgAfter?.getAttribute("src") ?? "";
  const updatedNote = nextSrc && nextSrc !== prevSrc ? "并已更新封面预览" : "并已确认弹窗";

  return {
    handled: true,
    result: {
      status: "success",
      message: `已上传快手${label}（${asset.fileName}）${updatedNote}`,
      selectorUsed: '.ant-modal [class*="_cropper-upload-upload_"] input[type="file"]',
    },
  };
}

/**
 * Live 2026 Kuaishou `#work-description-edit` Topic Chip Flow:
 * Typing `#tag` triggers Kuaishou's `/tag/search` autocomplete popup (`[class*="_desc-dropdown_"]`)
 * containing `[class*="_topic-item_"]` rows with `[class*="_at-tag-name_"]`.
 * Clicking the matching `[class*="_topic-item_"]` converts `#tag` into a real native
 * `<span is-tag="true"><span class="at-tag-item" data-tag-name="tag">#tag</span></span>&nbsp;` chip.
 * Caret is always re-anchored OUTSIDE any `[is-tag="true"]` chip before the next tag so tags never merge.
 */
async function fillKuaishouLiveTags(
  editorEl: HTMLElement,
  tags: string[],
  placement: "append_newline" | "append_inline",
  doc: Document,
): Promise<{ added: number; chipCount: number }> {
  const fast = isDomEngineFastMode();
  const uniqueTags: string[] = [];
  const seen = new Set<string>();
  for (const raw of tags) {
    const clean = raw.replace(/^#+/, "").trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    uniqueTags.push(clean);
    if (uniqueTags.length >= KUAISHOU_MAX_TAGS) break;
  }

  if (uniqueTags.length === 0) {
    return { added: 0, chipCount: 0 };
  }

  const insertAtCaret = (text: string) => {
    moveCaretToEnd(editorEl);
    let applied = false;
    if (typeof doc.execCommand === "function") {
      try {
        const beforeLen = (editorEl.textContent ?? "").length;
        doc.execCommand("insertText", false, text);
        applied = (editorEl.textContent ?? "").length > beforeLen || text === "\n";
      } catch {
        applied = false;
      }
    }
    if (!applied) {
      setRichTextValue(editorEl, text, { append: true });
    }
  };

  // Position cleanly at the end of existing description
  const initialText = (editorEl.textContent ?? "").replace(/\u00a0/g, " ");
  if (initialText.trim().length > 0) {
    if (placement === "append_newline") {
      insertAtCaret("\n");
    } else if (!/[\s\n]$/.test(initialText)) {
      insertAtCaret(" ");
    }
    await sleep(fast ? 10 : 90);
  }

  let added = 0;
  for (let i = 0; i < uniqueTags.length; i++) {
    const tag = uniqueTags[i];
    moveCaretToEnd(editorEl);
    const curText = (editorEl.textContent ?? "").replace(/\u00a0/g, " ");
    const needsLeadingSpace = i > 0 && curText.length > 0 && !/[\s\n]$/.test(curText);
    insertAtCaret(`${needsLeadingSpace ? " " : ""}#${tag}`);

    // Wait for Kuaishou's `/tag/search` dropdown `[class*="_desc-dropdown_"] [class*="_topic-item_"]`
    let chosen: HTMLElement | null = null;
    const waitStart = Date.now();
    const deadline = waitStart + (fast ? 120 : 1200);
    while (Date.now() < deadline) {
      await sleep(fast ? 15 : 70);
      const items = queryAllDeep<HTMLElement>(
        '[class*="_desc-dropdown_"] [class*="_topic-item_"], [class*="_topic-item_"]',
        doc,
      ).filter((el) => isElementVisible(el) && !editorEl.contains(el));

      if (items.length > 0) {
        const exact = items.find((el) => {
          const nameEl = el.querySelector<HTMLElement>('[class*="_at-tag-name_"]');
          const candidate = normalizeText(nameEl ? nameEl.textContent : el.textContent).replace(
            /^#/,
            "",
          );
          return candidate === tag;
        });
        if (exact) {
          chosen = exact;
          break;
        }
        // Wait at least 450ms for tag/search to settle before checking prefix/substring fallback
        if (Date.now() - waitStart >= (fast ? 45 : 450)) {
          const fuzzy = items.find((el) => {
            const nameEl = el.querySelector<HTMLElement>('[class*="_at-tag-name_"]');
            const candidate = normalizeText(nameEl ? nameEl.textContent : el.textContent).replace(
              /^#/,
              "",
            );
            return candidate.includes(tag) || tag.includes(candidate);
          });
          if (fuzzy) {
            chosen = fuzzy;
          }
          break;
        }
      }
    }

    if (chosen) {
      chosen.click();
      await sleep(fast ? 20 : 180);
      moveCaretToEnd(editorEl);
    } else {
      // Fallback: Space commit for custom tags not in Kuaishou autocomplete
      moveCaretToEnd(editorEl);
      editorEl.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: " ",
          code: "Space",
          keyCode: 32,
          which: 32,
          bubbles: true,
          cancelable: true,
        }),
      );
      insertAtCaret(" ");
      editorEl.dispatchEvent(
        new KeyboardEvent("keyup", {
          key: " ",
          code: "Space",
          keyCode: 32,
          which: 32,
          bubbles: true,
          cancelable: true,
        }),
      );
      await sleep(fast ? 15 : 140);
      moveCaretToEnd(editorEl);
    }

    added++;
  }

  await humanDelay(50, 100);
  const chipCount = editorEl.querySelectorAll('.at-tag-item[data-tag-name], [is-tag="true"]').length;
  return { added, chipCount };
}

interface PreparedKuaishouChapter {
  timeSec: number;
  timeText: string;
  title: string;
}

function formatMmSs(totalSecs: number): string {
  const safe = Math.max(0, Math.floor(totalSecs));
  const mm = Math.floor(safe / 60);
  const ss = safe % 60;
  return `${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
}

export function prepareKuaishouChapters(
  rawChapters: Chapter[],
  videoDurationSecs?: number,
): {
  chapters: PreparedKuaishouChapter[];
  originalCount: number;
  skippedTooClose: number;
  skippedNearEnd: number;
  truncatedTitleCount: number;
  truncatedByCap: number;
} {
  const parsed: Array<{ timeSec: number; title: string; truncatedTitle: boolean }> = [];
  for (const ch of rawChapters) {
    const secs = parseTimestampToSecs(ch.time);
    if (secs === null || secs < 0) continue;
    const rawTitle = (ch.title || ch.description || "").trim().replace(/\s+/g, " ");
    if (!rawTitle) continue;
    const clamped = clampUtf16(rawTitle, KUAISHOU_MAX_CHAPTER_TITLE_UTF16);
    if (!clamped.value) continue;
    parsed.push({
      timeSec: Math.floor(secs),
      title: clamped.value,
      truncatedTitle: clamped.truncated,
    });
  }

  parsed.sort((a, b) => a.timeSec - b.timeSec);

  const hasValidDuration =
    typeof videoDurationSecs === "number" && Number.isFinite(videoDurationSecs) && videoDurationSecs > 0;
  const maxAllowedSec = hasValidDuration
    ? Math.floor(videoDurationSecs) - KUAISHOU_MIN_CHAPTER_GAP_SECS
    : Number.POSITIVE_INFINITY;

  const filtered: PreparedKuaishouChapter[] = [];
  let skippedTooClose = 0;
  let skippedNearEnd = 0;
  let truncatedTitleCount = 0;

  for (const item of parsed) {
    if (item.timeSec > maxAllowedSec) {
      skippedNearEnd++;
      continue;
    }
    const prev = filtered[filtered.length - 1];
    if (prev && item.timeSec - prev.timeSec < KUAISHOU_MIN_CHAPTER_GAP_SECS) {
      skippedTooClose++;
      continue;
    }
    if (item.truncatedTitle) truncatedTitleCount++;
    filtered.push({
      timeSec: item.timeSec,
      timeText: formatMmSs(item.timeSec),
      title: item.title,
    });
  }

  const truncatedByCap = Math.max(0, filtered.length - KUAISHOU_MAX_CHAPTERS);
  return {
    chapters: filtered.slice(0, KUAISHOU_MAX_CHAPTERS),
    originalCount: rawChapters.length,
    skippedTooClose,
    skippedNearEnd,
    truncatedTitleCount,
    truncatedByCap,
  };
}

/**
 * Live 2026 Kuaishou Chapter Modal Flow (`#chapter-guide` -> `.ant-modal`):
 * Verified directly against live Kuaishou bundle (`index-BdxecMFu.js`):
 * - Max 10 chapters (`ld = 10`), max 12 UTF-16 chars per title (`An = 12`), gap > 5s (`>= 6s`), video >= 1 min.
 * - Pause `<video autoplay>`, clear existing chapters via `[class*="_list-header-clear_"]` for idempotency.
 * - For each chapter: seek `input[type="range"][class*="_seek_"]` -> click `[class*="_primary-btn_"]` ("添加章节")
 *   -> fill `input[class*="_editor-input-item_"]` -> click inner `"确认"` -> wait for async `/chapterCheck`
 *   to append `[class*="_list-main_"] [class*="_item_"]`.
 * - Finally click modal footer `"保存"` (`button.ant-btn-primary`) and verify `#chapter-guide` updates.
 */
async function fillKuaishouLiveChapters(
  ctx: FillContext,
  doc: Document,
  chapters: Chapter[],
): Promise<StepCallbackReturn> {
  const chapterGuide =
    doc.querySelector<HTMLElement>("#chapter-guide") ??
    doc.querySelector<HTMLElement>('[class*="_chapter_"]');

  if (!chapterGuide) {
    return {
      status: "warning",
      message: "未找到快手「添加章节」入口（可能视频未上传或未满 1 分钟）",
    };
  }

  const openBtn =
    chapterGuide.querySelector<HTMLElement>('[class*="_chapter-btn_"] [class*="_button_"]') ??
    chapterGuide.querySelector<HTMLElement>('[class*="_chapter-btn_"] button') ??
    chapterGuide.querySelector<HTMLElement>('[class*="_chapter-btn_"]');

  if (!openBtn) {
    return {
      status: "warning",
      message: "当前快手页面未显示「添加章节」按钮（快手仅支持为 1 分钟以上的视频添加章节）",
      selectorUsed: "#chapter-guide",
    };
  }

  if (isButtonDisabled(openBtn)) {
    return {
      status: "warning",
      message: "快手「添加章节」按钮当前不可用（请等待视频上传解析完成，且视频需满 1 分钟）",
      selectorUsed: '#chapter-guide [class*="_chapter-btn_"]',
    };
  }

  const fast = isDomEngineFastMode();

  // 1. Open chapter modal
  let modal = findLiveChapterModal(doc);
  if (!modal) {
    openBtn.click();
    const openDeadline = Date.now() + (fast ? 200 : 3000);
    while (Date.now() < openDeadline) {
      await sleep(fast ? 15 : 80);
      modal = findLiveChapterModal(doc);
      if (modal) break;
    }
  }

  if (!modal) {
    return {
      status: "warning",
      message: "已点击「添加章节」，但未弹出快手章节编辑弹窗",
      selectorUsed: '#chapter-guide [class*="_chapter-btn_"]',
    };
  }

  const closeModalSafely = async () => {
    const cancelBtn = Array.from(modal!.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => normalizeText(b.textContent) === "取消" && !b.closest('[class*="_editor_"]'),
    );
    if (cancelBtn) {
      cancelBtn.click();
    } else {
      modal!.querySelector<HTMLElement>('[class*="_header-close_"]')?.click();
    }
    await sleep(fast ? 20 : 200);
  };

  // 2. Immediately pause autoplay video so playhead never drifts
  const video = modal.querySelector<HTMLVideoElement>("video");
  if (video) {
    try {
      video.pause();
    } catch {
      // ignore in jsdom
    }
  }

  const seekInput = modal.querySelector<HTMLInputElement>(
    'input[class*="_seek_"], input[type="range"]',
  );
  if (!seekInput) {
    await closeModalSafely();
    return {
      status: "warning",
      message: "快手章节弹窗未加载出进度条控件",
      selectorUsed: ".ant-modal",
    };
  }

  const seekMax = Number(seekInput.max);
  const liveDurationSecs =
    video && Number.isFinite(video.duration) && video.duration > 0
      ? video.duration
      : Number.isFinite(seekMax) && seekMax > 0
        ? seekMax
        : ctx.work.common.video?.durationSecs;

  const prepared = prepareKuaishouChapters(chapters, liveDurationSecs);
  if (prepared.chapters.length === 0) {
    await closeModalSafely();
    return {
      status: "warning",
      message: "没有符合快手规则的有效章节（需在视频结束前 >5 秒且标题非空）",
      selectorUsed: "#chapter-guide",
    };
  }

  if (prepared.chapters.length === 1 && prepared.chapters[0].timeSec === 0) {
    await closeModalSafely();
    return {
      status: "warning",
      message: "快手不支持仅设置 1 个 00:00 章节（请至少配置 2 个章节）",
      selectorUsed: "#chapter-guide",
    };
  }

  // 3. Clear any pre-existing chapters for idempotent re-fill
  const getListItems = () =>
    Array.from(modal!.querySelectorAll<HTMLElement>('[class*="_list-main_"] [class*="_item_"]'));

  const clearBtn = modal.querySelector<HTMLElement>('[class*="_list-header-clear_"]');
  if (clearBtn && !isButtonDisabled(clearBtn) && getListItems().length > 0) {
    clearBtn.click();
    const clearDeadline = Date.now() + (fast ? 120 : 1200);
    while (Date.now() < clearDeadline) {
      await sleep(fast ? 15 : 60);
      if (getListItems().length === 0) break;
    }
  }

  // 4. Sequentially seek -> click 添加章节 -> type title -> click 确认 -> wait for list append
  let addedCount = 0;
  const failedTitles: string[] = [];

  for (const ch of prepared.chapters) {
    // Ensure any stale editor row is closed before seeking
    const staleEditorCancel = modal
      .querySelector('[class*="_editor_"]')
      ?.querySelectorAll<HTMLButtonElement>("button");
    if (staleEditorCancel && staleEditorCancel.length > 0) {
      const cancelRow = Array.from(staleEditorCancel).find(
        (b) => normalizeText(b.textContent) === "取消",
      );
      if (cancelRow) {
        cancelRow.click();
        await sleep(fast ? 15 : 120);
      }
    }

    if (video) {
      try {
        video.pause();
        video.currentTime = ch.timeSec;
      } catch {
        // ignore in jsdom
      }
    }
    setNativeInputValue(seekInput, String(ch.timeSec), { blur: false });

    // Wait for "+ 添加章节" button (`_primary-btn_`) to become enabled at this timestamp
    let addBtn: HTMLElement | null = null;
    const seekDeadline = Date.now() + (fast ? 150 : 1200);
    while (Date.now() < seekDeadline) {
      await sleep(fast ? 15 : 70);
      const candidate = modal.querySelector<HTMLElement>('[class*="_primary-btn_"]');
      if (candidate && !isButtonDisabled(candidate)) {
        addBtn = candidate;
        break;
      }
    }

    if (!addBtn) {
      failedTitles.push(`${ch.timeText} ${ch.title}(时间冲突)`);
      continue;
    }

    addBtn.click();

    // Wait for chapter title input to mount
    let titleInput: HTMLInputElement | null = null;
    const editorDeadline = Date.now() + (fast ? 150 : 1500);
    while (Date.now() < editorDeadline) {
      await sleep(fast ? 15 : 60);
      titleInput =
        modal.querySelector<HTMLInputElement>('input[class*="_editor-input-item_"]') ??
        modal.querySelector<HTMLInputElement>('input[placeholder*="章节"]');
      if (titleInput) break;
    }

    if (!titleInput) {
      failedTitles.push(`${ch.timeText} ${ch.title}`);
      continue;
    }

    setNativeInputValue(titleInput, ch.title, { blur: false });

    // Wait for inner "确认" button inside _editor_ to unlock
    const editorScope = titleInput.closest('[class*="_editor_"]') ?? modal;
    let rowConfirmBtn: HTMLButtonElement | null = null;
    const confirmDeadline = Date.now() + (fast ? 150 : 1200);
    while (Date.now() < confirmDeadline) {
      await sleep(fast ? 15 : 50);
      const btn = Array.from(editorScope.querySelectorAll<HTMLButtonElement>("button")).find(
        (b) => normalizeText(b.textContent) === "确认" && !isButtonDisabled(b),
      );
      if (btn) {
        rowConfirmBtn = btn;
        break;
      }
    }

    if (!rowConfirmBtn) {
      failedTitles.push(`${ch.timeText} ${ch.title}`);
      continue;
    }

    const countBefore = getListItems().length;
    rowConfirmBtn.click();

    // Wait for async `/chapterCheck` response & chapter row insertion
    let inserted = false;
    const insertDeadline = Date.now() + (fast ? 250 : 4000);
    while (Date.now() < insertDeadline) {
      await sleep(fast ? 15 : 80);
      if (getListItems().length > countBefore) {
        inserted = true;
        break;
      }
      const errToasts = collectVisibleErrorToasts(doc);
      if (errToasts.some((t) => /未通过|大于5秒|最多添加|超出视频时间/.test(t))) {
        break;
      }
    }

    if (inserted) {
      addedCount++;
    } else {
      failedTitles.push(`${ch.timeText} ${ch.title}`);
      const cancelRow = Array.from(editorScope.querySelectorAll<HTMLButtonElement>("button")).find(
        (b) => normalizeText(b.textContent) === "取消",
      );
      cancelRow?.click();
      await sleep(fast ? 15 : 150);
    }
  }

  if (addedCount === 0) {
    await closeModalSafely();
    return {
      status: "warning",
      message: `未能成功添加快手章节${failedTitles.length > 0 ? `（失败：${failedTitles.slice(0, 3).join("、")}）` : ""}`,
      selectorUsed: "#chapter-guide",
    };
  }

  // 5. Click footer "保存" button to persist chapters
  const saveBtn =
    Array.from(modal.querySelectorAll<HTMLButtonElement>("button.ant-btn-primary")).find(
      (b) => normalizeText(b.textContent) === "保存" && !isButtonDisabled(b),
    ) ??
    Array.from(modal.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => normalizeText(b.textContent) === "保存" && !isButtonDisabled(b),
    );

  if (!saveBtn) {
    return {
      status: "warning",
      message: `已在弹窗内添加 ${addedCount} 个章节，但「保存」按钮不可用，请手动点击保存`,
      selectorUsed: ".ant-modal button.ant-btn-primary",
    };
  }

  saveBtn.click();

  let savedClosed = false;
  const saveDeadline = Date.now() + (fast ? 250 : 4000);
  while (Date.now() < saveDeadline) {
    await sleep(fast ? 15 : 80);
    if (!modal.isConnected || !isElementVisible(modal) || !findLiveChapterModal(doc)) {
      savedClosed = true;
      break;
    }
  }

  if (!savedClosed) {
    return {
      status: "warning",
      message: `已点击快手章节「保存」（${addedCount} 个章节），但弹窗尚未关闭，请检查页面提示`,
      selectorUsed: ".ant-modal button.ant-btn-primary",
    };
  }

  const notes: string[] = [];
  if (prepared.truncatedByCap > 0) {
    notes.push(
      `原 ${prepared.originalCount} 个，快手上限 ${KUAISHOU_MAX_CHAPTERS} 个已截取前 ${prepared.chapters.length} 个`,
    );
  }
  if (prepared.truncatedTitleCount > 0) {
    notes.push(`${prepared.truncatedTitleCount} 条章节名已按 ≤${KUAISHOU_MAX_CHAPTER_TITLE_UTF16} 字截断`);
  }
  if (prepared.skippedTooClose > 0) {
    notes.push(`已跳过 ${prepared.skippedTooClose} 个间隔 ≤5 秒的章节`);
  }
  if (failedTitles.length > 0) {
    notes.push(`${failedTitles.length} 个未通过校验`);
  }

  return {
    status: failedTitles.length > 0 ? "warning" : "success",
    message: `已保存 ${addedCount} 个快手视频章节${notes.length > 0 ? `（${notes.join("；")}）` : ""}`,
    selectorUsed: '#chapter-guide [class*="_chapter-btn_"]',
  };
}

export const kuaishouAdapter: PlatformAdapter = {
  id: PLATFORM_ID,
  name: PLATFORM_RULES.kuaishou.name,

  matchUrl(url: string): boolean {
    return PLATFORM_RULES.kuaishou.urlPatterns.some((pattern) => pattern.test(url));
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

    // 2. Cover upload (portrait 3:4 preferred; live 2026 modal flow with fallback)
    await executeStep("cover", "上传作品封面（竖版优先）", async () => {
      const liveRes = await fillKuaishouLiveCover(ctx, doc);
      if (liveRes.handled && liveRes.result) {
        return liveRes.result;
      }

      const { asset } = pickKuaishouCoverAsset(ctx);
      return fillCoverUpload({
        platform: PLATFORM_ID,
        ctx,
        asset,
        triggerTexts: ["封面设置", "上传封面", "更换封面", "设置封面"],
        defaultInputSelectors: [
          '[class*="cover"] input[type="file"][accept*="image"]',
          'input[type="file"][accept*="image"]',
          'input[type="file"][accept*=".png"]',
          'input[type="file"][accept*=".jpg"]',
        ],
        defaultTriggerSelectors: [
          '[class*="cover-setting"] button',
          '[class*="upload-cover"] button',
          '[class*="cover-upload"] button',
          'button[class*="cover"]',
          '[class*="cover"] button',
        ],
        confirmTexts: ["确认", "确定", "完成"],
        labelPrefix: "快手封面",
      });
    });

    // 3. Description (max 500 chars)
    await executeStep("description", "填充作品描述 (≤500字)", async () => {
      if (!ctx.options.fillDescription) {
        return { status: "skipped", message: "已跳过作品描述填充" };
      }
      if (!resolved.description) {
        return { status: "skipped", message: "作品描述为空" };
      }

      const match = await findControl<HTMLElement>({
        platform: PLATFORM_ID,
        fieldKey: "description",
        defaultSelectors: KUAISHOU_EDITOR_SELECTORS,
        labelKeywords: ["作品描述", "描述"],
        labelInputSelector: RICH_EDITOR_SELECTOR,
        customSelectors: ctx.customSelectors,
        doc,
        timeoutMs: 500,
      });

      if (!match) {
        return {
          status: "warning",
          message: "未找到快手作品描述编辑器（可在设置中配置 kuaishou.description 选择器）",
        };
      }

      sharedEditorEl = match.element;
      sharedEditorSelector = match.selector;
      setRichTextValue(match.element, resolved.description);

      const truncatedNote = resolved.adjustments.find((a) => a.includes("简介"));
      return {
        status: truncatedNote ? "warning" : "success",
        message: truncatedNote
          ? `${truncatedNote}，已填入`
          : `已填入作品描述（${countGraphemes(resolved.description)}/500 字）`,
        selectorUsed: match.selector,
      };
    });

    // 4. #Topic tags (max 4 topics)
    await executeStep("tags", `添加 #话题 标签 (最多${KUAISHOU_MAX_TAGS}个)`, async () => {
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
          defaultSelectors: KUAISHOU_EDITOR_SELECTORS,
          labelKeywords: ["作品描述", "话题"],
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
          message: `未找到快手话题输入区，建议手动添加：${resolved.hashtagsText}`,
        };
      }

      // Live 2026 Kuaishou `#work-description-edit`: Space key triggers native `<span is-tag="true">` chip conversion
      if (targetEl.id === "work-description-edit") {
        const { added, chipCount } = await fillKuaishouLiveTags(
          targetEl,
          resolved.tags,
          tagPlacement,
          doc,
        );
        return {
          status: "success",
          message:
            chipCount > 0
              ? `已添加 ${chipCount}/${added} 个快手 #话题标签（上限 ${KUAISHOU_MAX_TAGS} 个）`
              : `已依次填入 ${added} 个 #话题（上限 ${KUAISHOU_MAX_TAGS} 个）`,
          selectorUsed,
        };
      }

      const added = await inputSequentialTags(targetEl, resolved.tags, {
        trigger: "dropdown",
        prefixHash: true,
        maxTags: KUAISHOU_MAX_TAGS,
        placement: tagPlacement,
        dropdownItemSelector:
          '[class*="topic-item"], [role="option"], [class*="suggest"] li, [class*="dropdown"] li',
        root: doc,
      });

      return {
        status: "success",
        message: `已依次添加 ${added} 个 #话题（上限 ${KUAISHOU_MAX_TAGS} 个）`,
        selectorUsed,
      };
    });

    // 5. Native Video Chapters (添加章节, max 10, >5s gap, ≤12 chars)
    await executeStep("chapters", "添加视频章节（最多10个）", async () => {
      if (!ctx.options.fillChapters) {
        return { status: "skipped", message: "已跳过视频章节填充" };
      }
      if (resolved.extra.enableChapters === false) {
        return { status: "skipped", message: "快手未启用视频章节" };
      }
      if (resolved.chapters.length === 0) {
        return { status: "skipped", message: "未配置视频章节" };
      }
      return fillKuaishouLiveChapters(ctx, doc, resolved.chapters);
    });

    // 6. Domain category (领域分类)
    await executeStep("category", "选择所属领域分类", async () => {
      if (!ctx.options.fillExtra) {
        return { status: "skipped", message: "已跳过领域分类" };
      }
      const category = (resolved.extra.category as string[] | undefined) ?? [];
      if (category.length === 0) {
        return { status: "skipped", message: "未配置快手领域分类" };
      }

      const res = await fillSelectOrSearchField({
        platform: PLATFORM_ID,
        fieldKey: "category",
        labelKeywords: ["所属领域", "领域分类", "领域", "分类"],
        targetValues: category,
        defaultSelectors: [
          '[class*="domain-select"]',
          '[class*="category-select"]',
          '[class*="domain"] [class*="select"]',
          '[class*="category"] [class*="select"]',
        ],
        customSelectors: ctx.customSelectors,
        doc,
        cascader: category.length > 1,
      });

      if (!res.ok && res.matched.length === 0) {
        return {
          status: "warning",
          message: `未找到领域分类选择器或未匹配「${category.join(" / ")}」`,
          selectorUsed: res.selectorUsed,
        };
      }

      if (!res.ok) {
        return {
          status: "warning",
          message: res.note ?? `领域分类仅部分匹配：${res.matched.join(" / ")}`,
          selectorUsed: res.selectorUsed,
        };
      }

      return {
        status: "success",
        message: `已选择领域分类：${res.matched.join(" > ")}`,
        selectorUsed: res.selectorUsed,
      };
    });

    // 7. Original protection (原创保护)
    await executeStep("original", "设置原创保护", () =>
      fillOriginalDeclaration({
        platform: PLATFORM_ID,
        ctx,
        desiredState: resolved.isOriginal,
        labelKeywords: ["原创保护", "原创声明", "声明原创", "原创"],
        defaultSelectors: [
          '[class*="original"] .ks-switch',
          '[class*="original"] .ant-switch',
          '[class*="original"] [role="switch"]',
          '[class*="original-switch"]',
          '[class*="original"] input[type="checkbox"]',
        ],
        platformLabel: "原创保护",
      }),
    );

    // 8. Collection (合集)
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
        labelKeywords: ["加入合集", "选择合集", "合集"],
        targetValues: [resolved.collection],
        defaultSelectors: [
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

    // 9. Location (位置)
    await executeStep("location", "设置发布位置", async () => {
      if (!ctx.options.fillExtra) {
        return { status: "skipped", message: "已跳过位置设置" };
      }
      if (!resolved.location) {
        return { status: "skipped", message: "未配置位置" };
      }

      const res = await fillSelectOrSearchField({
        platform: PLATFORM_ID,
        fieldKey: "location",
        labelKeywords: ["添加地点", "添加位置", "位置", "所在位置"],
        targetValues: [resolved.location],
        defaultSelectors: [
          'input[placeholder*="添加位置"]',
          'input[placeholder*="搜索位置"]',
          'input[placeholder*="位置"]',
          'input[placeholder*="详细地址"]',
          '[class*="location"] input',
          '[class*="poi"] input',
        ],
        customSelectors: ctx.customSelectors,
        doc,
        searchable: true,
      });

      if (!res.ok) {
        return {
          status: "warning",
          message: `未找到位置控件（目标：${resolved.location}）`,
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

    // 10. Permissions (可见权限 + 允许下载 + 允许同框合拍)
    await executeStep("permissions", "配置可见与互动权限", async () => {
      if (!ctx.options.fillExtra) {
        return { status: "skipped", message: "已跳过权限设置" };
      }

      const applied: string[] = [];
      const missed: string[] = [];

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
          applied.push(`可见权限:${visRes.matchedText ?? visibility}`);
        } else {
          missed.push("可见权限");
        }
      }

      const allowDownload = resolved.extra.allowDownload as boolean | undefined;
      if (allowDownload !== undefined) {
        const dlRes = await fillToggleSetting({
          platform: PLATFORM_ID,
          labelKeywords: ["允许下载此作品", "允许下载", "下载作品"],
          desiredState: allowDownload,
          doc,
        });
        if (dlRes.ok) {
          applied.push(allowDownload ? "允许下载" : "禁止下载");
        } else {
          missed.push("允许下载");
        }
      }

      const allowDuet = resolved.extra.allowDuet as boolean | undefined;
      if (allowDuet !== undefined) {
        const duetRes = await fillToggleSetting({
          platform: PLATFORM_ID,
          labelKeywords: [
            "允许别人跟我拍同框",
            "允许同框合拍",
            "允许合拍",
            "同框合拍",
            "同框",
          ],
          desiredState: allowDuet,
          doc,
        });
        if (duetRes.ok) {
          applied.push(allowDuet ? "允许同框合拍" : "禁止同框合拍");
        } else {
          missed.push("同框合拍");
        }
      }

      if (applied.length === 0) {
        return {
          status: "warning",
          message: `未在当前页面找到权限控件（${missed.join("、")}）`,
        };
      }

      return {
        status: "success",
        message: `已配置：${applied.join("、")}`,
      };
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
