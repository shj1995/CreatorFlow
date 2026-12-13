import type { FillStepResult, PlatformId, TagPlacement } from "@creatorflow/shared";

/**
 * Canonical custom selector field keys shared between Options UI and all 5 platform adapters.
 */
export const CUSTOM_SELECTOR_FIELDS = [
  { key: "title", label: "标题输入框", placeholder: 'input[placeholder*="标题"]' },
  { key: "shortTitle", label: "短标题输入框", placeholder: 'input[placeholder*="概括"]' },
  { key: "description", label: "简介 / 正文编辑器", placeholder: '[contenteditable="true"], textarea' },
  { key: "tags", label: "标签 / 话题输入", placeholder: 'input[placeholder*="标签"]' },
  { key: "coverInput", label: "封面文件 <input type=file>", placeholder: 'input[type="file"][accept*="image"]' },
  { key: "coverTrigger", label: "封面上传触发按钮", placeholder: 'button[class*="cover"]' },
  { key: "original", label: "原创 / 自制声明控件", placeholder: '[class*="original"] input' },
  { key: "chapters", label: "章节 / 分段看点区域", placeholder: '[class*="chapter"]' },
  { key: "category", label: "分区 / 领域分类选择器", placeholder: '[class*="category"]' },
  { key: "collection", label: "合集选择器", placeholder: '[class*="collection"]' },
  { key: "location", label: "地理位置 / POI", placeholder: '[class*="location"]' },
  { key: "schedule", label: "定时发布控件", placeholder: '[class*="schedule"]' },
  { key: "visibility", label: "可见范围 / 权限", placeholder: '[class*="visibility"]' },
  { key: "dynamic", label: "粉丝动态输入框 (B站)", placeholder: 'textarea[placeholder*="动态"]' },
  { key: "reprintSource", label: "转载来源输入框 (B站)", placeholder: 'input[placeholder*="转载"]' },
  { key: "extLink", label: "扩展链接输入框 (视频号)", placeholder: 'input[placeholder*="链接"]' },
  { key: "videoInput", label: "视频文件 <input type=file>", placeholder: 'input[type="file"][accept*="video"]' },
] as const;

export type SelectorFieldKey = (typeof CUSTOM_SELECTOR_FIELDS)[number]["key"];
export type CustomSelectorMap = Partial<Record<PlatformId, Record<string, string>>>;
export type QueryRoot = Document | ShadowRoot | Element;

export interface WaitForElementOptions {
  timeoutMs?: number;
  root?: QueryRoot;
  visibleOnly?: boolean;
  pollIntervalMs?: number;
}

export interface ElementMatch<T extends Element = HTMLElement> {
  element: T;
  selector: string;
}

export interface SetNativeInputOptions {
  blur?: boolean;
}

export interface SetRichTextOptions {
  append?: boolean;
}

/**
 * How one tag was committed in dropdown mode:
 * - "exact": clicked the suggestion whose topic name equals the tag
 * - "candidate": no exact topic; clicked a suggestion whose name contains the tag
 * - "first": no matching suggestion; clicked the first visible one (legacy behaviour)
 * - "enter": no suggestion list found; pressed Enter
 */
export type SequentialTagCommit = "exact" | "candidate" | "first" | "enter";

export interface SequentialTagResult {
  tag: string;
  commit: SequentialTagCommit;
  /** Name of the suggestion that was clicked, when one was. */
  pickedName?: string;
  /**
   * Whether a new committed-topic node (`committedTopicSelector`) appeared in the editor.
   * `null` when no selector was given.
   */
  topicNodeAdded: boolean | null;
}

export interface InputSequentialTagsOptions {
  trigger?: "enter" | "space" | "dropdown";
  dropdownItemSelector?: string;
  delayMs?: number;
  prefixHash?: boolean;
  maxTags?: number;
  placement?: TagPlacement;
  root?: QueryRoot;
  /**
   * Dropdown mode only. When set, waits up to this many ms for the suggestion list to show the
   * topic that was just typed and clicks THAT option, instead of clicking whatever list is
   * visible after `delayMs` (the platform's topic search is async, so the visible list may
   * still be the previous tag's or the generic hot list, and Enter on an empty list leaves a
   * plain-text "#tag").
   */
  dropdownMatchTimeoutMs?: number;
  /** Selector, inside a suggestion option, of the element holding the bare topic name. */
  dropdownNameSelector?: string;
  /** Selector of committed topic nodes inside the editor; used to verify each commit. */
  committedTopicSelector?: string;
  onTagResult?: (result: SequentialTagResult) => void;
}

export interface ClickByTextOptions {
  root?: QueryRoot;
  selector?: string;
  exact?: boolean;
  includeHidden?: boolean;
}

export interface SelectDropdownOptions {
  cascader?: boolean;
  timeoutMs?: number;
  root?: QueryRoot;
  optionSelector?: string;
}

export interface DropdownSelectResult {
  matched: string[];
  allMatched: boolean;
}

export type StepCallbackReturn =
  | string
  | {
      status?: "success" | "warning" | "skipped";
      message: string;
      selectorUsed?: string;
    };

export interface DiagnosticElementInfo {
  tag: string;
  type?: string;
  placeholder?: string;
  ariaLabel?: string;
  name?: string;
  id?: string;
  className?: string;
  accept?: string;
  multiple?: boolean;
  textPreview?: string;
  visible: boolean;
  inShadowOrIframe: boolean;
  suggestedSelector: string;
}

export interface PageDiagnostics {
  url: string;
  title: string;
  timestamp: string;
  summary: {
    inputs: number;
    textareas: number;
    editors: number;
    fileInputs: number;
    shadowRoots: number;
    accessibleIframes: number;
  };
  inputs: DiagnosticElementInfo[];
  textareas: DiagnosticElementInfo[];
  editors: DiagnosticElementInfo[];
  fileInputs: DiagnosticElementInfo[];
}

// Never automatically click final publish/submit buttons (human-in-the-loop safety invariant)
const FORBIDDEN_PUBLISH_EXACT = new Set([
  "发布",
  "立即发布",
  "立即投稿",
  "投稿",
  "发表",
  "立即发表",
  "发布视频",
  "发布作品",
  "发布笔记",
  "发布动态",
  "提交发布",
  "确认发布",
  "一键发布",
  "发布稿件",
  "提交投稿",
]);

let fastModeEnabled = false;

/**
 * Enable fast mode (primarily for automated tests to reduce random human jitter delays).
 */
export function setDomEngineFastMode(enabled: boolean): void {
  fastModeEnabled = enabled;
}

export function isDomEngineFastMode(): boolean {
  return fastModeEnabled;
}

export function isForbiddenPublishText(text: string): boolean {
  const normalized = normalizeText(text);
  if (!normalized) return false;
  if (FORBIDDEN_PUBLISH_EXACT.has(normalized)) return true;
  // Guard phrases like "立即发布" / "立即投稿", while explicitly allowing "定时发布" / "发布设置"
  if (normalized.includes("定时发布") || normalized.includes("发布设置") || normalized.includes("发布时间")) {
    return false;
  }
  return /^(立即|确认|提交|一键)?(发布|投稿|发表)(视频|作品|笔记|稿件)?$/.test(normalized);
}

export function normalizeText(text: string | null | undefined): string {
  return (text ?? "").replace(/\s+/g, " ").trim();
}

export function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function humanDelay(minMs = 60, maxMs = 180): Promise<void> {
  if (fastModeEnabled) {
    return sleep(Math.min(2, Math.max(0, minMs)));
  }
  const low = Math.max(0, Math.min(minMs, maxMs));
  const high = Math.max(low, maxMs);
  const delta = high - low;
  const delay = low + Math.floor(Math.random() * (delta + 1));
  return sleep(delay);
}

function hasRealBrowserLayout(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  try {
    const deRect = doc.documentElement?.getBoundingClientRect?.();
    if (deRect && (deRect.width > 0 || deRect.height > 0)) return true;
    const bodyRect = doc.body?.getBoundingClientRect?.();
    if (bodyRect && (bodyRect.width > 0 || bodyRect.height > 0)) return true;
  } catch {
    // ignore
  }
  return false;
}

export function isElementVisible(el: Element): boolean {
  if (!el || !el.isConnected) return false;
  const htmlEl = el as HTMLElement;
  if (htmlEl.hidden || el.getAttribute("aria-hidden") === "true") return false;

  const ownerDoc = el.ownerDocument ?? document;
  const win = ownerDoc.defaultView ?? (typeof window !== "undefined" ? window : undefined);

  // Check element & ancestor inline/computed visibility
  let current: Element | null = el;
  while (current) {
    if ((current as HTMLElement).hidden) return false;
    const inlineStyle = (current as HTMLElement).style;
    if (inlineStyle) {
      if (inlineStyle.display === "none" || inlineStyle.visibility === "hidden" || inlineStyle.opacity === "0") {
        return false;
      }
    }
    if (win?.getComputedStyle) {
      try {
        const computed = win.getComputedStyle(current);
        const inlineExplicitlyVisible =
          Boolean(inlineStyle?.display) && inlineStyle.display !== "none";
        if (
          (computed.display === "none" &&
            (hasRealBrowserLayout(ownerDoc) || !inlineExplicitlyVisible)) ||
          computed.visibility === "hidden" ||
          computed.opacity === "0"
        ) {
          return false;
        }
      } catch {
        // ignore detached or cross-context errors
      }
    }
    current = current.parentElement;
  }

  // Only enforce non-zero layout box in real browsers (jsdom does not compute layout geometry)
  if (hasRealBrowserLayout(ownerDoc)) {
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0 && el.getClientRects().length === 0) {
      return false;
    }
  }

  return true;
}

const INTERACTIVE_TOGGLE_WRAPPER_SELECTOR =
  'label, [role="switch"], [role="checkbox"], [class*="switch"], [class*="checkbox"], [class*="toggle"]';

/**
 * Checks whether a control itself is visible OR (for CSS-hidden native checkboxes/radios
 * like Red Design `.d-switch` / Semi `.semi-switch` / Ant `.ant-switch`) its interactive
 * wrapper is visible.
 */
export function isControlOrWrapperVisible(el: Element): boolean {
  if (!el || !el.isConnected) return false;
  if (isElementVisible(el)) return true;

  if (el.tagName === "INPUT") {
    const type = ((el as HTMLInputElement).type || "").toLowerCase();
    if (type === "checkbox" || type === "radio") {
      const wrapper = el.closest(INTERACTIVE_TOGGLE_WRAPPER_SELECTOR);
      if (wrapper && wrapper !== el && isElementVisible(wrapper)) {
        return true;
      }
    }
  }

  return false;
}

function isVisuallyHiddenInput(el: HTMLInputElement): boolean {
  if (!isElementVisible(el)) return true;
  const inline = el.style;
  if (inline) {
    if (
      (inline.width === "0" || inline.width === "0px") &&
      (inline.height === "0" || inline.height === "0px")
    ) {
      return true;
    }
    if (inline.pointerEvents === "none") return true;
  }
  const win =
    (el.ownerDocument ?? document).defaultView ??
    (typeof window !== "undefined" ? window : undefined);
  if (win?.getComputedStyle) {
    try {
      const cs = win.getComputedStyle(el);
      if (cs.opacity === "0" || cs.pointerEvents === "none") return true;
      if (
        (cs.width === "0px" || cs.width === "0") &&
        (cs.height === "0px" || cs.height === "0")
      ) {
        return true;
      }
    } catch {
      // ignore
    }
  }
  return false;
}

function safeQuerySelector<T extends Element>(root: QueryRoot, selector: string): T | null {
  try {
    return root.querySelector<T>(selector);
  } catch {
    return null;
  }
}

function safeQuerySelectorAll<T extends Element>(root: QueryRoot, selector: string): T[] {
  try {
    return Array.from(root.querySelectorAll<T>(selector));
  } catch {
    return [];
  }
}

function collectNestedRoots(root: QueryRoot, visited: WeakSet<Node>): QueryRoot[] {
  const nested: QueryRoot[] = [];
  const allElements = safeQuerySelectorAll<Element>(root, "*");

  for (const el of allElements) {
    if (el.shadowRoot && !visited.has(el.shadowRoot)) {
      visited.add(el.shadowRoot);
      nested.push(el.shadowRoot);
    }
    if (el.tagName === "IFRAME") {
      try {
        const htmlIframe = el as HTMLIFrameElement;
        // Skip hidden micro-frontend sandbox/proxy iframes (e.g. WeChat Channels Wujie
        // `iframe[style*="display: none"]` mirroring `empty.html` with thousands of phantom nodes)
        if (htmlIframe.hidden || htmlIframe.style?.display === "none") {
          continue;
        }
        const ownerWin = htmlIframe.ownerDocument?.defaultView;
        if (ownerWin?.getComputedStyle) {
          const cs = ownerWin.getComputedStyle(htmlIframe);
          if (cs.display === "none" || cs.visibility === "hidden") {
            continue;
          }
        }
        const iframeDoc = htmlIframe.contentDocument;
        if (iframeDoc && !visited.has(iframeDoc)) {
          visited.add(iframeDoc);
          nested.push(iframeDoc);
        }
      } catch {
        // Cross-origin iframe; safely skip
      }
    }
  }

  return nested;
}

/**
 * Query first matching element across light DOM, open Shadow DOMs, and same-origin iframes.
 */
export function queryDeep<T extends Element = HTMLElement>(
  selector: string,
  root: QueryRoot = document,
): T | null {
  if (!selector || !selector.trim()) return null;
  const visited = new WeakSet<Node>();
  visited.add(root);

  const queue: QueryRoot[] = [root];
  while (queue.length > 0) {
    const current = queue.shift()!;
    const direct = safeQuerySelector<T>(current, selector);
    if (direct) return direct;

    const childrenRoots = collectNestedRoots(current, visited);
    for (const childRoot of childrenRoots) {
      queue.push(childRoot);
    }
  }

  return null;
}

/**
 * Query all matching elements across light DOM, open Shadow DOMs, and same-origin iframes.
 */
export function queryAllDeep<T extends Element = HTMLElement>(
  selector: string,
  root: QueryRoot = document,
): T[] {
  if (!selector || !selector.trim()) return [];
  const visited = new WeakSet<Node>();
  visited.add(root);

  const seen = new Set<T>();
  const results: T[] = [];
  const queue: QueryRoot[] = [root];

  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const match of safeQuerySelectorAll<T>(current, selector)) {
      if (!seen.has(match)) {
        seen.add(match);
        results.push(match);
      }
    }

    const childrenRoots = collectNestedRoots(current, visited);
    for (const childRoot of childrenRoots) {
      queue.push(childRoot);
    }
  }

  return results;
}

/**
 * Prepend user custom selector overrides (if configured) before default selectors.
 */
export function resolveSelectors(
  platform: PlatformId,
  fieldKey: string,
  defaults: string[],
  customOverrides?: CustomSelectorMap | Record<string, string>,
): string[] {
  let customRaw: string | undefined;
  if (customOverrides) {
    const platformEntry = (customOverrides as CustomSelectorMap)[platform];
    if (platformEntry && typeof platformEntry === "object") {
      customRaw = platformEntry[fieldKey];
    } else {
      const flatVal = (customOverrides as Record<string, unknown>)[fieldKey];
      if (typeof flatVal === "string") {
        customRaw = flatVal;
      }
    }
  }
  const customList = customRaw
    ? customRaw
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)
    : [];

  const merged: string[] = [];
  const seen = new Set<string>();
  for (const sel of [...customList, ...defaults]) {
    const trimmed = sel.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      merged.push(trimmed);
    }
  }
  return merged;
}

function findFirstMatch<T extends Element>(
  selectorList: string[],
  root: QueryRoot,
  visibleOnly: boolean,
): ElementMatch<T> | null {
  for (const selector of selectorList) {
    if (!visibleOnly) {
      const el = queryDeep<T>(selector, root);
      if (el) return { element: el, selector };
    } else {
      const all = queryAllDeep<T>(selector, root);
      const visible = all.find((el) => isElementVisible(el));
      if (visible) return { element: visible, selector };
    }
  }
  return null;
}

/**
 * Wait for any of the selectors to appear (in priority order) and return both the element and matched selector.
 */
export async function waitForElementWithSelector<T extends Element = HTMLElement>(
  selectors: string | string[],
  opts: WaitForElementOptions = {},
): Promise<ElementMatch<T> | null> {
  const selectorList = (Array.isArray(selectors) ? selectors : [selectors])
    .map((s) => s.trim())
    .filter(Boolean);
  if (selectorList.length === 0) return null;

  const root = opts.root ?? document;
  const visibleOnly = opts.visibleOnly ?? false;
  const timeoutMs = opts.timeoutMs ?? 3000;
  const pollIntervalMs = opts.pollIntervalMs ?? 100;

  const immediate = findFirstMatch<T>(selectorList, root, visibleOnly);
  if (immediate) return immediate;
  if (timeoutMs <= 0) return null;

  return new Promise<ElementMatch<T> | null>((resolve) => {
    let settled = false;
    let observer: MutationObserver | null = null;
    let intervalId: ReturnType<typeof setInterval> | null = null;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      if (intervalId !== null) {
        clearInterval(intervalId);
        intervalId = null;
      }
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
    };

    const finish = (match: ElementMatch<T> | null) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(match);
    };

    const check = () => {
      const found = findFirstMatch<T>(selectorList, root, visibleOnly);
      if (found) finish(found);
    };

    if (typeof MutationObserver !== "undefined") {
      try {
        const targetNode: Node =
          root instanceof Document ? root.documentElement ?? root : root;
        observer = new MutationObserver(check);
        observer.observe(targetNode, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["class", "style", "hidden", "aria-hidden", "disabled"],
        });
      } catch {
        // Fallback polling still handles detection
      }
    }

    intervalId = setInterval(check, Math.max(20, pollIntervalMs));
    timeoutId = setTimeout(() => {
      check();
      finish(null);
    }, timeoutMs);
  });
}

/**
 * Wait for the first matching element across light DOM, Shadow DOMs, and same-origin iframes.
 */
export async function waitForElement<T extends Element = HTMLElement>(
  selectors: string | string[],
  opts: WaitForElementOptions = {},
): Promise<T | null> {
  const match = await waitForElementWithSelector<T>(selectors, opts);
  return match ? match.element : null;
}

function getOwnDirectText(el: Element): string {
  let own = "";
  for (const node of Array.from(el.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE) {
      own += node.textContent ?? "";
    }
  }
  return normalizeText(own);
}

function stripLabelDecorators(text: string): string {
  return normalizeText(text).replace(/^[*•·\s]+|[:：\s*]+$/g, "");
}

/**
 * Semantic anchor finder: locates a label/span/div containing Chinese keywords (e.g. "标题", "简介", "合集")
 * and traverses adjacent siblings / form item containers to find the associated input control.
 */
export function findInputByLabel(
  labelKeywords: string[],
  inputSelector = 'input:not([type="hidden"]), textarea, [contenteditable="true"], [contenteditable=""], [role="textbox"], [role="combobox"], select',
  root: QueryRoot = document,
): HTMLElement | null {
  const keywords = labelKeywords.map((k) => stripLabelDecorators(k)).filter(Boolean);
  if (keywords.length === 0) return null;

  const labelCandidates = queryAllDeep<HTMLElement>(
    "label, span, div, p, dt, th, h1, h2, h3, h4, h5, legend",
    root,
  );

  const scored: Array<{ el: HTMLElement; score: number }> = [];

  for (const el of labelCandidates) {
    // Skip elements that are themselves inputs/editors
    if (el.matches("input, textarea, select, [contenteditable='true']")) continue;
    if (!isElementVisible(el)) continue;

    const fullText = stripLabelDecorators(el.textContent ?? "");
    if (!fullText || fullText.length > 40) continue;

    const ownText = stripLabelDecorators(getOwnDirectText(el));
    let bestScore = 0;

    for (const kw of keywords) {
      if (ownText === kw) {
        bestScore = Math.max(bestScore, 100);
      } else if (fullText === kw) {
        bestScore = Math.max(bestScore, 85);
      } else if (ownText && ownText.includes(kw)) {
        bestScore = Math.max(bestScore, 70 - Math.min(30, ownText.length - kw.length));
      } else if (fullText.includes(kw)) {
        bestScore = Math.max(bestScore, 50 - Math.min(30, fullText.length - kw.length));
      }
    }

    if (bestScore > 0) {
      if (el.tagName === "LABEL") bestScore += 15;
      scored.push({ el, score: bestScore });
    }
  }

  scored.sort((a, b) => b.score - a.score);

  const pickTarget = (container: Element | null | undefined, exclude?: Element): HTMLElement | null => {
    if (!container) return null;
    if (container !== exclude && container.matches(inputSelector)) {
      return container as HTMLElement;
    }
    const matches = safeQuerySelectorAll<HTMLElement>(container, inputSelector).filter(
      (candidate) => candidate !== exclude,
    );
    if (matches.length === 0) return null;
    // Prefer visible match, then hidden native input inside a visible wrapper, then first match
    return (
      matches.find((m) => isElementVisible(m)) ??
      matches.find((m) => isControlOrWrapperVisible(m)) ??
      matches[0]
    );
  };

  for (const { el } of scored) {
    // 1. Native <label for="id">
    if (el.tagName === "LABEL") {
      const forId = el.getAttribute("for");
      if (forId) {
        const doc = el.ownerDocument ?? document;
        const linked = doc.getElementById(forId);
        if (linked && linked.matches(inputSelector)) {
          return linked;
        }
      }
    }

    // 2. Control nested directly inside label
    const inside = pickTarget(el, el);
    if (inside) return inside;

    // 3. Walk up through wrapper/form-item ancestors (up to 4 levels)
    let cursor: HTMLElement | null = el;
    for (let depth = 0; depth < 4 && cursor; depth++) {
      // Check immediate next sibling(s) first (common label + control layout)
      let sibling = cursor.nextElementSibling;
      let siblingChecks = 0;
      while (sibling && siblingChecks < 2) {
        const inSibling = pickTarget(sibling, el);
        if (inSibling) return inSibling;
        sibling = sibling.nextElementSibling;
        siblingChecks++;
      }

      const parent: HTMLElement | null = cursor.parentElement;
      if (!parent || parent === document.body || parent === document.documentElement) {
        break;
      }

      // Stop climbing if we reached a multi-section page/form container (avoid stealing controls from unrelated rows)
      if (parent.children.length > 5 || normalizeText(parent.textContent).length > 300) {
        break;
      }

      // Avoid climbing into a whole-page form containing many unrelated inputs
      const allInParent = safeQuerySelectorAll<HTMLElement>(parent, inputSelector);
      if (allInParent.length > 0 && allInParent.length <= 4) {
        const found =
          allInParent.find((m) => isElementVisible(m)) ??
          allInParent.find((m) => isControlOrWrapperVisible(m)) ??
          allInParent[0];
        if (found) return found;
      }

      cursor = parent;
    }
  }

  return null;
}

function dispatchSafeCompositionEvent(el: Element, type: "compositionstart" | "compositionend", data = ""): void {
  try {
    if (typeof CompositionEvent !== "undefined") {
      el.dispatchEvent(new CompositionEvent(type, { bubbles: true, cancelable: true, data }));
      return;
    }
  } catch {
    // fallback below
  }
  el.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
}

function dispatchSafeInputEvent(el: Element, data: string): void {
  try {
    if (typeof InputEvent !== "undefined") {
      el.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          cancelable: true,
          inputType: "insertText",
          data,
        }),
      );
      return;
    }
  } catch {
    // fallback below
  }
  el.dispatchEvent(new Event("input", { bubbles: true, cancelable: true }));
}

/**
 * Sets value on React 16-19 / Vue 2-3 controlled <input> or <textarea> elements
 * using native prototype descriptors and full IME/input/change event sequence.
 */
export function setNativeInputValue(
  el: HTMLInputElement | HTMLTextAreaElement,
  value: string,
  opts: SetNativeInputOptions = {},
): boolean {
  const shouldBlur = opts.blur ?? true;
  const previousValue = el.value;

  el.focus();
  dispatchSafeCompositionEvent(el, "compositionstart", "");

  const isTextarea = el.tagName === "TEXTAREA";
  const proto = isTextarea ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const nativeSetter = Object.getOwnPropertyDescriptor(proto, "value")?.set;

  if (nativeSetter) {
    nativeSetter.call(el, value);
  } else {
    el.value = value;
  }

  // Ensure React's internal _valueTracker observes a diff even if value was touched before
  const tracker = (el as unknown as { _valueTracker?: { setValue: (v: string) => void } })._valueTracker;
  if (tracker && typeof tracker.setValue === "function") {
    tracker.setValue(previousValue === value ? `${value}\u200b` : previousValue);
  }

  // End composition BEFORE dispatching input so Vue's v-model composing guard allows the update
  dispatchSafeCompositionEvent(el, "compositionend", value);
  dispatchSafeInputEvent(el, value);
  el.dispatchEvent(new Event("change", { bubbles: true, cancelable: true }));

  if (shouldBlur) {
    el.blur();
  }

  return el.value === value;
}

const BLOCK_TAGS = new Set([
  "P",
  "DIV",
  "LI",
  "UL",
  "OL",
  "BLOCKQUOTE",
  "SECTION",
  "ARTICLE",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "PRE",
]);

const VOID_OR_ATOMIC_TAGS = new Set(["IMG", "HR", "INPUT", "WBR", "VIDEO", "AUDIO", "SVG"]);

function normalizeNbsp(text: string): string {
  return text.replace(/\u00A0/g, " ");
}

function stripZeroWidthAndNbsp(text: string): string {
  return text.replace(/\u00A0/g, " ").replace(/[\u200B\u200C\u200D\uFEFF]/g, "");
}

function stripLineBreaks(text: string): string {
  return text.replace(/[\r\n]+/g, "").trim();
}

function countEditorBlocks(el: HTMLElement): number {
  return el.querySelectorAll("p, div, br, li, blockquote").length;
}

function hasBlockElementChild(el: Element): boolean {
  for (const child of Array.from(el.children)) {
    if (BLOCK_TAGS.has(child.tagName)) return true;
  }
  return false;
}

function findDeepestLastBlock(root: HTMLElement): HTMLElement | null {
  let current: HTMLElement | null = null;
  let cursor: HTMLElement = root;
  while (true) {
    let nextBlock: HTMLElement | null = null;
    for (let i = cursor.children.length - 1; i >= 0; i--) {
      const child = cursor.children[i] as HTMLElement;
      if (BLOCK_TAGS.has(child.tagName) && child.getAttribute("contenteditable") !== "false") {
        nextBlock = child;
        break;
      }
    }
    if (!nextBlock) break;
    current = nextBlock;
    cursor = nextBlock;
  }
  return current;
}

function isDeepestLastBlockEmpty(root: HTMLElement): boolean {
  const lastBlock = findDeepestLastBlock(root);
  if (!lastBlock) return false;
  return stripZeroWidthAndNbsp(lastBlock.textContent ?? "").trim().length === 0;
}

function isAtomicOrNonEditableNode(el: HTMLElement): boolean {
  return (
    VOID_OR_ATOMIC_TAGS.has(el.tagName) ||
    el.getAttribute("contenteditable") === "false" ||
    el.hasAttribute("data-mention") ||
    el.getAttribute("is-tag") === "true" ||
    el.hasAttribute("data-tag-name") ||
    el.classList.contains("at-tag-item") ||
    el.classList.contains("at-user-item")
  );
}

function findDeepestLastCaretAnchor(root: HTMLElement): { container: Node; offset: number } {
  let current: Node = root;

  while (current.nodeType === Node.ELEMENT_NODE) {
    const currentEl = current as HTMLElement;
    const children = currentEl.childNodes;
    if (children.length === 0) {
      return { container: currentEl, offset: 0 };
    }

    const containsBlocks = hasBlockElementChild(currentEl);
    let pickedIndex = -1;

    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i];
      if (child.nodeType === Node.COMMENT_NODE) continue;
      if (child.nodeType === Node.TEXT_NODE) {
        const raw = child.textContent ?? "";
        if (raw.length === 0) continue;
        // Skip indentation/newline text nodes sitting between block children
        if (containsBlocks && /^[\r\n\t ]+$/.test(raw)) continue;
      }
      pickedIndex = i;
      break;
    }

    if (pickedIndex < 0) {
      return { container: currentEl, offset: children.length };
    }

    const lastChild = children[pickedIndex];

    if (lastChild.nodeType === Node.TEXT_NODE) {
      const raw = lastChild.textContent ?? "";
      // Zero-width-only sentinel text nodes (e.g. Slate/editor-kit `\u200B`) must anchor at offset 0
      if (/^[\u200B\u200C\u200D\uFEFF]+$/.test(raw)) {
        return { container: lastChild, offset: 0 };
      }
      return {
        container: lastChild,
        offset: raw.length,
      };
    }

    if (lastChild.nodeType === Node.ELEMENT_NODE) {
      const childEl = lastChild as HTMLElement;

      // ByteDance editor-kit / Slate trailing `span[data-enter="true"]` sentinel (analogous to trailing <br>):
      // NEVER place caret AFTER its `\u200B` text node (invalid Slate point!). Anchor at the preceding
      // content node's end, or at offset 0 of the sentinel on an empty line.
      if (childEl.getAttribute("data-enter") === "true") {
        let prevIndex = -1;
        for (let j = pickedIndex - 1; j >= 0; j--) {
          const sibling = children[j];
          if (sibling.nodeType === Node.COMMENT_NODE) continue;
          if (sibling.nodeType === Node.TEXT_NODE) {
            const raw = sibling.textContent ?? "";
            if (raw.length === 0) continue;
            if (containsBlocks && /^[\r\n\t ]+$/.test(raw)) continue;
          }
          prevIndex = j;
          break;
        }
        if (prevIndex >= 0) {
          const prevNode = children[prevIndex];
          if (prevNode.nodeType === Node.TEXT_NODE) {
            const raw = prevNode.textContent ?? "";
            return {
              container: prevNode,
              offset: /^[\u200B\u200C\u200D\uFEFF]+$/.test(raw) ? 0 : raw.length,
            };
          }
          if (prevNode.nodeType === Node.ELEMENT_NODE) {
            const prevEl = prevNode as HTMLElement;
            if (prevEl.tagName === "BR" || isAtomicOrNonEditableNode(prevEl)) {
              if (childEl.firstChild && childEl.firstChild.nodeType === Node.TEXT_NODE) {
                return { container: childEl.firstChild, offset: 0 };
              }
              return { container: currentEl, offset: prevIndex + 1 };
            }
            if (prevEl.childNodes.length > 0) {
              current = prevEl;
              continue;
            }
          }
        }
        if (childEl.firstChild && childEl.firstChild.nodeType === Node.TEXT_NODE) {
          return { container: childEl.firstChild, offset: 0 };
        }
        return { container: currentEl, offset: pickedIndex };
      }

      // ProseMirror/TipTap/Quill trailing <br>: position right BEFORE that <br> inside its parent block
      if (childEl.tagName === "BR") {
        if (pickedIndex > 0 && children[pickedIndex - 1].nodeType === Node.TEXT_NODE) {
          const prevText = children[pickedIndex - 1];
          return {
            container: prevText,
            offset: (prevText.textContent ?? "").length,
          };
        }
        return { container: currentEl, offset: pickedIndex };
      }

      // Never descend into void elements or non-editable / atomic mention & topic chips
      // (including Douyin `[data-mention="#"]` and Kuaishou `<span is-tag="true"><span class="at-tag-item">`)
      if (isAtomicOrNonEditableNode(childEl)) {
        return { container: currentEl, offset: pickedIndex + 1 };
      }

      if (childEl.childNodes.length === 0) {
        return { container: childEl, offset: 0 };
      }

      current = childEl;
      continue;
    }

    return { container: currentEl, offset: pickedIndex + 1 };
  }

  return {
    container: current,
    offset: (current.textContent ?? "").length,
  };
}

/**
 * Moves focus and collapsed DOM selection to the deepest last content node inside a contenteditable
 * editor (ProseMirror / TipTap / Quill / Draft.js / Slate safe — prevents editors from rejecting
 * an outer-wrapper range and resetting selection to position 0).
 */
export function moveCaretToEnd(el: HTMLElement): void {
  const doc = el.ownerDocument ?? document;
  const win = doc.defaultView ?? (typeof window !== "undefined" ? window : undefined);

  el.focus();

  try {
    const sel = win?.getSelection?.();
    if (sel) {
      const { container, offset } = findDeepestLastCaretAnchor(el);
      const range = doc.createRange();
      range.setStart(container, offset);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
    }
  } catch {
    // ignore selection failures in restricted contexts
  }

  try {
    doc.dispatchEvent(new Event("selectionchange"));
  } catch {
    // ignore
  }

  try {
    const endInit: KeyboardEventInit = {
      key: "End",
      code: "End",
      keyCode: 35,
      which: 35,
      bubbles: true,
      cancelable: true,
    };
    el.dispatchEvent(new KeyboardEvent("keydown", endInit));
    el.dispatchEvent(new KeyboardEvent("keyup", endInit));
  } catch {
    // ignore
  }
}

function appendTextToBlock(doc: Document, block: HTMLElement, segment: string): void {
  if (!segment) return;
  const lastElChild = block.lastElementChild;
  if (lastElChild && lastElChild.tagName === "BR") {
    const textNode = doc.createTextNode(segment);
    block.insertBefore(textNode, lastElChild);
    if (block.childNodes.length === 2 && block.firstChild === textNode) {
      // Remove lone empty-paragraph placeholder <br> now that real text exists
      lastElChild.remove();
    }
    return;
  }
  block.appendChild(doc.createTextNode(segment));
}

function appendToRichEditorDom(el: HTMLElement, text: string): void {
  const doc = el.ownerDocument ?? document;
  const lastBlock = findDeepestLastBlock(el);

  if (!lastBlock) {
    el.appendChild(doc.createTextNode(text));
    return;
  }

  const blockTag =
    lastBlock.tagName === "LI" || lastBlock.tagName === "DIV"
      ? lastBlock.tagName.toLowerCase()
      : "p";
  const parentContainer = lastBlock.parentElement ?? el;
  const normalized = text.replace(/\r\n/g, "\n");

  if (normalized.includes("\n")) {
    const parts = normalized.split("\n");
    if (parts[0].length > 0) {
      appendTextToBlock(doc, lastBlock, parts[0]);
    }
    let anchor: Element = lastBlock;
    for (let i = 1; i < parts.length; i++) {
      const newBlock = doc.createElement(blockTag);
      if (parts[i].length > 0) {
        newBlock.appendChild(doc.createTextNode(parts[i]));
      } else {
        newBlock.appendChild(doc.createElement("br"));
      }
      parentContainer.insertBefore(newBlock, anchor.nextSibling);
      anchor = newBlock;
    }
    return;
  }

  appendTextToBlock(doc, lastBlock, normalized);
}

/**
 * Sets or appends text inside contenteditable / Draft.js / ProseMirror / TipTap / Quill / Slate editors.
 */
export function setRichTextValue(
  el: HTMLElement,
  text: string,
  opts: SetRichTextOptions = {},
): boolean {
  if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") {
    const inputEl = el as HTMLInputElement | HTMLTextAreaElement;
    const next = opts.append ? `${inputEl.value}${text}` : text;
    return setNativeInputValue(inputEl, next);
  }

  const append = opts.append ?? false;
  const doc = el.ownerDocument ?? document;
  const win = doc.defaultView ?? window;

  el.focus();

  const beforeText = stripZeroWidthAndNbsp(el.textContent ?? "");
  const beforeBlockCount = countEditorBlocks(el);
  const normalizedText = stripZeroWidthAndNbsp(text);

  const selectRange = () => {
    if (append) {
      moveCaretToEnd(el);
      return;
    }
    try {
      const sel = win.getSelection?.();
      if (!sel) return;
      const range = doc.createRange();
      range.selectNodeContents(el);
      sel.removeAllRanges();
      sel.addRange(range);
      doc.dispatchEvent(new Event("selectionchange"));
    } catch {
      // ignore selection failures in restricted contexts
    }
  };

  const didApply = (): boolean => {
    const current = stripZeroWidthAndNbsp(el.textContent ?? "");
    if (!append) {
      if (normalizedText.length === 0) return current.length === 0;
      if (current === normalizedText || current.trim() === normalizedText.trim()) {
        return true;
      }
      const expectedStripped = stripLineBreaks(normalizedText);
      return (
        expectedStripped.length > 0 &&
        stripLineBreaks(current) === expectedStripped
      );
    }

    if (normalizedText.length === 0) return true;
    if (/^[\r\n]+$/.test(normalizedText)) {
      return current.length > beforeText.length || countEditorBlocks(el) > beforeBlockCount;
    }
    if (/^[ \t]+$/.test(normalizedText)) {
      return current.length > beforeText.length;
    }
    const needle = normalizedText.trim();
    const needleNoBreaks = stripLineBreaks(normalizedText);
    const currentNoBreaks = stripLineBreaks(current);
    const beforeNoBreaks = stripLineBreaks(beforeText);
    return (
      (current.length > beforeText.length || currentNoBreaks.length > beforeNoBreaks.length) &&
      (current.includes(needle) || currentNoBreaks.includes(needleNoBreaks))
    );
  };

  // For Slate / ByteDance editor-kit replace mode, clear existing text & mention pills cleanly first
  if (
    !append &&
    el.hasAttribute("data-slate-editor") &&
    typeof doc.execCommand === "function" &&
    (beforeText.trim().length > 0 || el.querySelectorAll("[data-mention]").length > 0)
  ) {
    try {
      doc.execCommand("selectAll", false);
      doc.execCommand("delete", false);
    } catch {
      // ignore in jsdom
    }
  }

  selectRange();

  // Tier 1: Synthetic ClipboardEvent('paste') for Draft.js / ProseMirror / TipTap / Slate
  if (typeof ClipboardEvent !== "undefined" && typeof DataTransfer !== "undefined") {
    try {
      const dt = new DataTransfer();
      dt.setData("text/plain", text);
      const pasteEvent = new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: dt,
      });
      el.dispatchEvent(pasteEvent);
    } catch {
      // Some environments restrict synthetic ClipboardEvent construction
    }
  }

  // Tier 2: document.execCommand('insertText') fallback
  if (!didApply() && typeof doc.execCommand === "function") {
    try {
      selectRange();
      if (!append) {
        doc.execCommand("selectAll", false);
      }
      doc.execCommand("insertText", false, text);
    } catch {
      // jsdom does not implement execCommand
    }
  }

  // Tier 3: Direct DOM mutation + full input/change event sequence
  // For append:true NEVER destroy existing <p>/block structure with `el.textContent = ...`!
  if (!didApply()) {
    if (append) {
      appendToRichEditorDom(el, text);
    } else if (hasBlockElementChild(el)) {
      const lines = text.replace(/\r\n/g, "\n").split("\n");
      el.innerHTML = "";
      for (const line of lines) {
        const p = doc.createElement("p");
        if (line.length > 0) {
          p.appendChild(doc.createTextNode(line));
        } else {
          p.appendChild(doc.createElement("br"));
        }
        el.appendChild(p);
      }
    } else {
      el.textContent = text;
    }

    try {
      if (typeof InputEvent !== "undefined") {
        el.dispatchEvent(
          new InputEvent("beforeinput", {
            bubbles: true,
            cancelable: true,
            inputType: "insertText",
            data: text,
          }),
        );
      }
    } catch {
      // ignore
    }
    dispatchSafeInputEvent(el, text);
    el.dispatchEvent(new Event("change", { bubbles: true, cancelable: true }));
    el.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "Unidentified" }));
  }

  const applied = didApply();
  // Always leave caret cleanly positioned at the END of the editor (critical for subsequent tag append!)
  moveCaretToEnd(el);
  return applied;
}

function createSyntheticFileList(file: File): FileList {
  const list: Record<string | number | symbol, unknown> = {
    0: file,
    length: 1,
    item(index: number) {
      return index === 0 ? file : null;
    },
    [Symbol.iterator]: function* () {
      yield file;
    },
  };
  return list as unknown as FileList;
}

/**
 * Injects binary bytes as a real File into an <input type="file"> element via DataTransfer
 * (with automatic jsdom fallback when DataTransfer is unavailable).
 */
export function injectFileObjectToInput(
  inputEl: HTMLInputElement,
  file: File,
): boolean {
  let assigned = false;
  if (typeof DataTransfer !== "undefined") {
    try {
      const dt = new DataTransfer();
      if (dt.items && typeof dt.items.add === "function") {
        dt.items.add(file);
        inputEl.files = dt.files;
        assigned = Boolean(inputEl.files && inputEl.files.length > 0);
      }
    } catch {
      assigned = false;
    }
  }

  if (!assigned) {
    const syntheticList = createSyntheticFileList(file);
    Object.defineProperty(inputEl, "files", {
      value: syntheticList,
      configurable: true,
      writable: true,
    });
    assigned = Boolean(inputEl.files && inputEl.files.length > 0);
  }

  inputEl.dispatchEvent(new Event("input", { bubbles: true, cancelable: true }));
  inputEl.dispatchEvent(new Event("change", { bubbles: true, cancelable: true }));

  return assigned;
}

export function injectFileToInput(
  inputEl: HTMLInputElement,
  bytes: Uint8Array,
  fileName: string,
  mimeType: string,
): boolean {
  const safeBytes = new Uint8Array(bytes.byteLength);
  safeBytes.set(bytes);
  const file = new File([safeBytes], fileName, {
    type: mimeType || "application/octet-stream",
    lastModified: Date.now(),
  });
  return injectFileObjectToInput(inputEl, file);
}

/**
 * Waits briefly for a cover crop confirmation modal ("完成"/"确定"/"确认"/"应用") and clicks it.
 */
export async function handleCropConfirmModal(
  confirmTextCandidates: string[] = ["完成", "确定", "确认", "应用"],
  timeoutMs = 2500,
  root: QueryRoot = document,
): Promise<boolean> {
  const modalSelectors = [
    '[role="dialog"]',
    '[class*="modal"]',
    '[class*="dialog"]',
    '[class*="crop"]',
    '[class*="popup"]',
    '[class*="drawer"]',
    '[class*="cover-editor"]',
  ];
  const buttonSelector = 'button, [role="button"], a[class*="btn"], span[class*="btn"], div[class*="btn"]';
  const deadline = Date.now() + Math.max(0, timeoutMs);

  const tryClickConfirm = (): boolean => {
    const isEnabledBtn = (el: HTMLElement): boolean => {
      if ((el as HTMLButtonElement).disabled) return false;
      if (el.getAttribute("aria-disabled") === "true") return false;
      const cls = typeof el.className === "string" ? el.className : "";
      if (/(^|\s|[-_])disabled(\s|$)/.test(cls)) return false;
      return true;
    };

    const pickEnabledConfirm = (scope: QueryRoot, sel: string): HTMLElement | null => {
      const targets = confirmTextCandidates.map((c) => normalizeText(c)).filter(Boolean);
      const buttons = queryAllDeep<HTMLElement>(sel, scope).filter(
        (b) => isElementVisible(b) && isEnabledBtn(b),
      );
      for (const target of targets) {
        const hit = buttons.find((b) => {
          const txt = normalizeText(b.textContent);
          return txt === target && !isForbiddenPublishText(txt);
        });
        if (hit) {
          hit.click();
          return hit;
        }
      }
      return null;
    };

    // 1. Prefer enabled confirm buttons inside an active modal/dialog container
    for (const modalSel of modalSelectors) {
      const modals = queryAllDeep<HTMLElement>(modalSel, root).filter((m) => isElementVisible(m));
      for (let i = modals.length - 1; i >= 0; i--) {
        if (pickEnabledConfirm(modals[i], buttonSelector)) return true;
      }
    }

    // 2. Fallback: exact visible enabled <button> anywhere in root (guarded against publish buttons)
    return Boolean(pickEnabledConfirm(root, 'button, [role="button"], .d-button'));
  };

  if (tryClickConfirm()) {
    await humanDelay(60, 120);
    return true;
  }

  while (Date.now() < deadline) {
    await sleep(fastModeEnabled ? 15 : 100);
    if (tryClickConfirm()) {
      await humanDelay(60, 120);
      return true;
    }
  }

  return false;
}

function dispatchKey(el: Element, key: string, code: string, keyCode: number): void {
  const init: KeyboardEventInit = {
    key,
    code,
    keyCode,
    which: keyCode,
    bubbles: true,
    cancelable: true,
  };
  el.dispatchEvent(new KeyboardEvent("keydown", init));
  el.dispatchEvent(new KeyboardEvent("keypress", init));
  el.dispatchEvent(new KeyboardEvent("keyup", init));
}

/** A topic name followed only by its counter ("1.2亿次浏览", "356篇笔记", "1.2万"). */
const TOPIC_COUNTER_SUFFIX =
  /^\s*(?:[\d.,]+\s*[万亿wWkK]?\+?\s*(?:次|人|篇)?\s*)?(?:浏览|播放|阅读|讨论|参与|观看|热度|笔记)?\s*$/;

/** Bare topic name of a suggestion option: no leading `#`, no `[话题]#` suffix. */
function readSuggestionTopicName(option: HTMLElement, nameSelector?: string): string {
  const nameEl = nameSelector ? option.querySelector<HTMLElement>(nameSelector) : null;
  return normalizeText((nameEl ?? option).textContent)
    .replace(/^#+\s*/, "")
    .replace(/\s*\[话题\]\s*#?\s*$/, "")
    .trim();
}

/**
 * Ranks how well a suggestion's topic name matches `tag`:
 * 3 = identical, 2 = identical plus a view/note counter, 1 = contains the tag, 0 = unrelated.
 */
function rankSuggestionName(name: string, tag: string): number {
  const n = name.toLowerCase();
  const t = tag.toLowerCase();
  if (!n || !t) return 0;
  if (n === t) return 3;
  if (n.startsWith(t) && TOPIC_COUNTER_SUFFIX.test(name.slice(tag.length))) return 2;
  if (n.includes(t)) return 1;
  return 0;
}

/**
 * Commits the tag that was just typed by clicking the suggestion for THAT tag.
 *
 * Topic search is async: right after typing, the visible list can still be the previous tag's
 * results, the generic hot list, or nothing at all. Clicking it (or pressing Enter on an empty
 * list) is what produces wrong topics or a plain-text "#tag". So this waits, up to `timeoutMs`,
 * for an option named exactly like the tag; an option that merely contains the tag is accepted
 * once the list has stopped changing. Only when neither shows up does it fall back to the
 * legacy first-option / Enter commit, and the result says which path was taken.
 */
async function commitTagFromSuggestions(args: {
  inputEl: HTMLElement;
  tag: string;
  isNative: boolean;
  timeoutMs: number;
  nameSelector?: string;
  listVisibleOptions: () => HTMLElement[];
  countTopicNodes: (() => number) | null;
}): Promise<SequentialTagResult> {
  const { inputEl, tag, isNative, nameSelector, listVisibleOptions, countTopicNodes } = args;
  const timeoutMs = fastModeEnabled ? Math.min(80, args.timeoutMs) : args.timeoutMs;
  const settleMs = fastModeEnabled ? 20 : 700;
  const pollMs = fastModeEnabled ? 10 : 60;

  type Pick = { el: HTMLElement; name: string; rank: number };
  const pickBest = (options: HTMLElement[]): Pick | null => {
    let best: Pick | null = null;
    for (const el of options) {
      const name = readSuggestionTopicName(el, nameSelector);
      const rank = rankSuggestionName(name, tag);
      if (rank > 0 && (!best || rank > best.rank)) best = { el, name, rank };
      if (rank === 3) break;
    }
    return best;
  };

  const deadline = Date.now() + Math.max(0, timeoutMs);
  let best: Pick | null = null;
  let listSignature = "";
  let stableSince = 0;
  for (;;) {
    const options = listVisibleOptions();
    best = pickBest(options);
    if (best && best.rank >= 2) break;
    if (best) {
      const sig = options.map((o) => readSuggestionTopicName(o, nameSelector)).join("|");
      if (sig !== listSignature) {
        listSignature = sig;
        stableSince = Date.now();
      } else if (Date.now() - stableSince >= settleMs) {
        break;
      }
    }
    if (Date.now() >= deadline) break;
    await sleep(pollMs);
  }

  const topicNodesBefore = countTopicNodes ? countTopicNodes() : 0;
  let commit: SequentialTagCommit;
  let pickedName: string | undefined;
  if (best) {
    best.el.click();
    commit = best.rank >= 2 ? "exact" : "candidate";
    pickedName = best.name;
  } else {
    const first = listVisibleOptions()[0];
    if (first) {
      first.click();
      commit = "first";
      pickedName = readSuggestionTopicName(first, nameSelector);
    } else {
      dispatchKey(inputEl, "Enter", "Enter", 13);
      commit = "enter";
    }
  }

  let topicNodeAdded: boolean | null = null;
  if (countTopicNodes) {
    const nodeDeadline = Date.now() + (fastModeEnabled ? 30 : 1200);
    while (countTopicNodes() <= topicNodesBefore && Date.now() < nodeDeadline) {
      await sleep(fastModeEnabled ? 10 : 50);
    }
    topicNodeAdded = countTopicNodes() > topicNodesBefore;
  }

  // Let the suggestion popup close so the next tag never sees this tag's list.
  const closeDeadline = Date.now() + (fastModeEnabled ? 30 : 800);
  while (listVisibleOptions().length > 0 && Date.now() < closeDeadline) {
    await sleep(fastModeEnabled ? 10 : 50);
  }

  if (!isNative) {
    if (commit === "enter") setRichTextValue(inputEl, " ", { append: true });
    await humanDelay(30, 70);
    moveCaretToEnd(inputEl);
  }

  return { tag, commit, pickedName, topicNodeAdded };
}

/**
 * Inputs tags/topics sequentially with jitter delay and Enter / Space / autocomplete dropdown trigger.
 * For contenteditable editors, guarantees tags are ALWAYS appended at the very END after any
 * existing description (honoring `placement`: "append_newline" default or "append_inline").
 */
export async function inputSequentialTags(
  inputEl: HTMLElement,
  tags: string[],
  opts: InputSequentialTagsOptions = {},
): Promise<number> {
  const trigger = opts.trigger ?? "enter";
  const prefixHash = opts.prefixHash ?? false;
  const delayMs = fastModeEnabled ? Math.min(5, opts.delayMs ?? 120) : (opts.delayMs ?? 120);
  const root = opts.root ?? document;
  const maxTags = opts.maxTags ?? tags.length;
  const placement = opts.placement ?? "append_newline";

  const uniqueTags: string[] = [];
  const seen = new Set<string>();
  for (const raw of tags) {
    const clean = raw.replace(/^#+/, "").trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    uniqueTags.push(clean);
    if (uniqueTags.length >= maxTags) break;
  }

  const isNative = inputEl.tagName === "INPUT" || inputEl.tagName === "TEXTAREA";
  let added = 0;
  let startedFreshLine = false;

  const dropdownSelectors = opts.dropdownItemSelector
    ? [opts.dropdownItemSelector]
    : [
        '[role="option"]',
        '[class*="topic-item"]',
        '[class*="tag-item"]',
        '[class*="suggest"] li',
        '[class*="mention"] li',
        '[class*="dropdown"] li',
      ];
  /** Visible suggestion options outside the editor, outermost matches only, in DOM order. */
  const listVisibleOptions = (): HTMLElement[] => {
    for (const sel of dropdownSelectors) {
      const hits = queryAllDeep<HTMLElement>(sel, root).filter(
        (el) => isElementVisible(el) && !inputEl.contains(el),
      );
      if (hits.length > 0) {
        return hits.filter((h) => !hits.some((o) => o !== h && o.contains(h)));
      }
    }
    return [];
  };
  const countTopicNodes = (): number =>
    opts.committedTopicSelector
      ? inputEl.querySelectorAll(opts.committedTopicSelector).length
      : 0;

  // Before inserting the first tag into a contenteditable editor that already has description text,
  // move caret strictly to the END and create a clean separator (newline or space).
  if (!isNative && uniqueTags.length > 0) {
    const initialText = normalizeNbsp(inputEl.textContent ?? "");
    if (initialText.trim().length > 0) {
      moveCaretToEnd(inputEl);
      await humanDelay(20, 50);

      if (placement === "append_newline") {
        if (!initialText.endsWith("\n") && !isDeepestLastBlockEmpty(inputEl)) {
          const blocksBefore = countEditorBlocks(inputEl);
          const lenBefore = (inputEl.textContent ?? "").length;
          dispatchKey(inputEl, "Enter", "Enter", 13);
          await humanDelay(15, 35);
          const blocksAfter = countEditorBlocks(inputEl);
          const lenAfter = (inputEl.textContent ?? "").length;
          if (blocksAfter === blocksBefore && lenAfter === lenBefore) {
            setRichTextValue(inputEl, "\n", { append: true });
          }
          moveCaretToEnd(inputEl);
          await humanDelay(15, 35);
        }
        startedFreshLine = true;
      }
    }
  }

  for (let idx = 0; idx < uniqueTags.length; idx++) {
    const tag = uniqueTags[idx];
    const token = prefixHash ? `#${tag}` : tag;

    if (isNative) {
      setNativeInputValue(inputEl as HTMLInputElement | HTMLTextAreaElement, token, {
        blur: false,
      });
    } else {
      // Re-anchor caret to the very end before EVERY tag (autocomplete popups can steal focus/selection!)
      moveCaretToEnd(inputEl);
      const existing = normalizeNbsp(inputEl.textContent ?? "");
      const onFreshEmptyLine =
        idx === 0 &&
        startedFreshLine &&
        (existing.endsWith("\n") || isDeepestLastBlockEmpty(inputEl));
      const needsSpace = !onFreshEmptyLine && existing.length > 0 && !/[\s\n]$/.test(existing);
      setRichTextValue(inputEl, `${needsSpace ? " " : ""}${token}`, { append: true });
    }

    if (delayMs > 0) await sleep(delayMs);

    if (trigger === "dropdown" && opts.dropdownMatchTimeoutMs !== undefined) {
      const result = await commitTagFromSuggestions({
        inputEl,
        tag,
        isNative,
        timeoutMs: opts.dropdownMatchTimeoutMs,
        nameSelector: opts.dropdownNameSelector,
        listVisibleOptions,
        countTopicNodes: opts.committedTopicSelector ? countTopicNodes : null,
      });
      opts.onTagResult?.(result);
    } else if (trigger === "dropdown") {
      const findExternalOption = (): HTMLElement | null => listVisibleOptions()[0] ?? null;
      let option = findExternalOption();
      if (!option) {
        const deadline = Date.now() + (fastModeEnabled ? 40 : 450);
        while (Date.now() < deadline) {
          await sleep(fastModeEnabled ? 10 : 50);
          option = findExternalOption();
          if (option) break;
        }
      }
      if (option) {
        option.click();
        if (!isNative) {
          await humanDelay(30, 70);
          moveCaretToEnd(inputEl);
        }
      } else {
        dispatchKey(inputEl, "Enter", "Enter", 13);
        if (!isNative) {
          setRichTextValue(inputEl, " ", { append: true });
          moveCaretToEnd(inputEl);
        }
      }
    } else if (trigger === "space") {
      if (!isNative) {
        // Anchor caret BEFORE keydown("Space") so no synthetic End keydown resets editor's last-key state
        moveCaretToEnd(inputEl);
        inputEl.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: " ",
            code: "Space",
            keyCode: 32,
            which: 32,
            bubbles: true,
            cancelable: true,
          }),
        );
        const ownerDoc = inputEl.ownerDocument ?? document;
        const lenBefore = stripZeroWidthAndNbsp(inputEl.textContent ?? "").length;
        let spaceInserted = false;
        if (typeof ownerDoc.execCommand === "function") {
          try {
            ownerDoc.execCommand("insertText", false, " ");
            spaceInserted =
              stripZeroWidthAndNbsp(inputEl.textContent ?? "").length > lenBefore;
          } catch {
            spaceInserted = false;
          }
        }
        if (!spaceInserted) {
          appendToRichEditorDom(inputEl, " ");
          dispatchSafeInputEvent(inputEl, " ");
        }
        inputEl.dispatchEvent(
          new KeyboardEvent("keyup", {
            key: " ",
            code: "Space",
            keyCode: 32,
            which: 32,
            bubbles: true,
            cancelable: true,
          }),
        );
        moveCaretToEnd(inputEl);
      } else {
        dispatchKey(inputEl, " ", "Space", 32);
      }
    } else {
      dispatchKey(inputEl, "Enter", "Enter", 13);
    }

    added++;
    await humanDelay(40, 100);
  }

  return added;
}

/**
 * Finds the best visible clickable element matching any candidate text and clicks it.
 * Built-in safety guard prevents ever clicking final publish/submit buttons.
 */
export function clickByText(
  candidates: string[],
  opts: ClickByTextOptions = {},
): HTMLElement | null {
  const targets = candidates.map((c) => normalizeText(c)).filter(Boolean);
  if (targets.length === 0) return null;

  const root = opts.root ?? document;
  const exact = opts.exact ?? false;
  const includeHidden = opts.includeHidden ?? false;
  const selector =
    opts.selector ??
    'button, [role="button"], [role="tab"], [role="option"], [role="radio"], [role="menuitem"], label, li, a, span, div';

  const elements = queryAllDeep<HTMLElement>(selector, root);

  const interactiveTags = new Set(["BUTTON", "A", "LABEL", "LI"]);
  const interactiveRoles = new Set(["button", "tab", "option", "radio", "menuitem", "switch"]);

  let bestEl: HTMLElement | null = null;
  let bestScore = -1;

  for (const el of elements) {
    if (!includeHidden && !isElementVisible(el)) continue;

    const fullText = normalizeText(el.textContent);
    if (!fullText || fullText.length > 80) continue;
    if (isForbiddenPublishText(fullText)) continue;

    const ownText = getOwnDirectText(el);
    const isInteractive =
      interactiveTags.has(el.tagName) ||
      interactiveRoles.has(el.getAttribute("role") ?? "");

    for (let idx = 0; idx < targets.length; idx++) {
      const target = targets[idx];
      let score = -1;

      if (fullText === target) {
        score = 100 - idx;
      } else if (ownText === target) {
        score = 95 - idx;
      } else if (!exact && fullText.includes(target)) {
        // Prefer concise containers (avoid clicking huge wrapper divs)
        if (!isInteractive && fullText.length > target.length + 12) continue;
        score = 70 - idx - Math.min(25, fullText.length - target.length);
      }

      if (score >= 0) {
        if (isInteractive) score += 20;
        if (score > bestScore) {
          bestScore = score;
          bestEl = el;
        }
      }
    }
  }

  if (!bestEl) return null;

  try {
    bestEl.scrollIntoView?.({ block: "center", behavior: "instant" as ScrollBehavior });
  } catch {
    // ignore in jsdom
  }
  bestEl.click();
  return bestEl;
}

function hasCheckedClass(el: Element): boolean {
  const cls = typeof el.className === "string" ? el.className : "";
  if (!cls) return false;
  if (
    /(^|\s)(checked|is-checked|d-switch--checked|d-checkbox--checked|semi-switch-checked|semi-checkbox-checked|ant-switch-checked|ant-checkbox-checked|arco-switch-checked|weui-desktop-switch_checked|ks-switch-checked)(\s|$)|(-|--|_)checked(\s|$)/.test(
      cls,
    )
  ) {
    return true;
  }
  const role = el.getAttribute("role") ?? "";
  const isSwitchLike =
    role === "switch" ||
    role === "checkbox" ||
    /(switch|toggle|checkbox)/i.test(cls);
  if (isSwitchLike && /(^|\s)(active|is-active|on)(\s|$)/.test(cls)) {
    return true;
  }
  return false;
}

function hasDescendantCheckedSignal(el: HTMLElement): boolean {
  const candidates = el.querySelectorAll<HTMLElement>(
    '[class*="simulator"], [class*="main"], [class*="indicator"], [class*="inner"], [class*="box"], [class*="checkbox"], [class*="switch"], [role="checkbox"], [role="switch"], [aria-checked="true"], [data-checked="true"], [data-state="checked"]',
  );
  for (const child of Array.from(candidates)) {
    if (child.getAttribute("aria-checked") === "true") return true;
    if (child.getAttribute("data-checked") === "true") return true;
    if (child.getAttribute("data-state") === "checked" || child.getAttribute("data-state") === "on") {
      return true;
    }
    if (hasCheckedClass(child)) return true;
  }
  return false;
}

/**
 * Reads the checked/active state of a native checkbox/radio or custom UI switch/checkbox
 * (Red Design `.d-switch--checked` / `.d-checkbox-simulator.checked`, Semi `.semi-switch-checked`,
 * Ant `.ant-switch-checked`, Element `.el-switch.is-checked`, WeUI `.weui-desktop-switch_checked`,
 * ARIA / data-state).
 */
export function readControlState(el: HTMLElement): boolean {
  if (el.tagName === "INPUT") {
    const input = el as HTMLInputElement;
    if (input.type === "checkbox" || input.type === "radio") {
      return input.checked;
    }
  }

  const ariaChecked = el.getAttribute("aria-checked");
  if (ariaChecked === "true") return true;
  if (ariaChecked === "false") return false;

  const ariaPressed = el.getAttribute("aria-pressed");
  if (ariaPressed === "true") return true;
  if (ariaPressed === "false") return false;

  const dataChecked = el.getAttribute("data-checked");
  if (dataChecked === "true") return true;
  if (dataChecked === "false") return false;

  const dataState = el.getAttribute("data-state");
  if (dataState === "checked" || dataState === "on") return true;
  if (dataState === "unchecked" || dataState === "off") return false;

  const nestedInput = el.querySelector<HTMLInputElement>(
    'input[type="checkbox"], input[type="radio"]',
  );
  if (nestedInput && nestedInput.checked) {
    return true;
  }

  if (hasCheckedClass(el)) {
    return true;
  }

  return hasDescendantCheckedSignal(el);
}

function dispatchClickWithPointer(target: HTMLElement): void {
  try {
    target.scrollIntoView?.({ block: "center", behavior: "instant" as ScrollBehavior });
  } catch {
    // ignore in jsdom
  }
  try {
    target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    target.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
  } catch {
    // ignore
  }
  target.click();
}

/**
 * Async-safe toggle for Vue 3 / React custom switches and checkboxes (such as Xiaohongshu
 * Delight UI `.d-checkbox` / `.d-switch`). Clicks ONCE, waits for framework `nextTick` re-render,
 * and only attempts a single fallback target if state still did not change — preventing the
 * synchronous double-click toggle-back bug!
 */
export async function toggleControlAsync(
  el: HTMLElement,
  desiredState: boolean,
  opts: { waitMs?: number } = {},
): Promise<boolean> {
  const waitMs = fastModeEnabled ? Math.min(20, opts.waitMs ?? 120) : (opts.waitMs ?? 120);
  const isNativeToggle =
    el.tagName === "INPUT" &&
    ((el as HTMLInputElement).type === "checkbox" ||
      (el as HTMLInputElement).type === "radio");
  const nativeInput = isNativeToggle ? (el as HTMLInputElement) : null;

  const isHiddenNative = nativeInput ? isVisuallyHiddenInput(nativeInput) : false;
  const interactiveWrapper = isHiddenNative
    ? el.closest<HTMLElement>(INTERACTIVE_TOGGLE_WRAPPER_SELECTOR)
    : null;
  const visibleWrapper =
    interactiveWrapper && interactiveWrapper !== el && isElementVisible(interactiveWrapper)
      ? interactiveWrapper
      : null;

  const isMatched = (): boolean => {
    if (readControlState(el) === desiredState) return true;
    if (visibleWrapper && readControlState(visibleWrapper) === desiredState) {
      if (desiredState) return true;
      if (!nativeInput || !nativeInput.checked) return true;
    }
    return false;
  };

  if (isMatched()) {
    return true;
  }

  if (nativeInput?.disabled || el.getAttribute("aria-disabled") === "true") {
    return false;
  }

  // Pick the SINGLE best primary click target (avoiding double-click toggle-back!)
  const simulatorChild = !isNativeToggle
    ? el.querySelector<HTMLElement>(
        '.d-checkbox-simulator, .d-switch-simulator, [class*="checkbox-simulator"], [class*="switch-simulator"]',
      )
    : null;
  const primaryTarget =
    visibleWrapper ??
    (simulatorChild && isElementVisible(simulatorChild) ? simulatorChild : el);

  dispatchClickWithPointer(primaryTarget);
  await sleep(waitMs);
  if (isMatched()) {
    return true;
  }

  // Only if state still didn't flip after Vue/React nextTick, try ONE distinct fallback target
  const nestedInput = !isNativeToggle
    ? el.querySelector<HTMLInputElement>('input[type="checkbox"], input[type="radio"]')
    : null;

  let fallbackTarget: HTMLElement | null = null;
  if (primaryTarget !== el && isElementVisible(el)) {
    fallbackTarget = el;
  } else if (nestedInput && !nestedInput.disabled && nestedInput.checked !== desiredState) {
    fallbackTarget = nestedInput;
  } else if (nativeInput && visibleWrapper && primaryTarget === visibleWrapper) {
    fallbackTarget = nativeInput;
  }

  if (fallbackTarget && fallbackTarget !== primaryTarget) {
    if (fallbackTarget.tagName === "INPUT") {
      fallbackTarget.click();
    } else {
      dispatchClickWithPointer(fallbackTarget);
    }
    await sleep(waitMs);
  }

  return isMatched();
}

/**
 * Diagnostic helper: summarizes visible DOM nodes matching keywords/selectors (tag, class,
 * placeholder, short text) so warning logs carry actionable live-page clues without leaking user data.
 */
export function collectDomClues(
  root: QueryRoot,
  opts: { selectors?: string[]; textPatterns?: RegExp[]; maxItems?: number } = {},
): string {
  const maxItems = opts.maxItems ?? 6;
  const clues: string[] = [];
  const seen = new Set<Element>();

  const formatEl = (el: Element): string => {
    const tag = el.tagName.toLowerCase();
    const cls =
      typeof el.className === "string" && el.className.trim()
        ? "." + el.className.trim().split(/\s+/).slice(0, 3).join(".")
        : "";
    const type = tag === "input" ? `[type=${(el as HTMLInputElement).type || "text"}]` : "";
    const accept = el.getAttribute("accept") ? `[accept=${el.getAttribute("accept")?.slice(0, 24)}]` : "";
    const ph = el.getAttribute("placeholder")
      ? `[ph="${el.getAttribute("placeholder")?.slice(0, 16)}"]`
      : "";
    const txt = normalizeText(el.textContent).slice(0, 20);
    const txtPart = txt && tag !== "input" && tag !== "textarea" ? `("${txt}")` : "";
    return `${tag}${cls}${type}${accept}${ph}${txtPart}`;
  };

  for (const sel of opts.selectors ?? []) {
    for (const el of queryAllDeep<Element>(sel, root)) {
      if (seen.has(el)) continue;
      seen.add(el);
      clues.push(formatEl(el));
      if (clues.length >= maxItems) return clues.join(" | ");
    }
  }

  if (opts.textPatterns && opts.textPatterns.length > 0 && clues.length < maxItems) {
    const nodes = queryAllDeep<HTMLElement>(
      'button, [role="button"], [role="tab"], [role="switch"], [role="checkbox"], input, label, span, div',
      root,
    );
    for (const el of nodes) {
      if (seen.has(el) || !isElementVisible(el)) continue;
      const txt = normalizeText(el.textContent);
      if (!txt || txt.length > 36) continue;
      if (opts.textPatterns.some((re) => re.test(txt))) {
        seen.add(el);
        clues.push(formatEl(el));
        if (clues.length >= maxItems) break;
      }
    }
  }

  return clues.join(" | ");
}

/**
 * Toggles a checkbox, radio, or custom switch element ONLY when its current state differs from desiredState.
 * Handles visually-hidden native `<input type="checkbox">` inside styled custom switches (`.d-switch`,
 * `.semi-switch`, `.ant-switch`, `.el-switch`, `weui-desktop-form__check`) by clicking the visible
 * interactive wrapper first, and returns the HONEST state verification result (never fakes success!).
 */
export function toggleControl(el: HTMLElement, desiredState: boolean): boolean {
  const isNativeToggle =
    el.tagName === "INPUT" &&
    ((el as HTMLInputElement).type === "checkbox" ||
      (el as HTMLInputElement).type === "radio");
  const nativeInput = isNativeToggle ? (el as HTMLInputElement) : null;

  // Locate interactive wrapper if `el` is a visually-hidden native checkbox/radio
  const isHiddenNative = nativeInput ? isVisuallyHiddenInput(nativeInput) : false;
  const interactiveWrapper = isHiddenNative
    ? el.closest<HTMLElement>(INTERACTIVE_TOGGLE_WRAPPER_SELECTOR)
    : null;
  const visibleWrapper =
    interactiveWrapper && interactiveWrapper !== el && isElementVisible(interactiveWrapper)
      ? interactiveWrapper
      : null;

  const isMatched = (): boolean => {
    if (readControlState(el) === desiredState) return true;
    if (visibleWrapper && readControlState(visibleWrapper) === desiredState) {
      // Only trust wrapper state if wrapper actually carries an explicit checked signal
      if (desiredState) return true;
      if (!nativeInput || !nativeInput.checked) return true;
    }
    return false;
  };

  if (isMatched()) {
    return true;
  }

  if (nativeInput?.disabled || el.getAttribute("aria-disabled") === "true") {
    return false;
  }

  // 1. If `el` is a CSS-hidden native input inside a visible custom switch/label, click the wrapper first
  if (visibleWrapper) {
    dispatchClickWithPointer(visibleWrapper);
    if (isMatched()) {
      return true;
    }
  }

  // 2. Click `el` directly (for visible switches/checkboxes, or fallback if wrapper click didn't flip hidden input)
  dispatchClickWithPointer(el);
  if (isMatched()) {
    return true;
  }

  // 3. If `el` is a custom wrapper containing a nested native checkbox/radio whose state didn't flip yet, click nested input
  const nestedInput =
    !isNativeToggle
      ? el.querySelector<HTMLInputElement>('input[type="checkbox"], input[type="radio"]')
      : null;
  if (nestedInput && !nestedInput.disabled && nestedInput.checked !== desiredState) {
    nestedInput.click();
    if (readControlState(el) === desiredState || nestedInput.checked === desiredState) {
      return true;
    }
  }

  return isMatched();
}

/**
 * Opens a dropdown or cascader trigger and selects optionTexts step-by-step.
 */
export async function selectDropdownOption(
  triggerEl: HTMLElement,
  optionTexts: string[],
  opts: SelectDropdownOptions = {},
): Promise<DropdownSelectResult> {
  const targets = optionTexts.map((t) => normalizeText(t)).filter(Boolean);
  if (targets.length === 0) {
    return { matched: [], allMatched: true };
  }

  const timeoutMs = opts.timeoutMs ?? 1500;
  const root = opts.root ?? document;
  const optionSelector =
    opts.optionSelector ??
    '[role="option"], [role="menuitem"], .el-select-dropdown__item, .el-cascader-node, .ant-select-item-option, .semi-select-option, .arco-select-option, [class*="cascader"] li, [class*="dropdown"] li, [class*="option"], [class*="menu-item"], [class*="select-item"], li';

  triggerEl.focus?.();
  triggerEl.click();
  await humanDelay(60, 120);

  const matched: string[] = [];

  for (let stepIdx = 0; stepIdx < targets.length; stepIdx++) {
    const targetText = targets[stepIdx];
    const deadline = Date.now() + timeoutMs;
    let clicked: HTMLElement | null = null;

    while (!clicked && Date.now() <= deadline) {
      clicked = clickByText([targetText], {
        root,
        selector: optionSelector,
        exact: false,
      });
      if (!clicked) {
        await sleep(fastModeEnabled ? 15 : 80);
      }
    }

    if (clicked) {
      matched.push(targetText);
      if (opts.cascader || stepIdx < targets.length - 1) {
        await humanDelay(70, 140);
      }
    } else {
      break;
    }
  }

  return {
    matched,
    allMatched: matched.length === targets.length,
  };
}

/**
 * Step-isolated execution runner: captures timing, guarantees exceptions never abort subsequent steps,
 * and invokes optional live progress callback.
 */
export async function runStep(
  step: string,
  label: string,
  fn: () => Promise<StepCallbackReturn>,
  onProgress?: (result: FillStepResult) => void,
): Promise<FillStepResult> {
  const start = typeof performance !== "undefined" ? performance.now() : Date.now();
  let result: FillStepResult;

  try {
    const raw = await fn();
    const durationMs = Math.max(
      0,
      Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - start),
    );
    if (typeof raw === "string") {
      result = {
        step,
        label,
        status: "success",
        message: raw,
        durationMs,
      };
    } else {
      result = {
        step,
        label,
        status: raw.status ?? "success",
        message: raw.message,
        durationMs,
        selectorUsed: raw.selectorUsed,
      };
    }
  } catch (err) {
    const durationMs = Math.max(
      0,
      Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - start),
    );
    result = {
      step,
      label,
      status: "error",
      message: err instanceof Error ? err.message : String(err),
      durationMs,
    };
  }

  try {
    onProgress?.(result);
  } catch {
    // Progress callback failures must never break automation
  }

  return result;
}

function buildSuggestedSelector(el: Element): string {
  const tag = el.tagName.toLowerCase();
  if (el.id && /^[a-zA-Z][\w-]*$/.test(el.id)) {
    return `#${el.id}`;
  }
  const placeholder = el.getAttribute("placeholder");
  if (placeholder) {
    const safe = placeholder.replace(/"/g, '\\"').slice(0, 24);
    return `${tag}[placeholder*="${safe}"]`;
  }
  const ariaLabel = el.getAttribute("aria-label");
  if (ariaLabel) {
    const safe = ariaLabel.replace(/"/g, '\\"').slice(0, 24);
    return `${tag}[aria-label*="${safe}"]`;
  }
  if (tag === "input") {
    const type = el.getAttribute("type");
    const accept = el.getAttribute("accept");
    if (type === "file" && accept) {
      const firstToken = accept.split(",")[0].trim().replace(/"/g, '\\"');
      return `input[type="file"][accept*="${firstToken}"]`;
    }
    if (type) return `input[type="${type}"]`;
  }
  const name = el.getAttribute("name");
  if (name) {
    return `${tag}[name="${name.replace(/"/g, '\\"')}"]`;
  }
  const ce = el.getAttribute("contenteditable");
  if (ce === "true" || ce === "") {
    const firstClass = Array.from(el.classList).find((c) => c.length <= 32 && !/\d{5,}/.test(c));
    return firstClass ? `.${firstClass}[contenteditable="true"]` : '[contenteditable="true"]';
  }
  const stableClass = Array.from(el.classList).find((c) => c.length <= 32 && !/\d{5,}/.test(c));
  if (stableClass) {
    return `${tag}.${stableClass}`;
  }
  return tag;
}

function describeElement(el: Element, inShadowOrIframe: boolean): DiagnosticElementInfo {
  const htmlEl = el as HTMLInputElement;
  const tag = el.tagName.toLowerCase();
  return {
    tag,
    type: tag === "input" ? htmlEl.type || "text" : undefined,
    placeholder: el.getAttribute("placeholder") || undefined,
    ariaLabel: el.getAttribute("aria-label") || undefined,
    name: el.getAttribute("name") || undefined,
    id: el.id || undefined,
    className: typeof el.className === "string" && el.className.trim() ? el.className.trim().slice(0, 120) : undefined,
    accept: el.getAttribute("accept") || undefined,
    multiple: tag === "input" && htmlEl.type === "file" ? htmlEl.multiple : undefined,
    textPreview:
      tag !== "input" && tag !== "textarea"
        ? normalizeText(el.textContent).slice(0, 40) || undefined
        : undefined,
    visible: isElementVisible(el),
    inShadowOrIframe,
    suggestedSelector: buildSuggestedSelector(el),
  };
}

/**
 * Inspects the live page across light DOM, Shadow DOMs, and same-origin iframes
 * to power the Side Panel's Selector Diagnostic Probe.
 */
export function inspectPageDiagnostics(root: QueryRoot = document): PageDiagnostics {
  const inputs: DiagnosticElementInfo[] = [];
  const textareas: DiagnosticElementInfo[] = [];
  const editors: DiagnosticElementInfo[] = [];
  const fileInputs: DiagnosticElementInfo[] = [];

  let shadowRoots = 0;
  let accessibleIframes = 0;

  const visitedRoots = new WeakSet<Node>();
  visitedRoots.add(root);

  const walk = (currentRoot: QueryRoot, nested: boolean) => {
    const all = safeQuerySelectorAll<Element>(currentRoot, "*");
    for (const el of all) {
      const tag = el.tagName;
      if (tag === "INPUT") {
        const type = ((el as HTMLInputElement).type || "text").toLowerCase();
        if (type === "file") {
          fileInputs.push(describeElement(el, nested));
        } else if (type !== "hidden") {
          inputs.push(describeElement(el, nested));
        }
      } else if (tag === "TEXTAREA") {
        textareas.push(describeElement(el, nested));
      } else {
        const ce = el.getAttribute("contenteditable");
        const role = el.getAttribute("role");
        if (ce === "true" || ce === "" || role === "textbox") {
          editors.push(describeElement(el, nested));
        }
      }

      if (el.shadowRoot && !visitedRoots.has(el.shadowRoot)) {
        visitedRoots.add(el.shadowRoot);
        shadowRoots++;
        walk(el.shadowRoot, true);
      }

      if (tag === "IFRAME") {
        try {
          const iframeDoc = (el as HTMLIFrameElement).contentDocument;
          if (iframeDoc && !visitedRoots.has(iframeDoc)) {
            visitedRoots.add(iframeDoc);
            accessibleIframes++;
            walk(iframeDoc, true);
          }
        } catch {
          // cross-origin iframe
        }
      }
    }
  };

  walk(root, false);

  const doc = root instanceof Document ? root : root.ownerDocument ?? document;
  const loc = doc.location ?? (typeof window !== "undefined" ? window.location : undefined);

  return {
    url: loc?.href ?? "",
    title: doc.title ?? "",
    timestamp: new Date().toISOString(),
    summary: {
      inputs: inputs.length,
      textareas: textareas.length,
      editors: editors.length,
      fileInputs: fileInputs.length,
      shadowRoots,
      accessibleIframes,
    },
    inputs: inputs.slice(0, 50),
    textareas: textareas.slice(0, 30),
    editors: editors.slice(0, 30),
    fileInputs: fileInputs.slice(0, 20),
  };
}
