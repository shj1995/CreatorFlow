import {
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
  clickByText,
  findInputByLabel,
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
  toggleControl,
  waitForElement,
} from "../core/dom-engine";
import type { ApiResponse } from "../../shared/messages";
import { fillBilibiliTopic } from "./bilibili-topic";
import {
  buildFillReport,
  fillChaptersSection,
  fillCoverUpload,
  fillScheduleField,
  fillSelectOrSearchField,
  fillSmallVideoUpload,
  fillToggleSetting,
  findControl,
  findVisibleOrWrappedControl,
  getRootDocument,
  resolveFieldSelectors,
  RICH_EDITOR_SELECTOR,
  TEXT_INPUT_SELECTOR,
  TOGGLE_CONTROL_SELECTOR,
} from "./shared";

const PLATFORM_ID = "bilibili" as const;
const BILIBILI_MAX_CHAPTERS = 10;
const BILIBILI_MIN_CHAPTERS = 2;
const BILIBILI_CHAPTER_MIN_GAP_SECS = 5;
const BILIBILI_CHAPTER_TITLE_MAX = 16;
const BILIBILI_DYNAMIC_MAX = 233;

interface PreparedBilibiliChapter {
  seconds: number;
  timeText: string;
  title: string;
}

interface PreparedBilibiliChaptersResult {
  chapters: PreparedBilibiliChapter[];
  text: string;
  originalCount: number;
  truncatedByCap: number;
  droppedByGapOrDuration: number;
  titleTruncatedCount: number;
}

function parseTimestampSeconds(raw: string): number | null {
  const clean = raw.trim();
  if (!clean) return null;
  const parts = clean.split(":").map((p) => p.trim());
  if (parts.length < 2 || parts.length > 3) return null;
  const nums = parts.map((p) => Number.parseInt(p, 10));
  if (nums.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 2) {
    const [m, s] = nums;
    if (s >= 60) return null;
    return m * 60 + s;
  }
  const [h, m, s] = nums;
  if (m >= 60 || s >= 60) return null;
  return h * 3600 + m * 60 + s;
}

function formatBilibiliChapterTime(totalSeconds: number, forceHours: boolean): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  if (forceHours || h > 0) {
    return `${pad(h)}:${pad(m)}:${pad(s)}`;
  }
  return `${pad(m)}:${pad(s)}`;
}

function truncateUtf16(text: string, maxLen: number): { value: string; truncated: boolean } {
  const clean = text.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) {
    return { value: clean, truncated: false };
  }
  return { value: clean.slice(0, maxLen).trim(), truncated: true };
}

/**
 * Formats chapters to strictly satisfy Bilibili's chapter editor constraints:
 * - 2 to 10 chapters
 * - minimum 5 seconds interval between consecutive chapters
 * - each title <= 16 chars (UTF-16 length)
 * - timestamps strictly below video duration (when durationSecs is known)
 */
export function prepareBilibiliChapters(
  chapters: Chapter[],
  durationSecs?: number | null,
): PreparedBilibiliChaptersResult {
  const originalCount = chapters.length;
  const parsed: Array<{ seconds: number; rawTitle: string }> = [];

  for (const ch of chapters) {
    const secs = parseTimestampSeconds(ch.time);
    if (secs === null) continue;
    const rawTitle = (ch.title?.trim() || ch.description?.trim() || "").replace(/[\r\n]+/g, " ").trim();
    if (!rawTitle) continue;
    parsed.push({ seconds: secs, rawTitle });
  }

  parsed.sort((a, b) => a.seconds - b.seconds);

  const maxValidSec =
    typeof durationSecs === "number" && Number.isFinite(durationSecs) && durationSecs > 0
      ? Math.max(0, Math.floor(durationSecs) - 1)
      : null;

  const filtered: Array<{ seconds: number; rawTitle: string }> = [];
  let droppedByGapOrDuration = 0;

  for (const item of parsed) {
    if (maxValidSec !== null && item.seconds > maxValidSec) {
      droppedByGapOrDuration++;
      continue;
    }
    if (filtered.length > 0) {
      const prev = filtered[filtered.length - 1];
      if (item.seconds - prev.seconds < BILIBILI_CHAPTER_MIN_GAP_SECS) {
        droppedByGapOrDuration++;
        continue;
      }
    }
    filtered.push(item);
  }

  // Bilibili requires first chapter at 00:00 if it's very close to start (< 5s)
  if (filtered.length > 0 && filtered[0].seconds > 0 && filtered[0].seconds < BILIBILI_CHAPTER_MIN_GAP_SECS) {
    filtered[0] = { ...filtered[0], seconds: 0 };
  }

  const truncatedByCap = Math.max(0, filtered.length - BILIBILI_MAX_CHAPTERS);
  const capped = filtered.slice(0, BILIBILI_MAX_CHAPTERS);
  const forceHours = capped.some((c) => c.seconds >= 3600);

  let titleTruncatedCount = 0;
  const prepared: PreparedBilibiliChapter[] = capped.map((item) => {
    const { value, truncated } = truncateUtf16(item.rawTitle, BILIBILI_CHAPTER_TITLE_MAX);
    if (truncated) titleTruncatedCount++;
    return {
      seconds: item.seconds,
      timeText: formatBilibiliChapterTime(item.seconds, forceHours),
      title: value,
    };
  });

  const text = prepared.map((c) => `${c.timeText} ${c.title}`).join("\n");
  return {
    chapters: prepared,
    text,
    originalCount,
    truncatedByCap,
    droppedByGapOrDuration,
    titleTruncatedCount,
  };
}

function dispatchPointerClick(el: HTMLElement): void {
  try {
    el.scrollIntoView?.({ block: "center", behavior: "instant" as ScrollBehavior });
  } catch {
    // ignore in jsdom
  }
  try {
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
  } catch {
    // ignore
  }
  el.click();
}

async function toggleBccCheckbox(labelEl: HTMLElement, desiredChecked: boolean): Promise<boolean> {
  const isChecked = () => labelEl.classList.contains("bcc-checkbox-checked");
  if (isChecked() === desiredChecked) return true;
  labelEl.click();
  await sleep(isDomEngineFastMode() ? 15 : 220);
  return isChecked() === desiredChecked;
}

/**
 * Live Bilibili 2026 Dual Cover Editor (`.cover-slot` -> `.cover-editor` modal):
 * Supports independent upload of 4:3 (`#editor_4_3`, 首页推荐封面) and 16:9 (`#editor_16_9`, 个人空间封面)
 * with `双比例同步改动` (`.sync-checkbox`) unchecked so distinct aspect covers never overwrite each other.
 */
async function fillBilibiliCoverModal(
  ctx: FillContext,
  doc: Document,
): Promise<{ handled: boolean; result?: { status: "success" | "warning" | "skipped"; message: string; selectorUsed?: string } }> {
  // Respect explicit user custom coverInput selector if configured
  const customCoverInput = resolveFieldSelectors(PLATFORM_ID, "coverInput", [], ctx.customSelectors);
  if (customCoverInput.length > 0) {
    return { handled: false };
  }

  const existingModal = queryDeep<HTMLElement>(".cover-editor.bcc-dialog__wrap, .cover-editor", doc);
  const coverSlot = queryDeep<HTMLElement>(".cover-slot", doc);
  if (!coverSlot && !(existingModal && isElementVisible(existingModal))) {
    return { handled: false };
  }

  if (!ctx.options.uploadCover) {
    return { handled: true, result: { status: "skipped", message: "已跳过封面上传" } };
  }

  const fourByThreeAsset: BinaryAssetPayload | null =
    ctx.fourByThreeCoverAsset ??
    ctx.landscapeCoverAsset ??
    ctx.coverAsset ??
    ctx.portraitCoverAsset ??
    null;
  const landscapeAsset: BinaryAssetPayload | null =
    ctx.landscapeCoverAsset ??
    ctx.fourByThreeCoverAsset ??
    ctx.coverAsset ??
    ctx.portraitCoverAsset ??
    null;

  if (!fourByThreeAsset && !landscapeAsset) {
    return {
      handled: true,
      result: {
        status: "warning",
        message: "未提供 B站封面素材，请在桌面端设置 4:3 / 16:9 封面后重试或手动上传",
      },
    };
  }

  const hasDistinctDual = Boolean(
    ctx.fourByThreeCoverAsset &&
      ctx.landscapeCoverAsset &&
      ctx.fourByThreeCoverAsset.bytes.byteLength > 0 &&
      ctx.landscapeCoverAsset.bytes.byteLength > 0,
  );

  const fast = isDomEngineFastMode();

  // 1. Open cover editor modal if not already visible
  let modal = existingModal && isElementVisible(existingModal) ? existingModal : null;
  if (!modal && coverSlot) {
    const trigger =
      coverSlot.querySelector<HTMLElement>(".cover-empty-pill") ??
      coverSlot.querySelector<HTMLElement>(".cover-img .edit-text") ??
      coverSlot.querySelector<HTMLElement>(".cover-img") ??
      coverSlot;
    dispatchPointerClick(trigger);

    const openDeadline = Date.now() + (fast ? 150 : 3500);
    while (!modal && Date.now() < openDeadline) {
      await sleep(fast ? 15 : 80);
      const candidate = queryDeep<HTMLElement>(".cover-editor.bcc-dialog__wrap, .cover-editor", doc);
      if (candidate && isElementVisible(candidate)) {
        modal = candidate;
      }
    }
  }

  if (!modal) {
    return {
      handled: true,
      result: {
        status: "warning",
        message: "点击封面区域后未弹出 B站封面制作弹窗，请手动上传封面",
        selectorUsed: ".cover-slot",
      },
    };
  }

  // Wait for upload input inside modal
  const fileInputReady = await waitForElement<HTMLInputElement>(
    ['.cover-upload input[type="file"]', 'input[type="file"][accept*="image"]', 'input[type="file"]'],
    { root: modal, timeoutMs: fast ? 100 : 2500, visibleOnly: false },
  );
  if (!fileInputReady) {
    return {
      handled: true,
      result: {
        status: "warning",
        message: "已打开 B站封面制作弹窗，但未找到图片上传控件",
        selectorUsed: ".cover-editor",
      },
    };
  }

  // 2. Ensure `双比例同步改动` (`.sync-checkbox`) is UNCHECKED so 4:3 & 16:9 stay independent
  const syncCheckboxes = queryAllDeep<HTMLElement>(".sync-checkbox.bcc-checkbox", modal);
  for (const syncCb of syncCheckboxes) {
    if (syncCb.classList.contains("bcc-checkbox-checked")) {
      syncCb.click();
      await sleep(fast ? 15 : 220);
      break; // Checking/unchecking one syncs the shared Vue flag
    }
  }

  const uploadToCanvasSlot = async (
    canvasSelector: string,
    asset: BinaryAssetPayload,
  ): Promise<boolean> => {
    const canvasBox = modal!.querySelector<HTMLElement>(canvasSelector);
    if (canvasBox) {
      const parentBlock = canvasBox.parentElement;
      if (parentBlock && !parentBlock.classList.contains("active")) {
        dispatchPointerClick(canvasBox);
        const activateDeadline = Date.now() + (fast ? 80 : 1200);
        while (!parentBlock.classList.contains("active") && Date.now() < activateDeadline) {
          await sleep(fast ? 10 : 60);
        }
      }
    }

    const input =
      modal!.querySelector<HTMLInputElement>('.cover-upload input[type="file"]') ??
      modal!.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) return false;

    try {
      input.value = "";
    } catch {
      // ignore read-only value reset in synthetic DOM
    }
    const injected = injectFileToInput(input, asset.bytes, asset.fileName, asset.mimeType);
    if (!injected) return false;

    // Wait for Fabric.js canvas decode & render
    await sleep(fast ? 25 : 750);
    return true;
  };

  // 3. Upload 4:3 cover (`#editor_4_3`)
  let uploaded4x3 = false;
  if (fourByThreeAsset) {
    uploaded4x3 = await uploadToCanvasSlot("#editor_4_3, .editor_4_3", fourByThreeAsset);
  }

  // 4. Switch to 16:9 canvas (`#editor_16_9`) and upload 16:9 cover
  let uploaded16x9 = false;
  if (landscapeAsset) {
    uploaded16x9 = await uploadToCanvasSlot("#editor_16_9, .editor_16_9", landscapeAsset);
  }

  if (!uploaded4x3 || !uploaded16x9) {
    return {
      handled: true,
      result: {
        status: "warning",
        message: "未能填入两张封面，请在封面制作弹窗中核对，未点击完成",
        selectorUsed: ".cover-editor",
      },
    };
  }

  // Vue can replace or temporarily disable the footer during canvas rendering.
  // Wait for the same enabled control to settle. Never repeat a save on timeout.
  const readyDeadline = Date.now() + (fast ? 180 : 6000);
  let previous: HTMLElement | undefined;
  let submitBtn: HTMLElement | undefined;
  while (Date.now() < readyDeadline && isElementVisible(modal)) {
    const candidates = queryAllDeep<HTMLElement>(
      ".cover-editor-button .button.submit, .cover-editor-button button", modal,
    ).filter(el => isElementVisible(el) && normalizeText(el.textContent) === "完成");
    const button = candidates.length === 1 ? candidates[0] : undefined;
    const native = button?.closest("button");
    const ready = button &&
      !button.closest('a[href], [inert], [disabled], [aria-disabled=true], [aria-busy=true], .disabled, .is-disabled, .loading, .is-loading') &&
      !(native?.form && native.type !== "button") &&
      doc.defaultView?.getComputedStyle(button).pointerEvents !== "none";
    if (ready && previous === button) {
      submitBtn = button;
      break;
    }
    previous = ready ? button : undefined;
    await sleep(fast ? 10 : ready ? 320 : 120);
  }
  if (!submitBtn) {
    return { handled: true, result: {
      status: "warning", message: "封面编辑器未出现唯一可用的「完成」按钮，未确认，请核对两张封面",
      selectorUsed: ".cover-editor .cover-editor-button",
    } };
  }
  submitBtn.click();
  const closeDeadline = Date.now() + (fast ? 240 : 15_000);
  while (isElementVisible(modal) && Date.now() < closeDeadline) {
    await sleep(fast ? 15 : 120);
  }
  const confirmed = !isElementVisible(modal);

  const labelMsg = hasDistinctDual
    ? `已上传 B站双封面：4:3（${fourByThreeAsset!.fileName}）+ 16:9（${landscapeAsset!.fileName}）`
    : `已上传 B站封面（${(landscapeAsset ?? fourByThreeAsset)!.fileName}，同步应用于 4:3 与 16:9）`;

  return {
    handled: true,
    result: {
      status: confirmed ? "success" : "warning",
      message: confirmed
        ? `${labelMsg}并自动完成保存`
        : "已填入两张封面并点过一次「完成」，弹窗仍未关闭，保存结果未知，请手动核对",
      selectorUsed: ".cover-editor (#editor_4_3 + #editor_16_9)",
    },
  };
}

/**
 * Expands Bilibili's collapsible `更多设置` section (`.title > .label` with `icon pull`)
 * so `章节管理`, `添加水印`, `允许二创`, and `粉丝动态` become mounted & interactive.
 */
async function expandBilibiliMoreSettings(doc: Document): Promise<boolean> {
  const fast = isDomEngineFastMode();
  const labels = queryAllDeep<HTMLElement>('.title > .label, [class*="more"] .label', doc);
  const moreLabel = labels.find((el) => normalizeText(el.textContent).includes("更多设置"));
  if (!moreLabel) return false;

  const titleParent = moreLabel.parentElement;
  const pullIcon =
    moreLabel.querySelector("svg.pull, .icon.pull") ??
    titleParent?.querySelector("svg.pull, .icon.pull");
  const dropIcon =
    moreLabel.querySelector("svg.drop, .icon.drop") ??
    titleParent?.querySelector("svg.drop, .icon.drop");

  const fansVisible = Boolean(
    queryDeep<HTMLElement>(".fans-container", doc) &&
      isElementVisible(queryDeep<HTMLElement>(".fans-container", doc)!),
  );

  if (!pullIcon && (dropIcon || fansVisible)) {
    return true;
  }

  dispatchPointerClick(moreLabel);
  const deadline = Date.now() + (fast ? 80 : 1000);
  while (Date.now() < deadline) {
    await sleep(fast ? 15 : 80);
    const fans = queryDeep<HTMLElement>(".fans-container", doc);
    const wm = queryDeep<HTMLElement>(".watermark.setting-content", doc);
    if ((fans && isElementVisible(fans)) || (wm && isElementVisible(wm))) {
      return true;
    }
  }
  return true;
}

const statementLabels = { ai_generated: "含AI生成内容", none: "内容无需标注" } as const;

function readStatement(doc: Document) {
  return normalizeText(queryDeep<HTMLInputElement>(
    '.creation-statement-container input.bcc-select-input-inner, .creation-statement-container input[placeholder*="创作声明"]',
    doc,
  )?.value);
}

type SelfMadeAuth = "applied" | "failed" | "absent";

/**
 * Live Bilibili 2026 `创作声明` dropdown (`.creation-statement-container .bcc-select`).
 * Its single-choice list (内容无需标注 / 含AI生成内容 / … / 内容为转载) is separate from
 * `.auth-content` (`内容为自制：未经作者允许，禁止转载`) below it, so every statement except
 * 内容为转载 can carry the no-reprint declaration.
 * - `copyright === "original"`: keeps or selects a non-reprint statement, then sets
 *   `.auth-content` according to `allowReprint` and verifies both.
 * - `copyright === "reprint"`: unchecks `.auth-content` first (required by Bilibili UI), selects `内容为转载`,
 *   and fills the dynamic `转载来源` input when provided.
 */
async function fillBilibiliCreationStatement(
  doc: Document,
  copyright: "original" | "reprint",
  allowReprint: boolean | undefined,
  reprintSource: string | undefined,
  statement?: keyof typeof statementLabels,
): Promise<{
  handled: boolean;
  selfMadeAuth: SelfMadeAuth;
  result?: { status: "success" | "warning"; message: string; selectorUsed?: string };
}> {
  const container = queryDeep<HTMLElement>(".creation-statement-container", doc);
  const inputWrap = container?.querySelector<HTMLElement>(".bcc-select-input-wrap");
  const report = (
    status: "success" | "warning",
    message: string,
    selfMadeAuth: SelfMadeAuth = "absent",
    selectorUsed = ".creation-statement-container .bcc-select",
  ) => ({ handled: true, selfMadeAuth, result: { status, message, selectorUsed } });
  if (statement && copyright === "reprint") {
    return report("warning", "转载和创作声明共用一个选项，已保留页面原值，请手动核对来源和声明");
  }
  if (!container || !inputWrap || !isElementVisible(inputWrap)) {
    if (statement) return report("warning", "未找到创作声明下拉框，请手动选择「" + statementLabels[statement] + "」");
    return { handled: false, selfMadeAuth: "absent" };
  }

  const fast = isDomEngineFastMode();
  const isDropdownVisible = (): boolean => {
    const listWrap = container.querySelector<HTMLElement>(".bcc-select-list-wrap");
    if (!listWrap) return false;
    return isElementVisible(listWrap) && listWrap.style.display !== "none";
  };

  const ensureDropdown = async (open: boolean): Promise<void> => {
    if (isDropdownVisible() === open) return;
    inputWrap.click();
    await sleep(fast ? 15 : 220);
  };

  const isAuthChecked = (): boolean => {
    const auth = container.querySelector<HTMLElement>(".auth-content");
    if (!auth) return false;
    return Boolean(auth.querySelector(".option-text-selected, .icon-sprite-duihao"));
  };

  const findOption = (keyword: string): HTMLElement | null => {
    const opts = Array.from(container.querySelectorAll<HTMLElement>(".bcc-option"));
    return opts.find((li) => normalizeText(li.textContent).includes(keyword)) ?? null;
  };

  const selectedOption = (): string | undefined => {
    const selected = Array.from(container.querySelectorAll<HTMLElement>(".bcc-option.selected"))
      .filter((li) => !li.closest(".auth-content"));
    return selected.length === 1 ? normalizeText(selected[0].textContent) : undefined;
  };
  // The input may show the no-reprint declaration instead of the chosen statement.
  const statementIs = (label: string) => selectedOption() === label || readStatement(doc).includes(label);

  if (copyright === "reprint") {
    await ensureDropdown(true);

    // Must uncheck `内容为自制` first or Bilibili blocks selecting `内容为转载`
    if (isAuthChecked()) {
      container.querySelector<HTMLElement>(".auth-content")?.click();
      await sleep(fast ? 15 : 220);
    }

    await ensureDropdown(true);
    const reprintOpt = findOption("内容为转载");
    if (!reprintOpt) {
      await ensureDropdown(false);
      return report("warning", "创作声明下拉中未找到「内容为转载」选项");
    }

    reprintOpt.click();
    await sleep(fast ? 20 : 280);
    await ensureDropdown(false);

    if (!reprintSource) return report("success", "已选择「内容为转载」（未配置转载来源）");
    const srcInput =
      container.querySelector<HTMLInputElement>('input.input-val:not([readonly])') ??
      queryDeep<HTMLInputElement>(
        'input[placeholder*="转载视频请注明来源"], input[placeholder*="转载来源"], input[placeholder*="请注明来源"]',
        doc,
      );
    if (!srcInput) {
      return report("warning", `已选择「内容为转载」，但未找到转载来源输入框（请手动填入：${reprintSource}）`);
    }
    setNativeInputValue(srcInput, reprintSource);
    return report("success", `已选择「内容为转载」并填入转载来源：${reprintSource}`, "absent",
      ".creation-statement-container .bcc-select + input.input-val");
  }

  // copyright === "original": the single-choice statement first, then the separate no-reprint declaration.
  const label = statement ? statementLabels[statement] : undefined;
  let statementIssue: string | undefined;
  let keptAi = false;
  await ensureDropdown(true);
  if (label) {
    if (!statementIs(label)) {
      const matches = Array.from(container.querySelectorAll<HTMLElement>(".bcc-option"))
        .filter(item => normalizeText(item.textContent) === label && isElementVisible(item) &&
          !item.matches(".disabled, .is-disabled, [disabled], [aria-disabled=true]"));
      if (matches.length === 1) {
        matches[0].click();
        await sleep(fast ? 15 : 220);
      } else {
        statementIssue = "无法确定「" + label + "」选项，请手动核对";
      }
    }
  } else {
    // Unspecified: keep a manual non-reprint choice such as 含AI生成内容.
    keptAi = statementIs(statementLabels.ai_generated);
    const current = selectedOption();
    if (!keptAi && (!current || current.includes("内容为转载"))) {
      const noMarkOpt = findOption("内容无需标注");
      if (noMarkOpt) {
        noMarkOpt.click();
        await sleep(fast ? 15 : 220);
      }
    }
  }

  let selfMadeAuth: SelfMadeAuth = "absent";
  await ensureDropdown(true);
  const authContent = container.querySelector<HTMLElement>(".auth-content");
  if (authContent && allowReprint !== undefined) {
    const wantNoReprint = !allowReprint;
    if (isAuthChecked() !== wantNoReprint) {
      authContent.click();
      await sleep(fast ? 15 : 220);
      await ensureDropdown(true);
    }
    selfMadeAuth = isAuthChecked() === wantNoReprint ? "applied" : "failed";
  }
  // Verify after both clicks, in case one choice undid the other.
  if (!statementIssue && label && !statementIs(label)) {
    statementIssue = "页面未确认「" + label + "」，请手动核对";
  }

  await ensureDropdown(false);
  if (statementIssue) return report("warning", statementIssue, selfMadeAuth);
  const finalVal = container.querySelector<HTMLInputElement>("input.bcc-select-input-inner")?.value ?? "";
  return report("success", label
    ? "已核对创作声明「" + label + "」"
    : keptAi
      ? "已保留页面上的「含AI生成内容」声明"
      : finalVal
        ? `已设置创作声明：${finalVal}`
        : allowReprint === false
          ? "已设置「内容为自制：未经作者允许，禁止转载」"
          : "已设置自制创作声明", selfMadeAuth);
}

const liveTitleSelector = 'input[placeholder*="稿件标题"], .video-title input.input-val';
const liveDescriptionSelector =
  '[editor_id="desc_at_editor"] .ql-editor, .desc-text .ql-editor, .archive-desc .ql-editor, ' +
  '[contenteditable="true"][data-placeholder*="填写更全面"], textarea[placeholder*="填写更全面"]';

type MetadataField = "title" | "description" | "tags";
export interface BilibiliFillContext extends FillContext {
  // Present only for a form that was available during the same upload.
  bilibiliEdits?: Set<MetadataField>;
}

function metadata(ctx: FillContext, doc: Document) {
  const resolved = resolvePlatformPayload(ctx.work, PLATFORM_ID, { tagPlacement: ctx.options.tagPlacement });
  const topic = ctx.options.fillExtra
    ? ctx.work.platforms.bilibili.activityTag?.trim().replace(/^#|#$/g, "").trim()
    : undefined;
  const currentTopic = queryDeep(".tag-pre-wrp .topic-icon", doc);
  const selected = currentTopic?.closest(".label-item-v2-container")
    ?.querySelector(".label-item-v2-content")?.textContent?.trim();
  const normalTags = resolved.tags.filter((tag) => tag !== topic && tag !== selected);
  const tags = normalTags.slice(0, topic || currentTopic ? 9 : 10);
  return { ...resolved, tags, topic, omitted: normalTags.slice(tags.length) };
}

function defaultTitle(value: string, ctx: FillContext) {
  const video = ctx.work.common.video;
  const filename = video.fileName || video.localPath?.split(/[\\/]/).pop() || "";
  return !value.trim() || value === filename || value === filename.replace(/\.[^.]+$/, "");
}

function editorValue(el: HTMLElement) {
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) return el.value;
  const lines = Array.from(el.querySelectorAll(":scope > p, :scope > div"));
  const value = lines.length ? lines.map((line) => line.textContent).join("\n") : el.innerText ?? el.textContent;
  return (value ?? "").replace(/\u200b/g, "").replace(/\u00a0/g, " ").trim();
}

// This phase must never launch an upload, open a dialog or touch permissions.
export async function prefillBilibiliMetadata(
  ctx: BilibiliFillContext, signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) return;
  const doc = getRootDocument(ctx);
  const resolved = metadata(ctx, doc);
  const enabled = (key: MetadataField) => !ctx.bilibiliEdits?.has(key) &&
    !resolveFieldSelectors(PLATFORM_ID, key, [], ctx.customSelectors).length;
  if (ctx.options.fillTitle && resolved.title && enabled("title")) {
    const title = queryAllDeep<HTMLInputElement>(liveTitleSelector, doc)
      .find((el) => isElementVisible(el) && !el.readOnly && !el.disabled);
    if (title && defaultTitle(title.value, ctx) && title.value !== resolved.title) {
      setNativeInputValue(title, resolved.title);
    }
  }
  if (!signal.aborted && ctx.options.fillDescription && resolved.description && enabled("description")) {
    const editor = queryAllDeep<HTMLElement>(liveDescriptionSelector, doc).find((el) =>
      isElementVisible(el) && !el.matches('[readonly], [disabled], [contenteditable="false"]'));
    if (editor && !editorValue(editor)) setRichTextValue(editor, resolved.description);
  }
  if (ctx.options.fillTags && resolved.tags.length && enabled("tags")) {
    await fillBilibiliLiveTags(doc, resolved.tags, signal, ctx.bilibiliEdits);
  }
}

export function watchBilibiliEdits(doc: Document, signal: AbortSignal) {
  const edits = new Set<MetadataField>();
  const track = (e: Event) => {
    if (!e.isTrusted || !(e.target instanceof Element)) return;
    if (e.target.closest(".tag-input-wrp")) edits.add("tags");
    if (e.type !== "input") return;
    if (e.target.closest(liveTitleSelector)) edits.add("title");
    if (e.target.closest(liveDescriptionSelector)) edits.add("description");
  };
  doc.addEventListener("input", track, { capture: true, signal });
  doc.addEventListener("click", track, { capture: true, signal });
  return edits;
}

/**
 * Live Bilibili 2026 Tag Input (`.tag-input-wrp`):
 * - Removes stale auto-populated tags not in desired list so we never exhaust the 10-tag budget.
 * - Submits each tag via Enter and polls `.tag-pre-wrp .label-item-v2-container` for async server acceptance.
 * - When Enter is rejected (e.g. Bilibili "当前tag为话题专用，不允许自定义添加" like `七年级数学`),
 *   automatically falls back to clicking the matching pill in `.hot-tag-container .hot-tag-item`!
 */
async function fillBilibiliLiveTags(
  doc: Document,
  desiredTags: string[],
  signal?: AbortSignal,
  edits?: Set<MetadataField>,
): Promise<{
  handled: boolean;
  result?: { status: "success" | "warning"; message: string; selectorUsed?: string };
}> {
  const tagWrp = queryDeep<HTMLElement>(".tag-input-wrp", doc);
  const tagPre = tagWrp?.querySelector<HTMLElement>(".tag-pre-wrp");
  const tagInput = tagWrp?.querySelector<HTMLInputElement>("input.input-val, input");
  if (!tagWrp || !tagPre || !tagInput || !isElementVisible(tagInput)) {
    return { handled: false };
  }

  const fast = isDomEngineFastMode();
  // A locked live input must not fall through to the generic path, which counts
  // attempts as added tags. The final fill waits briefly; the prefill does not wait.
  const locked = () => tagInput.disabled || tagInput.readOnly;
  if (locked() && !signal) {
    const deadline = Date.now() + (fast ? 60 : 1_500);
    while (locked() && Date.now() < deadline) await sleep(fast ? 10 : 100);
  }
  if (locked()) {
    return { handled: true, result: {
      status: "warning",
      message: "标签输入框当前不可编辑，未添加标签，请手动添加：" +
        desiredTags.map(t => t.replace(/^#/, "").trim()).filter(Boolean).join("、"),
      selectorUsed: ".tag-input-wrp input",
    } };
  }
  const maxTags = 10;
  const targets: string[] = [];
  const seen = new Set<string>();
  for (const raw of desiredTags) {
    const clean = raw.replace(/^#/, "").trim().slice(0, 20);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      targets.push(clean);
    }
    if (targets.length >= maxTags) break;
  }

  const getChips = (): Array<{ el: HTMLElement; text: string }> =>
    Array.from(tagWrp.querySelectorAll<HTMLElement>(".tag-pre-wrp .label-item-v2-container")).map(
      (el) => ({
        el,
        text: normalizeText(el.querySelector(".label-item-v2-content")?.textContent ?? el.textContent),
      }),
    );

  const hasChip = (tag: string): boolean => getChips().some((c) =>
    c.text === tag && !c.el.querySelector(".topic-icon"));
  const originalUrl = doc.location?.href;
  const unavailable = () => !tagInput.isConnected || tagInput.disabled || tagInput.readOnly ||
    doc.location?.href !== originalUrl;
  const interrupted = () => signal?.aborted || unavailable() || edits?.has("tags");
  let retried = false;
  const stopped = () => ({
    handled: true,
    result: { status: "warning" as const, message:
      (signal?.aborted ? "预填已取消" : edits?.has("tags") ? "检测到手动修改" :
        unavailable() ? "标签控件或页面已变化" : tagInput.value ? "标签框有待处理的文字" : "标签框已被清空") +
      (retried ? "（已补写一次）" : "") + "，请核对标签。缺少：" + targets.filter(t => !hasChip(t)).join("、") },
  });
  if (interrupted() || tagInput.value.trim()) return stopped();

  // 1. Remove stale auto-generated chips not in our desired tag list
  for (const chip of signal ? [] : getChips()) {
    if (interrupted()) return stopped();
    if (!seen.has(chip.text) && !chip.el.querySelector(".topic-icon")) {
      const closeBtn = chip.el.querySelector<Element>("svg.close, .close");
      if (closeBtn) {
        closeBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
        await sleep(fast ? 10 : 120);
      }
    }
  }

  const addedViaHotTag: string[] = [];

  const waitForTagChip = async (tag: string, timeoutMs: number): Promise<boolean> => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() <= deadline) {
      if (interrupted()) return false;
      if (hasChip(tag)) return true;
      await sleep(fast ? 10 : 50);
    }
    return hasChip(tag);
  };

  for (const tag of targets) {
    if (interrupted() || tagInput.value.trim()) return stopped();
    if (hasChip(tag) || getChips().length >= maxTags) continue;

    // Attempt 1: Native value + Enter key
    tagInput.focus();
    setNativeInputValue(tagInput, tag, { blur: false });
    await sleep(fast ? 10 : 90);
    // A title/category update can clear the first input before Enter. Wait for
    // a late chip and retry the text only once per fill, never a submitted Enter.
    if (!interrupted() && !tagInput.value && !retried) {
      const accepted = await waitForTagChip(tag, fast ? 40 : 350);
      if (interrupted() || tagInput.value) return stopped();
      if (accepted) continue;
      if (getChips().length >= maxTags || !isElementVisible(tagInput)) return stopped();
      retried = true;
      setNativeInputValue(tagInput, tag, { blur: false });
      await sleep(fast ? 10 : 90);
    }
    if (interrupted() || tagInput.value !== tag) {
      if (signal?.aborted && tagInput.isConnected && !edits?.has("tags") && tagInput.value === tag) {
        setNativeInputValue(tagInput, "", { blur: false });
      }
      return stopped();
    }
    if (hasChip(tag)) {
      setNativeInputValue(tagInput, "", { blur: false });
      continue;
    }
    tagInput.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        code: "Enter",
        keyCode: 13,
        which: 13,
        bubbles: true,
        cancelable: true,
      }),
    );
    tagInput.dispatchEvent(
      new KeyboardEvent("keyup", {
        key: "Enter",
        code: "Enter",
        keyCode: 13,
        which: 13,
        bubbles: true,
        cancelable: true,
      }),
    );

    const addedByEnter = await waitForTagChip(tag, fast ? 40 : 650);
    if (interrupted()) return stopped();
    if (addedByEnter) {
      const clearBy = Date.now() + (fast ? 60 : 400);
      while (!interrupted() && tagInput.value === tag && Date.now() < clearBy) {
        await sleep(fast ? 5 : 40);
      }
      if (interrupted() || tagInput.value) return stopped();
      continue;
    }

    // Clear leftover input text if Enter didn't clear it
    if (tagInput.value && tagInput.value !== tag) return stopped();
    if (tagInput.value === tag) {
      setNativeInputValue(tagInput, "", { blur: false });
      await sleep(fast ? 10 : 60);
    }
    if (interrupted() || tagInput.value) return stopped();
    if (hasChip(tag)) continue;

    // Attempt 2: Click matching pill in Bilibili's `推荐标签` (`.hot-tag-container .hot-tag-item`)
    // (Required for "话题专用" tags like `七年级数学` that Bilibili blocks on manual Enter!)
    const hotItems = queryAllDeep<HTMLElement>(".hot-tag-container .hot-tag-item", doc);
    const matchingHot = hotItems.find(
      (item) => normalizeText(item.textContent) === tag && isElementVisible(item) &&
        !item.closest(".tag-topic-wrp, .tag-topic-list") &&
        !item.querySelector(".topic-icon, .topic-activity-icon"),
    );
    if (matchingHot) {
      const clickTarget = matchingHot.querySelector<HTMLElement>("span") ?? matchingHot;
      clickTarget.click();
      const addedByHot = await waitForTagChip(tag, fast ? 40 : 600);
      if (addedByHot) addedViaHotTag.push(tag);
    }
  }

  if (interrupted()) return stopped();
  tagInput.blur();
  // Vue may replace earlier chips while accepting the next one.
  const rejected = targets.filter(tag => !hasChip(tag));
  const verified = targets.length - rejected.length;

  if (!verified) {
    return {
      handled: true,
      result: {
        status: "warning",
        message: `标签均未能写入（可能受 B站话题专用限制），请手动添加：${targets.join("、")}`,
        selectorUsed: ".tag-input-wrp input.input-val",
      },
    };
  }

  const hotNote =
    addedViaHotTag.length > 0 ? `（其中「${addedViaHotTag.join("、")}」通过推荐标签点选添加）` : "";

  if (rejected.length > 0) {
    return {
      handled: true,
      result: {
        status: "warning",
        message: `已成功添加 ${verified}/${targets.length} 个标签${hotNote}，请核对缺失标签：${rejected.join("、")}`,
        selectorUsed: ".tag-input-wrp input.input-val",
      },
    };
  }

  return {
    handled: true,
    result: {
      status: "success",
      message: `已成功设置 ${verified} 个标签（上限 10 个）${hotNote}` +
        (retried ? "，输入框清空后补写一次" : ""),
      selectorUsed: ".tag-input-wrp input.input-val",
    },
  };
}

/**
 * Same-origin fallback chapter editor helper (used in jsdom unit tests when iframe.contentDocument
 * is directly readable; mirrors `bilibiliChapterIframeWorker` in `background/index.ts`).
 */
async function fillSameOriginBilibiliChapterDoc(
  iframeDoc: Document,
  chaptersText: string,
  expectedCount: number,
): Promise<{ ok: boolean; unchanged: boolean; chapterCount: number; errorMessage?: string }> {
  const fast = isDomEngineFastMode();
  const btn = iframeDoc.querySelector<HTMLElement>(".chapter-manager-text-editor-btn");
  if (!btn) {
    return { ok: false, unchanged: false, chapterCount: 0, errorMessage: "未找到章节文本编辑器按钮" };
  }
  btn.click();
  await sleep(fast ? 15 : 250);

  const textarea = iframeDoc.querySelector<HTMLTextAreaElement>("textarea.text-area");
  if (!textarea) {
    return { ok: false, unchanged: false, chapterCount: 0, errorMessage: "未找到章节文本框" };
  }
  setNativeInputValue(textarea, chaptersText, { blur: false });
  await sleep(fast ? 15 : 200);

  const convertBtn = iframeDoc.querySelector<HTMLButtonElement>("button.save-button");
  if (!convertBtn) {
    return { ok: false, unchanged: false, chapterCount: 0, errorMessage: "未找到转换按钮" };
  }
  convertBtn.click();
  await sleep(fast ? 20 : 400);

  if (iframeDoc.querySelector("textarea.text-area")) {
    const errText =
      normalizeText(iframeDoc.querySelector(".error-message, .bili-message.error")?.textContent) ||
      "章节文本格式校验失败";
    iframeDoc.querySelector<HTMLButtonElement>("button.close-button")?.click();
    return { ok: false, unchanged: false, chapterCount: 0, errorMessage: errText };
  }

  const countText = normalizeText(iframeDoc.querySelector(".chapter-manager-chapter-count")?.textContent);
  const m = countText.match(/(\d+)/);
  const chapterCount = m ? Number.parseInt(m[1], 10) : expectedCount;

  const saveBtn = iframeDoc.querySelector<HTMLButtonElement>("button.chapter-manager-save-btn");
  if (!saveBtn) {
    return { ok: false, unchanged: false, chapterCount, errorMessage: "未找到保存按钮" };
  }
  const isDisabled =
    saveBtn.disabled ||
    saveBtn.getAttribute("aria-disabled") === "true" ||
    saveBtn.classList.contains("is-disabled") ||
    saveBtn.classList.contains("disabled");
  if (isDisabled) {
    return { ok: true, unchanged: true, chapterCount };
  }

  saveBtn.click();
  return { ok: true, unchanged: false, chapterCount };
}

/**
 * Live Bilibili 2026 `章节管理` (`编辑章节` -> cross-origin `www.bilibili.com/web/player` iframe ->
 * `章节文本编辑器` bulk import -> `转换成章节列表` -> `保存`).
 */
async function fillBilibiliLiveChapters(
  ctx: FillContext,
  doc: Document,
  chapters: Chapter[],
  fallbackText: string,
): Promise<{
  handled: boolean;
  result?: { status: "success" | "warning" | "skipped"; message: string; selectorUsed?: string };
}> {
  const chapterRows = queryAllDeep<HTMLElement>(".player-setting-wrp", doc);
  const chapterRow = chapterRows.find((el) => normalizeText(el.textContent).includes("章节管理"));
  const editBtn = chapterRow?.querySelector<HTMLButtonElement>("button");
  if (!chapterRow || !editBtn || !isElementVisible(editBtn)) {
    return { handled: false };
  }

  const prepared = prepareBilibiliChapters(chapters, ctx.work.common.video.durationSecs);
  if (prepared.chapters.length < BILIBILI_MIN_CHAPTERS) {
    return {
      handled: true,
      result: {
        status: "warning",
        message: `B站章节至少需要 ${BILIBILI_MIN_CHAPTERS} 个有效时间点（相邻间隔 ≥ ${BILIBILI_CHAPTER_MIN_GAP_SECS} 秒）。可手动复制：\n${fallbackText}`,
        selectorUsed: ".player-setting-wrp button",
      },
    };
  }

  const fast = isDomEngineFastMode();
  const findChapterIframe = () =>
    queryDeep<HTMLIFrameElement>('iframe.iframe-wrp, iframe[src*="scene=chapter"]', doc);

  // 1. Open chapter editor modal if not already open
  let iframe = findChapterIframe();
  if (!iframe) {
    editBtn.click();
    const waitDeadline = Date.now() + (fast ? 150 : 3500);
    while (!iframe && Date.now() < waitDeadline) {
      await sleep(fast ? 15 : 80);
      iframe = findChapterIframe();
    }
  }

  if (!iframe) {
    return {
      handled: true,
      result: {
        status: "warning",
        message: `点击「编辑章节」后未打开章节编辑器（可能视频尚未完成转码解析）。可手动复制：\n${prepared.text}`,
        selectorUsed: ".player-setting-wrp button",
      },
    };
  }

  // 2. Try direct same-origin access first (for unit tests); otherwise delegate to MV3 background bridge
  let frameRes: {
    ok: boolean;
    unchanged: boolean;
    chapterCount: number;
    errorMessage?: string;
  } | null = null;

  try {
    const iframeDoc = iframe.contentDocument;
    if (iframeDoc && iframeDoc.querySelector(".chapter-manager-text-editor-btn")) {
      frameRes = await fillSameOriginBilibiliChapterDoc(
        iframeDoc,
        prepared.text,
        prepared.chapters.length,
      );
    }
  } catch {
    // Expected SecurityError on cross-origin www.bilibili.com iframe in live Chrome
  }

  if (!frameRes) {
    const runtimeSend =
      typeof chrome !== "undefined" && chrome.runtime && typeof chrome.runtime.sendMessage === "function"
        ? chrome.runtime.sendMessage.bind(chrome.runtime)
        : null;

    if (!runtimeSend) {
      return {
        handled: true,
        result: {
          status: "warning",
          message: `已打开 B站章节编辑器（跨域 iframe 需扩展后台桥接）。可手动点击「章节文本编辑器」粘贴：\n${prepared.text}`,
          selectorUsed: 'iframe[src*="scene=chapter"]',
        },
      };
    }

    try {
      const bgResp = (await runtimeSend({
        type: "BG_FILL_BILIBILI_CHAPTERS",
        chaptersText: prepared.text,
        expectedCount: prepared.chapters.length,
      })) as ApiResponse<{
        saved: boolean;
        unchanged: boolean;
        chapterCount: number;
        errorMessage?: string;
      }>;

      if (bgResp && bgResp.ok) {
        frameRes = {
          ok: true,
          unchanged: bgResp.data.unchanged,
          chapterCount: bgResp.data.chapterCount,
        };
      } else {
        frameRes = {
          ok: false,
          unchanged: false,
          chapterCount: 0,
          errorMessage: bgResp && !bgResp.ok ? bgResp.error : "后台章节填充桥接无响应",
        };
      }
    } catch (err) {
      frameRes = {
        ok: false,
        unchanged: false,
        chapterCount: 0,
        errorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }

  const closeOuterModal = async () => {
    const closeEl = queryDeep<HTMLElement>(".chapter-setting-close", doc);
    if (closeEl) {
      closeEl.click();
      await sleep(fast ? 15 : 300);
    }
  };

  if (!frameRes.ok) {
    return {
      handled: true,
      result: {
        status: "warning",
        message: `B站章节自动填充未完成（${frameRes.errorMessage ?? "未知原因"}），可手动在「章节文本编辑器」粘贴：\n${prepared.text}`,
        selectorUsed: 'iframe[src*="scene=chapter"]',
      },
    };
  }

  // 3. Verify save & modal closure
  let verifiedClosed = false;
  if (frameRes.unchanged) {
    await closeOuterModal();
    verifiedClosed = !findChapterIframe();
  } else {
    const closeDeadline = Date.now() + (fast ? 150 : 5000);
    while (Date.now() < closeDeadline) {
      await sleep(fast ? 15 : 120);
      if (!findChapterIframe()) {
        verifiedClosed = true;
        break;
      }
    }
  }

  const hasConfiguredBadge = normalizeText(chapterRow.textContent).includes("已配置章节");
  const notes: string[] = [];
  if (prepared.truncatedByCap > 0) {
    notes.push(`原 ${prepared.originalCount} 个，B站上限 ${BILIBILI_MAX_CHAPTERS} 个已截取前 ${prepared.chapters.length} 个`);
  }
  if (prepared.droppedByGapOrDuration > 0) {
    notes.push(`已跳过 ${prepared.droppedByGapOrDuration} 个间隔不足 5s 或超长节点`);
  }
  if (prepared.titleTruncatedCount > 0) {
    notes.push(`${prepared.titleTruncatedCount} 条标题按 16 字自动截断`);
  }
  const noteSuffix = notes.length > 0 ? `（${notes.join("；")}）` : "";

  if (verifiedClosed || hasConfiguredBadge) {
    return {
      handled: true,
      result: {
        status: "success",
        message: frameRes.unchanged
          ? `B站章节已是最新（共 ${frameRes.chapterCount} 个）${noteSuffix}`
          : `已自动导入并保存 ${frameRes.chapterCount} 个 B站章节${noteSuffix}`,
        selectorUsed: '.player-setting-wrp button -> iframe[scene="chapter"]',
      },
    };
  }

  return {
    handled: true,
    result: {
      status: "warning",
      message: `已将 ${frameRes.chapterCount} 个章节写入编辑器并点击保存，请确认弹窗状态${noteSuffix}`,
      selectorUsed: '.player-setting-wrp button -> iframe[scene="chapter"]',
    },
  };
}

export const bilibiliAdapter: PlatformAdapter = {
  id: PLATFORM_ID,
  name: PLATFORM_RULES.bilibili.name,

  matchUrl(url: string): boolean {
    return PLATFORM_RULES.bilibili.urlPatterns.some((pattern) => pattern.test(url));
  },

  async fill(ctx: BilibiliFillContext): Promise<FillReport> {
    const startedAt = new Date().toISOString();
    const doc = getRootDocument(ctx);
    const resolved = metadata(ctx, doc);
    const steps: FillStepResult[] = [];
    let selfMadeAuth: SelfMadeAuth = "absent";
    const statement = ctx.work.platforms.bilibili.creationStatement ?? undefined;
    let moreSettingsExpanded = false;

    const ensureMoreExpanded = async () => {
      if (moreSettingsExpanded) return;
      moreSettingsExpanded = await expandBilibiliMoreSettings(doc);
    };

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

    // An unfinished dual-cover dialog blocks the topic picker. Open it last
    // unless already open. Legacy pages retain their original order.
    const fillCover = () => executeStep("cover", "上传封面 (4:3 + 16:9)", async () => {
      const liveRes = await fillBilibiliCoverModal(ctx, doc);
      if (liveRes.handled && liveRes.result) {
        return liveRes.result;
      }

      const coverAsset =
        ctx.landscapeCoverAsset ??
        ctx.fourByThreeCoverAsset ??
        ctx.coverAsset ??
        ctx.portraitCoverAsset;
      return fillCoverUpload({
        platform: PLATFORM_ID,
        ctx,
        asset: coverAsset,
        triggerTexts: ["添加封面", "上传封面", "更改封面", "更换封面", "封面设置"],
        defaultInputSelectors: [
          '.cover-upload input[type="file"]',
          '.bili-cover input[type="file"]',
          'input[type="file"][accept*="image"]',
          'input[type="file"][accept*=".jpg"]',
          'input[type="file"][accept*=".png"]',
        ],
        defaultTriggerSelectors: [
          ".cover-slot .cover-empty-pill",
          ".cover-slot .edit-text",
          ".cover-upload-btn",
          ".cover-change-btn",
          '[class*="cover"] button',
          '[class*="upload-cover"]',
        ],
        confirmTexts: ["完成", "确定", "确认"],
        labelPrefix: "B站横版封面",
      });
    });

    const deferCover = ctx.options.uploadCover && !!queryDeep(".cover-slot", doc) &&
      !queryAllDeep(".cover-editor", doc).some(isElementVisible);
    if (!deferCover) await fillCover();

    // 3. Title (max 80 chars)
    await executeStep("title", "填充稿件标题", async () => {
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
          'input[placeholder*="请输入稿件标题"]',
          'input[placeholder*="稿件标题"]',
          ".video-title input.input-val",
          'input.input-val[maxlength="80"]',
          "input.input-val",
          'input[placeholder*="标题"]',
        ],
        labelKeywords: ["标题", "稿件标题"],
        labelInputSelector: TEXT_INPUT_SELECTOR,
        customSelectors: ctx.customSelectors,
        doc,
        timeoutMs: 600,
      });

      if (!match) {
        return {
          status: "warning",
          message: "未找到 B站标题输入框（可在设置中配置 bilibili.title 选择器）",
        };
      }

      const alreadyFilled = match.element.value === resolved.title;
      if (!alreadyFilled && (ctx.bilibiliEdits?.has("title") ||
          (ctx.bilibiliEdits && !defaultTitle(match.element.value, ctx)))) {
        return { status: "warning", message: "保留上传期间的标题改动，请核对", selectorUsed: match.selector };
      }
      if (!alreadyFilled) setNativeInputValue(match.element, resolved.title);
      const truncatedNote = resolved.adjustments.find((a) => a.includes("标题"));
      return {
        status: truncatedNote ? "warning" : "success",
        message: truncatedNote
          ? `${truncatedNote}，已填入：${resolved.title}`
          : `已${alreadyFilled ? "核对" : "填入"}标题（${resolved.title.length} 字）`,
        selectorUsed: match.selector,
      };
    });

    // 4. Copyright / 创作声明 (live 2026 `.creation-statement-container` + legacy `.type-list` radios)
    await executeStep("copyright", "设置创作声明 / 投稿类型", async () => {
      if (!ctx.options.fillOriginal) {
        return { status: "skipped", message: "已跳过投稿类型设置" };
      }

      const copyright =
        (resolved.extra.copyright as "original" | "reprint" | undefined) ??
        (resolved.isOriginal ? "original" : "reprint");
      const allowReprint = resolved.extra.allowReprint as boolean | undefined;
      const reprintSource = resolved.extra.reprintSource as string | undefined;

      // Check custom `original` selector first
      const customSelectors = resolveFieldSelectors(
        PLATFORM_ID,
        "original",
        [],
        ctx.customSelectors,
      );

      if (statement || customSelectors.length === 0) {
        const statementRes = await fillBilibiliCreationStatement(
          doc,
          copyright,
          allowReprint,
          reprintSource,
          statement,
        );
        if (statementRes.handled && statementRes.result) {
          selfMadeAuth = statementRes.selfMadeAuth;
          return statementRes.result;
        }
      }

      const targetTexts = copyright === "original" ? ["自制", "原创"] : ["转载"];
      let selectorUsed: string | undefined;
      let selectedType = false;

      if (customSelectors.length > 0) {
        const customMatch = await findVisibleOrWrappedControl<HTMLElement>(
          customSelectors,
          doc,
          250,
        );
        if (customMatch) {
          selectorUsed = customMatch.selector;
          const el = customMatch.element;
          if (
            el.tagName === "INPUT" ||
            el.getAttribute("role") === "radio" ||
            el.getAttribute("role") === "switch" ||
            el.getAttribute("role") === "checkbox"
          ) {
            selectedType = toggleControl(el, copyright === "original");
          } else {
            const clicked = clickByText(targetTexts, { root: el, exact: false });
            if (clicked) {
              selectedType = true;
            } else {
              selectedType = toggleControl(el, copyright === "original");
            }
          }
        }
      }

      // Legacy Bilibili copyright radio container
      if (!selectedType) {
        const typeContainer = queryDeep<HTMLElement>(
          '.type-list, .copyright-radio-group, [class*="copyright"]',
          doc,
        );
        if (typeContainer) {
          const clicked = clickByText(targetTexts, {
            root: typeContainer,
            selector: 'label, [role="radio"], .check-radio-v2-box, span, div',
            exact: false,
          });
          if (clicked) {
            selectedType = true;
            selectorUsed = ".type-list";
          }
        }
      }

      if (!selectedType) {
        const byLabel = findInputByLabel(targetTexts, TOGGLE_CONTROL_SELECTOR, doc);
        if (byLabel) {
          selectedType = toggleControl(byLabel, true);
          selectorUsed = `label:${targetTexts[0]}`;
        }
      }

      if (!selectedType) {
        const clicked = clickByText(targetTexts, {
          root: doc,
          selector: 'label, [role="radio"], .check-radio-v2-box, button',
          exact: true,
        });
        if (clicked) {
          selectedType = true;
          selectorUsed = `text:${normalizeText(clicked.textContent)}`;
        }
      }

      if (!selectedType) {
        return {
          status: "warning",
          message: `未找到「${targetTexts[0]}」或「创作声明」控件`,
        };
      }

      if (copyright === "reprint") {
        await humanDelay(40, 80);
        if (reprintSource) {
          const srcMatch = await findControl<HTMLInputElement>({
            platform: PLATFORM_ID,
            fieldKey: "reprintSource",
            defaultSelectors: [
              'input[placeholder*="转载来源"]',
              'input[placeholder*="请注明来源"]',
              'input[placeholder*="来源"]',
              ".source-input input",
            ],
            labelKeywords: ["转载来源", "来源"],
            labelInputSelector: TEXT_INPUT_SELECTOR,
            customSelectors: ctx.customSelectors,
            doc,
            timeoutMs: 350,
          });
          if (srcMatch) {
            setNativeInputValue(srcMatch.element, reprintSource);
            return {
              status: "success",
              message: `已选择「转载」并填入转载来源：${reprintSource}`,
              selectorUsed: `${selectorUsed} + ${srcMatch.selector}`,
            };
          }
          return {
            status: "warning",
            message: `已选择「转载」，但未找到转载来源输入框（请手动填入：${reprintSource}）`,
            selectorUsed,
          };
        }
        return {
          status: "success",
          message: "已选择「转载」类型（未配置转载来源）",
          selectorUsed,
        };
      }

      return {
        status: "success",
        message: "已选择「自制」类型",
        selectorUsed,
      };
    });

    // 5. Partition / Category (live 2026 single-level `.video-human-type` + legacy 2-level cascader)
    await executeStep("category", "选择视频分区", async () => {
      if (!ctx.options.fillExtra) {
        return { status: "skipped", message: "已跳过分区选择" };
      }
      const category = ((resolved.extra.category as string[] | undefined) ?? [])
        .map((c) => c.trim())
        .filter(Boolean);
      if (category.length === 0) {
        return { status: "skipped", message: "未配置 B站分区" };
      }

      const customCategory = resolveFieldSelectors(PLATFORM_ID, "category", [], ctx.customSelectors);
      const humanTypeContainer =
        customCategory.length === 0 ? queryDeep<HTMLElement>(".video-human-type", doc) : null;
      const humanTrigger = humanTypeContainer?.querySelector<HTMLElement>(".select-controller");

      if (humanTypeContainer && humanTrigger && isElementVisible(humanTrigger)) {
        const fast = isDomEngineFastMode();
        const primaryTarget = category[0];
        const currentText = normalizeText(humanTrigger.textContent);
        if (currentText === primaryTarget) {
          return {
            status: "success",
            message: `已选择分区：${primaryTarget}`,
            selectorUsed: ".video-human-type .select-controller",
          };
        }

        humanTrigger.click();
        const deadline = Date.now() + (fast ? 80 : 900);
        let items: HTMLElement[] = [];
        while (Date.now() < deadline) {
          items = queryAllDeep<HTMLElement>(
            ".drop-list-v2-container.human-type-list .drop-list-v2-item, .human-type-list .drop-list-v2-item",
            doc,
          ).filter((el) => isElementVisible(el));
          if (items.length > 0) break;
          await sleep(fast ? 15 : 60);
        }

        const pickOption = (target: string): HTMLElement | null => {
          const normTarget = normalizeText(target);
          return (
            items.find(
              (item) =>
                normalizeText(item.querySelector(".item-cont-main")?.textContent ?? item.textContent) ===
                normTarget,
            ) ??
            items.find((item) =>
              normalizeText(item.querySelector(".item-cont-main")?.textContent ?? item.textContent).includes(
                normTarget,
              ),
            ) ??
            null
          );
        };

        const matchedItem = pickOption(primaryTarget) ?? (category[1] ? pickOption(category[1]) : null);
        if (matchedItem) {
          const matchedText = normalizeText(
            matchedItem.querySelector(".item-cont-main")?.textContent ?? matchedItem.textContent,
          );
          matchedItem.click();
          await sleep(fast ? 15 : 200);
          return {
            status: "success",
            message:
              category.length > 1
                ? `已选择分区：${matchedText}（B站新版已简化为单级分区）`
                : `已选择分区：${matchedText}`,
            selectorUsed: ".video-human-type .select-controller",
          };
        }

        // Close dropdown cleanly if target not found
        humanTrigger.click();
        return {
          status: "warning",
          message: `B站分区列表中未找到「${category.join(" / ")}」`,
          selectorUsed: ".video-human-type .select-controller",
        };
      }

      // Legacy 2-level cascader fallback
      const res = await fillSelectOrSearchField({
        platform: PLATFORM_ID,
        fieldKey: "category",
        labelKeywords: ["分区", "视频分区"],
        targetValues: category,
        defaultSelectors: [
          ".select-controller",
          ".video-type-select",
          '[class*="type-select"] [class*="select-controller"]',
          '[class*="partition"] [class*="select"]',
          '[class*="category-select"]',
        ],
        customSelectors: ctx.customSelectors,
        doc,
        cascader: true,
        optionSelector:
          '.drop-list-v2-item, .drop-cascader-pre-item, .drop-cascader-list-item, .item-main, [role="option"], [class*="cascader"] li, [class*="dropdown"] li, [class*="option"], li',
      });

      if (!res.ok && res.matched.length === 0) {
        return {
          status: "warning",
          message: `未找到分区选择器或未能匹配「${category.join(" / ")}」`,
          selectorUsed: res.selectorUsed,
        };
      }

      if (!res.ok) {
        return {
          status: "warning",
          message: res.note ?? `分区仅部分匹配：${res.matched.join(" / ")}`,
          selectorUsed: res.selectorUsed,
        };
      }

      return {
        status: "success",
        message: `已选择分区：${res.matched.join(" > ")}`,
        selectorUsed: res.selectorUsed,
      };
    });

    // 6. Tags (max 10; live Bilibili chip verification + `.hot-tag-item` fallback for 话题专用 tags)
    await executeStep("tags", "填充稿件标签", async () => {
      if (!ctx.options.fillTags) {
        return { status: "skipped", message: "已跳过标签填充" };
      }
      if (resolved.tags.length === 0) {
        return { status: "skipped", message: "未配置标签" };
      }

      if (ctx.bilibiliEdits?.has("tags")) {
        return { status: "warning", message: "保留上传期间的标签改动，请核对" };
      }
      const budgetNote = resolved.omitted.length
        ? "，为话题预留一位，未填入「" + resolved.omitted.join("、") + "」" : "";
      const customTags = resolveFieldSelectors(PLATFORM_ID, "tags", [], ctx.customSelectors);
      if (customTags.length === 0) {
        const controller = new AbortController();
        const edits = ctx.bilibiliEdits ?? watchBilibiliEdits(doc, controller.signal);
        const liveTagRes = await fillBilibiliLiveTags(doc, resolved.tags, undefined, edits)
          .finally(() => controller.abort());
        if (liveTagRes.handled && liveTagRes.result) {
          if (budgetNote) return {
            ...liveTagRes.result, status: "warning", message: liveTagRes.result.message + budgetNote,
          };
          return liveTagRes.result;
        }
      }

      const match = await findControl<HTMLInputElement>({
        platform: PLATFORM_ID,
        fieldKey: "tags",
        defaultSelectors: [
          'input[placeholder*="按回车键Enter创建标签"]',
          'input[placeholder*="按回车键"]',
          'input[placeholder*="创建标签"]',
          ".tag-input-wrp input",
          ".input-tag-wrp input",
          'input[placeholder*="标签"]',
        ],
        labelKeywords: ["标签"],
        labelInputSelector: TEXT_INPUT_SELECTOR,
        customSelectors: ctx.customSelectors,
        doc,
        timeoutMs: 500,
      });

      if (!match) {
        return {
          status: "warning",
          message: `未找到 B站标签输入框，建议手动添加：${resolved.tags.join("、")}`,
        };
      }

      const added = await inputSequentialTags(match.element, resolved.tags, {
        trigger: "enter",
        maxTags: 10,
        prefixHash: false,
        root: doc,
      });

      return {
        status: budgetNote ? "warning" : "success",
        message: `已依次添加 ${added} 个标签（上限 10 个）` + budgetNote,
        selectorUsed: match.selector,
      };
    });

    if (resolved.topic) {
      const topic = resolved.topic;
      await executeStep("topic", "选择投稿话题", () => fillBilibiliTopic(doc, topic));
    }

    // 7. Description (max 2000)
    await executeStep("description", "填充稿件简介", async () => {
      if (!ctx.options.fillDescription) {
        return { status: "skipped", message: "已跳过简介填充" };
      }
      if (!resolved.description) {
        return { status: "skipped", message: "作品简介为空" };
      }

      const match = await findControl<HTMLElement>({
        platform: PLATFORM_ID,
        fieldKey: "description",
        defaultSelectors: [
          'textarea[placeholder*="填写更全面的相关信息"]',
          '[placeholder*="填写更全面的相关信息"]',
          '[data-placeholder*="填写更全面的相关信息"]',
          '[editor_id="desc_at_editor"] .ql-editor',
          ".desc-text .ql-editor",
          ".archive-desc .ql-editor",
          ".archive-desc textarea",
          '.archive-desc [contenteditable="true"]',
          '.ql-editor[contenteditable="true"]',
          'textarea[placeholder*="简介"]',
        ],
        labelKeywords: ["简介", "视频简介"],
        labelInputSelector: RICH_EDITOR_SELECTOR,
        customSelectors: ctx.customSelectors,
        doc,
        timeoutMs: 500,
      });

      if (!match) {
        return {
          status: "warning",
          message: "未找到 B站简介编辑器（可在设置中配置 bilibili.description 选择器）",
        };
      }

      const current = editorValue(match.element);
      if (current === resolved.description.trim()) {
        return { status: "success", message: "已核对简介", selectorUsed: match.selector };
      }
      if (ctx.bilibiliEdits?.has("description") || (ctx.bilibiliEdits && current)) {
        return { status: "warning", message: "保留上传期间的简介改动，请核对", selectorUsed: match.selector };
      }
      setRichTextValue(match.element, resolved.description);
      return {
        status: "success",
        message: `已填入简介（${resolved.description.length} 字）`,
        selectorUsed: match.selector,
      };
    });

    // 8. Chapters / 章节管理 (auto-expand 更多设置 -> cross-origin iframe 章节文本编辑器 -> 保存)
    await executeStep("chapters", "填充章节管理 / 分段看点", async () => {
      if (!ctx.options.fillChapters) {
        return { status: "skipped", message: "已跳过章节填充" };
      }
      if (resolved.extra.enableChapters === false) {
        return { status: "skipped", message: "当前作品未开启 B站章节" };
      }
      if (resolved.chapters.length === 0) {
        return { status: "skipped", message: "作品未配置章节" };
      }

      await ensureMoreExpanded();
      const liveChapterRes = await fillBilibiliLiveChapters(
        ctx,
        doc,
        resolved.chapters,
        resolved.chaptersText,
      );
      if (liveChapterRes.handled && liveChapterRes.result) {
        return liveChapterRes.result;
      }

      return fillChaptersSection({
        platform: PLATFORM_ID,
        ctx,
        chapters: resolved.chapters,
        chaptersText: resolved.chaptersText,
        enabled: resolved.extra.enableChapters !== false,
        sectionTriggerTexts: ["分段看点", "添加章节", "视频章节", "开启分段看点", "章节"],
        addRowButtonTexts: ["添加章节", "新增看点", "添加看点", "新增章节", "添加分段", "+ 添加"],
        defaultContainerSelectors: [
          '[class*="chapter-editor"]',
          '[class*="chapter-list"]',
          '[class*="chapter-section"]',
          '[class*="section-point"]',
          '[class*="highlight-list"]',
          '[class*="chapter"]',
        ],
      });
    });

    // 9. Dynamic text (粉丝动态, inside 更多设置, max 233 chars)
    await executeStep("dynamic", "填充粉丝动态", async () => {
      if (!ctx.options.fillExtra) {
        return { status: "skipped", message: "已跳过粉丝动态" };
      }
      const rawDynamic = (resolved.extra.dynamicText as string | undefined)?.trim();
      if (!rawDynamic) {
        return { status: "skipped", message: "未配置粉丝动态文案" };
      }

      await ensureMoreExpanded();

      const match = await findControl<HTMLElement>({
        platform: PLATFORM_ID,
        fieldKey: "dynamic",
        defaultSelectors: [
          '.fans-container [editor_id="dynamic_at_editor"] .ql-editor[contenteditable="true"]',
          '.fans-container .ql-editor[contenteditable="true"]',
          '[editor_id="dynamic_at_editor"] .ql-editor',
          'textarea[placeholder*="粉丝动态"]',
          'textarea[placeholder*="动态"]',
          '[class*="dynamic"] textarea',
          '[class*="dynamic"] [contenteditable="true"]',
        ],
        labelKeywords: ["粉丝动态", "动态"],
        labelInputSelector: RICH_EDITOR_SELECTOR,
        customSelectors: ctx.customSelectors,
        doc,
        timeoutMs: 400,
      });

      if (!match) {
        return {
          status: "warning",
          message: `未找到粉丝动态输入框，可手动填入：${rawDynamic}`,
        };
      }

      const truncated = rawDynamic.length > BILIBILI_DYNAMIC_MAX;
      const dynamicText = truncated ? rawDynamic.slice(0, BILIBILI_DYNAMIC_MAX) : rawDynamic;
      setRichTextValue(match.element, dynamicText);
      return {
        status: truncated ? "warning" : "success",
        message: truncated
          ? `粉丝动态超过 233 字上限，已截断填入前 ${dynamicText.length} 字`
          : `已填入粉丝动态（${dynamicText.length} 字）`,
        selectorUsed: match.selector,
      };
    });

    // 10. Collection (加入合集: live `.video-season .season-enter` + legacy fallback)
    await executeStep("collection", "选择加入合集", async () => {
      if (!ctx.options.fillExtra) {
        return { status: "skipped", message: "已跳过合集选择" };
      }
      if (!resolved.collection) {
        return { status: "skipped", message: "未配置合集名称" };
      }

      const customCollection = resolveFieldSelectors(
        PLATFORM_ID,
        "collection",
        [],
        ctx.customSelectors,
      );
      const seasonEnter =
        customCollection.length === 0
          ? queryDeep<HTMLElement>(".video-season .season-enter", doc)
          : null;

      if (seasonEnter && isElementVisible(seasonEnter)) {
        const fast = isDomEngineFastMode();
        const target = normalizeText(resolved.collection);
        if (normalizeText(seasonEnter.textContent) === target) {
          return {
            status: "success",
            message: `已选择合集：${resolved.collection}`,
            selectorUsed: ".video-season .season-enter",
          };
        }

        seasonEnter.click();
        const deadline = Date.now() + (fast ? 80 : 900);
        let items: HTMLElement[] = [];
        while (Date.now() < deadline) {
          items = queryAllDeep<HTMLElement>(
            ".season-list.season-dropdown .season-item, .season-dropdown .season-item",
            doc,
          ).filter((el) => isElementVisible(el));
          if (items.length > 0) break;
          await sleep(fast ? 15 : 60);
        }

        const getTitle = (el: HTMLElement) =>
          normalizeText(el.querySelector(".season-item-title")?.textContent ?? el.textContent);

        const exact = items.find((el) => getTitle(el) === target);
        const partial =
          exact ??
          items.find((el) => {
            const t = getTitle(el);
            return Boolean(t) && (t.includes(target) || target.includes(t));
          });

        if (partial) {
          const pickedTitle = getTitle(partial);
          partial.click();
          await sleep(fast ? 15 : 220);
          return {
            status: "success",
            message: `已选择合集：${pickedTitle}`,
            selectorUsed: ".video-season .season-enter",
          };
        }

        // Close dropdown cleanly
        seasonEnter.click();
        const available = items.map(getTitle).filter(Boolean);
        return {
          status: "warning",
          message:
            available.length > 0
              ? `未找到合集「${resolved.collection}」（当前账号合集：${available.join("、")}）`
              : `未找到合集「${resolved.collection}」（请确认合集已在 B站创建）`,
          selectorUsed: ".video-season .season-enter",
        };
      }

      const res = await fillSelectOrSearchField({
        platform: PLATFORM_ID,
        fieldKey: "collection",
        labelKeywords: ["加入合集", "合集", "视频合集"],
        targetValues: [resolved.collection],
        defaultSelectors: [
          ".video-season .season-enter",
          '[class*="season-select"]',
          '[class*="collection-select"]',
          '[class*="collection"] [class*="select"]',
        ],
        customSelectors: ctx.customSelectors,
        doc,
      });

      if (!res.ok) {
        return {
          status: "warning",
          message: `未找到合集「${resolved.collection}」（请确认合集已在 B站创建）`,
          selectorUsed: res.selectorUsed,
        };
      }

      return {
        status: "success",
        message: `已选择合集：${resolved.collection}`,
        selectorUsed: res.selectorUsed,
      };
    });

    const allowReprint = resolved.extra.allowReprint as boolean | undefined;
    const allowRemix = (resolved.extra.allowRemix ?? allowReprint) as boolean | undefined;
    const copyrightType =
      (resolved.extra.copyright as "original" | "reprint" | undefined) ??
      (resolved.isOriginal ? "original" : "reprint");
    const liveStatementUi = () => Boolean(queryDeep(".creation-statement-container", doc));

    // 11. Reprint rights (「未经作者允许，禁止转载」). Only a self-made work can carry it; on the
    // live page it sits in the 创作声明 dropdown beside any statement. A separate step, so an
    // unconfirmed choice always stops a fully automatic publish instead of hiding among toggles.
    await executeStep("reprintRights", "设置转载权限", async () => {
      if (!ctx.options.fillExtra) {
        return { status: "skipped", message: "已跳过转载权限设置" };
      }
      if (allowReprint === undefined) {
        return { status: "skipped", message: "未配置转载权限" };
      }
      if (copyrightType === "reprint") {
        return { status: "skipped", message: "转载稿件不能添加「禁止转载」声明" };
      }

      const wanted = allowReprint ? "允许转载" : "禁止转载";
      if (selfMadeAuth === "applied") {
        return { status: "success", message: "已在创作声明中设置「" + wanted + "」" };
      }
      if (selfMadeAuth === "failed") {
        return { status: "warning", message: "创作声明中的「禁止转载」未能设为「" + wanted + "」，请手动核对转载权限" };
      }

      await ensureMoreExpanded();
      // Exact labels outside the dropdown only: generic text search can match the combined
      // self-made declaration inside it.
      const controls = queryAllDeep<HTMLLabelElement>("label", doc).filter((label) =>
        isElementVisible(label) && !label.closest(".creation-statement-container") &&
        /^(未经作者(授权|允许)[，, ]*)?禁止转载$/.test(normalizeText(label.textContent)));
      const label = controls.length === 1 ? controls[0] : undefined;
      const control = label?.control;
      const ok = label?.matches(".bcc-checkbox")
        ? await toggleBccCheckbox(label, !allowReprint)
        : control instanceof HTMLInputElement && control.type === "checkbox" &&
          !control.disabled && !control.closest(".creation-statement-container") &&
          toggleControl(control, !allowReprint);
      if (ok) return { status: "success", message: "已设置「" + wanted + "」" };
      // Legacy page without the 创作声明 dropdown.
      if (!liveStatementUi()) {
        const res = await fillToggleSetting({
          platform: PLATFORM_ID,
          labelKeywords: ["未经作者授权 禁止转载", "未经作者授权禁止转载", "禁止转载"],
          desiredState: !allowReprint,
          doc,
        });
        if (res.ok) return { status: "success", message: "已设置「" + wanted + "」" };
      }
      return {
        status: "warning",
        message: ctx.options.fillOriginal
          ? "未找到禁止转载开关，未能确认「" + wanted + "」，请手动核对转载权限"
          : "已跳过创作声明，未能确认「" + wanted + "」，请手动核对转载权限",
      };
    });

    // 12. Interactions & self-made declaration switches (允许二创 / 水印 / 字幕)
    await executeStep("interactions", "配置互动与声明选项", async () => {
      if (!ctx.options.fillExtra) {
        return { status: "skipped", message: "已跳过互动与声明选项" };
      }

      await ensureMoreExpanded();

      const applied: string[] = [];
      const missed: string[] = [];

      if (allowRemix !== undefined) {
        // Live Bilibili `允许二创` (`label.bcc-checkbox`) or legacy toggle
        const liveRemixLabel = queryAllDeep<HTMLElement>("label.bcc-checkbox", doc).find(
          (l) => isElementVisible(l) && normalizeText(l.textContent) === "允许二创",
        );
        if (liveRemixLabel) {
          const ok = await toggleBccCheckbox(liveRemixLabel, allowRemix);
          if (ok) {
            applied.push(allowRemix ? "允许二创" : "关闭二创");
          } else {
            missed.push("二创设置");
          }
        } else {
          const remixRes = await fillToggleSetting({
            platform: PLATFORM_ID,
            labelKeywords: ["允许二创", "二创"],
            desiredState: allowRemix,
            doc,
          });
          if (remixRes.ok) {
            applied.push(allowRemix ? "允许二创" : "关闭二创");
          }
        }
      }

      // Legacy 自制声明 toggle (the live page keeps it in the 创作声明 dropdown)
      if (ctx.options.fillOriginal && !liveStatementUi() && copyrightType === "original") {
        const selfDecl = await fillToggleSetting({
          platform: PLATFORM_ID,
          labelKeywords: ["自制声明"],
          desiredState: true,
          doc,
        });
        if (selfDecl.ok) {
          applied.push("自制声明");
        }
      }

      // Watermark: live Bilibili has INVERTED `.watermark.setting-content label.bcc-checkbox` ("添加水印 -> 开启")!
      // Default `noWatermark` is `false` (keep watermark ON / do NOT enable 自制声明无水印).
      const noWatermark = (resolved.extra.noWatermark as boolean | undefined) ?? false;
      const liveWatermarkLabel = queryDeep<HTMLElement>(
        ".watermark.setting-content label.bcc-checkbox",
        doc,
      );
      if (liveWatermarkLabel && isElementVisible(liveWatermarkLabel)) {
        const wantWatermarkOn = !noWatermark;
        const ok = await toggleBccCheckbox(liveWatermarkLabel, wantWatermarkOn);
        if (ok) {
          applied.push(noWatermark ? "关闭水印(去水印)" : "开启水印");
        } else {
          missed.push("添加水印");
        }
      } else {
        const removeRes = await fillToggleSetting({
          platform: PLATFORM_ID,
          labelKeywords: ["去水印", "视频去水印", "关闭水印", "自制声明无水印"],
          desiredState: noWatermark,
          doc,
        });
        if (removeRes.ok) {
          applied.push(noWatermark ? "开启去水印" : "保留水印");
        } else {
          const addRes = await fillToggleSetting({
            platform: PLATFORM_ID,
            labelKeywords: ["添加水印", "开启水印", "视频水印"],
            desiredState: !noWatermark,
            doc,
          });
          if (addRes.ok) {
            applied.push(noWatermark ? "关闭水印(去水印)" : "开启水印");
          } else {
            missed.push("去水印");
          }
        }
      }

      const openSubtitle = resolved.extra.openSubtitle as boolean | undefined;
      if (openSubtitle !== undefined) {
        const res = await fillToggleSetting({
          platform: PLATFORM_ID,
          labelKeywords: ["开启字幕", "允许观众投稿字幕", "智能字幕", "AI字幕"],
          desiredState: openSubtitle,
          doc,
        });
        if (res.ok) {
          applied.push(openSubtitle ? "开启字幕" : "关闭字幕");
        }
      }

      if (applied.length === 0) {
        return {
          status: "warning",
          message: `未在当前页面找到互动/声明开关（${missed.join("、") || "请展开更多设置"}）`,
        };
      }

      return {
        status: missed.length > 0 ? "warning" : "success",
        message:
          missed.length > 0
            ? `已配置：${applied.join("、")}（未生效：${missed.join("、")}）`
            : `已配置：${applied.join("、")}`,
      };
    });

    // 13. Scheduled publish (定时发布)
    await executeStep("schedule", "设置定时发布", () =>
      fillScheduleField(PLATFORM_ID, ctx, resolved.scheduledAt, {
        toggleKeywords: ["定时发布", "定时投稿"],
      }),
    );

    if (deferCover) await fillCover();
    return buildFillReport(ctx.work.id, PLATFORM_ID, startedAt, steps);
  },
};
