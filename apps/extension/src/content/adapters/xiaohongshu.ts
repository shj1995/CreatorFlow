import {
  countGraphemes,
  PLATFORM_RULES,
  resolvePlatformPayload,
  truncateGraphemes,
  type Chapter,
  type FillContext,
  type FillReport,
  type FillStepResult,
  type PlatformAdapter,
} from "@creatorflow/shared";
import {
  humanDelay,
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
  fillVisibilitySetting,
  findControl,
  getRootDocument,
  RICH_EDITOR_SELECTOR,
  TEXT_INPUT_SELECTOR,
} from "./shared";

const PLATFORM_ID = "xiaohongshu" as const;

const XHS_EDITOR_SELECTORS = [
  "#post-textarea",
  '.tiptap.ProseMirror[contenteditable="true"]',
  '.ProseMirror[contenteditable="true"]',
  '.ql-editor[contenteditable="true"]',
  '[data-placeholder*="输入正文描述"]',
  '[placeholder*="输入正文描述"]',
  '[aria-placeholder*="输入正文描述"]',
  '.post-content [contenteditable="true"]',
  '.c-input_inner [contenteditable="true"]',
  '[contenteditable="true"]',
];

function parseChapterTime(timeStr: string): { totalSecs: number; mm: string; ss: string } {
  const parts = timeStr
    .trim()
    .split(":")
    .map((p) => parseInt(p.trim(), 10) || 0);
  if (parts.length === 3) {
    const totalMins = parts[0] * 60 + parts[1];
    const sec = Math.max(0, Math.min(59, parts[2]));
    return {
      totalSecs: totalMins * 60 + sec,
      mm: String(totalMins).padStart(2, "0"),
      ss: String(sec).padStart(2, "0"),
    };
  }
  const min = Math.max(0, parts[0] ?? 0);
  const sec = Math.max(0, Math.min(59, parts[1] ?? 0));
  return {
    totalSecs: min * 60 + sec,
    mm: String(min).padStart(2, "0"),
    ss: String(sec).padStart(2, "0"),
  };
}

function formatMmSs(totalSecs: number): { hh: string; mm60: string; mm: string; ss: string; display: string } {
  const safe = Math.max(0, Math.floor(totalSecs));
  const hours = Math.floor(safe / 3600);
  const min60 = Math.floor((safe % 3600) / 60);
  const totalMin = Math.floor(safe / 60);
  const sec = safe % 60;
  const hh = String(hours).padStart(2, "0");
  const mm60 = String(min60).padStart(2, "0");
  const mm = String(totalMin).padStart(2, "0");
  const ss = String(sec).padStart(2, "0");
  return { hh, mm60, mm, ss, display: `${mm}:${ss}` };
}

/**
 * Truncates `text` cleanly on grapheme boundaries so BOTH grapheme count AND UTF-16 `.length`
 * stay <= `maxLen`. Xiaohongshu's Vue `ChapterItem` checks `value.length > 11` / `> 100` (UTF-16)
 * and silently ignores inputs that exceed it (e.g. 10 CJK chars + 1 emoji = 11 graphemes = 12 UTF-16).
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

/**
 * Waits for `<video>` to genuinely settle on `targetSecs` and remain stable across Xiaohongshu's
 * `VideoTimeline` 150ms scroll-feedback timer (`J() -> Q() -> emit("timeClick")` -> `eP(scrollLeft)`).
 *
 * Root cause of Xiaohongshu's intermittent "不允许添加相同时刻点章节" toast:
 * When `<video>` jumps by >5s, Xiaohongshu's `VideoTimeline.X()` calls `scrollTo({ behavior: "auto" })`
 * and synchronously clears its `ignoreScroll` flag (`g = false`) BEFORE the browser fires the async
 * `scroll` event. The `scroll` handler `J()` mistakes the programmatic scroll for user scrolling,
 * blocks timeline sync (`h = true`) for 150ms, and fires a delayed `setTimeout(..., 150)` that writes
 * the stale `scrollLeft` timestamp back into `video.currentTime` — reverting the next chapter's seek
 * onto the previous chapter's timestamp right before `.add-chapter-btn` is clicked!
 */
async function seekXiaohongshuVideo(
  videoEl: HTMLVideoElement,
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

  const assignSeek = () => {
    try {
      if (!videoEl.paused) videoEl.pause();
      videoEl.currentTime = targetSecs;
    } catch {
      // ignore
    }
  };

  assignSeek();

  const deadline = Date.now() + 2400;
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
    if (diff < 0.5) {
      if (!videoEl.seeking) {
        if (stableSince === null) {
          stableSince = Date.now();
        }
        // Hold steady >= 200ms so VideoTimeline's 150ms delayed Q() callback expires without reverting us
        if (Date.now() - stableSince >= 200) {
          return true;
        }
      } else {
        // Brief seek flicker at the same targetSecs (e.g. VideoTimeline echoed targetSecs) -> reset stability window
        stableSince = null;
      }
    } else {
      // Video got reverted to a stale timestamp (e.g. VideoTimeline 150ms timer or maxScroll clamp) -> re-seek!
      stableSince = null;
      if (Date.now() - lastReissue >= 120) {
        assignSeek();
        lastReissue = Date.now();
      }
    }

    await sleep(30);
  }

  return Math.abs((videoEl.currentTime || 0) - targetSecs) < 1.0;
}

function readOccupiedChapterSeconds(modal: HTMLElement, excludeItem?: Element | null): number[] {
  const occupied: number[] = [];
  for (const item of Array.from(modal.querySelectorAll<HTMLElement>(".chapter-item"))) {
    if (excludeItem && item === excludeItem) continue;
    const tfs = item.querySelectorAll<HTMLInputElement>(".time-field");
    if (tfs.length >= 3) {
      const h = parseInt(tfs[0].value || "0", 10);
      const m = parseInt(tfs[1].value || "0", 10);
      const s = parseInt(tfs[2].value || "0", 10);
      if (!Number.isNaN(h) && !Number.isNaN(m) && !Number.isNaN(s)) {
        occupied.push(h * 3600 + m * 60 + s);
      }
    } else if (tfs.length >= 2) {
      const m = parseInt(tfs[0].value || "0", 10);
      const s = parseInt(tfs[1].value || "0", 10);
      if (!Number.isNaN(m) && !Number.isNaN(s)) {
        occupied.push(m * 60 + s);
      }
    }
  }
  return occupied;
}

/**
 * Picks a timestamp respecting Xiaohongshu's validation rules (`eS`):
 * - At least 3 seconds away from EVERY existing chapter (`Math.abs(t - occ) >= 3`, prefers `>= 4`)
 * - Within `[0, maxSec]` (where `maxSec <= duration - 3`)
 */
function pickFreeSecond(occupied: number[], preferred: number, maxSec: number): number | null {
  const isFree = (sec: number, minGap: number) =>
    sec >= 0 && sec <= maxSec && occupied.every((occ) => Math.abs(occ - sec) >= minGap);

  for (const minGap of [4, 3]) {
    if (isFree(preferred, minGap)) {
      return preferred;
    }
    const maxDelta = Math.max(maxSec, 120);
    for (let delta = 1; delta <= maxDelta; delta++) {
      const up = preferred + delta;
      if (up <= maxSec && isFree(up, minGap)) return up;
      const down = preferred - delta;
      if (down >= 0 && isFree(down, minGap)) return down;
    }
  }
  return null;
}

/**
 * Dedicated handler for Xiaohongshu's live `.chapter-container .add-box` -> `.creator-chapter-content`
 * modal editor (with xgplayer `<video>`, `VideoTimeline`, `.add-chapter-btn`, `.chapter-item` split
 * HH:MM:SS / MM:SS + 11-char `.title-field` + 100-char `.description-field`, `.summary-textarea`,
 * and `.confirm-button` "保存章节").
 * Returns `null` when `.chapter-container .add-box` is absent so caller can fall back cleanly to `fillChaptersSection`.
 */
async function fillXiaohongshuChaptersModal(opts: {
  doc: Document;
  chapters: Chapter[];
  chaptersText: string;
  description: string;
}): Promise<StepCallbackReturn | null> {
  const { doc, chapters, chaptersText, description } = opts;
  const entryBox = queryDeep<HTMLElement>(".chapter-container .add-box", doc);
  if (!entryBox || !isElementVisible(entryBox)) {
    return null;
  }

  const fast = isDomEngineFastMode();
  entryBox.click();
  const modal = await waitForElement<HTMLElement>(".creator-chapter-content", {
    root: doc,
    timeoutMs: fast ? 200 : 1500,
    visibleOnly: true,
  });
  if (!modal) {
    return null;
  }

  const videoEl = queryDeep<HTMLVideoElement>("video", modal);
  if (videoEl) {
    try {
      videoEl.pause();
    } catch {
      // ignore in jsdom
    }
    // Wait briefly for video metadata (`readyState >= 1`) so seeking is never ignored on freshly mounted modal
    if (!fast && videoEl.readyState < 1) {
      const metaDeadline = Date.now() + 2000;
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

  // Clear previously added chapters if clear-btn is enabled so re-running is idempotent
  const clearBtn = queryDeep<HTMLButtonElement>(".chapter-list .clear-btn", modal);
  if (clearBtn && !clearBtn.disabled && !clearBtn.className.includes("disabled")) {
    clearBtn.click();
    await sleep(fast ? 15 : 220);
  }

  // Fill optional 100-char content summary if empty
  const summaryTextarea = queryDeep<HTMLTextAreaElement>(".summary-textarea", modal);
  if (summaryTextarea && !summaryTextarea.value.trim() && description.trim()) {
    const maxSummary = parseInt(summaryTextarea.getAttribute("maxlength") || "100", 10) || 100;
    const cleanSummary = truncateUtf16Safe(description.replace(/\s+/g, " ").trim(), maxSummary).value;
    setNativeInputValue(summaryTextarea, cleanSummary);
    await sleep(fast ? 10 : 80);
  }

  // Xiaohongshu rejects chapters within the last 3 seconds of video (`duration - t < 3`)
  const maxVideoSec =
    videoEl && Number.isFinite(videoEl.duration) && videoEl.duration > 4
      ? Math.max(0, Math.floor(videoEl.duration - 3.05))
      : Number.MAX_SAFE_INTEGER;

  // Deduplicate exact duplicate timestamps & enforce Xiaohongshu's 3-second minimum gap upfront
  const dedupedChapters: Array<{
    ch: Chapter;
    targetSecs: number;
    hh: string;
    mm60: string;
    mm: string;
    ss: string;
  }> = [];
  const plannedSecs: number[] = [];
  let skippedConflictCount = 0;

  for (const ch of chapters) {
    const parsed = parseChapterTime(ch.time);
    const clampedSec = Math.min(parsed.totalSecs, maxVideoSec);
    if (plannedSecs.some((sec) => Math.abs(sec - clampedSec) < 3)) {
      skippedConflictCount++;
      continue;
    }
    plannedSecs.push(clampedSec);
    const fmt = formatMmSs(clampedSec);
    dedupedChapters.push({
      ch,
      targetSecs: clampedSec,
      hh: fmt.hh,
      mm60: fmt.mm60,
      mm: fmt.mm,
      ss: fmt.ss,
    });
  }

  const readVisibleToast = (): string => {
    const toastEl = queryAllDeep<HTMLElement>(
      ".d-toast, .d-message, .el-message, .d-notification",
      doc,
    ).find((el) => isElementVisible(el) && normalizeText(el.textContent));
    return toastEl ? normalizeText(toastEl.textContent) : "";
  };

  let filledCount = 0;
  let truncatedCount = 0;
  let stopToast = "";
  let hitPlatformLimit = false;

  for (let i = 0; i < dedupedChapters.length; i++) {
    const { ch, targetSecs, hh, mm60, mm, ss } = dedupedChapters[i];

    const addBtn = queryDeep<HTMLButtonElement>(".add-chapter-btn", modal);
    if (!addBtn || addBtn.disabled || addBtn.className.includes("disabled")) {
      if (filledCount > 0) {
        hitPlatformLimit = true;
      }
      break;
    }

    if (videoEl) {
      await seekXiaohongshuVideo(videoEl, targetSecs, fast);
    }

    const beforeCount = modal.querySelectorAll(".chapter-item").length;
    addBtn.click();
    await sleep(fast ? 20 : 140);

    let items = Array.from(modal.querySelectorAll<HTMLElement>(".chapter-item"));
    let usedFallbackSec = false;

    // Self-healing retry if Xiaohongshu rejected due to stale seek / duplicate / 3s-proximity toast
    if (items.length <= beforeCount) {
      const toast = readVisibleToast();
      const isTimeConflictErr = /相同|重复|已存在|3秒|5秒|最后/.test(toast);

      if (videoEl && (isTimeConflictErr || !toast)) {
        const occupied = readOccupiedChapterSeconds(modal);
        // If video already sat at targetSecs yet platform still rejected it, mark currentTime as occupied so retry picks a distinct free slot
        if (Math.abs((videoEl.currentTime || 0) - targetSecs) < 1.0) {
          occupied.push(Math.round(videoEl.currentTime || targetSecs));
        }
        const safeMax =
          maxVideoSec === Number.MAX_SAFE_INTEGER ? Math.max(targetSecs + 60, 300) : maxVideoSec;
        const fallbackSec = pickFreeSecond(occupied, targetSecs, safeMax);
        if (fallbackSec !== null) {
          await seekXiaohongshuVideo(videoEl, fallbackSec, fast);
          const retryBtn = queryDeep<HTMLButtonElement>(".add-chapter-btn", modal);
          if (retryBtn && !retryBtn.disabled && !retryBtn.className.includes("disabled")) {
            retryBtn.click();
            await sleep(fast ? 20 : 160);
            items = Array.from(modal.querySelectorAll<HTMLElement>(".chapter-item"));
            usedFallbackSec = items.length > beforeCount;
          }
        }
      }

      if (items.length <= beforeCount) {
        const latestToast = readVisibleToast() || toast;
        if (latestToast) {
          stopToast = latestToast;
        }
        if (/上限|最多/.test(latestToast)) {
          hitPlatformLimit = true;
          break;
        }
        if (isTimeConflictErr) {
          continue;
        }
        break;
      }
    }

    const editing =
      items.find((it) => it.getAttribute("is-confirmed") === "false") ??
      items[items.length - 1];

    const timeFields = Array.from(editing.querySelectorAll<HTMLInputElement>(".time-field"));
    const hoursEl = editing.querySelector<HTMLInputElement>(".hours-field");
    const minEl =
      editing.querySelector<HTMLInputElement>(".minutes-field") ??
      (hoursEl ? timeFields[1] : timeFields[0]);
    const secEl = hoursEl
      ? (timeFields.length > 2 ? timeFields[2] : null)
      : (timeFields.length > 1 ? timeFields[1] : null);
    const titleEl = editing.querySelector<HTMLInputElement>(".title-field");
    const descEl = editing.querySelector<HTMLTextAreaElement>(".description-field");

    // Batch edits with `{ blur: false }` so `ChapterItem` only fires `onActive` & `confirm`/`sort` ONCE per row!
    let lastEditedEl: HTMLInputElement | HTMLTextAreaElement | null = null;

    // Only write time fields when they differ from intended timestamp (e.g. jsdom / fallback retry)
    const occupiedOthers = usedFallbackSec ? readOccupiedChapterSeconds(modal, editing) : [];
    const canApplyTargetTime =
      !usedFallbackSec ||
      occupiedOthers.every((occ) => Math.abs(occ - targetSecs) >= 3);

    if (canApplyTargetTime) {
      if (hoursEl) {
        if (hoursEl.value.trim() !== hh) {
          setNativeInputValue(hoursEl, hh, { blur: false });
          lastEditedEl = hoursEl;
        }
        if (minEl && minEl.value.trim() !== mm60) {
          setNativeInputValue(minEl, mm60, { blur: false });
          lastEditedEl = minEl;
        }
      } else if (minEl && minEl.value.trim() !== mm) {
        setNativeInputValue(minEl, mm, { blur: false });
        lastEditedEl = minEl;
      }
      if (secEl && secEl.value.trim() !== ss) {
        setNativeInputValue(secEl, ss, { blur: false });
        lastEditedEl = secEl;
      }
    }

    if (titleEl) {
      const maxTitleLen = parseInt(titleEl.getAttribute("maxlength") || "11", 10) || 11;
      const cleanTitle = ch.title.trim();
      const titleRes = truncateUtf16Safe(cleanTitle, maxTitleLen);
      const explicitDesc = ch.description?.trim() ?? "";

      if (titleRes.truncated) {
        truncatedCount++;
      }
      setNativeInputValue(titleEl, titleRes.value, { blur: false });
      lastEditedEl = titleEl;

      if (descEl) {
        const maxDescLen = parseInt(descEl.getAttribute("maxlength") || "100", 10) || 100;
        if (explicitDesc) {
          setNativeInputValue(descEl, truncateUtf16Safe(explicitDesc, maxDescLen).value, {
            blur: false,
          });
          lastEditedEl = descEl;
        } else if (titleRes.truncated) {
          setNativeInputValue(descEl, truncateUtf16Safe(cleanTitle, maxDescLen).value, {
            blur: false,
          });
          lastEditedEl = descEl;
        }
      }
    }

    // Commit current chapter row (`is-confirmed="true"`) cleanly ONCE via blur + header click
    lastEditedEl?.blur();
    const headerTitle = queryDeep<HTMLElement>(".chapter-list-title", modal);
    headerTitle?.click();
    await humanDelay(35, 70);
    filledCount++;
  }

  if (filledCount === 0) {
    queryDeep<HTMLElement>(".cancel-button", modal)?.click();
    return {
      status: "warning",
      message: `已打开小红书章节弹窗但未能添加章节${stopToast ? `（平台提示：${stopToast}）` : ""}。可手动复制：\n${chaptersText}`,
      selectorUsed: ".creator-chapter-content",
    };
  }

  // Click "保存章节" (.confirm-button) and wait for modal close
  const confirmBtn = queryDeep<HTMLButtonElement>(".confirm-button", modal);
  let saved = false;
  if (confirmBtn && !confirmBtn.disabled && !confirmBtn.className.includes("disabled")) {
    confirmBtn.click();
    await sleep(fast ? 30 : 450);
    saved = !modal.isConnected || !isElementVisible(modal);
  }

  const truncNote = truncatedCount > 0 ? `（其中 ${truncatedCount} 条超过小红书 11 字上限，已自动精简标题并将完整标题写入章节描述）` : "";
  const conflictNote =
    skippedConflictCount > 0
      ? `（已自动去重/跳过 ${skippedConflictCount} 条时刻点重复或间隔不足 3 秒的章节）`
      : "";

  if (filledCount < dedupedChapters.length) {
    const limitReason = hitPlatformLimit
      ? `（已达小红书最多 ${filledCount} 个章节上限）`
      : stopToast
        ? `（平台提示：${stopToast}）`
        : "";
    return {
      status: saved && hitPlatformLimit ? "success" : "warning",
      message: `已填充${saved ? "并保存" : ""} ${filledCount}/${chapters.length} 个章节${limitReason}${conflictNote}${truncNote}`,
      selectorUsed: ".creator-chapter-content",
    };
  }

  return {
    status: saved ? "success" : "warning",
    message: saved
      ? `已填充并保存 ${filledCount} 个小红书视频章节${conflictNote}${truncNote}`
      : `已填充 ${filledCount} 个章节，请手动点击弹窗右下角「保存章节」${conflictNote}${truncNote}`,
    selectorUsed: ".creator-chapter-content",
  };
}

/**
 * Dedicated handler for Xiaohongshu's `.collection-plugin-button` -> `.collection-plugin-popover .item`
 * with smart bidirectional prefix/containment matching (e.g. "七年级数学上册" matches "七年级数学").
 */
async function fillXiaohongshuCollectionPopover(
  doc: Document,
  targetCollection: string,
): Promise<{ ok: boolean; matchedText?: string; selectorUsed?: string; available?: string[] } | null> {
  const trigger = queryDeep<HTMLElement>(".collection-plugin-button", doc);
  if (!trigger || !isElementVisible(trigger)) {
    return null;
  }

  const fast = isDomEngineFastMode();
  trigger.click();
  const popover = await waitForElement<HTMLElement>(".collection-plugin-popover", {
    root: doc,
    timeoutMs: fast ? 120 : 800,
    visibleOnly: true,
  });
  if (!popover) {
    return null;
  }

  const items = Array.from(popover.querySelectorAll<HTMLElement>(".item")).filter((el) =>
    isElementVisible(el),
  );
  const targetNorm = normalizeText(targetCollection);
  const parsedItems = items.map((el) => ({
    el,
    label: normalizeText(el.querySelector(".item-label")?.textContent ?? el.textContent),
  }));

  const exact = parsedItems.find((x) => x.label === targetNorm);
  const contains =
    exact ??
    parsedItems.find(
      (x) =>
        x.label.length >= 2 &&
        (x.label.includes(targetNorm) || targetNorm.includes(x.label)),
    );

  if (contains) {
    contains.el.click();
    await sleep(fast ? 15 : 150);
    return {
      ok: true,
      matchedText: contains.label,
      selectorUsed: ".collection-plugin-button",
    };
  }

  // Close popover cleanly when no match found
  trigger.click();
  return {
    ok: false,
    selectorUsed: ".collection-plugin-button",
    available: parsedItems.map((x) => x.label).filter(Boolean),
  };
}

export const xiaohongshuAdapter: PlatformAdapter = {
  id: PLATFORM_ID,
  name: PLATFORM_RULES.xiaohongshu.name,

  matchUrl(url: string): boolean {
    return PLATFORM_RULES.xiaohongshu.urlPatterns.some((pattern) => pattern.test(url));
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

    // 2. Cover upload (3:4 portrait preferred, landscape fallback) + 2-step cover modal + 3:4 crop confirm
    await executeStep("cover", "上传竖版封面 (3:4 优先)", () => {
      const coverAsset =
        ctx.portraitCoverAsset ??
        ctx.coverAsset ??
        ctx.fourByThreeCoverAsset ??
        ctx.landscapeCoverAsset;
      return fillCoverUpload({
        platform: PLATFORM_ID,
        ctx,
        asset: coverAsset,
        triggerTexts: ["编辑封面", "修改封面", "更换封面", "封面设置", "选择封面", "上传封面"],
        modalUploadTabTexts: ["上传封面", "本地上传", "自定义封面", "从本地上传", "上传图片", "重新上传"],
        preferredCropRatioText: "3:4",
        allowHiddenTrigger: true,
        defaultInputSelectors: [
          '.d-modal .d-tabs-pane[name="uploadTab"] input.upload-input[type="file"]',
          '.d-modal input.upload-input[type="file"][accept*="image"]',
          '.d-modal input[type="file"][accept*="image"]',
          '[role="dialog"] input[type="file"][accept*="image"]',
          '[class*="cover"] input[type="file"][accept*="image"]',
          'input[type="file"][accept*="image"]',
          'input[type="file"][accept*=".png"]',
          'input[type="file"][accept*=".jpg"]',
          'input[type="file"][accept*=".jpeg"]',
        ],
        defaultTriggerSelectors: [
          ".cover-edit-entry",
          ".cover-edit-entry-text",
          '[class*="cover-setting"]',
          '[class*="set-cover"]',
          '[class*="change-cover"]',
          '[class*="upload-cover"]',
        ],
        confirmTexts: ["确定", "完成", "确认", "保存"],
        labelPrefix: "小红书封面",
      });
    });

    // 3. Short title (strict max 20 chars)
    await executeStep("title", "填充短标题 (≤20字)", async () => {
      if (!ctx.options.fillTitle) {
        return { status: "skipped", message: "已跳过标题填充" };
      }

      const rawSource =
        ctx.work.platforms.xiaohongshu.titleOverride?.trim() ||
        ctx.work.common.shortTitle.trim() ||
        ctx.work.common.title.trim();

      if (!rawSource) {
        return { status: "warning", message: "作品短标题与主标题均为空" };
      }

      const safeTitle = truncateGraphemes(resolved.shortTitle || rawSource, 20).value;
      const wasTruncated =
        countGraphemes(rawSource) > 20 ||
        resolved.adjustments.some((a) => a.includes("标题"));

      const match = await findControl<HTMLInputElement>({
        platform: PLATFORM_ID,
        fieldKey: ["title", "shortTitle"],
        defaultSelectors: [
          'input[placeholder*="填写标题会有更多赞哦"]',
          'input[placeholder*="填写标题"]',
          'input.d-text[placeholder*="标题"]',
          '.titleInput input',
          'input[placeholder*="标题"]',
        ],
        labelKeywords: ["标题", "笔记标题"],
        labelInputSelector: TEXT_INPUT_SELECTOR,
        customSelectors: ctx.customSelectors,
        doc,
        timeoutMs: 600,
      });

      if (!match) {
        return {
          status: "warning",
          message: "未找到小红书标题输入框（可在设置中配置 xiaohongshu.title 选择器）",
        };
      }

      setNativeInputValue(match.element, safeTitle);
      const finalLen = countGraphemes(safeTitle);
      if (wasTruncated) {
        return {
          status: "warning",
          message: `原标题超过 20 字（原 ${countGraphemes(rawSource)} 字），已安全截断至 ${finalLen} 字并填入：${safeTitle}`,
          selectorUsed: match.selector,
        };
      }

      return {
        status: "success",
        message: `已填入短标题（${finalLen}/20 字）`,
        selectorUsed: match.selector,
      };
    });

    // 4. Description / Note body (TipTap / ProseMirror / Quill, max 1000 chars)
    await executeStep("description", "填充正文内容", async () => {
      if (!ctx.options.fillDescription) {
        return { status: "skipped", message: "已跳过正文填充" };
      }
      if (!resolved.description) {
        return { status: "skipped", message: "正文内容为空" };
      }

      const match = await findControl<HTMLElement>({
        platform: PLATFORM_ID,
        fieldKey: "description",
        defaultSelectors: XHS_EDITOR_SELECTORS,
        labelKeywords: ["正文", "正文描述", "笔记正文"],
        labelInputSelector: RICH_EDITOR_SELECTOR,
        customSelectors: ctx.customSelectors,
        doc,
        timeoutMs: 500,
      });

      if (!match) {
        return {
          status: "warning",
          message: "未找到小红书正文编辑器（可在设置中配置 xiaohongshu.description 选择器）",
        };
      }

      sharedEditorEl = match.element;
      sharedEditorSelector = match.selector;
      setRichTextValue(match.element, resolved.description);
      return {
        status: "success",
        message: `已填入正文（${countGraphemes(resolved.description)} 字）`,
        selectorUsed: match.selector,
      };
    });

    // 5. #Topic tags with autocomplete dropdown selection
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
          defaultSelectors: XHS_EDITOR_SELECTORS,
          labelKeywords: ["正文", "话题"],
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
          message: `未找到正文/话题编辑区，建议手动添加：${resolved.hashtagsText}`,
        };
      }

      const added = await inputSequentialTags(targetEl, resolved.tags, {
        trigger: "dropdown",
        prefixHash: true,
        maxTags: 10,
        placement: tagPlacement,
        dropdownItemSelector:
          '.publish-topic-item, [class*="topic-item"], [class*="mention-item"], [role="option"], [class*="suggest"] li, [class*="dropdown"] li',
        root: doc,
      });

      return {
        status: "success",
        message: `已依次添加 ${added} 个 #话题 标签`,
        selectorUsed,
      };
    });

    // 6. Original declaration (原创声明: .original-wrapper .d-switch-simulator -> .creator-modal-style -> 「声明原创」)
    await executeStep("original", "设置原创声明", () =>
      fillOriginalDeclaration({
        platform: PLATFORM_ID,
        ctx,
        desiredState: resolved.isOriginal,
        labelKeywords: ["原创声明", "声明原创", "原创"],
        actionButtonTexts: ["去声明", "声明原创", "申请原创", "开启原创", "去开启"],
        defaultSelectors: [
          ".original-wrapper .d-switch-simulator",
          ".original-wrapper .d-switch",
          '[class*="original"] .d-switch',
          '[class*="original"] [role="switch"]',
          '[class*="original-switch"]',
          '[class*="original"] input[type="checkbox"]',
        ],
        platformLabel: "原创声明",
      }),
    );

    // 7. Video Chapters (视频章节: live `.chapter-container .add-box` -> `.creator-chapter-content` modal, with inline fallback)
    await executeStep("chapters", "填充视频章节", async () => {
      if (!ctx.options.fillChapters) {
        return { status: "skipped", message: "已跳过章节看点填充" };
      }
      const chaptersEnabled =
        ctx.work.platforms.xiaohongshu.enableChapters !== false &&
        resolved.extra.enableChapters !== false;
      if (!chaptersEnabled || resolved.chapters.length === 0) {
        return { status: "skipped", message: "未配置章节看点数据" };
      }

      if (!ctx.customSelectors?.chapters) {
        const modalResult = await fillXiaohongshuChaptersModal({
          doc,
          chapters: resolved.chapters,
          chaptersText: resolved.chaptersText,
          description: resolved.description,
        });
        if (modalResult) {
          return modalResult;
        }
      }

      return fillChaptersSection({
        platform: PLATFORM_ID,
        ctx,
        chapters: resolved.chapters,
        chaptersText: resolved.chaptersText,
        enabled: chaptersEnabled,
        sectionTriggerTexts: ["添加章节", "视频章节", "标记重点", "章节设置", "分段", "章节"],
        addRowButtonTexts: ["添加章节", "新增章节", "添加重点", "标记重点", "添加分段", "+ 添加"],
        defaultContainerSelectors: [
          '[class*="video-chapter"]',
          '[class*="chapter-editor"]',
          '[class*="chapter-list"]',
          '[class*="chapter-section"]',
          '[class*="mark-point"]',
          '[class*="chapter"]',
        ],
      });
    });

    // 8. Collection (合集: live `.collection-plugin-button` -> `.collection-plugin-popover .item`, with generic fallback)
    await executeStep("collection", "选择加入合集", async () => {
      if (!ctx.options.fillExtra) {
        return { status: "skipped", message: "已跳过合集选择" };
      }
      if (!resolved.collection) {
        return { status: "skipped", message: "未配置合集" };
      }

      if (!ctx.customSelectors?.collection) {
        const popRes = await fillXiaohongshuCollectionPopover(doc, resolved.collection);
        if (popRes) {
          if (popRes.ok) {
            const matchedNote =
              popRes.matchedText && popRes.matchedText !== resolved.collection
                ? `（自动匹配「${popRes.matchedText}」）`
                : "";
            return {
              status: "success",
              message: `已选择合集：${popRes.matchedText ?? resolved.collection}${matchedNote}`,
              selectorUsed: popRes.selectorUsed,
            };
          }
          return {
            status: "warning",
            message: `未找到合集「${resolved.collection}」${popRes.available?.length ? `（当前可选：${popRes.available.join("、")}）` : ""}`,
            selectorUsed: popRes.selectorUsed,
          };
        }
      }

      const res = await fillSelectOrSearchField({
        platform: PLATFORM_ID,
        fieldKey: "collection",
        labelKeywords: ["加入合集", "合集", "专栏"],
        targetValues: [resolved.collection],
        defaultSelectors: [
          ".collection-plugin-button",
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

    // 8. Location (地点)
    await executeStep("location", "添加发布地点", async () => {
      if (!ctx.options.fillExtra) {
        return { status: "skipped", message: "已跳过地点设置" };
      }
      if (!resolved.location) {
        return { status: "skipped", message: "未配置地点" };
      }

      const res = await fillSelectOrSearchField({
        platform: PLATFORM_ID,
        fieldKey: "location",
        labelKeywords: ["添加地点", "地点", "位置"],
        targetValues: [resolved.location],
        defaultSelectors: [
          'input[placeholder*="添加地点"]',
          'input[placeholder*="搜索地点"]',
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
          message: `未找到地点输入控件（目标：${resolved.location}）`,
          selectorUsed: res.selectorUsed,
        };
      }

      return {
        status: "success",
        message: res.note
          ? `已设置地点「${resolved.location}」（${res.note}）`
          : `已选择地点：${resolved.location}`,
        selectorUsed: res.selectorUsed,
      };
    });

    // 9. Visibility (可见范围: public / private)
    await executeStep("visibility", "设置可见范围", async () => {
      if (!ctx.options.fillExtra) {
        return { status: "skipped", message: "已跳过可见范围设置" };
      }
      const visibility = resolved.extra.visibility as
        | "public"
        | "private"
        | undefined;
      if (!visibility) {
        return { status: "skipped", message: "未配置可见范围" };
      }

      const res = await fillVisibilitySetting({
        platform: PLATFORM_ID,
        visibility,
        customSelectors: ctx.customSelectors,
        doc,
      });

      if (!res.ok) {
        return {
          status: "warning",
          message: "未找到小红书可见范围选项",
        };
      }

      return {
        status: "success",
        message: `已设置可见范围：${res.matchedText ?? visibility}`,
        selectorUsed: res.selectorUsed,
      };
    });

    // 10. Scheduled publish (定时发布)
    await executeStep("schedule", "设置定时发布", () =>
      fillScheduleField(PLATFORM_ID, ctx, resolved.scheduledAt, {
        toggleKeywords: ["定时发布"],
      }),
    );

    return buildFillReport(ctx.work.id, PLATFORM_ID, startedAt, steps);
  },
};
