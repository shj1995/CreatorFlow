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

  const findCoverFileInput = (modalBody: HTMLElement): HTMLInputElement | null => {
    const scoped = queryAllDeep<HTMLInputElement>(
      '[class*="selectArea-"] input.semi-upload-hidden-input, [class*="selectArea-"] input[type="file"]',
      modalBody,
    );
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

  const waitAndInject = async (
    modalBody: HTMLElement,
    asset: BinaryAssetPayload,
  ): Promise<boolean> => {
    const deadline = Date.now() + (fast ? 150 : 1500);
    let input = findCoverFileInput(modalBody);
    while (!input && Date.now() < deadline) {
      await sleep(fast ? 15 : 80);
      input = findCoverFileInput(modalBody);
    }
    if (!input) return false;
    const ok = injectFileToInput(input, asset.bytes, asset.fileName, asset.mimeType);
    if (!ok) return false;
    // Give Fabric.js cover canvas time to decode & render image before switching steps or clicking 完成
    await sleep(fast ? 30 : 950);
    return true;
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

  const wantBoth = Boolean(horizAsset && portraitAsset);
  const startWithHoriz = wantBoth || Boolean(horizAsset && !portraitAsset);

  const modalBody = await openCoverModal(startWithHoriz ? "horiz" : "vert");
  if (!modalBody) {
    return null;
  }

  const uploadedLabels: string[] = [];
  let allClosed = true;

  if (wantBoth && horizAsset && portraitAsset) {
    // Step 1: 横封面 (4:3 preferred, 16:9 fallback)
    const okH = await waitAndInject(modalBody, horizAsset);
    if (okH) uploadedLabels.push(`${horizLabel}(${horizAsset.fileName})`);

    // Check if we're in Fresh 2-step wizard mode (`设置竖封面` button/tab exists) OR Edit single-cover mode!
    const nextStepBtn =
      findModalButton(modalBody, "设置竖封面") ?? findModalStep(modalBody, "设置竖封面");

    if (nextStepBtn) {
      // Mode A: 2-step wizard in the same modal
      nextStepBtn.click();
      await sleep(fast ? 30 : 500);
      const okV = await waitAndInject(modalBody, portraitAsset);
      if (okV) uploadedLabels.push(`竖封面3:4(${portraitAsset.fileName})`);
      allClosed = await clickFinishAndWaitClose(modalBody);
    } else {
      // Mode B: Edit mode (`编辑封面`) — single-cover modal! Save & close horizontal first, then open vertical card!
      const closedH = await clickFinishAndWaitClose(modalBody);
      if (!closedH) {
        allClosed = false;
      } else {
        await sleep(fast ? 25 : 400);
        const vertModal = await openCoverModal("vert");
        if (vertModal) {
          const okV = await waitAndInject(vertModal, portraitAsset);
          if (okV) uploadedLabels.push(`竖封面3:4(${portraitAsset.fileName})`);
          allClosed = await clickFinishAndWaitClose(vertModal);
        } else {
          allClosed = false;
        }
      }
    }
  } else {
    const asset = (startWithHoriz ? horizAsset : portraitAsset) ?? singleFallback!;
    const ok = await waitAndInject(modalBody, asset);
    if (ok) {
      uploadedLabels.push(`${startWithHoriz ? horizLabel : "竖封面3:4"}(${asset.fileName})`);
    }
    if (uploadedLabels.length > 0) {
      allClosed = await clickFinishAndWaitClose(modalBody);
    }
  }

  if (uploadedLabels.length === 0) {
    return {
      status: "warning",
      message: "已打开抖音封面设置弹窗，但未找到封面上传控件（[class*=\"selectArea-\"] input[type=\"file\"]）",
      selectorUsed: ".dy-creator-content-modal-body",
    };
  }

  const missingVert = wantBoth && !uploadedLabels.some((l) => l.startsWith("竖封面"));

  return {
    status: allClosed && !missingVert ? "success" : "warning",
    message:
      allClosed && !missingVert
        ? `已上传并确认抖音封面：${uploadedLabels.join(" + ")}`
        : `已注入抖音封面（${uploadedLabels.join(" + ")}），${missingVert ? "竖封面未完成，请手动补充" : "弹窗尚未自动关闭，请点击「完成」确认"}`,
    selectorUsed: ".dy-creator-content-modal-body",
  };
}

function moveDouyinCaretToEnd(editor: HTMLElement): void {
  const doc = editor.ownerDocument ?? document;
  const win = doc.defaultView ?? window;
  editor.focus();

  const lines = editor.querySelectorAll<HTMLElement>(".ace-line");
  const lastLine = lines.length > 0 ? lines[lines.length - 1] : editor;
  const textSpans = Array.from(
    lastLine.querySelectorAll<HTMLElement>('span[data-string="true"]:not([data-enter="true"])'),
  );
  const lastSpan = textSpans[textSpans.length - 1];

  try {
    const sel = win.getSelection?.();
    if (!sel) return;
    const range = doc.createRange();
    if (lastSpan && lastSpan.firstChild && lastSpan.firstChild.nodeType === Node.TEXT_NODE) {
      range.setStart(lastSpan.firstChild, (lastSpan.firstChild.textContent ?? "").length);
    } else {
      const enterSpan = lastLine.querySelector<HTMLElement>('span[data-enter="true"]');
      if (enterSpan && enterSpan.firstChild) {
        range.setStart(enterSpan.firstChild, 0);
      } else {
        range.selectNodeContents(lastLine);
        range.collapse(false);
      }
    }
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
    doc.dispatchEvent(new Event("selectionchange"));
  } catch {
    // ignore selection failures in restricted contexts
  }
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
 * - Uses `#添加话题` toolbar button + synthetic `paste` (avoids Slate text corruption from `execCommand`).
 * - Waits up to 2.4s for `.mention-suggest-mount-dom` RPC (Douyin typically takes ~900–1050ms!),
 *   ignoring default "热点" suggestions until the exact tag appears, then clicks & verifies
 *   `<div data-mention="#">` pill creation with automatic retry so all top 5 tags are guaranteed set!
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

  // Ensure clean separator after existing description before adding tags
  const rawEditorText = (editor.textContent ?? "").replace(/[\u200B\u00A0]/g, "").trim();
  if (rawEditorText.length > 0) {
    moveDouyinCaretToEnd(editor);
    await sleep(fast ? 10 : 60);
    if (tagPlacement === "append_newline") {
      const lines = editor.querySelectorAll<HTMLElement>(".ace-line");
      const lastLineText = (lines[lines.length - 1]?.textContent ?? "")
        .replace(/[\u200B\u00A0]/g, "")
        .trim();
      if (lastLineText.length > 0) {
        pasteTextToDouyinEditor(editor, "\n");
        await sleep(fast ? 15 : 100);
      }
    } else if (!rawEditorText.endsWith(" ")) {
      pasteTextToDouyinEditor(editor, " ");
      await sleep(fast ? 15 : 60);
    }
  }

  const findExactSuggestItem = (tag: string): HTMLElement | null => {
    const mount = queryDeep<HTMLElement>(".mention-suggest-mount-dom", doc);
    if (!mount || !isElementVisible(mount)) return null;
    const items = Array.from(mount.querySelectorAll<HTMLElement>('[class*="tag-hash-"]')).filter(
      (el) => Boolean(el.querySelector('[class*="tag-hash-view-name-"]')) && isElementVisible(el),
    );
    const targetLower = tag.toLowerCase();
    return (
      items.find((it) => {
        const name = normalizeText(
          it.querySelector('[class*="tag-hash-view-name-"]')?.textContent,
        ).replace(/^#+/, "");
        return name.toLowerCase() === targetLower;
      }) ?? null
    );
  };

  const insertSingleTag = async (tag: string): Promise<boolean> => {
    const pillsBefore = readDouyinMentionPills(editor).length;

    moveDouyinCaretToEnd(editor);
    await sleep(fast ? 10 : 60);

    if (toolbarBtn) {
      toolbarBtn.click();
      await sleep(fast ? 20 : 140);
      pasteTextToDouyinEditor(editor, tag);
    } else {
      pasteTextToDouyinEditor(editor, `#${tag}`);
    }

    // Wait up to 2400ms for Douyin's hashtag search RPC (~900–1050ms live) to return exact match
    const deadline = Date.now() + (fast ? 120 : 2400);
    let exactItem: HTMLElement | null = null;
    while (Date.now() < deadline) {
      exactItem = findExactSuggestItem(tag);
      if (exactItem) break;
      await sleep(fast ? 15 : 60);
    }

    if (exactItem) {
      exactItem.click();
      await sleep(fast ? 25 : 200);
    } else {
      // Custom / offline hashtag fallback: Space commits hashtag in editor-kit
      pasteTextToDouyinEditor(editor, " ");
      await sleep(fast ? 25 : 200);
    }

    // Verify real `<div data-mention="#">` pill appeared
    if (readDouyinMentionPills(editor).length > pillsBefore) {
      return true;
    }

    // Self-healing confirmation pass: check if dropdown is still open with exact match, else press Enter + Space
    const lateExact = findExactSuggestItem(tag);
    if (lateExact) {
      lateExact.click();
      await sleep(fast ? 25 : 220);
      if (readDouyinMentionPills(editor).length > pillsBefore) {
        return true;
      }
    }

    editor.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        code: "Enter",
        keyCode: 13,
        which: 13,
        bubbles: true,
        cancelable: true,
      }),
    );
    await sleep(fast ? 15 : 120);
    if (readDouyinMentionPills(editor).length > pillsBefore) {
      return true;
    }

    pasteTextToDouyinEditor(editor, " ");
    await sleep(fast ? 20 : 160);
    return readDouyinMentionPills(editor).length > pillsBefore;
  };

  for (const tag of tagsToInsert) {
    let ok = await insertSingleTag(tag);
    if (!ok) {
      // One full retry in case network RPC lagged on first try (only if pill doesn't exist yet)
      const nowLower = new Set(readDouyinMentionPills(editor).map((p) => p.toLowerCase()));
      if (!nowLower.has(tag.toLowerCase()) && nowLower.size < DOUYIN_MAX_TAGS) {
        await sleep(fast ? 20 : 250);
        ok = await insertSingleTag(tag);
      }
    }
    void ok;
    await humanDelay(40, 90);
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
      if (
        match.element.hasAttribute("data-slate-editor") ||
        match.element.className.includes("editor-kit-container")
      ) {
        await clearDouyinSlateEditor(match.element, doc, isDomEngineFastMode());
      }
      setRichTextValue(match.element, resolved.description);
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
