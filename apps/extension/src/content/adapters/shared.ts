import type {
  BinaryAssetPayload,
  Chapter,
  FillContext,
  FillReport,
  FillStepResult,
  PlatformId,
} from "@creatorflow/shared";
import {
  clickByText,
  collectDomClues,
  findInputByLabel,
  handleCropConfirmModal,
  humanDelay,
  injectFileObjectToInput,
  injectFileToInput,
  isControlOrWrapperVisible,
  isDomEngineFastMode,
  isElementVisible,
  isForbiddenPublishText,
  normalizeText,
  queryAllDeep,
  queryDeep,
  readControlState,
  resolveSelectors,
  selectDropdownOption,
  setNativeInputValue,
  sleep,
  toggleControl,
  toggleControlAsync,
  waitForElementWithSelector,
  type CustomSelectorMap,
  type ElementMatch,
  type QueryRoot,
  type StepCallbackReturn,
} from "../core/dom-engine";

export const TOGGLE_CONTROL_SELECTOR =
  '.d-switch, .semi-switch, .ant-switch, .el-switch, .ks-switch, .weui-desktop-switch, .weui-desktop-form__check, .bcc-checkbox, .d-checkbox, .semi-checkbox, .ant-checkbox, [role="switch"], [role="checkbox"], [class*="switch"], [class*="checkbox"], [class*="toggle"], input[type="checkbox"], input[type="radio"]';

export const TEXT_INPUT_SELECTOR =
  'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="file"]):not([type="button"]):not([type="submit"])';

export const RICH_EDITOR_SELECTOR =
  '[contenteditable="true"], [contenteditable=""], textarea, [role="textbox"]';

export const DROPDOWN_TRIGGER_SELECTOR =
  'select, [role="combobox"], [role="listbox"], [class*="select"], [class*="cascader"], [class*="dropdown"], button, input:not([type="hidden"]):not([type="file"])';

export function getRootDocument(ctx: FillContext): Document {
  return ctx.doc ?? document;
}

export function buildSelectorMap(
  platform: PlatformId,
  customSelectors?: Record<string, string>,
): CustomSelectorMap | undefined {
  if (!customSelectors || Object.keys(customSelectors).length === 0) {
    return undefined;
  }
  return { [platform]: customSelectors };
}

export function resolveFieldSelectors(
  platform: PlatformId,
  fieldKeys: string | string[],
  defaults: string[],
  customSelectors?: Record<string, string>,
): string[] {
  const keys = Array.isArray(fieldKeys) ? fieldKeys : [fieldKeys];
  const map = buildSelectorMap(platform, customSelectors);
  const customLines: string[] = [];
  for (const key of keys) {
    const resolved = resolveSelectors(platform, key, [], map);
    for (const sel of resolved) {
      if (!customLines.includes(sel)) {
        customLines.push(sel);
      }
    }
  }
  const merged: string[] = [];
  const seen = new Set<string>();
  for (const sel of [...customLines, ...defaults]) {
    const trimmed = sel.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      merged.push(trimmed);
    }
  }
  return merged;
}

export function buildFillReport(
  workId: string,
  platform: PlatformId,
  startedAt: string,
  steps: FillStepResult[],
): FillReport {
  let successCount = 0;
  let warningCount = 0;
  let errorCount = 0;

  for (const s of steps) {
    if (s.status === "success") successCount++;
    else if (s.status === "warning") warningCount++;
    else if (s.status === "error") errorCount++;
  }

  return {
    workId,
    platform,
    startedAt,
    finishedAt: new Date().toISOString(),
    successCount,
    warningCount,
    errorCount,
    steps,
  };
}

export interface FindControlOptions {
  platform: PlatformId;
  fieldKey: string | string[];
  defaultSelectors: string[];
  labelKeywords?: string[];
  labelInputSelector?: string;
  customSelectors?: Record<string, string>;
  doc: Document;
  timeoutMs?: number;
  visibleOnly?: boolean;
}

export async function findControl<T extends HTMLElement = HTMLElement>(
  opts: FindControlOptions,
): Promise<ElementMatch<T> | null> {
  const selectors = resolveFieldSelectors(
    opts.platform,
    opts.fieldKey,
    opts.defaultSelectors,
    opts.customSelectors,
  );

  if (selectors.length > 0) {
    const found = await waitForElementWithSelector<T>(selectors, {
      root: opts.doc,
      timeoutMs: opts.timeoutMs ?? 450,
      visibleOnly: opts.visibleOnly ?? true,
    });
    if (found) return found;
  }

  if (opts.labelKeywords && opts.labelKeywords.length > 0) {
    const byLabel = findInputByLabel(
      opts.labelKeywords,
      opts.labelInputSelector,
      opts.doc,
    );
    if (byLabel) {
      return {
        element: byLabel as T,
        selector: `label:${opts.labelKeywords[0]}`,
      };
    }
  }

  return null;
}

export interface CoverUploadOptions {
  platform: PlatformId;
  ctx: FillContext;
  asset?: BinaryAssetPayload | null;
  triggerTexts: string[];
  modalUploadTabTexts?: string[];
  preferredCropRatioText?: string;
  allowHiddenTrigger?: boolean;
  defaultInputSelectors?: string[];
  defaultTriggerSelectors?: string[];
  confirmTexts?: string[];
  modalTimeoutMs?: number;
  labelPrefix?: string;
}

function isNonVideoFileInput(el: HTMLInputElement): boolean {
  const accept = (el.getAttribute("accept") ?? "").toLowerCase();
  if (!accept) return true;
  if (accept.includes("image") || /\.(png|jpe?g|webp|bmp|gif)/.test(accept)) return true;
  if (accept.includes("video") || /\.(mp4|mov|mkv|avi|flv|webm)/.test(accept)) return false;
  return true;
}

async function waitForCoverFileInput(
  inputSelectors: string[],
  doc: Document,
  modalScope: HTMLElement | null,
  timeoutMs: number,
): Promise<ElementMatch<HTMLInputElement> | null> {
  const tryFind = (): ElementMatch<HTMLInputElement> | null => {
    if (modalScope && modalScope.isConnected) {
      for (const sel of inputSelectors) {
        const hit = queryAllDeep<HTMLInputElement>(sel, modalScope).find(isNonVideoFileInput);
        if (hit) return { element: hit, selector: `modal:${sel}` };
      }
      const anyModalFile = queryAllDeep<HTMLInputElement>('input[type="file"]', modalScope).find(
        isNonVideoFileInput,
      );
      if (anyModalFile) {
        return { element: anyModalFile, selector: 'modal:input[type="file"]' };
      }
    }

    for (const sel of inputSelectors) {
      const hit = queryAllDeep<HTMLInputElement>(sel, doc).find(isNonVideoFileInput);
      if (hit) return { element: hit, selector: sel };
    }
    return null;
  };

  const immediate = tryFind();
  if (immediate || timeoutMs <= 0) return immediate;

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await sleep(isDomEngineFastMode() ? 15 : 70);
    const found = tryFind();
    if (found) return found;
  }
  return null;
}

/**
 * Returns the URL of the preview image a cover card currently shows: the first `<img>` with a
 * real `src`, else the first CSS `background-image: url(...)` on the card or its descendants.
 * Returns "" when the card renders no image at all.
 */
export function readPreviewImageSrc(el: Element | null | undefined): string {
  if (!el) return "";
  const img = Array.from(el.querySelectorAll<HTMLImageElement>("img")).find((i) =>
    Boolean((i.getAttribute("src") ?? "").trim()),
  );
  if (img) return (img.getAttribute("src") ?? "").trim();

  const win = el.ownerDocument?.defaultView;
  const nodes: Element[] = [el, ...Array.from(el.querySelectorAll("*"))];
  for (const node of nodes.slice(0, 80)) {
    let bg = (node as HTMLElement).style?.backgroundImage ?? "";
    if (!bg || bg === "none") {
      try {
        bg = win?.getComputedStyle(node).backgroundImage ?? "";
      } catch {
        bg = "";
      }
    }
    const m = /url\(\s*["']?([^"')]+)["']?\s*\)/i.exec(bg);
    if (m?.[1]) return m[1].trim();
  }
  return "";
}

export type ImageOrientation = "portrait" | "landscape" | "square";

/**
 * Decodes `src` and returns its natural orientation, or null when it cannot be decoded within
 * `timeoutMs` (jsdom, network error, revoked blob URL). Natural size is readable even for
 * cross-origin images, so this works on platform CDN thumbnails.
 */
export async function probeImageOrientation(
  src: string,
  doc: Document,
  timeoutMs: number,
): Promise<ImageOrientation | null> {
  const size = await probeImageSize(src, doc, timeoutMs);
  if (!size) return null;
  const { width: w, height: h } = size;
  if (h / w > 1.1) return "portrait";
  if (w / h > 1.1) return "landscape";
  return "square";
}

/**
 * Loads `src` into a detached image, resolving with the decoded element or null on error /
 * timeout. `crossOrigin` requests CORS so the pixels can be read back from a canvas.
 */
function loadImage(
  src: string,
  doc: Document,
  timeoutMs: number,
  crossOrigin?: "anonymous",
): Promise<HTMLImageElement | null> {
  const ImageCtor = (doc.defaultView as (Window & typeof globalThis) | null)?.Image;
  if (!src || !ImageCtor) return Promise.resolve(null);
  return new Promise<HTMLImageElement | null>((resolve) => {
    const probe = new ImageCtor();
    let done = false;
    const finish = (val: HTMLImageElement | null) => {
      if (done) return;
      done = true;
      resolve(val);
    };
    const timer = setTimeout(() => finish(null), Math.max(0, timeoutMs));
    probe.onload = () => {
      clearTimeout(timer);
      finish(probe.naturalWidth > 0 && probe.naturalHeight > 0 ? probe : null);
    };
    probe.onerror = () => {
      clearTimeout(timer);
      finish(null);
    };
    if (crossOrigin && !/^(blob|data):/i.test(src)) probe.crossOrigin = crossOrigin;
    probe.src = src;
  });
}

/**
 * Decodes `src` and returns its natural size, or null when it cannot be decoded within
 * `timeoutMs` (jsdom, network error, revoked blob URL). Natural size is readable even for
 * cross-origin images, so this works on platform CDN thumbnails.
 */
export async function probeImageSize(
  src: string,
  doc: Document,
  timeoutMs: number,
): Promise<{ width: number; height: number } | null> {
  if (!src) return null;
  const existing = Array.from(doc.querySelectorAll<HTMLImageElement>("img")).find(
    (i) => i.getAttribute("src") === src && i.complete && i.naturalWidth > 0,
  );
  if (existing) return { width: existing.naturalWidth, height: existing.naturalHeight };
  const img = await loadImage(src, doc, timeoutMs);
  return img ? { width: img.naturalWidth, height: img.naturalHeight } : null;
}

/**
 * Mean absolute grayscale difference (0–255) between the image at `src` and `asset`, both
 * scaled to 32×24. Same picture re-encoded / resized by a platform stays in single digits; a
 * different picture is typically far above 20. Returns null when either image cannot be
 * decoded or its pixels cannot be read (cross-origin CDN without CORS).
 */
export async function measureImageDifference(
  src: string,
  asset: BinaryAssetPayload,
  doc: Document,
  timeoutMs: number,
): Promise<number | null> {
  const win = doc.defaultView as (Window & typeof globalThis) | null;
  if (!src || !win?.URL?.createObjectURL) return null;
  const safeBytes = new Uint8Array(asset.bytes.byteLength);
  safeBytes.set(asset.bytes);
  const assetUrl = win.URL.createObjectURL(
    new win.Blob([safeBytes], { type: asset.mimeType || "image/jpeg" }),
  );
  try {
    const [shown, expected] = await Promise.all([
      loadImage(src, doc, timeoutMs, "anonymous"),
      loadImage(assetUrl, doc, timeoutMs),
    ]);
    if (!shown || !expected) return null;
    const W = 32;
    const H = 24;
    const canvas = doc.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const g = canvas.getContext("2d", { willReadFrequently: true });
    if (!g) return null;
    const gray = (img: HTMLImageElement): number[] => {
      g.clearRect(0, 0, W, H);
      g.drawImage(img, 0, 0, W, H);
      const d = g.getImageData(0, 0, W, H).data;
      const out: number[] = [];
      for (let i = 0; i < d.length; i += 4) out.push(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
      return out;
    };
    const a = gray(shown);
    const b = gray(expected);
    let sum = 0;
    for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
    return sum / a.length;
  } catch {
    // SecurityError: tainted canvas
    return null;
  } finally {
    win.URL.revokeObjectURL(assetUrl);
  }
}

function findNewlyOpenedModal(doc: Document, before: Set<HTMLElement>): HTMLElement | null {
  const visible = findVisibleModals(doc);
  for (let i = visible.length - 1; i >= 0; i--) {
    if (!before.has(visible[i])) return visible[i];
  }
  return null;
}

export async function fillCoverUpload(
  opts: CoverUploadOptions,
): Promise<StepCallbackReturn> {
  const { platform, ctx, asset, triggerTexts } = opts;
  const doc = getRootDocument(ctx);
  const labelPrefix = opts.labelPrefix ?? "封面";
  const modalUploadTabTexts = opts.modalUploadTabTexts ?? [
    "上传封面",
    "本地上传",
    "自定义封面",
    "从本地上传",
    "上传图片",
    "重新上传",
    "更换图片",
  ];

  if (!ctx.options.uploadCover) {
    return { status: "skipped", message: `已跳过${labelPrefix}上传` };
  }

  if (!asset || asset.bytes.byteLength === 0) {
    return {
      status: "warning",
      message: `未提供${labelPrefix}素材，请在桌面端设置封面后重试或手动上传`,
    };
  }

  const inputSelectors = resolveFieldSelectors(
    platform,
    "coverInput",
    opts.defaultInputSelectors ?? [
      'input[type="file"][accept*="image"]',
      'input[type="file"][accept*=".jpg"]',
      'input[type="file"][accept*=".jpeg"]',
      'input[type="file"][accept*=".png"]',
      'input[type="file"][accept*=".webp"]',
      '[class*="cover"] input[type="file"]',
    ],
    ctx.customSelectors,
  );

  const triggerSelectors = resolveFieldSelectors(
    platform,
    "coverTrigger",
    opts.defaultTriggerSelectors ?? [
      '[class*="cover-edit"]',
      '[class*="cover-setting"]',
      '[class*="set-cover"]',
      '[class*="cover-upload"]',
      '[class*="upload-cover"]',
      '[class*="change-cover"]',
      '[class*="cover-btn"]',
    ],
    ctx.customSelectors,
  );

  const shortWait = isDomEngineFastMode() ? 50 : 220;
  const stageWait = isDomEngineFastMode() ? 90 : 750;
  let openedCoverModal: HTMLElement | null = null;

  // 1. Check if cover file input already exists in DOM (hidden file inputs are standard)
  let match = await waitForCoverFileInput(inputSelectors, doc, null, shortWait);

  const clickStage1Trigger = async (): Promise<boolean> => {
    const modalsBefore = new Set(findVisibleModals(doc));

    if (triggerSelectors.length > 0) {
      let triggerMatch = await waitForElementWithSelector<HTMLElement>(triggerSelectors, {
        root: doc,
        timeoutMs: shortWait,
        visibleOnly: true,
      });

      // Handle hover-only overlays (e.g. Xiaohongshu `.operator { display: none }` until `:hover`
      // wrapping `.cover-edit-entry`): trigger is clickable in DOM even when CSS-hidden until hover!
      if (!triggerMatch && opts.allowHiddenTrigger !== false) {
        triggerMatch = await waitForElementWithSelector<HTMLElement>(triggerSelectors, {
          root: doc,
          timeoutMs: 0,
          visibleOnly: false,
        });
      }

      if (triggerMatch) {
        const el = triggerMatch.element;
        const clickable =
          el.tagName === "BUTTON" ||
          el.tagName === "A" ||
          el.getAttribute("role") === "button"
            ? el
            : (el.querySelector<HTMLElement>('button, [role="button"], a') ?? el);
        clickable.click();
        await humanDelay(80, 150);
        openedCoverModal = findNewlyOpenedModal(doc, modalsBefore);
        return true;
      }
    }

    if (triggerTexts.length > 0) {
      let clicked = clickByText(triggerTexts, { root: doc });
      if (!clicked && opts.allowHiddenTrigger !== false) {
        clicked = clickByText(triggerTexts, { root: doc, includeHidden: true });
      }
      if (clicked) {
        await humanDelay(80, 150);
        openedCoverModal = findNewlyOpenedModal(doc, modalsBefore);
        return true;
      }
    }

    return false;
  };

  // 2. If not present yet, click Stage-1 cover trigger (e.g. "设置封面" / "修改封面")
  if (!match) {
    const modalsBefore = new Set(findVisibleModals(doc));
    const triggered = await clickStage1Trigger();
    if (triggered) {
      const deadline = Date.now() + stageWait;
      while (!match && Date.now() < deadline) {
        if (!openedCoverModal) {
          openedCoverModal = findNewlyOpenedModal(doc, modalsBefore);
        }
        match = await waitForCoverFileInput(inputSelectors, doc, openedCoverModal, 0);
        if (match || openedCoverModal) break;
        await sleep(isDomEngineFastMode() ? 15 : 70);
      }
      if (!match) {
        match = await waitForCoverFileInput(
          inputSelectors,
          doc,
          openedCoverModal,
          isDomEngineFastMode() ? 40 : 250,
        );
      }
    }
  }

  // 3. Stage-2 inside opened Cover Modal (e.g. Xiaohongshu defaults to "视频帧选择" tab -> switch to "上传封面" / "本地上传" tab!)
  if (!match && openedCoverModal) {
    const clickedTab = clickByText(modalUploadTabTexts, {
      root: openedCoverModal,
      selector: 'button, [role="tab"], [role="button"], li, a, span, div',
      exact: false,
    });
    if (clickedTab) {
      await humanDelay(80, 160);
      match = await waitForCoverFileInput(inputSelectors, doc, openedCoverModal, stageWait);
    }
  }

  // 3b. Fallback: even if cover modal wasn't recognized as a dialog, check if an "上传封面"/"本地上传" tab appeared on page
  if (!match) {
    const pageTab = clickByText(
      modalUploadTabTexts.filter((t) => !triggerTexts.includes(t)),
      {
        root: doc,
        selector: 'button, [role="tab"], [role="button"], li, span, div',
        exact: false,
      },
    );
    if (pageTab) {
      await humanDelay(80, 160);
      match = await waitForCoverFileInput(inputSelectors, doc, openedCoverModal, stageWait);
    }
  }

  if (!match) {
    const clues = collectDomClues(openedCoverModal ?? doc, {
      selectors: ['input[type="file"]', '[class*="cover"] button', '[class*="cover"]'],
      textPatterns: [/封面|上传图片|本地上传/],
      maxItems: 6,
    });
    return {
      status: "warning",
      message: `未找到${labelPrefix}上传控件（可先上传视频待封面区展开，或在设置中配置 coverInput 自定义选择器）${clues ? ` [DOM线索: ${clues}]` : ""}`,
    };
  }

  const ok = injectFileToInput(match.element, asset.bytes, asset.fileName, asset.mimeType);
  if (!ok) {
    return {
      status: "warning",
      message: `${labelPrefix}文件注入未生效，请手动上传 ${asset.fileName}`,
      selectorUsed: match.selector,
    };
  }

  // Wait for image decode / cropper preview to mount before clicking ratio or confirm
  await sleep(isDomEngineFastMode() ? 25 : 500);

  if (opts.preferredCropRatioText) {
    const scope: QueryRoot = openedCoverModal && openedCoverModal.isConnected ? openedCoverModal : doc;
    const ratioItems = queryAllDeep<HTMLElement>(
      '.crop-ratio-item, [class*="ratio-item"], [class*="aspect"] button, [class*="crop"] [role="radio"]',
      scope,
    ).filter((el) => isElementVisible(el));
    const targetRatio = ratioItems.find(
      (el) => normalizeText(el.textContent) === opts.preferredCropRatioText,
    );
    if (targetRatio) {
      targetRatio.click();
      await sleep(isDomEngineFastMode() ? 15 : 220);
    }
  }

  const confirmed = await handleCropConfirmModal(
    opts.confirmTexts ?? ["完成", "确定", "确认", "应用", "保存"],
    opts.modalTimeoutMs ?? (isDomEngineFastMode() ? 300 : 3500),
    doc,
  );

  return {
    status: "success",
    message: confirmed
      ? `已上传${labelPrefix}（${asset.fileName}）并自动确认裁剪弹窗`
      : `已上传${labelPrefix}（${asset.fileName}）`,
    selectorUsed: match.selector,
  };
}

export async function fillSmallVideoUpload(
  platform: PlatformId,
  ctx: FillContext & { videoFile?: File | null },
): Promise<StepCallbackReturn> {
  const doc = getRootDocument(ctx);

  if (!ctx.options.uploadVideoSmallOnly) {
    return { status: "skipped", message: "未开启小视频直传" };
  }

  const videoFile = ctx.videoFile ?? null;
  const videoAsset = ctx.videoAsset;
  const hasFile = Boolean(videoFile && videoFile.size > 0);
  const hasBytes = Boolean(videoAsset && videoAsset.bytes.byteLength > 0);
  if (!hasFile && !hasBytes) {
    return {
      status: "warning",
      message: "未获取到视频数据（可能超过 512MB 直传上限或本地视频文件不存在）",
    };
  }

  const fileName = videoFile?.name || videoAsset?.fileName || "video.mp4";

  const selectors = resolveFieldSelectors(
    platform,
    "videoInput",
    [
      'input[type="file"][accept*="video"]',
      'input[type="file"][accept*=".mp4"]',
      'input[type="file"][accept*=".mov"]',
      '[class*="video-upload"] input[type="file"]:not([accept*="image"]):not([accept*=".jpg"]):not([accept*=".jpeg"]):not([accept*=".png"])',
      '[class*="upload-video"] input[type="file"]:not([accept*="image"]):not([accept*=".jpg"]):not([accept*=".jpeg"]):not([accept*=".png"])',
      '.ant-upload-drag input[type="file"]:not([accept*="image"]):not([accept*=".jpg"]):not([accept*=".jpeg"]):not([accept*=".png"])',
      '.bcc-upload-wrapper input[type="file"]:not([accept*="image"]):not([accept*=".jpg"]):not([accept*=".jpeg"]):not([accept*=".png"])',
    ],
    ctx.customSelectors,
  );

  const match = await waitForElementWithSelector<HTMLInputElement>(selectors, {
    root: doc,
    timeoutMs: isDomEngineFastMode() ? 200 : 2500,
    visibleOnly: false,
  });

  if (!match) {
    return {
      status: "warning",
      message: "未找到视频上传 <input type=file>，请在页面中拖拽视频文件上传",
    };
  }

  const ok = videoFile
    ? injectFileObjectToInput(match.element, videoFile)
    : injectFileToInput(
        match.element,
        videoAsset!.bytes,
        videoAsset!.fileName,
        videoAsset!.mimeType,
      );

  if (!ok) {
    return {
      status: "warning",
      message: `视频文件注入未生效，请手动拖拽 ${fileName}`,
      selectorUsed: match.selector,
    };
  }

  return {
    status: "success",
    message: `已注入视频文件（${fileName}）`,
    selectorUsed: match.selector,
  };
}

export interface ParsedSchedule {
  dateStr: string;
  timeStr: string;
  fullStr: string;
  isoLocal: string;
}

export function parseScheduleDateTime(raw: string): ParsedSchedule | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Try direct YYYY-MM-DD[T ]HH:mm pattern first to preserve creator's intended wall-clock time
  const directMatch = trimmed.match(
    /^(\d{4}-\d{2}-\d{2})[T\s](\d{2}:\d{2})(?::\d{2})?(?!.*(?:Z|[+-]\d{2}:?\d{2})$)/,
  );
  if (directMatch) {
    const [, dateStr, timeStr] = directMatch;
    return {
      dateStr,
      timeStr,
      fullStr: `${dateStr} ${timeStr}`,
      isoLocal: `${dateStr}T${timeStr}`,
    };
  }

  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;

  const pad = (n: number) => String(n).padStart(2, "0");
  const dateStr = `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}`;
  const timeStr = `${pad(parsed.getHours())}:${pad(parsed.getMinutes())}`;

  return {
    dateStr,
    timeStr,
    fullStr: `${dateStr} ${timeStr}`,
    isoLocal: `${dateStr}T${timeStr}`,
  };
}

export async function fillScheduleField(
  platform: PlatformId,
  ctx: FillContext,
  scheduledAt: string | null | undefined,
  opts: {
    toggleKeywords?: string[];
    defaultInputSelectors?: string[];
  } = {},
): Promise<StepCallbackReturn> {
  const doc = getRootDocument(ctx);

  if (!ctx.options.fillSchedule) {
    return { status: "skipped", message: "已跳过定时发布设置" };
  }
  if (!scheduledAt) {
    return { status: "skipped", message: "未配置定时发布时间" };
  }

  const parsed = parseScheduleDateTime(scheduledAt);
  if (!parsed) {
    return {
      status: "warning",
      message: `定时发布时间格式无效：${scheduledAt}`,
    };
  }

  const toggleKeywords = opts.toggleKeywords ?? ["定时发布", "定时发表", "定时投稿"];
  let selectorUsed: string | undefined;

  // 1. Check custom schedule selector first
  const customScheduleSelectors = resolveFieldSelectors(
    platform,
    "schedule",
    [],
    ctx.customSelectors,
  );
  if (customScheduleSelectors.length > 0) {
    const customMatch = await waitForElementWithSelector<HTMLElement>(customScheduleSelectors, {
      root: doc,
      timeoutMs: 250,
      visibleOnly: true,
    });
    if (customMatch) {
      selectorUsed = customMatch.selector;
      const el = customMatch.element;
      if (el.tagName === "INPUT") {
        const input = el as HTMLInputElement;
        if (input.type === "checkbox" || input.type === "radio") {
          toggleControl(input, true);
          await humanDelay(60, 120);
        } else if (input.type === "datetime-local") {
          setNativeInputValue(input, parsed.isoLocal);
          return {
            status: "success",
            message: `已设置定时发布：${parsed.fullStr}`,
            selectorUsed,
          };
        } else {
          setNativeInputValue(input, parsed.fullStr);
          return {
            status: "success",
            message: `已设置定时发布：${parsed.fullStr}`,
            selectorUsed,
          };
        }
      } else {
        toggleControl(el, true);
        await humanDelay(60, 120);
      }
    }
  }

  // 2. Enable "定时发布" / "定时发表" switch or radio
  let enabledSwitch = false;
  const toggleEl = findInputByLabel(toggleKeywords, TOGGLE_CONTROL_SELECTOR, doc);
  if (toggleEl) {
    toggleControl(toggleEl, true);
    enabledSwitch = true;
    selectorUsed = selectorUsed ?? `label:${toggleKeywords[0]}`;
  } else {
    const clicked = clickByText(toggleKeywords, { root: doc, exact: false });
    if (clicked) {
      enabledSwitch = true;
      selectorUsed = selectorUsed ?? `text:${normalizeText(clicked.textContent)}`;
    }
  }

  if (enabledSwitch) {
    await humanDelay(60, 120);
  }

  // 3. Locate datetime input(s)
  const datetimeLocal = queryDeep<HTMLInputElement>('input[type="datetime-local"]', doc);
  if (datetimeLocal && isElementVisible(datetimeLocal)) {
    setNativeInputValue(datetimeLocal, parsed.isoLocal);
    return {
      status: "success",
      message: `已开启定时发布并设置时间：${parsed.fullStr}`,
      selectorUsed: selectorUsed ?? 'input[type="datetime-local"]',
    };
  }

  const dateInput =
    queryAllDeep<HTMLInputElement>(
      'input[type="date"], input[placeholder*="选择日期"], input[placeholder*="日期"]',
      doc,
    ).find((el) => isElementVisible(el)) ?? null;
  const timeInput =
    queryAllDeep<HTMLInputElement>(
      'input[type="time"], input[placeholder*="选择时间"], input[placeholder*="时:分"]',
      doc,
    ).find((el) => isElementVisible(el)) ?? null;

  if (dateInput && timeInput && dateInput !== timeInput) {
    setNativeInputValue(dateInput, parsed.dateStr);
    await humanDelay(30, 60);
    setNativeInputValue(timeInput, parsed.timeStr);
    return {
      status: "success",
      message: `已开启定时发布并设置时间：${parsed.fullStr}`,
      selectorUsed: selectorUsed ?? "date+time",
    };
  }

  const combinedSelectors = opts.defaultInputSelectors ?? [
    'input[placeholder*="选择发布时间"]',
    'input[placeholder*="定时发布"]',
    'input[placeholder*="发布时间"]',
    'input[placeholder*="日期时间"]',
    'input[placeholder*="日期"]',
    '[class*="schedule"] input:not([type="checkbox"]):not([type="radio"])',
    '[class*="timing"] input:not([type="checkbox"]):not([type="radio"])',
    '[class*="timer"] input:not([type="checkbox"]):not([type="radio"])',
  ];

  const combinedMatch = await waitForElementWithSelector<HTMLInputElement>(combinedSelectors, {
    root: doc,
    timeoutMs: 300,
    visibleOnly: true,
  });

  if (combinedMatch) {
    setNativeInputValue(combinedMatch.element, parsed.fullStr);
    return {
      status: "success",
      message: `已开启定时发布并设置时间：${parsed.fullStr}`,
      selectorUsed: combinedMatch.selector,
    };
  }

  if (enabledSwitch) {
    return {
      status: "warning",
      message: `已勾选定时发布，但未定位到日期时间输入框，请手动选择：${parsed.fullStr}`,
      selectorUsed,
    };
  }

  return {
    status: "warning",
    message: `未找到定时发布控件，请手动设定时间：${parsed.fullStr}`,
  };
}

export async function fillSelectOrSearchField(opts: {
  platform: PlatformId;
  fieldKey: string;
  labelKeywords: string[];
  targetValues: string[];
  defaultSelectors: string[];
  customSelectors?: Record<string, string>;
  doc: Document;
  cascader?: boolean;
  searchable?: boolean;
  optionSelector?: string;
}): Promise<{ ok: boolean; matched: string[]; selectorUsed?: string; note?: string }> {
  const {
    platform,
    fieldKey,
    labelKeywords,
    targetValues,
    defaultSelectors,
    customSelectors,
    doc,
    cascader = false,
    searchable = false,
    optionSelector,
  } = opts;

  const cleanTargets = targetValues.map((v) => v.trim()).filter(Boolean);
  if (cleanTargets.length === 0) {
    return { ok: true, matched: [] };
  }

  const match = await findControl<HTMLElement>({
    platform,
    fieldKey,
    defaultSelectors,
    labelKeywords,
    labelInputSelector: DROPDOWN_TRIGGER_SELECTOR,
    customSelectors,
    doc,
    timeoutMs: 300,
    visibleOnly: true,
  });

  if (!match) {
    return { ok: false, matched: [] };
  }

  const el = match.element;

  // 1. Native <select>
  if (el.tagName === "SELECT") {
    const selectEl = el as HTMLSelectElement;
    const target = cleanTargets[cleanTargets.length - 1];
    const targetNorm = normalizeText(target);
    const options = Array.from(selectEl.options);
    const foundOpt =
      options.find((o) => normalizeText(o.textContent) === targetNorm || o.value === target) ??
      options.find((o) => normalizeText(o.textContent).includes(targetNorm));
    if (foundOpt) {
      selectEl.value = foundOpt.value;
      selectEl.dispatchEvent(new Event("input", { bubbles: true }));
      selectEl.dispatchEvent(new Event("change", { bubbles: true }));
      return { ok: true, matched: [target], selectorUsed: match.selector };
    }
    return {
      ok: false,
      matched: [],
      selectorUsed: match.selector,
      note: `下拉列表中未找到选项「${target}」`,
    };
  }

  // 2. Searchable <input> (e.g. POI / Location / searchable collection)
  if (
    searchable &&
    el.tagName === "INPUT" &&
    !(el as HTMLInputElement).readOnly
  ) {
    const inputEl = el as HTMLInputElement;
    const target = cleanTargets[0];
    setNativeInputValue(inputEl, target, { blur: false });
    await humanDelay(60, 120);

    const optSel =
      optionSelector ??
      '[role="option"], [class*="poi-item"], [class*="location-item"], [class*="suggest"] li, [class*="dropdown"] li, [class*="option"], li';
    const clicked = clickByText([target], {
      root: doc,
      selector: optSel,
      exact: false,
    });
    if (!clicked) {
      inputEl.blur();
    }
    return {
      ok: true,
      matched: [target],
      selectorUsed: match.selector,
      note: clicked ? undefined : "已填入关键词（未检测到下拉候选项）",
    };
  }

  // 3. Custom dropdown / cascader trigger
  const res = await selectDropdownOption(el, cleanTargets, {
    cascader: cascader || cleanTargets.length > 1,
    timeoutMs: 450,
    root: doc,
    optionSelector,
  });

  return {
    ok: res.allMatched,
    matched: res.matched,
    selectorUsed: match.selector,
    note:
      res.matched.length > 0 && !res.allMatched
        ? `仅匹配到部分层级：${res.matched.join(" / ")}`
        : undefined,
  };
}

/**
 * Locates a control across selectors accepting BOTH directly visible controls AND
 * CSS-hidden native `<input type="checkbox|radio">` elements inside a visible switch/label wrapper.
 */
export async function findVisibleOrWrappedControl<T extends HTMLElement = HTMLElement>(
  selectors: string[],
  doc: Document,
  timeoutMs = 250,
): Promise<ElementMatch<T> | null> {
  const cleanSelectors = selectors.map((s) => s.trim()).filter(Boolean);
  if (cleanSelectors.length === 0) return null;

  const findNow = (): ElementMatch<T> | null => {
    for (const sel of cleanSelectors) {
      const matches = queryAllDeep<T>(sel, doc);
      const visible = matches.find((el) => isElementVisible(el));
      if (visible) return { element: visible, selector: sel };
      const wrapped = matches.find((el) => isControlOrWrapperVisible(el));
      if (wrapped) return { element: wrapped, selector: sel };
    }
    return null;
  };

  const immediate = findNow();
  if (immediate || timeoutMs <= 0) return immediate;

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await sleep(isDomEngineFastMode() ? 15 : 60);
    const next = findNow();
    if (next) return next;
  }

  return null;
}

export async function fillToggleSetting(opts: {
  platform: PlatformId;
  fieldKey?: string;
  labelKeywords: string[];
  desiredState: boolean;
  defaultSelectors?: string[];
  customSelectors?: Record<string, string>;
  doc: Document;
}): Promise<{ ok: boolean; found?: boolean; selectorUsed?: string }> {
  const {
    platform,
    fieldKey,
    labelKeywords,
    desiredState,
    defaultSelectors = [],
    customSelectors,
    doc,
  } = opts;

  const selectors = fieldKey
    ? resolveFieldSelectors(platform, fieldKey, defaultSelectors, customSelectors)
    : defaultSelectors;

  if (selectors.length > 0) {
    const match = await findVisibleOrWrappedControl<HTMLElement>(selectors, doc, 250);
    if (match) {
      const ok = toggleControl(match.element, desiredState);
      return { ok, found: true, selectorUsed: match.selector };
    }
  }

  const byLabel = findInputByLabel(labelKeywords, TOGGLE_CONTROL_SELECTOR, doc);
  if (byLabel && isControlOrWrapperVisible(byLabel)) {
    const ok = toggleControl(byLabel, desiredState);
    return { ok, found: true, selectorUsed: `label:${labelKeywords[0]}` };
  }

  return { ok: false, found: false };
}

export interface OriginalDeclarationOptions {
  platform: PlatformId;
  ctx: FillContext;
  desiredState: boolean;
  labelKeywords?: string[];
  defaultSelectors?: string[];
  actionButtonTexts?: string[];
  alreadyDeclaredTexts?: string[];
  originalCategory?: string;
  platformLabel?: string;
  /**
   * What to report when neither a toggle nor a 「去声明」 entry exists on the page.
   * Defaults to a warning; platforms whose web publish page has no original
   * declaration at all (e.g. Douyin) pass a skip so every fill isn't flagged.
   */
  whenMissing?: { status: "warning" | "skipped"; message: string };
}

const ORIGINAL_MODAL_SELECTORS = [
  '[class*="original-dialog"]',
  '[class*="original-modal"]',
  ".d-modal",
  ".d-drawer",
  ".semi-modal",
  ".semi-modal-content",
  ".ant-modal",
  ".el-dialog",
  ".weui-desktop-dialog",
  '[role="dialog"]',
  '[aria-modal="true"]',
  '[class*="modal"]',
  '[class*="dialog"]',
  '[class*="drawer"]',
];

const ORIGINAL_AGREE_KEYWORDS = [
  "我已阅读并同意",
  "已阅读并同意",
  "阅读并同意",
  "原创声明须知",
  "原创声明协议",
  "我已阅读",
  "同意",
];

const ORIGINAL_CONFIRM_TEXTS = [
  "声明原创",
  "确认声明",
  "同意并声明",
  "提交声明",
  "确定",
  "确认",
];

function isToggleControlChecked(el: HTMLElement): boolean {
  if (readControlState(el)) return true;
  if (el.tagName === "INPUT") {
    const wrapper = el.closest<HTMLElement>(
      'label, [role="switch"], [role="checkbox"], [class*="switch"], [class*="checkbox"], [class*="toggle"]',
    );
    if (wrapper && wrapper !== el && readControlState(wrapper)) {
      return true;
    }
  }
  return false;
}

function isToggleLikeElement(el: HTMLElement): boolean {
  if (el.tagName === "INPUT") {
    const t = ((el as HTMLInputElement).type || "").toLowerCase();
    return t === "checkbox" || t === "radio";
  }
  const role = el.getAttribute("role") ?? "";
  if (role === "switch" || role === "checkbox" || role === "radio") return true;
  if (el.querySelector('input[type="checkbox"], input[type="radio"]')) return true;
  const cls = typeof el.className === "string" ? el.className : "";
  return /(switch|checkbox|toggle)/i.test(cls);
}

function findVisibleModals(doc: Document): HTMLElement[] {
  const rawSet = new Set<HTMLElement>();
  const rawList: HTMLElement[] = [];
  for (const sel of ORIGINAL_MODAL_SELECTORS) {
    for (const el of queryAllDeep<HTMLElement>(sel, doc)) {
      if (rawSet.has(el) || !isElementVisible(el)) continue;
      const cls = typeof el.className === "string" ? el.className : "";
      const isExplicitDialog =
        el.getAttribute("role") === "dialog" || el.getAttribute("aria-modal") === "true";
      // Skip sub-parts like `.modal-title`, `.modal-header`, `.modal-footer`, `.modal-mask`
      if (
        !isExplicitDialog &&
        /(modal|dialog|drawer)[-_](title|header|footer|close|mask|backdrop|overlay|icon)/i.test(cls)
      ) {
        continue;
      }
      // A real confirmation modal must contain interactive controls (checkbox/select/button)
      if (
        !el.querySelector(
          'button, [role="button"], input, select, [role="checkbox"], [role="switch"], .d-button, .semi-button, .ant-btn, .weui-desktop-btn',
        )
      ) {
        continue;
      }
      rawSet.add(el);
      rawList.push(el);
    }
  }

  // Deduplicate nested containers: if an element is inside another matched modal container,
  // keep the outer modal container so body (checkboxes/selects) and footer (buttons) stay together.
  return rawList.filter((el) => {
    let parent = el.parentElement;
    while (parent) {
      if (rawSet.has(parent)) return false;
      parent = parent.parentElement;
    }
    return true;
  });
}

function isOriginalRelatedModal(modal: HTMLElement): boolean {
  const txt = normalizeText(modal.textContent);
  if (!txt) return false;
  return /原创|声明须知|声明协议|我已阅读并同意|已阅读并同意/.test(txt);
}

async function waitForOriginalModal(
  doc: Document,
  existingBefore: Set<HTMLElement>,
  timeoutMs: number,
): Promise<HTMLElement | null> {
  const pickModal = (): HTMLElement | null => {
    const visible = findVisibleModals(doc);
    // Prefer newly mounted/revealed modals first (topmost last)
    for (let i = visible.length - 1; i >= 0; i--) {
      if (!existingBefore.has(visible[i])) {
        return visible[i];
      }
    }
    // Fallback: already-mounted original declaration modal that is visible
    for (let i = visible.length - 1; i >= 0; i--) {
      if (isOriginalRelatedModal(visible[i])) {
        return visible[i];
      }
    }
    return null;
  };

  const immediate = pickModal();
  if (immediate || timeoutMs <= 0) return immediate;

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await sleep(isDomEngineFastMode() ? 15 : 70);
    const found = pickModal();
    if (found) return found;
  }
  return null;
}

function findOriginalRowContainer(doc: Document, labelKeywords: string[]): HTMLElement | null {
  const cleanKeywords = labelKeywords.map((k) => normalizeText(k)).filter(Boolean);
  if (cleanKeywords.length === 0) return null;

  const candidates = queryAllDeep<HTMLElement>(
    "label, span, div, p, dt, th, h2, h3, h4, h5, strong",
    doc,
  );
  const scored: Array<{ el: HTMLElement; score: number }> = [];

  for (const el of candidates) {
    if (!isElementVisible(el)) continue;
    if (el.matches('button, a, input, textarea, select, [role="button"]')) continue;
    const text = normalizeText(el.textContent).replace(/^[*•·\s]+|[:：\s*]+$/g, "");
    if (!text || text.length > 36) continue;

    let score = 0;
    for (let i = 0; i < cleanKeywords.length; i++) {
      const kw = cleanKeywords[i];
      if (text === kw) {
        score = Math.max(score, 100 - i);
      } else if (text.includes(kw) && text.length <= kw.length + 10) {
        score = Math.max(score, 70 - i - (text.length - kw.length));
      }
    }
    if (score > 0) {
      if (el.tagName === "LABEL" || el.tagName === "SPAN") score += 10;
      scored.push({ el, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);

  for (const { el } of scored) {
    let cursor: HTMLElement | null = el;
    let bestRow: HTMLElement = el;
    for (let depth = 0; depth < 4 && cursor; depth++) {
      const parent: HTMLElement | null = cursor.parentElement;
      if (!parent || parent === doc.body || parent === doc.documentElement) break;
      const parentText = normalizeText(parent.textContent);
      // Avoid climbing into the whole publish form
      if (parentText.length > 260) break;
      const interactiveCount = parent.querySelectorAll(
        'button, a, input, [role="switch"], [role="checkbox"], [role="button"], [class*="switch"], [class*="checkbox"]',
      ).length;
      if (interactiveCount > 8) break;
      bestRow = parent;
      if (interactiveCount >= 1) {
        const cls = typeof parent.className === "string" ? parent.className : "";
        if (/(row|item|field|setting|original|box|wrap|cell|line|group)/i.test(cls)) {
          return parent;
        }
      }
      cursor = parent;
    }
    if (bestRow !== el) return bestRow;
  }

  return null;
}

function rowHasDeclaredState(
  row: HTMLElement | null,
  alreadyDeclaredTexts: string[],
): boolean {
  if (!row || !row.isConnected) return false;
  const text = normalizeText(row.textContent);
  if (!text) return false;
  return alreadyDeclaredTexts.some((t) => text.includes(t));
}

function findModalButton(
  modal: HTMLElement,
  candidates: string[],
): HTMLElement | null {
  const selector =
    'button, [role="button"], .d-button, .semi-button, .ant-btn, .weui-desktop-btn, a[class*="btn"], span[class*="btn"]';
  const buttons = queryAllDeep<HTMLElement>(selector, modal).filter((b) => isElementVisible(b));
  const targets = candidates.map((c) => normalizeText(c)).filter(Boolean);

  // Exact match pass first
  for (const target of targets) {
    for (const btn of buttons) {
      const txt = normalizeText(btn.textContent);
      if (!txt || isForbiddenPublishText(txt)) continue;
      if (/取消|关闭|返回|算了/.test(txt)) continue;
      if (txt === target) return btn;
    }
  }
  // Concise substring pass
  for (const target of targets) {
    for (const btn of buttons) {
      const txt = normalizeText(btn.textContent);
      if (!txt || isForbiddenPublishText(txt)) continue;
      if (/取消|关闭|返回|算了/.test(txt)) continue;
      if (txt.includes(target) && txt.length <= target.length + 6) return btn;
    }
  }
  return null;
}

function isButtonDisabled(btn: HTMLElement): boolean {
  if ((btn as HTMLButtonElement).disabled) return true;
  if (btn.getAttribute("aria-disabled") === "true") return true;
  const cls = typeof btn.className === "string" ? btn.className : "";
  return /(^|\s|[-_])disabled(\s|$)/.test(cls);
}

async function handleOriginalDeclarationModal(
  modal: HTMLElement,
  doc: Document,
  opts: {
    originalCategory?: string;
    rowContainer?: HTMLElement | null;
    toggleEl?: HTMLElement | null;
    alreadyDeclaredTexts: string[];
  },
): Promise<{ confirmed: boolean; notes: string[]; reason?: string }> {
  const notes: string[] = [];

  // Give Vue 3 / React transitions a moment to finish mounting modal children
  await sleep(isDomEngineFastMode() ? 15 : 150);

  // 1. Optional originalCategory selection (e.g. WeChat Channels)
  if (opts.originalCategory) {
    let categoryPicked = false;
    const selectEl = queryDeep<HTMLSelectElement>("select", modal);
    if (selectEl) {
      const opt = Array.from(selectEl.options).find(
        (o) =>
          normalizeText(o.textContent) === opts.originalCategory ||
          normalizeText(o.textContent).includes(opts.originalCategory!),
      );
      if (opt) {
        selectEl.value = opt.value;
        selectEl.dispatchEvent(new Event("input", { bubbles: true }));
        selectEl.dispatchEvent(new Event("change", { bubbles: true }));
        categoryPicked = true;
      }
    }

    if (!categoryPicked) {
      const dropdownTrigger = queryDeep<HTMLElement>(
        '[role="combobox"], [class*="select"], [class*="dropdown"]',
        modal,
      );
      if (dropdownTrigger && isElementVisible(dropdownTrigger)) {
        const dropRes = await selectDropdownOption(
          dropdownTrigger,
          [opts.originalCategory],
          { root: doc, timeoutMs: 300 },
        );
        categoryPicked = dropRes.allMatched;
      }
    }

    if (!categoryPicked) {
      const direct = clickByText([opts.originalCategory], {
        root: modal,
        selector: 'li, [role="option"], label, button, span',
        exact: false,
      });
      categoryPicked = Boolean(direct);
    }

    notes.push(
      categoryPicked
        ? `类型:${opts.originalCategory}`
        : `未匹配类型:${opts.originalCategory}`,
    );
  }

  // Snapshot confirm button state BEFORE clicking agreement checkbox (unlocking it is ground-truth proof!)
  const preConfirmBtn = findModalButton(modal, ORIGINAL_CONFIRM_TEXTS);
  const wasConfirmDisabled = preConfirmBtn ? isButtonDisabled(preConfirmBtn) : false;

  // 2. Locate and check agreement checkbox (async Vue 3 nextTick-safe; NEVER double-click synchronously!)
  let agreeEl: HTMLElement | null = findInputByLabel(
    ORIGINAL_AGREE_KEYWORDS,
    TOGGLE_CONTROL_SELECTOR,
    modal,
  );
  if (!agreeEl || !isControlOrWrapperVisible(agreeEl)) {
    const candidates = queryAllDeep<HTMLElement>(
      '.d-checkbox, .d-checkbox-main, .d-checkbox-simulator, .semi-checkbox, .ant-checkbox, .weui-desktop-form__check, [role="checkbox"], input[type="checkbox"]',
      modal,
    );
    agreeEl =
      candidates.find((c) => isElementVisible(c)) ??
      candidates.find((c) => isControlOrWrapperVisible(c)) ??
      null;
  }

  if (agreeEl) {
    let agreed = await toggleControlAsync(agreeEl, true, { waitMs: 140 });

    // Ground-truth check: did the confirm button unlock from disabled -> enabled?
    const midConfirmBtn = findModalButton(modal, ORIGINAL_CONFIRM_TEXTS);
    if (!agreed && midConfirmBtn && wasConfirmDisabled && !isButtonDisabled(midConfirmBtn)) {
      agreed = true;
    }

    // Single label-text fallback ONLY if checkbox is still unchecked AND confirm button is still disabled
    if (!agreed && (!midConfirmBtn || isButtonDisabled(midConfirmBtn))) {
      const clickedLabel = clickByText(ORIGINAL_AGREE_KEYWORDS, {
        root: modal,
        selector: 'label, .d-checkbox-label, span, p, div',
        exact: false,
      });
      if (clickedLabel) {
        await sleep(isDomEngineFastMode() ? 20 : 140);
        const afterConfirmBtn = findModalButton(modal, ORIGINAL_CONFIRM_TEXTS);
        agreed =
          isToggleControlChecked(agreeEl) ||
          Boolean(afterConfirmBtn && wasConfirmDisabled && !isButtonDisabled(afterConfirmBtn));
      }
    }

    if (!agreed) {
      const clues = collectDomClues(modal, {
        selectors: ['.d-checkbox', '.d-checkbox-simulator', 'input[type="checkbox"]', 'button', '.d-button'],
        maxItems: 6,
      });
      return {
        confirmed: false,
        notes,
        reason: `协议勾选框点击后未生效${clues ? ` [DOM线索: ${clues}]` : ""}`,
      };
    }
    notes.push("已勾选协议");
    await humanDelay(50, 100);
  }

  // 3. Locate and click confirm button (strictly guarded against publish buttons & disabled state)
  const confirmBtn = findModalButton(modal, ORIGINAL_CONFIRM_TEXTS);
  if (!confirmBtn) {
    const clues = collectDomClues(modal, { selectors: ['button', '.d-button', '[role="button"]'], maxItems: 5 });
    return {
      confirmed: false,
      notes,
      reason: `未找到弹窗确认按钮${clues ? ` [DOM线索: ${clues}]` : ""}`,
    };
  }

  if (isButtonDisabled(confirmBtn)) {
    return {
      confirmed: false,
      notes,
      reason: `确认按钮「${normalizeText(confirmBtn.textContent)}」处于禁用状态`,
    };
  }

  confirmBtn.click();
  await sleep(isDomEngineFastMode() ? 30 : 260);

  const modalClosed = !modal.isConnected || !isElementVisible(modal);
  const rowDeclared = rowHasDeclaredState(opts.rowContainer ?? null, opts.alreadyDeclaredTexts);
  const toggleChecked = opts.toggleEl ? isToggleControlChecked(opts.toggleEl) : false;

  if (modalClosed || rowDeclared || toggleChecked) {
    notes.push("已确认提交声明");
    return { confirmed: true, notes };
  }

  return {
    confirmed: false,
    notes,
    reason: "点击确认按钮后弹窗未关闭且未检测到已声明状态",
  };
}

/**
 * Battle-tested Original Declaration (`原创声明` / `声明原创` / `原创保护`) automation across
 * Xiaohongshu, Douyin, WeChat Channels, and Kuaishou:
 * - Step A: Searches styled switches (`.d-switch`, `.semi-switch`, `.ant-switch`, `.el-switch`,
 *   `.ks-switch`, `.weui-desktop-switch`), ARIA switches/checkboxes, AND CSS-hidden native checkboxes
 *   inside visible wrappers.
 * - Step B: Detects row action buttons (`去声明`, `声明原创`, `申请原创`, `开启原创`, `去开启`)
 *   and already-declared states (`已声明`, `已开启`, `取消声明`).
 * - Step C: Automatically completes popped-up Original Declaration Confirmation Modals
 *   (optional `originalCategory` + agreement checkbox + confirm button, strictly guarded against publish buttons).
 * - Step D: Honestly re-verifies final state and returns `warning` if verification fails — NEVER fakes `success`.
 */
export async function fillOriginalDeclaration(
  opts: OriginalDeclarationOptions,
): Promise<StepCallbackReturn> {
  const { platform, ctx, desiredState } = opts;
  const doc = getRootDocument(ctx);

  if (!ctx.options.fillOriginal) {
    return { status: "skipped", message: "已跳过原创声明" };
  }

  const labelKeywords = opts.labelKeywords ?? ["原创声明", "声明原创", "原创保护", "原创"];
  const actionButtonTexts = opts.actionButtonTexts ?? [
    "去声明",
    "声明原创",
    "申请原创",
    "开启原创",
    "去开启",
  ];
  const alreadyDeclaredTexts = opts.alreadyDeclaredTexts ?? [
    "已声明原创",
    "已声明",
    "已开启原创",
    "已开启",
    "取消声明",
    "撤销声明",
  ];
  const platformLabel = opts.platformLabel ?? labelKeywords[0] ?? "原创声明";
  const modalTimeoutMs = isDomEngineFastMode() ? 60 : 650;

  const rowContainer = findOriginalRowContainer(doc, labelKeywords);

  let toggleMatch: ElementMatch<HTMLElement> | null = null;
  let actionBtnMatch: ElementMatch<HTMLElement> | null = null;

  // Step A0: Respect explicit custom `original` selector first (could be a toggle OR an action button!)
  const customOnly = resolveFieldSelectors(platform, "original", [], ctx.customSelectors);
  if (customOnly.length > 0) {
    const customFound = await findVisibleOrWrappedControl<HTMLElement>(customOnly, doc, 250);
    if (customFound) {
      if (isToggleLikeElement(customFound.element)) {
        toggleMatch = customFound;
      } else {
        actionBtnMatch = customFound;
      }
    }
  }

  // Step A1: Search styled switches & hidden native checkboxes inside `[class*="original"]`
  if (!toggleMatch && !actionBtnMatch) {
    const defaultToggleSelectors = [
      ...(opts.defaultSelectors ?? []),
      '[class*="original"] .d-switch',
      '[class*="original"] .semi-switch',
      '[class*="original"] .ant-switch',
      '[class*="original"] .el-switch',
      '[class*="original"] .ks-switch',
      '[class*="original"] .weui-desktop-switch',
      '[class*="original"] .weui-desktop-form__check',
      '[class*="original"] [role="switch"]',
      '[class*="original"] [role="checkbox"]',
      '[class*="original-switch"]',
      '[class*="original"] input[type="checkbox"]',
      '[class*="original"] [class*="switch"]',
      '[class*="original"] [class*="checkbox"]',
    ];
    toggleMatch = await findVisibleOrWrappedControl<HTMLElement>(
      defaultToggleSelectors,
      doc,
      200,
    );
  }

  // Step A2: Semantic lookup inside the detected "原创声明" row container first
  if (!toggleMatch && !actionBtnMatch && rowContainer) {
    const inRow = queryAllDeep<HTMLElement>(TOGGLE_CONTROL_SELECTOR, rowContainer);
    const picked =
      inRow.find((el) => isElementVisible(el)) ??
      inRow.find((el) => isControlOrWrapperVisible(el)) ??
      null;
    if (picked) {
      toggleMatch = { element: picked, selector: `row:${labelKeywords[0]}` };
    }
  }

  // Step B1: Check already-declared status or action button ("去声明" / "声明原创") inside rowContainer
  // BEFORE falling back to whole-document label search (prevents stealing unrelated checkboxes!).
  const searchBtnTexts = desiredState
    ? actionButtonTexts
    : ["取消声明", "撤销声明", "关闭原创"];

  const findActionInRoot = (root: QueryRoot): HTMLElement | null => {
    const clickable = queryAllDeep<HTMLElement>(
      'button, a, [role="button"], .d-button, .semi-button, .ant-btn, .weui-desktop-btn, span[class*="btn"], span[class*="link"], span[class*="action"], div[class*="btn"]',
      root,
    ).filter((el) => isElementVisible(el));

    for (const target of searchBtnTexts) {
      const exact = clickable.find((el) => {
        const txt = normalizeText(el.textContent);
        return txt === target && !isForbiddenPublishText(txt);
      });
      if (exact) return exact;
    }
    for (const target of searchBtnTexts) {
      const partial = clickable.find((el) => {
        const txt = normalizeText(el.textContent);
        return (
          txt.includes(target) &&
          txt.length <= target.length + 6 &&
          !isForbiddenPublishText(txt)
        );
      });
      if (partial) return partial;
    }
    return null;
  };

  if (!toggleMatch && !actionBtnMatch && rowContainer) {
    if (desiredState && rowHasDeclaredState(rowContainer, alreadyDeclaredTexts)) {
      return {
        status: "success",
        message: `「${platformLabel}」已处于声明状态`,
        selectorUsed: "row:declared",
      };
    }

    const rowActionBtn = findActionInRoot(rowContainer);
    if (rowActionBtn) {
      actionBtnMatch = {
        element: rowActionBtn,
        selector: `row-action:${normalizeText(rowActionBtn.textContent)}`,
      };
    }
  }

  // Step A3: Whole-document semantic label lookup (only if rowContainer didn't resolve an action/toggle)
  if (!toggleMatch && !actionBtnMatch) {
    const byLabel = findInputByLabel(labelKeywords, TOGGLE_CONTROL_SELECTOR, doc);
    if (
      byLabel &&
      isControlOrWrapperVisible(byLabel) &&
      (!rowContainer || rowContainer.contains(byLabel))
    ) {
      toggleMatch = { element: byLabel, selector: `label:${labelKeywords[0]}` };
    }
  }

  // Step B2: Broader `[class*="original"]` / unambiguous global action button lookup
  if (!toggleMatch && !actionBtnMatch) {
    const origContainers = queryAllDeep<HTMLElement>('[class*="original"]', doc).filter((c) =>
      isElementVisible(c),
    );
    for (const container of origContainers) {
      const btn = findActionInRoot(container);
      if (btn) {
        actionBtnMatch = {
          element: btn,
          selector: `[class*="original"] action:${normalizeText(btn.textContent)}`,
        };
        break;
      }
    }

    // Last-resort global match for unambiguous "去声明" / "申请原创"
    if (!actionBtnMatch && desiredState) {
      const unambiguous = queryAllDeep<HTMLElement>(
        'button, a, [role="button"], .d-button',
        doc,
      ).find((el) => {
        if (!isElementVisible(el)) return false;
        const txt = normalizeText(el.textContent);
        return (
          (txt === "去声明" || txt === "申请原创" || txt === "开启原创") &&
          !isForbiddenPublishText(txt)
        );
      });
      if (unambiguous) {
        actionBtnMatch = {
          element: unambiguous,
          selector: `action:${normalizeText(unambiguous.textContent)}`,
        };
      }
    }
  }

  // Step C & D: Execute Toggle Flow
  if (toggleMatch) {
    const el = toggleMatch.element;
    const alreadyMatches = isToggleControlChecked(el) === desiredState;
    if (alreadyMatches) {
      return {
        status: "success",
        message: desiredState ? `「${platformLabel}」已开启` : `「${platformLabel}」已关闭`,
        selectorUsed: toggleMatch.selector,
      };
    }

    const modalsBefore = new Set(findVisibleModals(doc));
    const toggled = await toggleControlAsync(el, desiredState, { waitMs: 120 });

    if (!desiredState) {
      await humanDelay(40, 80);
      if (toggled || !isToggleControlChecked(el)) {
        return {
          status: "success",
          message: `已关闭「${platformLabel}」`,
          selectorUsed: toggleMatch.selector,
        };
      }
      return {
        status: "warning",
        message: `点击「${platformLabel}」控件后未能关闭，请手动确认（或在设置中配置 ${platform}.original 选择器）`,
        selectorUsed: toggleMatch.selector,
      };
    }

    // desiredState === true: check if an Original Declaration confirmation modal opened!
    await humanDelay(50, 110);
    const modal = await waitForOriginalModal(doc, modalsBefore, modalTimeoutMs);
    if (modal) {
      const modalRes = await handleOriginalDeclarationModal(modal, doc, {
        originalCategory: opts.originalCategory,
        rowContainer,
        toggleEl: el,
        alreadyDeclaredTexts,
      });
      if (modalRes.confirmed) {
        return {
          status: "success",
          message: `已完成「${platformLabel}」弹窗确认（${modalRes.notes.join("、")}）`,
          selectorUsed: toggleMatch.selector,
        };
      }
      return {
        status: "warning",
        message: `已打开「${platformLabel}」弹窗但自动确认未生效（${modalRes.reason ?? modalRes.notes.join("、")}），请手动完成声明`,
        selectorUsed: toggleMatch.selector,
      };
    }

    // No modal appeared -> strictly re-verify switch/checkbox or row declared state!
    const verified =
      (toggled && isToggleControlChecked(el)) ||
      isToggleControlChecked(el) ||
      rowHasDeclaredState(rowContainer, alreadyDeclaredTexts);

    if (verified) {
      return {
        status: "success",
        message: `已开启「${platformLabel}」`,
        selectorUsed: toggleMatch.selector,
      };
    }

    return {
      status: "warning",
      message: `已点击「${platformLabel}」控件但未检测到勾选生效，请手动确认（或在设置中配置 ${platform}.original 自定义选择器）`,
      selectorUsed: toggleMatch.selector,
    };
  }

  // Step C & D: Execute Action Button Flow (e.g. Xiaohongshu 「去声明」 -> Modal -> 「声明原创」)
  if (actionBtnMatch) {
    const btn = actionBtnMatch.element;
    const btnText = normalizeText(btn.textContent) || "去声明";

    if (!desiredState) {
      btn.click();
      await humanDelay(60, 120);
      return {
        status: "success",
        message: `已点击「${btnText}」`,
        selectorUsed: actionBtnMatch.selector,
      };
    }

    const modalsBefore = new Set(findVisibleModals(doc));
    try {
      btn.scrollIntoView?.({ block: "center", behavior: "instant" as ScrollBehavior });
    } catch {
      // ignore in jsdom
    }
    btn.click();

    await humanDelay(60, 120);
    const modal = await waitForOriginalModal(doc, modalsBefore, modalTimeoutMs);
    if (modal) {
      const modalRes = await handleOriginalDeclarationModal(modal, doc, {
        originalCategory: opts.originalCategory,
        rowContainer,
        alreadyDeclaredTexts,
      });
      if (modalRes.confirmed) {
        return {
          status: "success",
          message: `已通过「${btnText}」完成原创声明（${modalRes.notes.join("、")}）`,
          selectorUsed: actionBtnMatch.selector,
        };
      }
      return {
        status: "warning",
        message: `点击「${btnText}」打开弹窗后自动确认未生效（${modalRes.reason ?? modalRes.notes.join("、")}），请手动确认`,
        selectorUsed: actionBtnMatch.selector,
      };
    }

    // No modal appeared -> check if row immediately transitioned to declared state
    if (rowHasDeclaredState(rowContainer, alreadyDeclaredTexts)) {
      return {
        status: "success",
        message: `已通过「${btnText}」开启「${platformLabel}」`,
        selectorUsed: actionBtnMatch.selector,
      };
    }

    return {
      status: "warning",
      message: `点击「${btnText}」后未检测到原创声明弹窗或已声明状态，请手动检查（或在设置中配置 ${platform}.original 选择器）`,
      selectorUsed: actionBtnMatch.selector,
    };
  }

  if (!desiredState && rowContainer && !rowHasDeclaredState(rowContainer, alreadyDeclaredTexts)) {
    return {
      status: "success",
      message: `「${platformLabel}」当前未声明`,
      selectorUsed: `row:undeclared`,
    };
  }

  if (opts.whenMissing) {
    return { status: opts.whenMissing.status, message: opts.whenMissing.message };
  }
  return {
    status: "warning",
    message: `未找到「${platformLabel}」开关或「去声明」入口（可在设置中配置 ${platform}.original 自定义选择器）`,
  };
}

export const VISIBILITY_LABEL_MAP: Record<"public" | "friends" | "private", string[]> = {
  public: ["公开", "所有人可见", "公开可见", "所有人"],
  friends: ["互相关注朋友可见", "仅互关朋友可见", "互关朋友可见", "朋友可见", "好友可见", "互关可见"],
  private: ["仅自己可见", "私密", "仅自己", "自己可见"],
};

export async function fillVisibilitySetting(opts: {
  platform: PlatformId;
  visibility: "public" | "friends" | "private";
  customSelectors?: Record<string, string>;
  defaultSelectors?: string[];
  doc: Document;
}): Promise<{ ok: boolean; matchedText?: string; selectorUsed?: string }> {
  const { platform, visibility, customSelectors, defaultSelectors = [], doc } = opts;
  const candidates = VISIBILITY_LABEL_MAP[visibility];

  // 1. Check custom or explicit visibility selector
  const selectors = resolveFieldSelectors(
    platform,
    "visibility",
    [
      ...defaultSelectors,
      '[class*="visibility"]',
      '[class*="permission"]',
      '[class*="privacy"]',
    ],
    customSelectors,
  );

  for (const sel of selectors) {
    const container = queryDeep<HTMLElement>(sel, doc);
    if (!container || !isElementVisible(container)) continue;

    if (container.tagName === "SELECT") {
      const selectEl = container as HTMLSelectElement;
      const opt = Array.from(selectEl.options).find((o) =>
        candidates.some((c) => normalizeText(o.textContent).includes(c)),
      );
      if (opt) {
        selectEl.value = opt.value;
        selectEl.dispatchEvent(new Event("change", { bubbles: true }));
        return { ok: true, matchedText: normalizeText(opt.textContent), selectorUsed: sel };
      }
    }

    // Try clicking radio/label inside container
    const clicked = clickByText(candidates, { root: container, exact: false });
    if (clicked) {
      return { ok: true, matchedText: normalizeText(clicked.textContent), selectorUsed: sel };
    }

    // Otherwise try opening it as a dropdown trigger
    const res = await selectDropdownOption(container, [candidates[0]], {
      root: doc,
      timeoutMs: 300,
    });
    if (res.allMatched) {
      return { ok: true, matchedText: res.matched[0], selectorUsed: sel };
    }
  }

  // 2. Fallback: find container near label "谁可以看" / "可见范围" / "观看权限"
  const dropdownOrRadio = findInputByLabel(
    ["谁可以看", "可见范围", "公开范围", "观看权限", "权限设置"],
    'select, [role="combobox"], [class*="select"], [role="radiogroup"]',
    doc,
  );
  if (dropdownOrRadio) {
    if (dropdownOrRadio.tagName === "SELECT") {
      const selectEl = dropdownOrRadio as HTMLSelectElement;
      const opt = Array.from(selectEl.options).find((o) =>
        candidates.some((c) => normalizeText(o.textContent).includes(c)),
      );
      if (opt) {
        selectEl.value = opt.value;
        selectEl.dispatchEvent(new Event("change", { bubbles: true }));
        return { ok: true, matchedText: normalizeText(opt.textContent), selectorUsed: "label:visibility" };
      }
    } else {
      const inGroup = clickByText(candidates, { root: dropdownOrRadio, exact: false });
      if (inGroup) {
        return { ok: true, matchedText: normalizeText(inGroup.textContent), selectorUsed: "label:visibility" };
      }
      for (const candidate of candidates) {
        const res = await selectDropdownOption(dropdownOrRadio, [candidate], {
          root: doc,
          timeoutMs: 220,
        });
        if (res.allMatched) {
          return { ok: true, matchedText: candidate, selectorUsed: "label:visibility" };
        }
      }
    }
  }

  // 3. Direct radio / label text match on page
  const directClick = clickByText(candidates, {
    root: doc,
    selector: 'label, [role="radio"], [role="option"], button, span[class*="radio"]',
    exact: false,
  });
  if (directClick) {
    return {
      ok: true,
      matchedText: normalizeText(directClick.textContent),
      selectorUsed: `text:${candidates[0]}`,
    };
  }

  return { ok: false };
}

export async function fillChaptersSection(opts: {
  platform: PlatformId;
  ctx: FillContext;
  chapters: Chapter[];
  chaptersText: string;
  enabled: boolean;
  sectionTriggerTexts: string[];
  addRowButtonTexts?: string[];
  defaultContainerSelectors?: string[];
}): Promise<StepCallbackReturn> {
  const {
    platform,
    ctx,
    chapters,
    chaptersText,
    enabled,
    sectionTriggerTexts,
    addRowButtonTexts = [
      "添加章节",
      "新增章节",
      "添加看点",
      "新增看点",
      "添加重点",
      "标记重点",
      "添加分段",
      "+ 添加",
      "添加",
    ],
    defaultContainerSelectors = [
      '[class*="chapter-list"]',
      '[class*="chapter-editor"]',
      '[class*="chapter-section"]',
      '[class*="video-chapter"]',
      '[class*="chapter"]',
      '[class*="section-point"]',
      '[class*="keyframe"]',
      '[class*="mark-point"]',
      '[data-testid*="chapter"]',
    ],
  } = opts;

  const doc = getRootDocument(ctx);

  if (!ctx.options.fillChapters) {
    return { status: "skipped", message: "已跳过章节看点填充" };
  }

  if (!enabled || chapters.length === 0) {
    return { status: "skipped", message: "未配置章节看点数据" };
  }

  const containerSelectors = resolveFieldSelectors(
    platform,
    "chapters",
    defaultContainerSelectors,
    ctx.customSelectors,
  );

  // Try locating existing chapter container first
  let containerMatch = await waitForElementWithSelector<HTMLElement>(containerSelectors, {
    root: doc,
    timeoutMs: 180,
    visibleOnly: true,
  });

  const makeTimeQuery = (root: Document | HTMLElement) =>
    queryAllDeep<HTMLInputElement>(
      'input[data-field="time"], input[name*="time"], input[class*="chapter-time"], input[class*="time-input"], input[class*="timestamp"], input[placeholder*="00:00"], input[placeholder*="开始时间"], input[placeholder*="时间点"], input[placeholder*="分:秒"], input[placeholder*="时间"]',
      root,
    ).filter(
      (el) =>
        isElementVisible(el) &&
        el.type !== "hidden" &&
        el.type !== "checkbox" &&
        el.type !== "radio",
    );

  const makeTitleQuery = (root: Document | HTMLElement, scoped: boolean) =>
    queryAllDeep<HTMLInputElement | HTMLTextAreaElement>(
      scoped
        ? 'input[data-field="title"], input[name*="chapter"], input[class*="chapter-title"], input[placeholder*="看点标题"], input[placeholder*="章节标题"], input[placeholder*="章节名称"], input[placeholder*="重点内容"], input[placeholder*="看点内容"], input[placeholder*="分段标题"], input[placeholder*="请输入标题"], input[placeholder*="输入章节"], input[placeholder*="标题"], input[placeholder*="章节"], textarea[placeholder*="章节"], textarea[placeholder*="标题"]'
        : 'input[data-field="title"], input[name*="chapter"], input[class*="chapter-title"], input[placeholder*="看点标题"], input[placeholder*="章节标题"], input[placeholder*="章节名称"], input[placeholder*="重点内容"], input[placeholder*="看点内容"], input[placeholder*="分段标题"], textarea[placeholder*="章节"]',
      root,
    ).filter(
      (el) =>
        isElementVisible(el) &&
        (el.tagName === "TEXTAREA" ||
          ((el as HTMLInputElement).type !== "hidden" &&
            (el as HTMLInputElement).type !== "checkbox" &&
            (el as HTMLInputElement).type !== "radio")),
    );

  // Supports chapter UIs with split minute/second inputs (e.g. [MM] : [SS] + [title]) inside a row
  const querySplitChapterRows = (
    root: Document | HTMLElement,
  ): Array<{
    minInput: HTMLInputElement;
    secInput: HTMLInputElement;
    titleInput: HTMLInputElement | HTMLTextAreaElement;
  }> => {
    const matchedRows = queryAllDeep<HTMLElement>(
      '[class*="chapter-item"], [class*="chapter-row"], [class*="mark-item"], [class*="point-item"], li',
      root,
    ).filter((r) => isElementVisible(r));
    // Keep only leaf row containers (prevents wrapper `.chapter-items` from matching as a fake row!)
    const rows = matchedRows.filter(
      (r) => !matchedRows.some((other) => other !== r && r.contains(other)),
    );

    const results: Array<{
      minInput: HTMLInputElement;
      secInput: HTMLInputElement;
      titleInput: HTMLInputElement | HTMLTextAreaElement;
    }> = [];

    for (const row of rows) {
      const inputs = queryAllDeep<HTMLInputElement | HTMLTextAreaElement>(
        'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="file"]), textarea',
        row,
      ).filter((el) => isElementVisible(el));
      if (inputs.length >= 3 && inputs[0].tagName === "INPUT" && inputs[1].tagName === "INPUT") {
        results.push({
          minInput: inputs[0] as HTMLInputElement,
          secInput: inputs[1] as HTMLInputElement,
          titleInput: inputs[2],
        });
      }
    }
    return results;
  };

  const findAddButtonIn = (root: Document | HTMLElement): HTMLElement | null => {
    const explicit = queryAllDeep<HTMLElement>(
      'button[class*="add-chapter"], button[class*="chapter-add"], [data-action="add-chapter"], [class*="add-chapter-btn"], [class*="add-btn"]',
      root,
    ).find((el) => isElementVisible(el));
    if (explicit) return explicit;
    return null;
  };

  const hasVisibleAddBtnIn = (root: HTMLElement | null | undefined): boolean => {
    if (!root) return false;
    if (findAddButtonIn(root)) return true;
    return queryAllDeep<HTMLElement>('button, [role="button"], .d-button, a, span[class*="add"]', root).some(
      (b) =>
        isElementVisible(b) &&
        addRowButtonTexts.some((t) => normalizeText(b.textContent).includes(t)),
    );
  };

  const hasAnyEditorInputsIn = (root: Document | HTMLElement, scoped: boolean): boolean =>
    (makeTimeQuery(root).length > 0 && makeTitleQuery(root, scoped).length > 0) ||
    querySplitChapterRows(root).length > 0;

  const initialRoot: Document | HTMLElement = containerMatch?.element ?? doc;
  const initiallyReady =
    hasAnyEditorInputsIn(initialRoot, Boolean(containerMatch)) ||
    hasVisibleAddBtnIn(containerMatch?.element);

  let openedModal: HTMLElement | null = null;
  const modalsBefore = new Set(findVisibleModals(doc));

  // Only click/toggle section trigger when chapter editor UI is not already revealed
  if (!initiallyReady) {
    let triggered = false;

    // 1. If a collapsed chapter row was matched (e.g. Xiaohongshu `[class*="chapter"]`),
    // click an interactive button/link/switch INSIDE it first!
    if (containerMatch?.element) {
      const rowEl = containerMatch.element;
      const rowAction = clickByText(
        [...sectionTriggerTexts, "去添加", "去设置", "设置", "编辑", "管理", "添加"],
        {
          root: rowEl,
          selector: 'button, [role="button"], .d-button, a, span[class*="btn"], div[class*="btn"]',
          exact: false,
        },
      );
      if (rowAction) {
        triggered = true;
      } else {
        const rowSwitch = queryAllDeep<HTMLElement>(TOGGLE_CONTROL_SELECTOR, rowEl).find((el) =>
          isControlOrWrapperVisible(el),
        );
        if (rowSwitch) {
          await toggleControlAsync(rowSwitch, true, { waitMs: 120 });
          triggered = true;
        }
      }
    }

    // 2. Otherwise try explicit section trigger button/tab across the document
    if (!triggered) {
      const clickedTrigger = clickByText(sectionTriggerTexts, {
        root: doc,
        selector:
          'button, [role="button"], [role="tab"], .d-button, div[class*="chapter"] button, div[class*="tab"]',
        exact: false,
      });
      if (clickedTrigger) {
        triggered = true;
      } else {
        const chapterToggle = findInputByLabel(sectionTriggerTexts, TOGGLE_CONTROL_SELECTOR, doc);
        if (chapterToggle && isControlOrWrapperVisible(chapterToggle)) {
          await toggleControlAsync(chapterToggle, true, { waitMs: 120 });
          triggered = true;
        } else {
          const fallbackClick = clickByText(sectionTriggerTexts, {
            root: doc,
            selector: 'label, span, div[class*="chapter"]',
            exact: false,
          });
          if (fallbackClick) {
            triggered = true;
          }
        }
      }
    }

    if (triggered) {
      // Wait for either a Teleported Modal/Drawer OR inline chapter inputs to mount!
      const waitDeadline = Date.now() + (isDomEngineFastMode() ? 90 : 750);
      while (Date.now() < waitDeadline) {
        openedModal = findNewlyOpenedModal(doc, modalsBefore);
        if (openedModal) break;
        if (containerMatch && hasAnyEditorInputsIn(containerMatch.element, true)) break;
        if (hasAnyEditorInputsIn(doc, false)) break;
        await sleep(isDomEngineFastMode() ? 15 : 70);
      }
      if (!openedModal) {
        openedModal = findNewlyOpenedModal(doc, modalsBefore);
      }
      if (!openedModal && !containerMatch) {
        containerMatch = await waitForElementWithSelector<HTMLElement>(containerSelectors, {
          root: doc,
          timeoutMs: isDomEngineFastMode() ? 60 : 350,
          visibleOnly: true,
        });
      }
    }
  }

  // Choose the best searchRoot:
  // CRITICAL: if a Teleported Modal/Drawer opened, search INSIDE that modal; never stay stuck in a tiny collapsed row!
  let searchRoot: Document | HTMLElement = openedModal ?? containerMatch?.element ?? doc;
  let isScoped = Boolean(openedModal || containerMatch);

  if (
    !openedModal &&
    containerMatch &&
    !hasAnyEditorInputsIn(containerMatch.element, true) &&
    !hasVisibleAddBtnIn(containerMatch.element)
  ) {
    // Expand search beyond the collapsed trigger row!
    searchRoot = doc;
    isScoped = false;
  }

  const queryTimeInputs = () => makeTimeQuery(searchRoot);
  const queryTitleInputs = () => makeTitleQuery(searchRoot, isScoped);
  const findAddButton = () => findAddButtonIn(searchRoot);

  const hasInputsInitially = hasAnyEditorInputsIn(searchRoot, isScoped);
  const hasAddBtnInitially =
    Boolean(findAddButton()) ||
    (searchRoot instanceof HTMLElement && hasVisibleAddBtnIn(searchRoot));

  if (!containerMatch && !openedModal && !hasInputsInitially && !hasAddBtnInitially) {
    return {
      status: "warning",
      message: `未检测到章节/分段看点编辑区（通常需先上传视频解锁）。可手动复制以下时间轴：\n${chaptersText}`,
    };
  }

  const parseMinSec = (timeStr: string): { mm: string; ss: string } => {
    const parts = timeStr.trim().split(":").map((p) => p.trim());
    if (parts.length === 3) {
      const totalMins = (parseInt(parts[0], 10) || 0) * 60 + (parseInt(parts[1], 10) || 0);
      return { mm: String(totalMins).padStart(2, "0"), ss: (parts[2] || "00").padStart(2, "0") };
    }
    return {
      mm: (parts[0] || "00").padStart(2, "0"),
      ss: (parts[1] || "00").padStart(2, "0"),
    };
  };

  let filledCount = 0;

  for (let i = 0; i < chapters.length; i++) {
    let timeInputs = queryTimeInputs();
    let titleInputs = queryTitleInputs();
    let splitRows = timeInputs.length === 0 ? querySplitChapterRows(searchRoot) : [];

    const hasRow =
      (timeInputs.length > i && titleInputs.length > i) || splitRows.length > i;

    if (!hasRow) {
      const loopModalsBefore = !openedModal ? new Set(findVisibleModals(doc)) : null;
      const addBtn = findAddButton();
      if (addBtn) {
        addBtn.click();
      } else {
        clickByText(addRowButtonTexts, {
          root: searchRoot,
          selector: 'button, [role="button"], .d-button, a, span[class*="add"], div[class*="add"]',
          exact: false,
        });
      }
      await humanDelay(60, 120);

      // If clicking "添加章节" opened a Teleported Modal/Drawer on document.body, switch searchRoot into it!
      if (!openedModal && loopModalsBefore) {
        const newlyOpened = findNewlyOpenedModal(doc, loopModalsBefore);
        if (newlyOpened) {
          openedModal = newlyOpened;
          searchRoot = newlyOpened;
          isScoped = true;
          timeInputs = queryTimeInputs();
          titleInputs = queryTitleInputs();
          splitRows = timeInputs.length === 0 ? querySplitChapterRows(searchRoot) : [];

          // If the freshly opened modal starts empty, click its inner "+ 添加章节" button now
          if (
            !(timeInputs.length > i && titleInputs.length > i) &&
            splitRows.length <= i
          ) {
            const innerAddBtn = findAddButton();
            if (innerAddBtn) {
              innerAddBtn.click();
            } else {
              clickByText(addRowButtonTexts, {
                root: searchRoot,
                selector:
                  'button, [role="button"], .d-button, a, span[class*="add"], div[class*="add"]',
                exact: false,
              });
            }
            await humanDelay(50, 100);
          }
        }
      }

      timeInputs = queryTimeInputs();
      titleInputs = queryTitleInputs();
      splitRows = timeInputs.length === 0 ? querySplitChapterRows(searchRoot) : [];
    }

    if (timeInputs[i] && titleInputs[i]) {
      setNativeInputValue(timeInputs[i], chapters[i].time);
      await humanDelay(20, 50);
      setNativeInputValue(titleInputs[i], chapters[i].title);
      await humanDelay(20, 50);
      filledCount++;
    } else if (splitRows[i]) {
      const { mm, ss } = parseMinSec(chapters[i].time);
      setNativeInputValue(splitRows[i].minInput, mm);
      await humanDelay(15, 35);
      setNativeInputValue(splitRows[i].secInput, ss);
      await humanDelay(15, 35);
      setNativeInputValue(splitRows[i].titleInput, chapters[i].title);
      await humanDelay(20, 50);
      filledCount++;
    } else {
      break;
    }
  }

  // If chapters were filled inside an opened modal/drawer, click its Save/Confirm button automatically
  let modalSaved = false;
  if (filledCount > 0 && openedModal && openedModal.isConnected) {
    const saveBtn = findModalButton(openedModal, ["确定", "保存", "完成", "确认"]);
    if (saveBtn && !isButtonDisabled(saveBtn)) {
      saveBtn.click();
      await humanDelay(80, 150);
      modalSaved = true;
    }
  }

  if (filledCount === 0) {
    const clues = collectDomClues(openedModal ?? containerMatch?.element ?? doc, {
      selectors: ['input', 'textarea', 'button', '.d-button', '.d-switch', '[class*="chapter"]'],
      maxItems: 6,
    });
    return {
      status: "warning",
      message: `已打开章节区域但未找到时间戳/标题输入框（可能需先上传视频）${clues ? ` [DOM线索: ${clues}]` : ""}。可手动复制：\n${chaptersText}`,
      selectorUsed: openedModal ? "modal:chapters" : containerMatch?.selector,
    };
  }

  if (filledCount < chapters.length) {
    return {
      status: "warning",
      message: `已填充 ${filledCount}/${chapters.length} 个章节看点${modalSaved ? "并保存弹窗" : ""}，其余请参考：\n${chaptersText}`,
      selectorUsed: openedModal ? "modal:chapters" : containerMatch?.selector,
    };
  }

  return {
    status: "success",
    message: modalSaved
      ? `已填充 ${filledCount} 个章节看点并保存弹窗`
      : `已填充 ${filledCount} 个章节看点`,
    selectorUsed: openedModal ? "modal:chapters" : (containerMatch?.selector ?? "chapters"),
  };
}
