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
  collectDomClues,
  humanDelay,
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
  waitForElement,
  type SequentialTagResult,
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

/** Options of the `#` topic suggestion popup under the TipTap editor. */
const XHS_TOPIC_OPTION_SELECTOR =
  '#creator-editor-topic-container .item, .publish-topic-item, [class*="topic-item"], [class*="mention-item"], [role="option"], [class*="suggest"] li, [class*="dropdown"] li';
/** Element inside an option holding the bare topic name (the rest is the view counter). */
const XHS_TOPIC_OPTION_NAME_SELECTOR = '.name, [class*="name"], [class*="title"]';
/**
 * A committed topic is an inline atom node in the editor; ProseMirror renders every non-text
 * leaf node with `contenteditable="false"`, while a plain-text "#tag" is only text.
 */
const XHS_COMMITTED_TOPIC_SELECTOR = '[contenteditable="false"], [data-topic], .tiptap-topic';

/**
 * Turns the per-tag commit results into the step status. Only reports a tag as "not a topic"
 * when the topic-node check is known to work on this page (at least one tag produced a node),
 * so a markup change on 小红书's side degrades to the old message instead of false alarms.
 */
function summarizeXhsTagResults(
  added: number,
  results: SequentialTagResult[],
): { status: "success" | "warning"; message: string } {
  const nodeCheckWorks = results.some((r) => r.topicNodeAdded === true);
  const notTopic = nodeCheckWorks ? results.filter((r) => r.topicNodeAdded === false) : [];
  const notTopicSet = new Set(notTopic);
  const substituted = results.filter(
    (r) => !notTopicSet.has(r) && (r.commit === "candidate" || r.commit === "first"),
  );
  const pressedEnter = results.filter((r) => !notTopicSet.has(r) && r.commit === "enter");

  const issues: string[] = [];
  if (notTopic.length > 0) {
    issues.push(
      `${notTopic.length} 个未转成话题（仍是纯文本，请手动删掉后重新选择）：${notTopic.map((r) => `#${r.tag}`).join(" ")}`,
    );
  }
  if (substituted.length > 0) {
    issues.push(
      `未找到同名话题，已选相近话题：${substituted.map((r) => `#${r.tag}→#${r.pickedName ?? "?"}`).join(" ")}`,
    );
  }
  if (pressedEnter.length > 0 && !nodeCheckWorks) {
    issues.push(
      `话题候选未出现，已按回车确认（请检查是否转成话题）：${pressedEnter.map((r) => `#${r.tag}`).join(" ")}`,
    );
  }

  if (issues.length === 0) {
    return {
      status: "success",
      message: `已依次添加 ${added} 个 #话题 标签${nodeCheckWorks ? "（均已确认转为话题）" : ""}`,
    };
  }
  return {
    status: "warning",
    message: `已添加 ${added - notTopic.length}/${added} 个 #话题；${issues.join("；")}`,
  };
}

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

const SMART_GENERATE_TEXT_RE = /(智能生成|AI生成|自动生成)/i;
const CHAPTER_PROCESSING_TOAST_RE = /(处理中|转码中|解析中|加载中|稍后|尚未完成)/;

function isSmartGenerateElement(el: Element | null): boolean {
  if (!el) return false;
  if (el.closest('.smart-generate-btn, [class*="smart-generate"], [class*="ai-generate"]')) {
    return true;
  }
  const txt = normalizeText(el.textContent);
  if (!txt) return false;
  if (
    (el.tagName === "BUTTON" || el.getAttribute("role") === "button") &&
    SMART_GENERATE_TEXT_RE.test(txt)
  ) {
    return true;
  }
  if (SMART_GENERATE_TEXT_RE.test(txt) && !txt.includes("添加章节")) {
    return true;
  }
  return false;
}

function isDisabledChapterControl(el: HTMLElement | null): boolean {
  if (!el) return true;
  if ((el as HTMLButtonElement).disabled) return true;
  if (el.getAttribute("aria-disabled") === "true") return true;
  const cls = typeof el.className === "string" ? el.className : "";
  return /(^|\s|[-_])(is-disabled|disabled|btn-disabled)(\s|[-_]|$)/i.test(cls);
}

function dispatchRealClick(el: HTMLElement): void {
  try {
    el.scrollIntoView?.({ block: "center", behavior: "instant" as ScrollBehavior });
  } catch {
    // ignore in jsdom
  }
  const view = el.ownerDocument?.defaultView ?? undefined;
  const makeMouse = (type: string) =>
    new MouseEvent(type, { bubbles: true, cancelable: true, view });
  const makePointer = (type: string) => {
    try {
      if (typeof PointerEvent !== "undefined") {
        return new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId: 1,
          pointerType: "mouse",
        });
      }
    } catch {
      // fallback to MouseEvent
    }
    return makeMouse(type);
  };
  try {
    el.dispatchEvent(makePointer("pointerdown"));
    el.dispatchEvent(makeMouse("mousedown"));
    el.dispatchEvent(makePointer("pointerup"));
    el.dispatchEvent(makeMouse("mouseup"));
  } catch {
    // ignore
  }
  el.click();
}

function readVisibleToast(doc: Document): string {
  const toastEl = queryAllDeep<HTMLElement>(
    '.d-toast, .d-message, .el-message, .d-notification, [role="alert"]',
    doc,
  ).find((el) => {
    if (!isElementVisible(el)) return false;
    const txt = normalizeText(el.textContent);
    return Boolean(txt) && txt.length <= 120;
  });
  return toastEl ? normalizeText(toastEl.textContent) : "";
}

/**
 * Checks whether a mounted modal is open (not detached, hidden, `display: none`, or
 * `visibility: hidden`). Unlike `isElementVisible`, this intentionally tolerates `opacity: 0`
 * because Chrome pauses `requestAnimationFrame` in background/occluded tabs, which can keep
 * Vue 3 `<Transition>` enter-from modals at `opacity: 0` even after the dialog is mounted and interactive.
 */
function isModalNotDisplayHidden(el: Element): boolean {
  if (!el || !el.isConnected) return false;
  const ownerDoc = el.ownerDocument ?? document;
  const win = ownerDoc.defaultView ?? (typeof window !== "undefined" ? window : undefined);
  let cur: Element | null = el;
  while (cur) {
    const htmlEl = cur as HTMLElement;
    if (htmlEl.hidden || cur.getAttribute("aria-hidden") === "true") return false;
    const inline = htmlEl.style;
    if (inline && (inline.display === "none" || inline.visibility === "hidden")) {
      return false;
    }
    if (win?.getComputedStyle) {
      try {
        const cs = win.getComputedStyle(cur);
        if (cs.display === "none" || cs.visibility === "hidden") {
          return false;
        }
      } catch {
        // ignore
      }
    }
    cur = cur.parentElement;
  }
  return true;
}

function isXiaohongshuChapterModalBody(el: HTMLElement): boolean {
  const cls = typeof el.className === "string" ? el.className : "";
  if (cls.includes("creator-chapter-content")) return true;
  const hasAddBtn = Boolean(el.querySelector('.add-chapter-btn, [class*="add-chapter-btn"]'));
  const hasXhsSpecificControls = Boolean(
    el.querySelector(
      ".confirm-button, .chapter-list, .summary-textarea, .time-field, .title-field, video",
    ),
  );
  return hasAddBtn && hasXhsSpecificControls;
}

function queryXiaohongshuChapterModals(doc: Document): HTMLElement[] {
  const results: HTMLElement[] = [];
  const seen = new Set<HTMLElement>();

  for (const el of queryAllDeep<HTMLElement>(".creator-chapter-content", doc)) {
    if (!seen.has(el)) {
      seen.add(el);
      results.push(el);
    }
  }

  for (const el of queryAllDeep<HTMLElement>(
    '[class*="creator-chapter"], [class*="chapter-modal"], [class*="chapter-drawer"], .d-modal, .d-drawer, [role="dialog"], [aria-modal="true"]',
    doc,
  )) {
    if (seen.has(el)) continue;
    if (results.some((existing) => el.contains(existing) || existing.contains(el))) {
      continue;
    }
    if (isXiaohongshuChapterModalBody(el)) {
      seen.add(el);
      results.push(el);
    }
  }

  return results;
}

async function waitForXiaohongshuChapterModal(
  doc: Document,
  preExistingOpen: Set<HTMLElement>,
  timeoutMs: number,
  fast: boolean,
): Promise<HTMLElement | null> {
  const findVisible = (): HTMLElement | null => {
    const candidates = queryXiaohongshuChapterModals(doc);
    const newlyVisible = candidates.find(
      (el) => !preExistingOpen.has(el) && isElementVisible(el),
    );
    if (newlyVisible) return newlyVisible;
    return candidates.find((el) => isElementVisible(el)) ?? null;
  };

  const findTransitionMounted = (): HTMLElement | null => {
    const candidates = queryXiaohongshuChapterModals(doc);
    return (
      candidates.find((el) => !preExistingOpen.has(el) && isModalNotDisplayHidden(el)) ?? null
    );
  };

  const immediate = findVisible();
  if (immediate) return immediate;

  const deadline = Date.now() + timeoutMs;
  const pollMs = fast ? 15 : 80;
  const opacityGraceMs = fast ? 30 : 400;
  let mountedSince: number | null = null;

  while (Date.now() < deadline) {
    await sleep(pollMs);
    const vis = findVisible();
    if (vis) return vis;

    const mounted = findTransitionMounted();
    if (mounted) {
      if (mountedSince === null) {
        mountedSince = Date.now();
      }
      if (doc.hidden || Date.now() - mountedSince >= opacityGraceMs) {
        return mounted;
      }
    } else {
      mountedSince = null;
    }
  }

  return findVisible() ?? findTransitionMounted();
}

interface ChapterEntryTarget {
  el: HTMLElement;
  label: string;
}

interface XiaohongshuChapterEntryInfo {
  container: HTMLElement;
  targets: ChapterEntryTarget[];
}

function describeChapterTarget(el: HTMLElement): string {
  const tag = el.tagName.toLowerCase();
  const cls =
    typeof el.className === "string" && el.className.trim()
      ? "." + el.className.trim().split(/\s+/).slice(0, 2).join(".")
      : "";
  return `${tag}${cls}`;
}

/**
 * Locates Xiaohongshu's live chapter entry card and returns ordered, safe click targets
 * supporting BOTH the classic `.chapter-container .add-box` layout AND the redesigned layout
 * containing `button.smart-generate-btn("智能生成章节")` alongside `span.add-chapter-title("添加章节")`
 * and `span.add-chapter-desc(...)`. Strictly excludes `smart-generate-btn` / AI generation controls.
 */
function findXiaohongshuChapterEntry(doc: Document): XiaohongshuChapterEntryInfo | null {
  const titleSpan =
    queryAllDeep<HTMLElement>('.add-chapter-title, [class*="add-chapter-title"]', doc).find(
      (el) => isElementVisible(el) && !isSmartGenerateElement(el),
    ) ?? null;

  const addBox =
    queryAllDeep<HTMLElement>(
      '.chapter-container .add-box, [class*="chapter"] .add-box, .add-box',
      doc,
    ).find(
      (el) =>
        isElementVisible(el) &&
        !isSmartGenerateElement(el) &&
        (Boolean(el.closest('[class*="chapter"]')) ||
          Boolean(el.querySelector('.add-chapter-title, [class*="chapter"]')) ||
          normalizeText(el.textContent).includes("添加章节")),
    ) ?? null;

  const smartBtn =
    queryAllDeep<HTMLElement>('.smart-generate-btn, [class*="smart-generate"]', doc).find((el) =>
      isElementVisible(el),
    ) ?? null;

  const findEnclosingContainer = (anchor: HTMLElement | null): HTMLElement | null => {
    if (!anchor) return null;
    const explicit = anchor.closest<HTMLElement>(".chapter-container");
    if (explicit) return explicit;
    let cur: HTMLElement | null = anchor.parentElement;
    while (cur && cur !== doc.body && cur !== doc.documentElement) {
      const cls = typeof cur.className === "string" ? cur.className : "";
      if (/chapter/i.test(cls) && !/add-chapter-(title|desc)/i.test(cls)) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return anchor.parentElement ?? anchor;
  };

  const container =
    findEnclosingContainer(titleSpan) ??
    findEnclosingContainer(addBox) ??
    findEnclosingContainer(smartBtn) ??
    queryAllDeep<HTMLElement>(".chapter-container", doc).find((el) => isElementVisible(el)) ??
    null;

  if (!container) {
    return null;
  }

  // Only claim live Xiaohongshu chapter cards (leave legacy `.video-chapter-section` / generic rows to `fillChaptersSection`)
  const hasLiveSignal = Boolean(
    titleSpan ||
      addBox ||
      smartBtn ||
      container.classList.contains("chapter-container") ||
      container.querySelector('.add-chapter-desc, [class*="add-chapter-desc"]'),
  );
  if (!hasLiveSignal) {
    return null;
  }

  const targets: ChapterEntryTarget[] = [];
  const deferredTargets: ChapterEntryTarget[] = [];
  const seen = new Set<HTMLElement>();

  const pushTarget = (
    el: HTMLElement | null,
    label?: string,
    deferred = false,
  ): void => {
    if (!el || seen.has(el) || !isElementVisible(el)) return;
    if (el === doc.body || el === doc.documentElement) return;
    if (isSmartGenerateElement(el)) return;
    seen.add(el);
    const entry = { el, label: label ?? describeChapterTarget(el) };
    if (deferred) {
      deferredTargets.push(entry);
    } else {
      targets.push(entry);
    }
  };

  const containsSmartBtn = (el: HTMLElement): boolean =>
    Boolean(el.querySelector('.smart-generate-btn, [class*="smart-generate"], [class*="ai-generate"]'));

  if (titleSpan) {
    // 1. If `span.add-chapter-title` is nested inside an explicit button / [role="button"] / link (not smart-generate), click it first
    const interactiveAncestor = titleSpan.closest<HTMLElement>('button, [role="button"], a');
    if (
      interactiveAncestor &&
      container.contains(interactiveAncestor) &&
      !isSmartGenerateElement(interactiveAncestor) &&
      !containsSmartBtn(interactiveAncestor)
    ) {
      pushTarget(interactiveAncestor);
    }

    // 2. Click `span.add-chapter-title` itself: bubbles up to inner card/wrapper AND `.add-box` without ever hitting sibling `smart-generate-btn`
    pushTarget(titleSpan, "span.add-chapter-title");

    // 3. Collect safe clickable card/wrapper ancestors (in case an ancestor uses Vue `@click.self`)
    let cur: HTMLElement | null = titleSpan.parentElement;
    for (let depth = 0; depth < 3 && cur && cur !== doc.body && cur !== doc.documentElement; depth++) {
      if (cur === container && cur !== addBox) break;
      if (!isSmartGenerateElement(cur)) {
        pushTarget(cur, undefined, containsSmartBtn(cur));
      }
      if (cur === addBox) break;
      cur = cur.parentElement;
    }
  }

  // 4. Classic `.chapter-container .add-box` (primary when `span.add-chapter-title` is absent, or retry when sibling)
  if (addBox) {
    pushTarget(addBox, ".chapter-container .add-box", Boolean(titleSpan && containsSmartBtn(addBox)));
  }

  // 5. Any other safe manual add/edit trigger inside `container` (strictly excluding `smart-generate-btn`)
  const manualActionTexts = [
    "添加章节",
    "手动添加章节",
    "手动添加",
    "编辑章节",
    "修改章节",
    "管理章节",
    "去添加",
  ];
  const containerButtons = queryAllDeep<HTMLElement>(
    'button, [role="button"], .d-button, a, div[class*="add"], div[class*="entry"], div[class*="card"], span[class*="btn"]',
    container,
  );
  for (const btn of containerButtons) {
    if (seen.has(btn) || !isElementVisible(btn) || isSmartGenerateElement(btn)) continue;
    const txt = normalizeText(btn.textContent);
    if (!txt || txt.length > 36 || SMART_GENERATE_TEXT_RE.test(txt)) continue;
    if (manualActionTexts.some((kw) => txt === kw || (txt.includes(kw) && txt.length <= kw.length + 12))) {
      pushTarget(btn);
    }
  }

  for (const d of deferredTargets) {
    targets.push(d);
  }

  return { container, targets };
}

function findModalAddChapterBtn(modal: HTMLElement): HTMLButtonElement | null {
  const direct = queryDeep<HTMLButtonElement>(".add-chapter-btn", modal);
  if (direct && !isSmartGenerateElement(direct)) return direct;

  const fallback = queryAllDeep<HTMLElement>(
    'button, [role="button"], .d-button',
    modal,
  ).find((el) => {
    if (isSmartGenerateElement(el)) return false;
    const txt = normalizeText(el.textContent);
    return (
      txt === "添加章节" ||
      txt === "+ 添加章节" ||
      txt === "新增章节" ||
      txt === "+ 添加"
    );
  });
  return (fallback as HTMLButtonElement | undefined) ?? null;
}

function findModalConfirmBtn(modal: HTMLElement): HTMLButtonElement | null {
  const direct = queryDeep<HTMLButtonElement>(".confirm-button", modal);
  if (direct) return direct;

  const candidates = ["保存章节", "保存", "确定", "确认"];
  const buttons = queryAllDeep<HTMLElement>('button, [role="button"], .d-button', modal);
  for (const label of candidates) {
    const found = buttons.find((el) => {
      const txt = normalizeText(el.textContent);
      return txt === label && !isForbiddenPublishText(txt) && !/取消|关闭/.test(txt);
    });
    if (found) return found as HTMLButtonElement;
  }
  return null;
}

function hasGenericChapterInputsInDoc(doc: Document, container: HTMLElement): boolean {
  const inputs = queryAllDeep<HTMLInputElement>(
    'input[data-field="time"], input[placeholder*="00:00"], input[placeholder*="章节名称"], input[placeholder*="章节标题"]',
    doc,
  ).filter((el) => isElementVisible(el));
  if (inputs.length >= 2) return true;
  const inContainer = queryAllDeep<HTMLInputElement>(
    'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="file"])',
    container,
  ).filter((el) => isElementVisible(el));
  return inContainer.length >= 2;
}

/**
 * Dedicated handler for Xiaohongshu's live chapter entry (`.chapter-container .add-box` and/or
 * `span.add-chapter-title("添加章节")` alongside `button.smart-generate-btn("智能生成章节")`) ->
 * `.creator-chapter-content` modal editor (with xgplayer `<video>`, `VideoTimeline`, `.add-chapter-btn`,
 * `.chapter-item` split HH:MM:SS / MM:SS + 11-char `.title-field` + 100-char `.description-field`,
 * `.summary-textarea`, and `.confirm-button` "保存章节").
 * Returns `null` when Xiaohongshu's live chapter card is absent so caller can fall back cleanly to `fillChaptersSection`.
 */
async function fillXiaohongshuChaptersModal(opts: {
  doc: Document;
  chapters: Chapter[];
  chaptersText: string;
  description: string;
}): Promise<StepCallbackReturn | null> {
  const { doc, chapters, chaptersText, description } = opts;
  const fast = isDomEngineFastMode();

  let modal: HTMLElement | null =
    queryXiaohongshuChapterModals(doc).find((el) => isElementVisible(el)) ?? null;

  if (!modal) {
    const entry = findXiaohongshuChapterEntry(doc);
    if (!entry) {
      return null;
    }

    if (entry.targets.length === 0) {
      const clues = collectDomClues(entry.container, {
        selectors: ["input", "textarea", "button", ".d-button", '[class*="chapter"]', ".add-box"],
        maxItems: 6,
      });
      return {
        status: "warning",
        message: `检测到小红书章节区域但未找到可点击的「添加章节」入口${clues ? ` [DOM线索: ${clues}]` : ""}。可手动复制：\n${chaptersText}`,
        selectorUsed: describeChapterTarget(entry.container),
      };
    }

    const triedLabels: string[] = [];
    let openToast = "";
    let sawDisabled = false;
    const maxAttempts = Math.min(3, entry.targets.length);
    const attemptTimeouts = fast ? [120, 100, 80] : [2500, 2000, 1500];
    const preExistingOpen = new Set(
      queryXiaohongshuChapterModals(doc).filter((el) => isModalNotDisplayHidden(el)),
    );

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const target = entry.targets[attempt];
      if (
        isDisabledChapterControl(target.el) ||
        Boolean(target.el.closest('button[disabled], [aria-disabled="true"]'))
      ) {
        sawDisabled = true;
        continue;
      }

      triedLabels.push(target.label);
      dispatchRealClick(target.el);
      modal = await waitForXiaohongshuChapterModal(
        doc,
        preExistingOpen,
        attemptTimeouts[attempt] ?? (fast ? 80 : 1500),
        fast,
      );
      if (modal) break;

      const toast = readVisibleToast(doc);
      if (toast) {
        openToast = toast;
        if (CHAPTER_PROCESSING_TOAST_RE.test(toast)) {
          await sleep(fast ? 30 : 1200);
          dispatchRealClick(target.el);
          modal = await waitForXiaohongshuChapterModal(
            doc,
            preExistingOpen,
            fast ? 100 : 2000,
            fast,
          );
          if (modal) break;
          openToast = readVisibleToast(doc) || openToast;
        }
      }

      // If clicking revealed generic/inline chapter inputs (not XHS modal), let generic fallback fill them
      if (hasGenericChapterInputsInDoc(doc, entry.container)) {
        return null;
      }
    }

    if (!modal) {
      if (hasGenericChapterInputsInDoc(doc, entry.container)) {
        return null;
      }
      const clues = collectDomClues(entry.container, {
        selectors: ["input", "textarea", "button", ".d-button", ".d-switch", '[class*="chapter"]', ".add-box"],
        maxItems: 6,
      });
      const toastNote = openToast ? `（平台提示：${openToast}）` : "";
      const disabledNote =
        sawDisabled && triedLabels.length === 0 ? "（入口当前处于禁用状态，请等待视频解析完成）" : "";
      const triedNote = triedLabels.length > 0 ? ` [已尝试点击: ${triedLabels.join(" -> ")}]` : "";
      return {
        status: "warning",
        message: `已点击小红书「添加章节」入口但未弹出章节编辑弹窗${toastNote}${disabledNote}${triedNote}${clues ? ` [DOM线索: ${clues}]` : ""}。可手动复制：\n${chaptersText}`,
        selectorUsed: triedLabels[0] ?? describeChapterTarget(entry.container),
      };
    }
  }

  const modalSelectorUsed = modal.classList.contains("creator-chapter-content")
    ? ".creator-chapter-content"
    : describeChapterTarget(modal);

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
  if (clearBtn && !isDisabledChapterControl(clearBtn)) {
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

  let filledCount = 0;
  let truncatedCount = 0;
  let stopToast = "";
  let hitPlatformLimit = false;

  for (let i = 0; i < dedupedChapters.length; i++) {
    const { ch, targetSecs, hh, mm60, mm, ss } = dedupedChapters[i];

    // Reuse a pre-populated empty chapter row at the exact matching timestamp if the modal created one (e.g. default 00:00)
    const existingItems = Array.from(modal.querySelectorAll<HTMLElement>(".chapter-item"));
    const existingItemSet = new Set(existingItems);
    const reusableEmptyRow = existingItems.find((it) => {
      const existingTitle = it.querySelector<HTMLInputElement>(".title-field")?.value.trim() ?? "";
      if (existingTitle) return false;
      const tfs = it.querySelectorAll<HTMLInputElement>(".time-field");
      let rowSec: number | null = null;
      if (tfs.length >= 3) {
        const h = parseInt(tfs[0].value || "0", 10);
        const m = parseInt(tfs[1].value || "0", 10);
        const s = parseInt(tfs[2].value || "0", 10);
        if (!Number.isNaN(h) && !Number.isNaN(m) && !Number.isNaN(s)) {
          rowSec = h * 3600 + m * 60 + s;
        }
      } else if (tfs.length >= 2) {
        const m = parseInt(tfs[0].value || "0", 10);
        const s = parseInt(tfs[1].value || "0", 10);
        if (!Number.isNaN(m) && !Number.isNaN(s)) {
          rowSec = m * 60 + s;
        }
      }
      return rowSec !== null && Math.abs(rowSec - targetSecs) < 1;
    });

    let items = existingItems;
    let usedFallbackSec = false;

    if (!reusableEmptyRow) {
      const addBtn = findModalAddChapterBtn(modal);
      if (!addBtn || isDisabledChapterControl(addBtn)) {
        if (filledCount > 0) {
          hitPlatformLimit = true;
        }
        break;
      }

      if (videoEl) {
        await seekXiaohongshuVideo(videoEl, targetSecs, fast);
      }

      const beforeCount = existingItems.length;
      addBtn.click();
      await sleep(fast ? 20 : 140);

      items = Array.from(modal.querySelectorAll<HTMLElement>(".chapter-item"));

      // Self-healing retry if Xiaohongshu rejected due to stale seek / duplicate / 3s-proximity toast
      if (items.length <= beforeCount) {
        const toast = readVisibleToast(doc);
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
            const retryBtn = findModalAddChapterBtn(modal);
            if (retryBtn && !isDisabledChapterControl(retryBtn)) {
              retryBtn.click();
              await sleep(fast ? 20 : 160);
              items = Array.from(modal.querySelectorAll<HTMLElement>(".chapter-item"));
              usedFallbackSec = items.length > beforeCount;
            }
          }
        }

        if (items.length <= beforeCount) {
          const latestToast = readVisibleToast(doc) || toast;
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
    }

    const newlyAddedRow = reusableEmptyRow
      ? null
      : (items.find((it) => !existingItemSet.has(it)) ?? null);
    const editing =
      reusableEmptyRow ??
      newlyAddedRow ??
      items.find(
        (it) =>
          it.getAttribute("is-confirmed") === "false" &&
          !(it.querySelector<HTMLInputElement>(".title-field")?.value.trim()),
      ) ??
      items.find((it) => !(it.querySelector<HTMLInputElement>(".title-field")?.value.trim())) ??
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

    // Batch edits synchronously with `{ blur: false }` in strict safe order:
    // 1. `titleEl` FIRST — guarantees `s.value.title` is non-empty before any subsequent focus/blur
    //    can emit `confirm` (`w()`), preventing parent `ChapterModal` from ever storing `text: ""`.
    // 2. `descEl` SECOND — keeps timestamp unchanged so `s.value.sort()` cannot reorder this row mid-edit.
    // 3. `hours/minutes/seconds` LAST — only touched when differing from target timestamp.
    let lastEditedEl: HTMLInputElement | HTMLTextAreaElement | null = null;

    if (titleEl) {
      const maxTitleLen = parseInt(titleEl.getAttribute("maxlength") || "11", 10) || 11;
      const cleanTitle = ch.title.trim() || `第${i + 1}段`;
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

    // Commit current chapter row (`w()` -> `emit("confirm")` -> `is-confirmed="true"`) deterministically.
    // CRITICAL: When triggered from the Chrome Side Panel or background queue, `document.hasFocus()` is
    // `false`, so Chromium suppresses native `blur` events from `el.blur()`! Dispatching `keydown("Enter")`
    // invokes Xiaohongshu's `ChapterItem` Enter handler directly (`w()`) regardless of window focus,
    // followed by an explicit `FocusEvent("blur")` so parent `s.value[n].text` is ALWAYS populated!
    const commitTarget = titleEl ?? lastEditedEl;
    if (commitTarget) {
      commitTarget.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          code: "Enter",
          keyCode: 13,
          which: 13,
          bubbles: true,
          cancelable: true,
        }),
      );
    }
    if (lastEditedEl) {
      lastEditedEl.dispatchEvent(new FocusEvent("blur", { bubbles: false }));
      lastEditedEl.blur();
    }
    const headerTitle = queryDeep<HTMLElement>(".chapter-list-title", modal);
    headerTitle?.click();
    await sleep(fast ? 15 : 85);
    filledCount++;
  }

  if (filledCount === 0) {
    queryDeep<HTMLElement>(".cancel-button", modal)?.click();
    return {
      status: "warning",
      message: `已打开小红书章节弹窗但未能添加章节${stopToast ? `（平台提示：${stopToast}）` : ""}。可手动复制：\n${chaptersText}`,
      selectorUsed: modalSelectorUsed,
    };
  }

  // Final pre-save commit sweep: ensure no `.chapter-item` remains uncommitted (`is-confirmed="false"`)
  const finalItems = Array.from(modal.querySelectorAll<HTMLElement>(".chapter-item"));
  let committedAnyPending = false;
  for (const item of finalItems) {
    if (item.getAttribute("is-confirmed") === "false") {
      const tInput = item.querySelector<HTMLInputElement>(".title-field");
      if (tInput && tInput.value.trim()) {
        tInput.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Enter",
            code: "Enter",
            keyCode: 13,
            which: 13,
            bubbles: true,
            cancelable: true,
          }),
        );
        tInput.dispatchEvent(new FocusEvent("blur", { bubbles: false }));
        committedAnyPending = true;
      }
    }
  }
  if (committedAnyPending) {
    await sleep(fast ? 15 : 100);
  }

  // Click "保存章节" (.confirm-button) and wait for modal close (works even in background tabs at opacity: 0)
  const confirmBtn = findModalConfirmBtn(modal);
  let saved = false;
  let saveToast = "";
  if (confirmBtn && !isDisabledChapterControl(confirmBtn)) {
    const wasVisibleBeforeSave = isElementVisible(modal);
    confirmBtn.click();
    const closeDeadline = Date.now() + (fast ? 60 : 1500);
    while (Date.now() < closeDeadline) {
      await sleep(fast ? 15 : 100);
      if (!modal.isConnected || !isModalNotDisplayHidden(modal)) {
        saved = true;
        break;
      }
      if (wasVisibleBeforeSave && !isElementVisible(modal)) {
        saved = true;
        break;
      }
      const toast = readVisibleToast(doc);
      if (toast) {
        saveToast = toast;
      }
    }
    if (saved) {
      saveToast = "";
    } else if (!saveToast) {
      saveToast = readVisibleToast(doc);
    }
  }

  const truncNote = truncatedCount > 0 ? `（其中 ${truncatedCount} 条超过小红书 11 字上限，已自动精简标题并将完整标题写入章节描述）` : "";
  const conflictNote =
    skippedConflictCount > 0
      ? `（已自动去重/跳过 ${skippedConflictCount} 条时刻点重复或间隔不足 3 秒的章节）`
      : "";
  const saveToastNote = saveToast ? `（平台提示：${saveToast}）` : "";

  if (filledCount < dedupedChapters.length) {
    const limitReason = hitPlatformLimit
      ? `（已达小红书最多 ${filledCount} 个章节上限）`
      : stopToast
        ? `（平台提示：${stopToast}）`
        : "";
    return {
      status: saved && hitPlatformLimit ? "success" : "warning",
      message: `已填充${saved ? "并保存" : ""} ${filledCount}/${chapters.length} 个章节${limitReason}${saveToastNote}${conflictNote}${truncNote}`,
      selectorUsed: modalSelectorUsed,
    };
  }

  return {
    status: saved ? "success" : "warning",
    message: saved
      ? `已填充并保存 ${filledCount} 个小红书视频章节${conflictNote}${truncNote}`
      : `已填充 ${filledCount} 个章节${saveToastNote}，请手动点击弹窗右下角「保存章节」${conflictNote}${truncNote}`,
    selectorUsed: modalSelectorUsed,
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

      const results: SequentialTagResult[] = [];
      const added = await inputSequentialTags(targetEl, resolved.tags, {
        trigger: "dropdown",
        prefixHash: true,
        maxTags: 10,
        placement: tagPlacement,
        dropdownItemSelector: XHS_TOPIC_OPTION_SELECTOR,
        dropdownNameSelector: XHS_TOPIC_OPTION_NAME_SELECTOR,
        // Wait for 小红书's topic search to return THIS tag before confirming (confirming on the
        // previous / empty list is what left plain-text "#tag" fake topics).
        dropdownMatchTimeoutMs: 3000,
        committedTopicSelector: XHS_COMMITTED_TOPIC_SELECTOR,
        onTagResult: (r) => results.push(r),
        root: doc,
      });

      return {
        ...summarizeXhsTagResults(added, results),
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
        sectionTriggerTexts: ["添加章节", "视频章节", "标记重点", "章节设置", "分段"],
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
