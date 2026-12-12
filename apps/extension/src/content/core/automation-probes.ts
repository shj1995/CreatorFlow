import { detectPlatformFromUrl, type PlatformId } from "@creatorflow/shared";
import type {
  OptInPublishResult,
  PageAutomationState,
  VideoUploadPhase,
} from "../../shared/messages";
import { isElementVisible, queryAllDeep, queryDeep, sleep, type QueryRoot } from "./dom-engine";

function normalizeText(value: string | null | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

const LOGIN_URL_PATTERNS = [
  /\/login\b/i,
  /\/signin\b/i,
  /passport\.bilibili\.com/i,
  /login\.weixin\.qq\.com/i,
  /id\.kuaishou\.com/i,
  /accounts\.douyin\.com/i,
  /sso\.douyin\.com/i,
];

const LOGIN_MODAL_SELECTORS = [
  ".bili-mini-login-wrapper",
  ".login-scan-box",
  '[class*="qrcode-login"]',
  '[class*="login-modal"]',
  '[class*="login-dialog"]',
  '[class*="login-box"]',
  '[class*="login-panel"]',
];

const LOGIN_TEXT_RE =
  /(扫码登录|微信扫码登录|短信登录|验证码登录|手机号登录|立即登录|登录后发布|账号登录|请先登录|登录过期|会话已过期)/;

const CAPTCHA_SELECTORS = [
  ".geetest_panel",
  ".geetest_box",
  ".geetest_popup_box",
  "#captcha-verify-image",
  ".captcha_verify_container",
  ".tcaptcha-transform",
  '[class*="secsdk-captcha"]',
  '[class*="captcha-modal"]',
  '[class*="captcha-dialog"]',
  '[class*="verify-modal"]',
  '[class*="slider-verify"]',
  '[class*="bili-verify"]',
  '[class*="kwai-captcha"]',
  'iframe[src*="captcha"]',
  'iframe[src*="tcaptcha"]',
  'iframe[src*="verify"]',
];

const CAPTCHA_TEXT_RE =
  /(请完成安全验证|向右拖动滑块|拖动下方滑块|请按顺序点击|安全验证|身份验证|人脸验证|图形验证码|短信验证码|获取验证码|扫码验证|为了您的账号安全)/;

/**
 * Active upload transfer signals — ALWAYS evaluated BEFORE any done/replace text
 * so containers like Bilibili `.file-item` ("已上传 35% 12.4MB/s 更换视频") are
 * NEVER misclassified as finished, while completed cards like "已上传 100%" or
 * "已上传 45.2MB" (without active transfer/processing signals) fall through to
 * strict platform readiness checks instead of deadlocking at 99%.
 */
const STRICT_STILL_TRANSFERRING_RE =
  /(正在上传|上传中|视频上传中|取消上传|暂停上传|继续上传|等待上传|排队上传|剩余\s*\d+|(?:\d+(?:\.\d+)?)\s*(?:GB|MB|KB|G|M|K|B)\/s)/i;

const UPLOADED_PERCENT_RE = /已上传\s*(\d{1,3}(?:\.\d+)?)\s*%/;

const UPLOADED_BYTE_RATIO_RE =
  /已上传\s*(\d+(?:\.\d+)?)\s*(GB|MB|KB|G|M|K|B)?(?![a-zA-Z])\s*\/\s*(\d+(?:\.\d+)?)\s*(GB|MB|KB|G|M|K|B)?(?![a-zA-Z])/i;

const PROCESSING_TEXT_RE =
  /(转码中|正在转码|等待转码|转码处理中|视频处理中|处理中|正在解析|解析中|视频解析中|校验中|审核预检中|封面生成中|正在生成封面|提取封面中|获取封面中|视频检测中|等待封面)/;

const UPLOAD_COMPLETE_TEXT_RE = /(上传完成|上传成功|视频上传成功|视频上传完成)/;

const VIDEO_REPLACE_ACTION_RE = /(重新上传|更换视频|替换视频)/;

const UPLOAD_FAILURE_TEXT_RE =
  /(视频上传失败|上传失败|转码失败|解析失败|视频校验失败|校验失败|文件损坏|视频格式不支持|格式不支持|视频过大|文件过大|超出大小|超过(?:大小|体积|时长|上传)?限制|上传中断|上传出错|重新上传失败|网络异常.*上传|上传.*网络异常)/;

const UPLOAD_FAILURE_ADVISORY_RE = /(如果|若|避免|防止|如遇)/;

const LOADING_CARD_TEXT_RE =
  /(加载中|生成中|提取中|获取中|上传中|转码中|处理中|解析中|等待.*上传)/;

const UNRELATED_PERCENT_RE = /(完播率|点赞率|互动率|比例|缩放|音量|透明度)/;

const SUCCESS_TEXT_RE =
  /(发布成功|投稿成功|发表成功|稿件投递成功|投稿完成|作品发布成功|笔记发布成功|定时发布成功|已提交审核|上传完成后自动投稿|自动投稿中)/;

const PUBLISH_ERROR_TEXT_RE =
  /(发布失败|投稿失败|发表失败|请填写标题|请输入稿件标题|请上传封面|请先上传封面|请添加主封面|封面不能为空|标题不能为空|请选择分区|至少选择一个分区|至少填写一个标签|账号存在异常|标签正在请求校验|视频还在上传|请先上传视频|字数超出|转载来源)/;

const PLATFORM_PUBLISH_LABELS: Record<PlatformId, string[]> = {
  bilibili: ["立即投稿"],
  douyin: ["发布", "发布视频", "发布作品"],
  xiaohongshu: ["发布", "发布笔记"],
  channels: ["发表", "立即发表"],
  kuaishou: ["发布", "发布作品"],
};

const FORM_FIELD_GUARD_SELECTOR =
  'input[placeholder*="标题"], input[placeholder*="概括"], #post-textarea, #work-description-edit, .input-editor, .zone-container';

const MODAL_OR_COVER_EXCLUDE_SELECTOR =
  '.edit-cover-dialog, .cover-editor, .d-modal, .ant-modal, .dy-creator-content-modal, [class*="payVideo"]';

const UPLOAD_PROGRESS_SELECTORS = [
  '[role="progressbar"]',
  ".el-progress",
  ".ant-progress",
  ".ant-progress-bg",
  ".semi-progress",
  ".d-progress",
  ".weui-desktop-progress",
  ".file-item",
  ".file-item-content-progress",
  ".upload-status-intro",
  ".upload-progress",
  '[class*="upload-progress"]',
  '[class*="upload-status"]',
  '[class*="upload-info"]',
  '[class*="upload-card"]',
  '[class*="video-upload"]',
  '[class*="video-card"]',
  '[class*="video-info"]',
  '[class*="progress-text"]',
  '[class*="progress-bar"]',
  '[class*="progress-wrap"]',
  '[class*="progress-inner"]',
  '[class*="progress-fill"]',
  '[class*="progress-"]',
  '[class*="_progress"]',
  '[class*="uploading"]',
  '[class*="_upload"]',
  '[class*="file-item"]',
  '[class*="item-status"]',
  '[class*="percent-"]',
  '[class*="_percent"]',
  '[class*="stage"]',
  '[class*="preview-status"]',
  '[class*="status-"]',
  '[class*="_status"]',
  ".finder-tag-wrap",
];

const UPLOAD_ERROR_SELECTORS = [
  ".ant-message-error",
  ".ant-message-warning",
  ".weui-desktop-tips",
  ".bcc-message",
  ".bili-message",
  ".bili-toast",
  ".semi-toast",
  ".d-toast",
  ".d-message",
  ".el-message--error",
  '[role="alert"]',
  '[class*="upload-fail"]',
  '[class*="upload-error"]',
  '[class*="error-tip"]',
  '[class*="error-msg"]',
  '[class*="fail"]',
  '[class*="file-item"]',
  '[class*="upload-status"]',
  '[class*="item-status"]',
  '[class*="_error"]',
];

function getChannelsRoot(doc: Document): QueryRoot {
  const wujie = doc.querySelector("wujie-app");
  if (wujie?.shadowRoot) {
    return wujie.shadowRoot;
  }
  return doc;
}

function getPlatformRoot(platform: PlatformId, doc: Document): QueryRoot {
  return platform === "channels" ? getChannelsRoot(doc) : doc;
}

const MEDIA_PLAYER_TAG_RE =
  /^(?:xg-|bpx-|vjs-|dplayer-|media-controller|video-player)/i;

const MEDIA_PLAYER_CONTROL_RE =
  /(xgplayer|bpx-player|bilibili-player|video-player|videoplayer|video-js|(?:^|[\s_-])vjs-|dplayer|wx-player|ks-player|media-player|preview-player|player-control|playercontrol|player-progress|player-bar|control-bar|controlbar|play-progress|playprogress|play-bar|playback|volume|timeline|seek|scrubber|audio-progress|media-controls|video-controls|time-progress|buffer-progress)/i;

const MEDIA_PLAYER_ARIA_RE = /(播放进度|音量|volume|seek|playback|timeline)/i;

function isGenericPlayerContainer(el: Element): boolean {
  const cls = el.getAttribute("class") ?? "";
  const id = el.id ?? "";
  const matches = (val: string) =>
    Boolean(val) && /player/i.test(val) && !/displayer/i.test(val) && !/upload/i.test(val);
  return matches(cls) || matches(id);
}

function isMediaPlayerElementSelf(el: Element): boolean {
  if (el.getAttribute("role") === "slider") {
    return true;
  }
  if (MEDIA_PLAYER_TAG_RE.test(el.tagName)) {
    return true;
  }
  const cls = el.getAttribute("class") ?? "";
  const id = el.id ?? "";
  if (
    (cls && MEDIA_PLAYER_CONTROL_RE.test(cls)) ||
    (id && MEDIA_PLAYER_CONTROL_RE.test(id))
  ) {
    return true;
  }
  const ariaLabel = el.getAttribute("aria-label") ?? "";
  const titleAttr = el.getAttribute("title") ?? "";
  if (
    (ariaLabel && MEDIA_PLAYER_ARIA_RE.test(ariaLabel)) ||
    (titleAttr && MEDIA_PLAYER_ARIA_RE.test(titleAttr))
  ) {
    return true;
  }
  if (isGenericPlayerContainer(el)) {
    return true;
  }
  return false;
}

function isMediaPlayerControl(el: Element): boolean {
  const elCls = el.getAttribute("class") ?? "";
  const elId = el.id ?? "";
  const elExplicitUpload = /upload/i.test(elCls) || /upload/i.test(elId);

  let current: Element | null = el;
  while (current) {
    if (isMediaPlayerElementSelf(current)) {
      const currentCls = current.getAttribute("class") ?? "";
      const currentId = current.id ?? "";
      const currentAria = current.getAttribute("aria-label") ?? "";
      const currentTitle = current.getAttribute("title") ?? "";
      const onlyGenericPlayerAncestor =
        current !== el &&
        elExplicitUpload &&
        isGenericPlayerContainer(current) &&
        current.getAttribute("role") !== "slider" &&
        !MEDIA_PLAYER_TAG_RE.test(current.tagName) &&
        !MEDIA_PLAYER_CONTROL_RE.test(currentCls) &&
        !MEDIA_PLAYER_CONTROL_RE.test(currentId) &&
        !MEDIA_PLAYER_ARIA_RE.test(currentAria) &&
        !MEDIA_PLAYER_ARIA_RE.test(currentTitle);
      if (!onlyGenericPlayerAncestor) {
        return true;
      }
    }
    if (current.parentElement) {
      current = current.parentElement;
    } else {
      const rootNode = current.getRootNode?.();
      current = rootNode instanceof ShadowRoot ? rootNode.host : null;
    }
  }
  return false;
}

function extractTextExcludingMediaPlayer(el: Element): string {
  const parts: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === 3) {
      if (node.textContent) parts.push(node.textContent);
      return;
    }
    if (node.nodeType === 1) {
      const childEl = node as Element;
      if (childEl !== el && isMediaPlayerElementSelf(childEl)) {
        const cls = childEl.getAttribute("class") ?? "";
        const id = childEl.id ?? "";
        if (!/upload/i.test(cls) && !/upload/i.test(id)) {
          return;
        }
      }
      for (let c = childEl.firstChild; c; c = c.nextSibling) {
        walk(c);
      }
    }
  };
  walk(el);
  return normalizeText(parts.join(" "));
}

function unitMultiplier(unit: string | undefined): number {
  switch ((unit ?? "").toUpperCase()) {
    case "GB":
    case "G":
      return 1024 * 1024 * 1024;
    case "MB":
    case "M":
      return 1024 * 1024;
    case "KB":
    case "K":
      return 1024;
    default:
      return 1;
  }
}

function getPartialUploadedByteProgress(text: string): number | null {
  const match = text.match(UPLOADED_BYTE_RATIO_RE);
  if (!match) return null;
  const leftUnit = match[2];
  const rightUnit = match[4];
  if (!leftUnit && !rightUnit) return null;
  const uploaded = Number(match[1]);
  const total = Number(match[3]);
  if (Number.isNaN(uploaded) || Number.isNaN(total) || total <= 0) return null;
  const uploadedBytes = uploaded * unitMultiplier(leftUnit || rightUnit);
  const totalBytes = total * unitMultiplier(rightUnit || leftUnit);
  if (uploadedBytes >= totalBytes) return null;
  return Math.min(99, Math.max(0, Math.floor((uploadedBytes / totalBytes) * 100)));
}

function isActiveUploadingText(text: string, pctVal: number | null): boolean {
  if (STRICT_STILL_TRANSFERRING_RE.test(text)) {
    return true;
  }
  const uploadedPctMatch = text.match(UPLOADED_PERCENT_RE);
  if (uploadedPctMatch) {
    const uploadedPct = Number(uploadedPctMatch[1]);
    if (!Number.isNaN(uploadedPct) && uploadedPct < 100) {
      return true;
    }
  }
  if (getPartialUploadedByteProgress(text) !== null) {
    return true;
  }
  if (/已上传/.test(text) && pctVal !== null && pctVal < 100 && !UNRELATED_PERCENT_RE.test(text)) {
    return true;
  }
  return false;
}

function hasRealMediaSrc(src: string | null | undefined): boolean {
  const trimmed = (src ?? "").trim();
  if (!trimmed) return false;
  if (!/^(https?:|blob:|data:image\/)/i.test(trimmed)) return false;
  if (/^data:image\/svg\+xml/i.test(trimmed)) return false;
  if (!/^data:/i.test(trimmed)) {
    const withoutHashOrQuery = trimmed.split(/[?#]/, 1)[0] ?? "";
    if (/\.svgz?$/i.test(withoutHashOrQuery)) return false;
  }
  return true;
}

const NON_VISIBLE_TEXT_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "TEMPLATE",
  "HEAD",
  "TITLE",
  "META",
  "LINK",
]);

const REPLACED_OR_LEAF_MEDIA_TAGS = new Set([
  "IFRAME",
  "IMG",
  "CANVAS",
  "VIDEO",
  "AUDIO",
  "SVG",
  "INPUT",
  "TEXTAREA",
  "SELECT",
  "OBJECT",
  "EMBED",
]);

function hasRealBrowserLayoutForDoc(doc: Document | null | undefined): boolean {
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

function getParentCrossingBoundaries(el: Element, topDoc: Document): Element | null {
  if (el.parentElement) {
    return el.parentElement;
  }
  const rootNode = el.getRootNode?.();
  if (typeof ShadowRoot !== "undefined" && rootNode instanceof ShadowRoot && rootNode.host) {
    return rootNode.host;
  }
  if (el.ownerDocument && el.ownerDocument !== topDoc) {
    try {
      const frameEl = el.ownerDocument.defaultView?.frameElement;
      if (frameEl instanceof Element) {
        return frameEl;
      }
    } catch {
      // Cross-origin frame access denied
    }
  }
  return null;
}

function getStyleWindow(el: Element, topDoc: Document): Window | undefined {
  return (
    topDoc.defaultView ??
    el.ownerDocument?.defaultView ??
    (typeof window !== "undefined" ? window : undefined)
  );
}

function parseOpacity(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number.parseFloat(trimmed);
  return Number.isFinite(num) ? num : null;
}

function isZeroClipStyle(style: CSSStyleDeclaration | null | undefined): boolean {
  if (!style) return false;
  const clip = (style.clip ?? "").replace(/\s+/g, "").toLowerCase();
  if (clip === "rect(0px,0px,0px,0px)" || clip === "rect(0,0,0,0)") {
    return true;
  }
  const clipPath = (style.clipPath ?? "").replace(/\s+/g, "").toLowerCase();
  if (clipPath === "inset(100%)" || clipPath === "inset(50%)" || clipPath === "polygon(00,00,00)") {
    return true;
  }
  return false;
}

function isSingleNodeStyleVisible(
  el: Element,
  topDoc: Document,
  realLayout: boolean,
): { visible: boolean; computed: CSSStyleDeclaration | null } {
  if (NON_VISIBLE_TEXT_TAGS.has(el.tagName)) {
    return { visible: false, computed: null };
  }
  const htmlEl = el as HTMLElement;
  if (htmlEl.hidden || el.getAttribute("aria-hidden") === "true" || el.hasAttribute("inert")) {
    return { visible: false, computed: null };
  }
  if (el.tagName === "DIALOG" && !el.hasAttribute("open")) {
    return { visible: false, computed: null };
  }

  const inlineStyle = htmlEl.style;
  if (inlineStyle) {
    const inlineDisplay = (inlineStyle.display ?? "").trim().toLowerCase();
    const inlineVis = (inlineStyle.visibility ?? "").trim().toLowerCase();
    const inlineOpacity = parseOpacity(inlineStyle.opacity);
    const inlinePointerEvents = (inlineStyle.pointerEvents ?? "").trim().toLowerCase();
    if (
      inlineDisplay === "none" ||
      inlineVis === "hidden" ||
      inlineVis === "collapse" ||
      (inlineOpacity !== null && inlineOpacity <= 0.01) ||
      (inlinePointerEvents === "none" && inlineOpacity !== null && inlineOpacity < 0.1) ||
      isZeroClipStyle(inlineStyle)
    ) {
      return { visible: false, computed: null };
    }
  }

  let computed: CSSStyleDeclaration | null = null;
  const win = getStyleWindow(el, topDoc);
  if (win?.getComputedStyle) {
    try {
      computed = win.getComputedStyle(el);
      const inlineDisplay = (inlineStyle?.display ?? "").trim().toLowerCase();
      const inlineExplicitlyVisible = Boolean(inlineDisplay) && inlineDisplay !== "none";
      const compDisplay = (computed.display ?? "").trim().toLowerCase();
      const compVis = (computed.visibility ?? "").trim().toLowerCase();
      const compOpacity = parseOpacity(computed.opacity);
      const compPointerEvents = (computed.pointerEvents ?? "").trim().toLowerCase();

      if (
        (compDisplay === "none" && (realLayout || !inlineExplicitlyVisible)) ||
        compVis === "hidden" ||
        compVis === "collapse" ||
        (compOpacity !== null && compOpacity <= 0.01) ||
        (compPointerEvents === "none" && compOpacity !== null && compOpacity < 0.1) ||
        isZeroClipStyle(computed)
      ) {
        return { visible: false, computed };
      }
    } catch {
      // ignore detached or cross-context errors
    }
  }

  return { visible: true, computed };
}

function isRectRenderedOnScreen(el: Element): boolean {
  const rect = el.getBoundingClientRect?.();
  if (!rect) return false;
  if (rect.width < 2 || rect.height < 2) return false;
  // Reject classic offscreen-parked hidden containers (e.g. left: -9999px / top: -9999px)
  if ((rect.left < -1000 && rect.right <= 0) || (rect.top < -1000 && rect.bottom <= 0)) {
    return false;
  }
  return true;
}

function isOverflowClippingAxis(
  el: Element,
  computed: CSSStyleDeclaration | null,
): { clipsX: boolean; clipsY: boolean } {
  const inlineStyle = (el as HTMLElement).style;
  const ov = (computed?.overflow ?? inlineStyle?.overflow ?? "").trim().toLowerCase();
  const ovX = (computed?.overflowX ?? inlineStyle?.overflowX ?? ov).trim().toLowerCase();
  const ovY = (computed?.overflowY ?? inlineStyle?.overflowY ?? ov).trim().toLowerCase();
  return {
    clipsX: ovX === "hidden" || ovX === "clip",
    clipsY: ovY === "hidden" || ovY === "clip",
  };
}

function isPositionFixedNode(el: Element, computed: CSSStyleDeclaration | null): boolean {
  const pos = (computed?.position ?? (el as HTMLElement).style?.position ?? "")
    .trim()
    .toLowerCase();
  return pos === "fixed";
}

function hasDirectNonWhitespaceText(el: Element): boolean {
  for (let node = el.firstChild; node; node = node.nextSibling) {
    if (node.nodeType === 3 && node.textContent && node.textContent.trim().length > 0) {
      return true;
    }
  }
  return false;
}

function hasAnyVisibleJsdomContent(el: Element, topDoc: Document, depth = 0): boolean {
  if (depth > 8) return true;
  if (REPLACED_OR_LEAF_MEDIA_TAGS.has(el.tagName)) return true;
  if (hasDirectNonWhitespaceText(el)) return true;
  const children = el.children;
  if (children.length === 0) return true;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (!isSingleNodeStyleVisible(child, topDoc, false).visible) continue;
    if (hasAnyVisibleJsdomContent(child, topDoc, depth + 1)) {
      return true;
    }
  }
  return false;
}

function hasRenderedVisibleDescendant(
  el: Element,
  topDoc: Document,
  onlyFixed: boolean,
  depth = 0,
): boolean {
  if (depth > 6) return false;
  const children = el.children;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    const { visible, computed } = isSingleNodeStyleVisible(child, topDoc, true);
    if (!visible) continue;
    const childFixed = isPositionFixedNode(child, computed);
    if ((!onlyFixed || childFixed) && isRectRenderedOnScreen(child)) {
      return true;
    }
    const { clipsX, clipsY } = isOverflowClippingAxis(child, computed);
    const childRect = child.getBoundingClientRect?.();
    const childClipsZero =
      Boolean(childRect) && ((clipsX && childRect.width < 2) || (clipsY && childRect.height < 2));
    const nextOnlyFixed = (onlyFixed && !childFixed) || childClipsZero;
    if (hasRenderedVisibleDescendant(child, topDoc, nextOnlyFixed, depth + 1)) {
      return true;
    }
  }
  return false;
}

function hasAnyDescendantWithRenderedRect(el: Element, depth = 0): boolean {
  if (depth > 5) return false;
  const children = el.children;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    const rect = child.getBoundingClientRect?.();
    if (rect && (rect.width >= 2 || rect.height >= 2)) {
      return true;
    }
    if (hasAnyDescendantWithRenderedRect(child, depth + 1)) {
      return true;
    }
  }
  return false;
}

/**
 * Strict visibility probe for modals, verification dialogs, and wrappers across
 * Light DOM, Shadow DOM (`<wujie-app>`), and same-origin iframes.
 * Rejects hidden wrappers (e.g. `.finder-common-dialog` whose child `.weui-desktop-dialog__wrp`
 * has `display: none`), `visibility: hidden|collapse`, `opacity: 0`, `aria-hidden="true"` on
 * any ancestor, clipped zero-size containers, and offscreen-parked hidden elements.
 */
function isElementStrictlyVisible(el: Element, topDoc: Document): boolean {
  if (!el || !el.isConnected) return false;

  const realLayout =
    hasRealBrowserLayoutForDoc(topDoc) || hasRealBrowserLayoutForDoc(el.ownerDocument);

  let cur: Element | null = el;
  let crossedFixed = false;
  let selfComputed: CSSStyleDeclaration | null = null;

  while (cur) {
    const { visible, computed } = isSingleNodeStyleVisible(cur, topDoc, realLayout);
    if (!visible) return false;
    if (cur === el) {
      selfComputed = computed;
    }

    if (cur !== el && realLayout && !crossedFixed) {
      const { clipsX, clipsY } = isOverflowClippingAxis(cur, computed);
      if (clipsX || clipsY) {
        const curRect = cur.getBoundingClientRect?.();
        if (curRect && ((clipsX && curRect.width < 2) || (clipsY && curRect.height < 2))) {
          return false;
        }
      }
    }

    if (isPositionFixedNode(cur, computed)) {
      crossedFixed = true;
    }

    cur = getParentCrossingBoundaries(cur, topDoc);
  }

  if (realLayout) {
    if (isRectRenderedOnScreen(el)) {
      return true;
    }
    if (REPLACED_OR_LEAF_MEDIA_TAGS.has(el.tagName)) {
      return false;
    }
    const { clipsX, clipsY } = isOverflowClippingAxis(el, selfComputed);
    const selfRect = el.getBoundingClientRect?.();
    const selfClipsZero =
      Boolean(selfRect) && ((clipsX && selfRect.width < 2) || (clipsY && selfRect.height < 2));
    return hasRenderedVisibleDescendant(el, topDoc, selfClipsZero);
  }

  return hasAnyVisibleJsdomContent(el, topDoc);
}

/**
 * Extracts only visibly rendered text from an element subtree, skipping hidden
 * children (`display: none`, `visibility: hidden`, `opacity: 0`, `aria-hidden`,
 * `<script>`, `<style>`, `<template>`, zero-rect hidden dialogs in real browsers).
 */
function extractVisibleText(
  el: Element | null | undefined,
  topDoc: Document,
  maxLen?: number,
): string {
  if (!el) return "";
  const realLayout =
    hasRealBrowserLayoutForDoc(topDoc) || hasRealBrowserLayoutForDoc(el.ownerDocument);
  const checkChildRects = realLayout && hasAnyDescendantWithRenderedRect(el);

  const parts: string[] = [];
  let charBudget = maxLen ? maxLen * 2 : Infinity;

  const walk = (node: Node) => {
    if (charBudget <= 0) return;
    if (node.nodeType === 3) {
      const txt = node.textContent;
      if (txt && txt.trim()) {
        parts.push(txt);
        charBudget -= txt.length;
      }
      return;
    }
    if (node.nodeType === 1) {
      const childEl = node as Element;
      if (childEl !== el) {
        const { visible, computed } = isSingleNodeStyleVisible(childEl, topDoc, realLayout);
        if (!visible) return;

        if (realLayout) {
          const rect = childEl.getBoundingClientRect?.();
          if (rect) {
            if ((rect.left < -1000 && rect.right <= 0) || (rect.top < -1000 && rect.bottom <= 0)) {
              return;
            }
            const { clipsX, clipsY } = isOverflowClippingAxis(childEl, computed);
            if ((clipsX && rect.width < 2) || (clipsY && rect.height < 2)) {
              if (!hasRenderedVisibleDescendant(childEl, topDoc, true)) {
                return;
              }
            }
            const transform = (
              computed?.transform ??
              (childEl as HTMLElement).style?.transform ??
              ""
            )
              .trim()
              .toLowerCase();
            if (transform && transform !== "none" && (rect.width < 2 || rect.height < 2)) {
              return;
            }
            if (
              checkChildRects &&
              (rect.width < 2 || rect.height < 2) &&
              !hasRenderedVisibleDescendant(childEl, topDoc, false)
            ) {
              return;
            }
          }
        }
      }

      for (let c = childEl.firstChild; c; c = c.nextSibling) {
        walk(c);
        if (charBudget <= 0) break;
      }
    }
  };

  walk(el);
  const normalized = normalizeText(parts.join(" "));
  return maxLen ? normalized.slice(0, maxLen) : normalized;
}

function hasAnyVisible(root: QueryRoot, selectors: string[]): HTMLElement | null {
  for (const sel of selectors) {
    const matches = queryAllDeep<HTMLElement>(sel, root);
    for (const el of matches) {
      if (isElementVisible(el)) return el;
    }
  }
  return null;
}

function hasAnyStrictlyVisible(
  root: QueryRoot,
  selectors: string[],
  topDoc: Document,
): HTMLElement | null {
  for (const sel of selectors) {
    const matches = queryAllDeep<HTMLElement>(sel, root);
    for (const el of matches) {
      if (isElementStrictlyVisible(el, topDoc)) return el;
    }
  }
  return null;
}

function collectVisibleDialogTexts(doc: Document): string[] {
  const selectors = [
    '[role="dialog"]',
    '[role="alertdialog"]',
    ".ant-modal",
    ".el-dialog",
    ".semi-modal",
    ".d-modal",
    ".weui-desktop-dialog",
    ".bcc-dialog",
    ".bcc-message",
    ".bili-message",
    ".bili-toast",
    ".bcc-notify",
    ".step-des",
    ".video-complete",
    ".complete-wrapper",
    '[class*="submit-success"]',
    '[class*="publish-success"]',
    '[class*="modal"]',
    '[class*="dialog"]',
    '[class*="popup"]',
    '[class*="toast"]',
    '[class*="message"]',
    '[class*="notice"]',
  ];
  const texts: string[] = [];
  const seen = new Set<Element>();
  for (const sel of selectors) {
    for (const el of queryAllDeep<HTMLElement>(sel, doc)) {
      if (seen.has(el)) continue;
      seen.add(el);
      if (el.querySelector(FORM_FIELD_GUARD_SELECTOR)) continue;
      if (!isElementStrictlyVisible(el, doc)) continue;
      const t = extractVisibleText(el, doc);
      if (t && t.length <= 400) {
        texts.push(t);
      }
    }
  }
  return texts;
}

function isDisabledControl(el: HTMLElement): boolean {
  if ("disabled" in el && Boolean((el as HTMLButtonElement).disabled)) return true;
  if (el.getAttribute("aria-disabled") === "true") return true;
  const cls = typeof el.className === "string" ? el.className : "";
  if (
    /(^|\s|[-_])(is-disabled|disabled|btn-disabled|submit-add-disabled|btn-loading|weui-desktop-btn_disabled)(\s|[-_]|$)/i.test(
      cls,
    )
  ) {
    return true;
  }
  return false;
}

function hasVisibleSpinner(el: Element): boolean {
  const spinners = el.querySelectorAll<HTMLElement>(
    '.ant-spin-spinning, .semi-spin, .d-spinner, [class*="loading"], [class*="spinner"]',
  );
  for (const sp of Array.from(spinners)) {
    if (isElementVisible(sp)) return true;
  }
  return false;
}

function detectPlatformFormMounted(platform: PlatformId, doc: Document): boolean {
  const root = getPlatformRoot(platform, doc);
  switch (platform) {
    case "bilibili":
      return Boolean(
        hasAnyVisible(root, [
          'input[placeholder*="请输入稿件标题"]',
          'input[placeholder*="稿件标题"]',
          ".video-title input.input-val",
          ".cover-slot",
          ".cover-preview",
        ]),
      );
    case "douyin":
      return Boolean(
        hasAnyVisible(root, [
          'input[placeholder*="填写作品标题"]',
          'input[placeholder*="作品标题"]',
          'input[placeholder*="好的作品标题"]',
          'input[placeholder*="标题"]',
        ]),
      );
    case "xiaohongshu":
      return Boolean(
        hasAnyVisible(root, [
          'input[placeholder*="填写标题"]',
          'input[placeholder*="标题会有更多赞"]',
          ".titleInput input",
          ".cover-plugin-preview",
          ".cover-edit-entry",
        ]),
      );
    case "channels":
      return Boolean(
        hasAnyVisible(root, [
          ".cover-preview-wrap",
          ".vertical-cover-wrap",
          ".horizon-cover-wrap",
          '.input-editor[contenteditable="true"]',
          'input[placeholder*="概括视频主要内容"]',
          ".post-short-title-wrap input",
        ]),
      );
    case "kuaishou":
      return Boolean(
        hasAnyVisible(root, [
          "#work-description-edit",
          '[class*="_high-cover-editor_"]',
          '[class*="_cover-editor_"]',
        ]),
      );
  }
}

function detectLoginWall(
  platform: PlatformId,
  url: string,
  doc: Document,
  hasVideoInput = false,
): string | null {
  for (const re of LOGIN_URL_PATTERNS) {
    if (re.test(url)) {
      return "页面已跳转至登录页，请在浏览器中完成登录";
    }
  }

  const loginModal = hasAnyStrictlyVisible(doc, LOGIN_MODAL_SELECTORS, doc);
  if (loginModal) {
    return "检测到登录弹窗，请在浏览器中扫码或账号登录";
  }

  // Only treat page-level login text as a login wall if the publish form isn't mounted
  if (!detectPlatformFormMounted(platform, doc)) {
    const dialogTexts = collectVisibleDialogTexts(doc);
    for (const text of dialogTexts) {
      if (LOGIN_TEXT_RE.test(text)) {
        return "页面提示需要登录，请先在当前账号浏览器中登录创作后台";
      }
    }
    // Once the authenticated video upload dropzone is already mounted (e.g. Kuaishou / Douyin /
    // Channels before upload), never misclassify incidental footer/header text as a login wall.
    if (!hasVideoInput) {
      const bodyText = extractVisibleText(doc.body, doc, 1500);
      if (bodyText && LOGIN_TEXT_RE.test(bodyText)) {
        return "创作后台未登录，请先在此账号的 Chrome 窗口登录";
      }
    }
  }

  return null;
}

function detectCaptchaOrVerification(doc: Document): string | null {
  const captchaEl = hasAnyStrictlyVisible(doc, CAPTCHA_SELECTORS, doc);
  if (captchaEl) {
    return "检测到安全验证/滑块验证码，已暂停自动流程等待人工完成";
  }

  const dialogTexts = collectVisibleDialogTexts(doc);
  for (const text of dialogTexts) {
    if (CAPTCHA_TEXT_RE.test(text)) {
      return `检测到平台验证弹窗（${text.slice(0, 40)}），已暂停等待人工处理`;
    }
  }

  return null;
}

function detectVideoFileInput(platform: PlatformId, doc: Document): boolean {
  const root = getPlatformRoot(platform, doc);
  const inputs = queryAllDeep<HTMLInputElement>('input[type="file"]', root);
  for (const input of inputs) {
    if (!input.isConnected) continue;
    if (input.closest(MODAL_OR_COVER_EXCLUDE_SELECTOR)) continue;
    if (input.closest('[class*="cover"]')) continue;
    if (input.closest("#main-tours")) continue;

    const accept = (input.getAttribute("accept") ?? "").toLowerCase();
    if (accept) {
      if (/(image|\.(png|jpe?g|webp|bmp|gif)\b)/.test(accept) && !/(video|\.(mp4|mov|mkv|avi|flv|webm)\b)/.test(accept)) {
        continue;
      }
      if (/(video|\.(mp4|mov|mkv|avi|flv|webm)\b)/.test(accept)) {
        return true;
      }
    }

    if (
      input.closest(
        '.ant-upload-drag, .ant-upload, .bcc-upload-wrapper, [class*="video-upload"], [class*="upload-video"], [class*="upload-wrapper"], [class*="uploader"]',
      ) ||
      input.className.includes("upload-input")
    ) {
      return true;
    }
  }
  return false;
}

function detectUploadFailure(platform: PlatformId, doc: Document): string | null {
  const roots: QueryRoot[] =
    platform === "channels" ? [getChannelsRoot(doc), doc] : [doc];
  const seen = new Set<Element>();

  for (const root of roots) {
    for (const sel of UPLOAD_ERROR_SELECTORS) {
      for (const el of queryAllDeep<HTMLElement>(sel, root)) {
        if (seen.has(el) || !isElementVisible(el)) continue;
        seen.add(el);
        if (el.closest('[contenteditable="true"]')) continue;
        if (el.querySelector(FORM_FIELD_GUARD_SELECTOR)) continue;
        const text = normalizeText(el.textContent);
        if (!text || text.length > 260) continue;
        if (UPLOAD_FAILURE_ADVISORY_RE.test(text)) continue;
        if (UPLOAD_FAILURE_TEXT_RE.test(text)) {
          return text.slice(0, 120);
        }
      }
    }
  }
  return null;
}

interface UploadProgressInfo {
  phase: "uploading" | "processing";
  progress: number | null;
  statusText?: string;
}

function extractPercentFromText(text: string): number | null {
  const match = text.match(/(\d{1,3}(?:\.\d+)?)\s*%/);
  if (!match) return null;
  const val = Number(match[1]);
  if (Number.isNaN(val) || val < 0 || val > 100) return null;
  return val;
}

function isProgressFillElement(el: HTMLElement): boolean {
  if (el.getAttribute("role") === "progressbar") return true;
  const cls = typeof el.className === "string" ? el.className : "";
  return /(progress-bg|progress-bar|progress-inner|progress-fill|progress-track-inner|progress-active|bar-inner)/i.test(
    cls,
  );
}

function detectCancelOrPauseUploadControl(root: QueryRoot): HTMLElement | null {
  const candidates = queryAllDeep<HTMLElement>(
    'button, a, [role="button"], span, div',
    root,
  );
  for (const el of candidates) {
    if (!isElementVisible(el)) continue;
    if (el.closest(MODAL_OR_COVER_EXCLUDE_SELECTOR)) continue;
    if (el.children.length > 2) continue;
    const txt = normalizeText(el.textContent);
    if (txt === "取消上传" || txt === "暂停上传" || txt === "继续上传") {
      return el;
    }
  }
  return null;
}

function detectUploadProgress(
  platform: PlatformId,
  doc: Document,
): UploadProgressInfo | null {
  const root = getPlatformRoot(platform, doc);
  const seen = new Set<Element>();

  let bestUploading: UploadProgressInfo | null = null;
  let bestProcessing: UploadProgressInfo | null = null;

  const recordUploading = (progress: number | null, statusText?: string) => {
    const candidate: UploadProgressInfo = {
      phase: "uploading",
      progress,
      statusText: statusText ? statusText.slice(0, 80) : undefined,
    };
    if (!bestUploading) {
      bestUploading = candidate;
      return;
    }
    // Prefer a match carrying an explicit numeric percentage, then concise status text
    if (bestUploading.progress === null && candidate.progress !== null) {
      bestUploading = candidate;
      return;
    }
    if (
      bestUploading.progress !== null &&
      candidate.progress !== null &&
      candidate.statusText &&
      (!bestUploading.statusText || candidate.statusText.length < bestUploading.statusText.length)
    ) {
      bestUploading = candidate;
    }
  };

  const recordProcessing = (progress: number | null, statusText?: string) => {
    const candidate: UploadProgressInfo = {
      phase: "processing",
      progress,
      statusText: statusText ? statusText.slice(0, 80) : undefined,
    };
    if (
      !bestProcessing ||
      (candidate.statusText &&
        (!bestProcessing.statusText ||
          candidate.statusText.length < bestProcessing.statusText.length))
    ) {
      bestProcessing = candidate;
    }
  };

  for (const sel of UPLOAD_PROGRESS_SELECTORS) {
    for (const el of queryAllDeep<HTMLElement>(sel, root)) {
      if (seen.has(el) || !isElementVisible(el)) continue;
      seen.add(el);
      if (el.closest(MODAL_OR_COVER_EXCLUDE_SELECTOR)) continue;
      if (el.closest('[contenteditable="true"]')) continue;
      if (isMediaPlayerControl(el)) continue;
      if (el.querySelector(FORM_FIELD_GUARD_SELECTOR)) continue;

      const text = extractTextExcludingMediaPlayer(el);

      // 1. Check ARIA progressbar attributes (0% inclusive!)
      const ariaNow = el.getAttribute("aria-valuenow");
      const ariaMax = el.getAttribute("aria-valuemax") || "100";
      if (ariaNow !== null && ariaNow.trim() !== "") {
        const now = Number(ariaNow);
        const max = Number(ariaMax) || 100;
        if (!Number.isNaN(now) && now >= 0 && now < max) {
          const pct = Math.min(99, Math.max(0, Math.floor((now / max) * 100)));
          recordUploading(pct, text && text.length <= 120 ? text : `${pct}%`);
          continue;
        }
      }

      // 2. Check inline style.width percentage on explicit progress bar fill bars
      if (isProgressFillElement(el)) {
        const widthStyle = (el.style?.width ?? "").trim();
        const widthMatch = widthStyle.match(/^(\d{1,3}(?:\.\d+)?)\s*%$/);
        if (widthMatch) {
          const pct = Number(widthMatch[1]);
          if (!Number.isNaN(pct) && pct >= 0 && pct < 100) {
            recordUploading(Math.floor(pct), text && text.length <= 120 ? text : `${Math.floor(pct)}%`);
            continue;
          }
        }
      }

      if (!text || text.length > 300) continue;

      const pctVal = extractPercentFromText(text);

      // 3. STRICT PRECEDENCE: active uploading text evaluated BEFORE any done/replace keywords!
      //    Fixes Bilibili `.file-item` ("已上传 35% 12.4MB/s 更换视频") & similar multi-label cards,
      //    while allowing completed "已上传 100%" / "已上传 45.2MB" (without active transfer text)
      //    to fall through to strict platform readiness checks.
      if (isActiveUploadingText(text, pctVal)) {
        const ratioPct = pctVal === null ? getPartialUploadedByteProgress(text) : null;
        const effectivePct = pctVal !== null ? pctVal : ratioPct;
        const clampedPct =
          effectivePct !== null ? (effectivePct >= 100 ? 99 : Math.floor(effectivePct)) : null;
        recordUploading(clampedPct, text);
        continue;
      }

      // 4. Transcoding / parsing / cover-frame generation text
      if (PROCESSING_TEXT_RE.test(text)) {
        const procPct = pctVal !== null ? Math.min(100, Math.floor(pctVal)) : 100;
        recordProcessing(procPct, text);
        continue;
      }

      // 5. Standalone 0%..99% inside a progress/upload container (even if sibling says 更换视频)
      if (pctVal !== null && pctVal >= 0 && pctVal < 100 && !UNRELATED_PERCENT_RE.test(text)) {
        recordUploading(Math.floor(pctVal), text);
      }
    }
  }

  if (bestUploading) {
    return bestUploading;
  }

  // 6. Universal fallback: visible "取消上传" / "暂停上传" / "继续上传" control guarantees active upload
  const cancelCtrl = detectCancelOrPauseUploadControl(root);
  if (cancelCtrl) {
    const parentText = normalizeText(cancelCtrl.parentElement?.textContent);
    const pct = parentText && parentText.length <= 160 ? extractPercentFromText(parentText) : null;
    return {
      phase: "uploading",
      progress: pct !== null && pct < 100 ? Math.floor(pct) : null,
      statusText: parentText && parentText.length <= 80 ? parentText : normalizeText(cancelCtrl.textContent),
    };
  }

  if (bestProcessing) {
    return bestProcessing;
  }

  return null;
}

function hasVisibleUploadDoneText(root: QueryRoot): boolean {
  const candidates = queryAllDeep<HTMLElement>(
    '.file-item, .upload-status-intro, .upload-status, .upload-info, .finder-tag-wrap, [class*="upload-"], [class*="_upload"], [class*="video-info"], [class*="video-card"], [class*="video-header"], [class*="preview-"], [class*="status-"], [class*="_status"], [class*="replace"], [class*="reupload"], button, [role="button"], span, div',
    root,
  );
  const seen = new Set<Element>();

  for (const el of candidates) {
    if (seen.has(el) || !isElementVisible(el)) continue;
    seen.add(el);
    if (el.closest(MODAL_OR_COVER_EXCLUDE_SELECTOR)) continue;
    if (el.closest('[contenteditable="true"]')) continue;
    if (el.querySelector(FORM_FIELD_GUARD_SELECTOR)) continue;

    const text = normalizeText(el.textContent);
    if (!text || text.length > 120) continue;

    // Never treat active uploading/processing text as done
    const pctVal = extractPercentFromText(text);
    if (isActiveUploadingText(text, pctVal) || PROCESSING_TEXT_RE.test(text)) continue;

    if (UPLOAD_COMPLETE_TEXT_RE.test(text)) {
      return true;
    }

    // Replace/re-upload buttons count as upload-done ONLY outside cover panels
    if (!el.closest('[class*="cover"]') && VIDEO_REPLACE_ACTION_RE.test(text)) {
      return true;
    }
  }
  return false;
}

function hasReadyVideoElement(root: QueryRoot): boolean {
  const videos = queryAllDeep<HTMLVideoElement>("video", root);
  for (const video of videos) {
    if (!isElementVisible(video)) continue;
    const directSrc = (video.getAttribute("src") ?? video.currentSrc ?? "").trim();
    const sourceSrc = (video.querySelector("source")?.getAttribute("src") ?? "").trim();
    if (directSrc || sourceSrc) return true;
    if (video.readyState >= 1) return true;
    if (Number.isFinite(video.duration) && video.duration > 0) return true;
  }
  return false;
}

function hasLoadedImgIn(container: Element | null | undefined): boolean {
  if (!container) return false;
  const imgs = Array.from(container.querySelectorAll<HTMLImageElement>("img"));
  return imgs.some((img) => isElementVisible(img) && hasRealMediaSrc(img.getAttribute("src")));
}

interface PlatformMediaReadiness {
  uploadPhase: VideoUploadPhase;
  videoReady: boolean;
  coverReady: boolean;
  chaptersReady: boolean;
  statusText?: string;
}

function inspectChannelsReadiness(root: QueryRoot, doc: Document): PlatformMediaReadiness {
  const coverPreviewWrap = queryDeep<HTMLElement>(".cover-preview-wrap", root);
  const verticalCard = queryDeep<HTMLElement>(".vertical-cover-wrap", root);
  const horizonCard = queryDeep<HTMLElement>(".horizon-cover-wrap", root);

  const visibleCards = [verticalCard, horizonCard].filter(
    (c): c is HTMLElement => Boolean(c && isElementVisible(c)),
  );
  // Guard against an empty 0-height `.cover-preview-wrap` placeholder before video upload
  const coverPreviewHasContent = Boolean(
    coverPreviewWrap &&
      isElementStrictlyVisible(coverPreviewWrap, doc) &&
      (visibleCards.length > 0 ||
        hasLoadedImgIn(coverPreviewWrap) ||
        hasVisibleSpinner(coverPreviewWrap) ||
        Boolean(extractVisibleText(coverPreviewWrap, doc, 80))),
  );
  const coverAreaVisible = coverPreviewHasContent || visibleCards.length > 0;

  let coverImgLoaded = false;
  let coverEditDisabled = false;
  let coverLoading = false;

  for (const card of visibleCards) {
    if (hasLoadedImgIn(card)) {
      coverImgLoaded = true;
    }
    if (hasVisibleSpinner(card) || LOADING_CARD_TEXT_RE.test(normalizeText(card.textContent))) {
      coverLoading = true;
    }
    const editBtn = card.querySelector<HTMLElement>('.edit-btn, .cover-edit, [class*="cover-edit"]');
    if (editBtn && isDisabledControl(editBtn)) {
      coverEditDisabled = true;
    }
  }

  // Also check any standalone .cover-edit button outside cards
  const globalCoverEdit = hasAnyVisible(root, [".cover-edit", '[class*="cover-edit"]']);
  if (globalCoverEdit && isDisabledControl(globalCoverEdit)) {
    coverEditDisabled = true;
  }

  const coverReady = coverAreaVisible && coverImgLoaded && !coverEditDisabled && !coverLoading;

  // Determine whether a video is attached on Channels (form inputs mount BEFORE upload!)
  const hasVisibleVideo = queryAllDeep<HTMLVideoElement>("video", root).some((v) =>
    isElementVisible(v),
  );
  const hasDeleteTag = queryAllDeep<HTMLElement>(".finder-tag-wrap .tag-inner", root).some(
    (el) => isElementVisible(el) && normalizeText(el.textContent) === "删除",
  );
  const hasDoneText = hasVisibleUploadDoneText(root);
  const hasVideoAttached =
    coverReady || coverAreaVisible || hasVisibleVideo || hasDeleteTag || hasDoneText;

  if (coverReady) {
    return {
      uploadPhase: "ready",
      videoReady: true,
      coverReady: true,
      chaptersReady: false,
    };
  }

  if (hasVideoAttached || coverLoading || coverEditDisabled) {
    return {
      uploadPhase: "processing",
      videoReady: false,
      coverReady: false,
      chaptersReady: false,
      statusText: "等待视频号封面预览生成",
    };
  }

  return {
    uploadPhase: "idle",
    videoReady: false,
    coverReady: false,
    chaptersReady: false,
  };
}

function inspectDouyinReadiness(doc: Document): PlatformMediaReadiness {
  const hasTitle = Boolean(
    hasAnyVisible(doc, [
      'input[placeholder*="填写作品标题"]',
      'input[placeholder*="作品标题"]',
      'input[placeholder*="好的作品标题"]',
      'input[placeholder*="标题"]',
    ]),
  );

  // Chapters readiness: live `.content-obt4oA` "视频章节" or legacy `.chapter-section .add-chapter-btn`
  const chapterRow = queryAllDeep<HTMLElement>(
    '.content-obt4oA, [class*="content-obt4oA"]',
    doc,
  ).find(
    (row) =>
      isElementVisible(row) &&
      normalizeText(row.querySelector('[class*="title-content-"]')?.textContent) === "视频章节",
  );
  const chapterTrigger =
    chapterRow?.querySelector<HTMLElement>('[class*="content-pfjQLZ"], [class*="container-"] > div') ??
    chapterRow ??
    null;
  const liveChaptersReady = Boolean(
    chapterTrigger &&
      isElementVisible(chapterTrigger) &&
      !isDisabledControl(chapterTrigger) &&
      !LOADING_CARD_TEXT_RE.test(normalizeText(chapterTrigger.textContent)),
  );
  const legacyChaptersBtn = hasAnyVisible(doc, [".chapter-section .add-chapter-btn"]);
  const chaptersReady =
    liveChaptersReady || Boolean(legacyChaptersBtn && !isDisabledControl(legacyChaptersBtn));

  if (!hasTitle) {
    return {
      uploadPhase: "idle",
      videoReady: false,
      coverReady: false,
      chaptersReady,
    };
  }

  // Cover readiness: live `.content-upload-new [class*="coverControl-"]` (excl. payVideo)
  const liveCoverCards = queryAllDeep<HTMLElement>(
    '.content-upload-new [class*="coverControl-"], [class*="coverControl-"]',
    doc,
  ).filter((el) => isElementVisible(el) && !el.closest('[class*="payVideo"]'));

  let coverCardInteractive = false;
  let coverCardHasImg = false;
  let coverCardLoading = false;

  if (liveCoverCards.length > 0) {
    for (const card of liveCoverCards) {
      const cardText = normalizeText(card.textContent);
      const loading = hasVisibleSpinner(card) || LOADING_CARD_TEXT_RE.test(cardText);
      const disabled = isDisabledControl(card);
      if (loading) coverCardLoading = true;
      if (!loading && !disabled) {
        coverCardInteractive = true;
      }
      if (hasLoadedImgIn(card)) {
        coverCardHasImg = true;
      }
    }
  } else {
    // Legacy/non-live cover trigger fallback
    const legacyCover = hasAnyVisible(doc, [
      ".cover-container button",
      '[class*="select-cover"]',
      '[class*="cover-upload"]',
    ]);
    if (
      legacyCover &&
      !isDisabledControl(legacyCover) &&
      !LOADING_CARD_TEXT_RE.test(normalizeText(legacyCover.textContent))
    ) {
      coverCardInteractive = true;
    }
  }

  const hasDoneSignal =
    coverCardHasImg || hasVisibleUploadDoneText(doc) || hasReadyVideoElement(doc);

  const coverReady = coverCardInteractive && !coverCardLoading && hasDoneSignal;

  if (coverReady) {
    return {
      uploadPhase: "ready",
      videoReady: true,
      coverReady: true,
      chaptersReady,
    };
  }

  return {
    uploadPhase: "processing",
    videoReady: false,
    coverReady: false,
    chaptersReady,
    statusText: coverCardLoading ? "等待抖音封面生成" : "等待抖音视频上传解析完成",
  };
}

function inspectXiaohongshuReadiness(doc: Document): PlatformMediaReadiness {
  const hasTitle = Boolean(
    hasAnyVisible(doc, [
      'input[placeholder*="填写标题会有更多赞"]',
      'input[placeholder*="填写标题"]',
      ".titleInput input",
      'input[placeholder*="标题"]',
    ]),
  );

  // Chapters readiness: live `.chapter-container .add-box`, Dec 2026 `span.add-chapter-title` / `.add-chapter-title`
  // (excluding `button.smart-generate-btn` alone), or legacy `.video-chapter-section button`
  const chapterAddBox = queryDeep<HTMLElement>(".chapter-container .add-box", doc);
  const liveAddBoxReady = Boolean(
    chapterAddBox &&
      isElementVisible(chapterAddBox) &&
      !isDisabledControl(chapterAddBox) &&
      !LOADING_CARD_TEXT_RE.test(normalizeText(chapterAddBox.textContent)),
  );
  const addChapterTitleReady = queryAllDeep<HTMLElement>(
    "span.add-chapter-title, .add-chapter-title",
    doc,
  ).some((el) => {
    if (!isElementVisible(el)) return false;
    if (el.closest("button.smart-generate-btn, .smart-generate-btn")) return false;
    const triggerContainer = el.closest<HTMLElement>('.add-box, [role="button"], button');
    if (triggerContainer) {
      if (!isElementVisible(triggerContainer)) return false;
      if (
        isDisabledControl(triggerContainer) ||
        LOADING_CARD_TEXT_RE.test(normalizeText(triggerContainer.textContent))
      ) {
        return false;
      }
    }
    return (
      !isDisabledControl(el) &&
      !LOADING_CARD_TEXT_RE.test(normalizeText(el.textContent))
    );
  });
  const legacyChapterBtn = hasAnyVisible(doc, [".video-chapter-section button"]);
  const chaptersReady =
    liveAddBoxReady ||
    addChapterTitleReady ||
    Boolean(legacyChapterBtn && !isDisabledControl(legacyChapterBtn));

  if (!hasTitle) {
    return {
      uploadPhase: "idle",
      videoReady: false,
      coverReady: false,
      chaptersReady,
    };
  }

  // Cover readiness: `.cover-plugin-preview` visible with `.cover-edit-entry` attached (even if `.operator` is hover-hidden)
  const previewWrap = queryDeep<HTMLElement>(".cover-plugin-preview", doc);
  const previewVisible = Boolean(previewWrap && isElementVisible(previewWrap));
  const previewLoading = Boolean(
    previewWrap &&
      (hasVisibleSpinner(previewWrap) ||
        LOADING_CARD_TEXT_RE.test(normalizeText(previewWrap.textContent))),
  );
  const attachedEditEntry = previewWrap
    ? Boolean(previewWrap.querySelector(".cover-edit-entry"))
    : Boolean(hasAnyVisible(doc, [".cover-edit-entry", ".cover-setting-btn", ".cover-area button"]));

  const previewHasImg = hasLoadedImgIn(previewWrap);
  const hasDoneSignal =
    previewHasImg || hasVisibleUploadDoneText(doc) || hasReadyVideoElement(doc);

  // Check if <xhs-publish-btn> explicitly indicates loading (NEVER gate on submit-disabled!)
  const publishHost = queryDeep<HTMLElement>("xhs-publish-btn", doc);
  const publishLoading = publishHost?.getAttribute("submit-loading") === "true";

  const coverReady =
    attachedEditEntry &&
    (previewVisible || !previewWrap) &&
    !previewLoading &&
    !publishLoading &&
    hasDoneSignal;

  if (coverReady) {
    return {
      uploadPhase: "ready",
      videoReady: true,
      coverReady: true,
      chaptersReady,
    };
  }

  return {
    uploadPhase: "processing",
    videoReady: false,
    coverReady: false,
    chaptersReady,
    statusText: previewLoading ? "等待小红书封面预览生成" : "等待小红书视频上传解析完成",
  };
}

function inspectBilibiliReadiness(doc: Document, url: string): PlatformMediaReadiness {
  const hasTitle = Boolean(
    hasAnyVisible(doc, [
      'input[placeholder*="请输入稿件标题"]',
      'input[placeholder*="稿件标题"]',
      ".video-title input.input-val",
    ]),
  );

  // Chapters button lives inside collapsible 更多设置; check existence & enabled state
  const chapterRows = queryAllDeep<HTMLElement>(".player-setting-wrp", doc);
  const chapterRow = chapterRows.find((el) => normalizeText(el.textContent).includes("章节管理"));
  const chapterBtn = chapterRow?.querySelector<HTMLButtonElement>("button") ?? null;
  const legacyChapterSection = queryDeep<HTMLElement>(".chapter-wrapper", doc);
  const chaptersReady = Boolean(
    (chapterBtn && !isDisabledControl(chapterBtn)) ||
      (legacyChapterSection && isElementVisible(legacyChapterSection)),
  );

  if (!hasTitle) {
    return {
      uploadPhase: "idle",
      videoReady: false,
      coverReady: false,
      chaptersReady,
    };
  }

  const coverSlot = hasAnyVisible(doc, [".cover-slot", ".cover-preview", ".cover-upload"]);
  const coverLoading = Boolean(
    coverSlot &&
      (hasVisibleSpinner(coverSlot) ||
        LOADING_CARD_TEXT_RE.test(normalizeText(coverSlot.textContent))),
  );
  const coverHasImg = hasLoadedImgIn(coverSlot);

  // Check .file-item / .upload-status-intro for explicit upload completion
  const fileItems = queryAllDeep<HTMLElement>(".file-item, .upload-status-intro", doc).filter((el) =>
    isElementVisible(el),
  );
  const hasFileItem = fileItems.length > 0;
  let fileItemDone = false;
  let fileItemHasReplaceAction = false;
  let anyFileItemActiveOrProcessing = false;

  for (const item of fileItems) {
    const text = normalizeText(item.textContent);
    const pct = extractPercentFromText(text);
    const isActiveOrProcessing =
      isActiveUploadingText(text, pct) ||
      PROCESSING_TEXT_RE.test(text) ||
      (pct !== null && pct < 100);
    if (isActiveOrProcessing) {
      anyFileItemActiveOrProcessing = true;
      continue;
    }
    if (UPLOAD_COMPLETE_TEXT_RE.test(text)) {
      fileItemDone = true;
    }
    const hasSuccessIcon =
      item.matches('.icon-sprite-duihao, [class*="success"], .bcc-icon-success') ||
      Array.from(
        item.querySelectorAll<HTMLElement>(
          '.icon-sprite-duihao, [class*="success"], .bcc-icon-success',
        ),
      ).some((icon) => isElementVisible(icon));
    if (pct === 100 && hasSuccessIcon) {
      fileItemDone = true;
    }
    const replaceTargets = Array.from(
      item.querySelectorAll<HTMLElement>('button, a, [role="button"], span, div'),
    ).filter(
      (ctrl) =>
        ctrl.children.length <= 2 &&
        VIDEO_REPLACE_ACTION_RE.test(normalizeText(ctrl.textContent)),
    );
    const hasVisibleReplaceAction =
      replaceTargets.length > 0
        ? replaceTargets.some((ctrl) => isElementVisible(ctrl))
        : VIDEO_REPLACE_ACTION_RE.test(text);
    if (hasVisibleReplaceAction) {
      fileItemHasReplaceAction = true;
    }
  }

  const isEditManagerPage = /\/platform\/upload-manager(\/|$|\?)/i.test(url);
  const hasDoneSignal = hasFileItem
    ? !anyFileItemActiveOrProcessing && (fileItemDone || (coverHasImg && fileItemHasReplaceAction))
    : isEditManagerPage || coverHasImg || hasVisibleUploadDoneText(doc);

  const coverReady = Boolean(coverSlot) && !coverLoading && hasDoneSignal;

  if (coverReady) {
    return {
      uploadPhase: "ready",
      videoReady: true,
      coverReady: true,
      chaptersReady,
    };
  }

  return {
    uploadPhase: "processing",
    videoReady: false,
    coverReady: false,
    chaptersReady,
    statusText: "等待 B站视频上传解析完成",
  };
}

function inspectKuaishouReadiness(doc: Document): PlatformMediaReadiness {
  const hasDesc = Boolean(hasAnyVisible(doc, ["#work-description-edit"]));

  // Chapters readiness: `#chapter-guide` button visible & NOT disabled
  const chapterGuide =
    queryDeep<HTMLElement>("#chapter-guide", doc) ??
    queryDeep<HTMLElement>('[class*="_chapter_"]', doc);
  const chapterOpenBtn =
    chapterGuide?.querySelector<HTMLElement>('[class*="_chapter-btn_"] [class*="_button_"]') ??
    chapterGuide?.querySelector<HTMLElement>('[class*="_chapter-btn_"] button') ??
    chapterGuide?.querySelector<HTMLElement>('[class*="_chapter-btn_"]') ??
    null;
  const chaptersReady = Boolean(
    chapterOpenBtn && isElementVisible(chapterOpenBtn) && !isDisabledControl(chapterOpenBtn),
  );

  if (!hasDesc) {
    // If Kuaishou already left the dropzone and mounted its cover editor or preview video
    // while `#work-description-edit` is still hydrating, report `processing` instead of `idle`.
    const coverShellMounted = Boolean(
      hasAnyVisible(doc, [
        '[class*="_default-cover_"]',
        '[class*="_cover-full-editor_"]',
        '[class*="_high-cover-editor_"]',
        '[class*="_cover-editor_"]',
      ]),
    );
    if (coverShellMounted || hasReadyVideoElement(doc)) {
      return {
        uploadPhase: "processing",
        videoReady: false,
        coverReady: false,
        chaptersReady,
        statusText: "等待快手编辑表单与封面加载完成",
      };
    }
    return {
      uploadPhase: "idle",
      videoReady: false,
      coverReady: false,
      chaptersReady,
    };
  }

  // Cover readiness: loaded `_default-cover_ img[src]` OR (explicit upload-done + non-loading cover editor)
  // NEVER treat bare empty `_high-cover-editor_` alone as ready!
  const defaultCoverWrap = hasAnyVisible(doc, ['[class*="_default-cover_"]']);
  const coverImgLoaded = hasLoadedImgIn(defaultCoverWrap);

  const coverEditor = hasAnyVisible(doc, [
    '[class*="_cover-full-editor_"]',
    '[class*="_high-cover-editor_"]',
    '[class*="_cover-editor_"]',
  ]);
  const coverLoading = Boolean(
    coverEditor &&
      (hasVisibleSpinner(coverEditor) ||
        LOADING_CARD_TEXT_RE.test(normalizeText(coverEditor.textContent))),
  );

  const hasDoneText = hasVisibleUploadDoneText(doc);
  const coverReady =
    !coverLoading &&
    (coverImgLoaded || Boolean(coverEditor && !isDisabledControl(coverEditor) && hasDoneText));

  if (coverReady) {
    return {
      uploadPhase: "ready",
      videoReady: true,
      coverReady: true,
      chaptersReady,
    };
  }

  return {
    uploadPhase: "processing",
    videoReady: false,
    coverReady: false,
    chaptersReady,
    statusText: "等待快手视频上传与封面生成完成",
  };
}

function inspectPlatformMediaReadiness(
  platform: PlatformId,
  doc: Document,
  url: string,
): PlatformMediaReadiness {
  switch (platform) {
    case "channels":
      return inspectChannelsReadiness(getChannelsRoot(doc), doc);
    case "douyin":
      return inspectDouyinReadiness(doc);
    case "xiaohongshu":
      return inspectXiaohongshuReadiness(doc);
    case "bilibili":
      return inspectBilibiliReadiness(doc, url);
    case "kuaishou":
      return inspectKuaishouReadiness(doc);
  }
}

/**
 * Inspects live platform upload page state (login wall, CAPTCHA/verification,
 * upload failure, active upload progress, transcode/cover/chapter readiness).
 * Pure read-only DOM probe — never modifies page state or bypasses checks.
 */
export function inspectPlatformPageState(
  platform: PlatformId,
  doc: Document = document,
  urlOverride?: string,
): PageAutomationState {
  const url = urlOverride ?? doc.location?.href ?? "";
  const detectedPlatform = detectPlatformFromUrl(url) ?? platform;
  const hasVideoInput = detectVideoFileInput(platform, doc);

  const loginReason = detectLoginWall(platform, url, doc, hasVideoInput);
  if (loginReason) {
    return {
      platform: detectedPlatform,
      url,
      needsLogin: true,
      hasCaptcha: false,
      uploading: false,
      videoReady: false,
      uploadPhase: "idle",
      uploadProgress: null,
      hasVideoInput,
      coverReady: false,
      chaptersReady: false,
      reason: loginReason,
    };
  }

  const captchaReason = detectCaptchaOrVerification(doc);
  if (captchaReason) {
    return {
      platform: detectedPlatform,
      url,
      needsLogin: false,
      hasCaptcha: true,
      uploading: false,
      videoReady: false,
      uploadPhase: "idle",
      uploadProgress: null,
      hasVideoInput,
      coverReady: false,
      chaptersReady: false,
      reason: captchaReason,
    };
  }

  // 1. Check explicit upload/transcode failure BEFORE progress (failed uploads often freeze at X%)
  const uploadError = detectUploadFailure(platform, doc);
  if (uploadError) {
    return {
      platform: detectedPlatform,
      url,
      needsLogin: false,
      hasCaptcha: false,
      uploading: false,
      videoReady: false,
      uploadPhase: "failed",
      uploadProgress: null,
      uploadStatusText: uploadError,
      hasVideoInput,
      coverReady: false,
      chaptersReady: false,
      uploadError,
      reason: uploadError,
    };
  }

  // 2. Check active uploading / processing signals BEFORE platform ready checks
  const progressInfo = detectUploadProgress(platform, doc);
  const media = inspectPlatformMediaReadiness(platform, doc, url);
  const metadataReady = platform === "bilibili" &&
    queryAllDeep<HTMLInputElement>('input[placeholder*="稿件标题"], .video-title input.input-val', doc)
      .some((input) => isElementVisible(input) && !input.disabled && !input.readOnly);

  if (progressInfo) {
    return {
      platform: detectedPlatform,
      url,
      needsLogin: false,
      hasCaptcha: false,
      uploading: true,
      videoReady: false,
      uploadPhase: progressInfo.phase,
      uploadProgress: progressInfo.progress,
      uploadStatusText: progressInfo.statusText,
      hasVideoInput,
      coverReady: false,
      ...(metadataReady ? { bilibiliMetadataReady: true } : {}),
      chaptersReady: media.chaptersReady,
    };
  }

  // 3. No active progress bar/text -> rely on strict per-platform readiness
  const uploading = media.uploadPhase === "uploading" || media.uploadPhase === "processing";
  return {
    platform: detectedPlatform,
    url,
    needsLogin: false,
    hasCaptcha: false,
    uploading,
    videoReady: media.videoReady,
    uploadPhase: media.uploadPhase,
    uploadProgress: media.uploadPhase === "ready" ? 100 : null,
    uploadStatusText: media.statusText,
    hasVideoInput,
    coverReady: media.coverReady,
    ...(metadataReady ? { bilibiliMetadataReady: true } : {}),
    chaptersReady: media.chaptersReady,
  };
}

function getOpenOrClosedShadowRoot(el: Element): ShadowRoot | null {
  if (el.shadowRoot) return el.shadowRoot;
  try {
    const chromeDom = (
      globalThis as unknown as {
        chrome?: { dom?: { openOrClosedShadowRoot?: (node: Element) => ShadowRoot | null } };
      }
    ).chrome?.dom;
    if (typeof chromeDom?.openOrClosedShadowRoot === "function") {
      return chromeDom.openOrClosedShadowRoot(el);
    }
  } catch {
    // Ignore outside Chrome MV3 content script context
  }
  return null;
}

interface ResolvedPublishTrigger {
  element: HTMLElement;
  label: string;
  disabled: boolean;
  trigger: () => void;
}

function findXiaohongshuCustomPublishButton(doc: Document): ResolvedPublishTrigger | null {
  const host = queryAllDeep<HTMLElement>("xhs-publish-btn", doc).find((el) =>
    isElementVisible(el),
  );
  if (!host) return null;

  const submitText = normalizeText(host.getAttribute("submit-text")) || "发布";
  const hostDisabled =
    host.getAttribute("submit-disabled") === "true" ||
    host.getAttribute("submit-loading") === "true" ||
    host.getAttribute("is-publish") === "false";

  const shadow = getOpenOrClosedShadowRoot(host);
  if (shadow) {
    const shadowBtns = Array.from(
      shadow.querySelectorAll<HTMLElement>('button, [role="button"], .ce-btn, .d-button'),
    );
    const allowed = PLATFORM_PUBLISH_LABELS.xiaohongshu;
    const innerBtn =
      shadowBtns.find((b) => {
        const txt = normalizeText(b.textContent);
        return (
          (txt === submitText || allowed.includes(txt)) &&
          !/(暂存|草稿|取消|离开)/.test(txt)
        );
      }) ??
      shadowBtns.find((b) => {
        const cls = typeof b.className === "string" ? b.className : "";
        return /bg-red|primary/i.test(cls) && !/(暂存|草稿|取消|离开)/.test(normalizeText(b.textContent));
      });

    if (innerBtn) {
      return {
        element: host,
        label: normalizeText(innerBtn.textContent) || submitText,
        disabled: hostDisabled || isDisabledControl(innerBtn),
        trigger: () => {
          try {
            host.scrollIntoView?.({ behavior: "instant" as ScrollBehavior, block: "center" });
          } catch {
            // ignore in jsdom
          }
          innerBtn.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
          innerBtn.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
          innerBtn.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, cancelable: true }));
          innerBtn.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
          innerBtn.click();
        },
      };
    }
  }

  // Fallback when closed ShadowRoot isn't accessible (e.g. non-MV3 / tests):
  // `<xhs-publish-btn>` emits `new CustomEvent("publish", { bubbles: true, composed: true })` on click.
  return {
    element: host,
    label: submitText,
    disabled: hostDisabled,
    trigger: () => {
      try {
        host.scrollIntoView?.({ behavior: "instant" as ScrollBehavior, block: "center" });
      } catch {
        // ignore in jsdom
      }
      host.dispatchEvent(new CustomEvent("publish", { bubbles: true, composed: true }));
    },
  };
}

function clickElementNatively(el: HTMLElement): void {
  try {
    el.scrollIntoView?.({ behavior: "instant" as ScrollBehavior, block: "center" });
  } catch {
    // ignore in jsdom
  }
  el.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
  el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  el.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, cancelable: true }));
  el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
  el.click();
}

function findBilibiliPublishButton(doc: Document): ResolvedPublishTrigger | null {
  const direct = queryAllDeep<HTMLElement>(
    ".submit-container .submit-add, .submit-button-anchor .submit-add, span.submit-add",
    doc,
  ).find((el) => isElementVisible(el));
  if (!direct) return null;

  return {
    element: direct,
    label: normalizeText(direct.textContent) || "立即投稿",
    disabled: isDisabledControl(direct),
    trigger: () => clickElementNatively(direct),
  };
}

function findPrimaryPublishButton(platform: PlatformId, doc: Document): ResolvedPublishTrigger | null {
  if (platform === "xiaohongshu") {
    const xhsCustom = findXiaohongshuCustomPublishButton(doc);
    if (xhsCustom) return xhsCustom;
  }
  if (platform === "bilibili") {
    const biliBtn = findBilibiliPublishButton(doc);
    if (biliBtn) return biliBtn;
  }

  const allowedLabels = PLATFORM_PUBLISH_LABELS[platform];
  const candidates = queryAllDeep<HTMLElement>(
    'button, [role="button"], .submit-add, a[class*="btn"], span[class*="submit"], div[class*="button"], div[class*="btn"]',
    doc,
  );

  let best: { el: HTMLElement; score: number } | null = null;

  for (const el of candidates) {
    if (!isElementVisible(el)) continue;
    // Never match top/left navigation bar CTA buttons (e.g. Bilibili `#nav_upload_btn` "投稿", Douyin sidebar)
    if (
      el.id === "nav_upload_btn" ||
      el.closest('nav, aside, header, [class*="nav-"], [class*="sidebar"], [class*="menu"]')
    ) {
      continue;
    }
    const text = normalizeText(el.textContent);
    if (!text || text.length > 16) continue;
    if (!allowedLabels.includes(text)) continue;

    // Exclude draft / cancel / schedule buttons even if nested text overlaps
    if (/(草稿|暂存|取消|保存|重置|删除)/.test(text)) continue;

    // Guard against matching large layout wrapper divs that happen to contain a button
    if (el.tagName === "DIV") {
      if (el.querySelector("button, input, textarea")) continue;
      if (el.children.length > 2) continue;
      const rect = el.getBoundingClientRect?.();
      if (rect && (rect.width > 360 || rect.height > 90)) continue;
    }

    let score = 10;
    const exactRank = allowedLabels.indexOf(text);
    score += (allowedLabels.length - exactRank) * 5;
    if (el.tagName === "BUTTON") score += 4;

    const cls = typeof el.className === "string" ? el.className : "";
    if (/(primary|submit|publish|confirm|main|red|blue)/i.test(cls)) score += 6;
    if (el.closest('footer, [class*="footer"], [class*="submit"], [class*="action-bar"], [class*="btn-group"]')) {
      score += 5;
    }
    if (isDisabledControl(el)) score -= 50;

    if (!best || score > best.score) {
      best = { el, score };
    }
  }

  if (!best) return null;
  const button = best.el;
  return {
    element: button,
    label: normalizeText(button.textContent),
    disabled: isDisabledControl(button),
    trigger: () => clickElementNatively(button),
  };
}

export interface ExecutePublishOptions {
  watchMs?: number;
  pollMs?: number;
  urlGetter?: () => string;
}

/**
 * Opt-in final publish click — ONLY invoked by `EXECUTE_PUBLISH_CLICK` during
 * an explicit `auto_publish` queue job after strict 0-error pre-flight validation.
 * Immediately pauses and hands off to the user if login or CAPTCHA/verification appears.
 */
export async function executeOptInPublishClick(
  platform: PlatformId,
  doc: Document = document,
  opts: ExecutePublishOptions = {},
): Promise<OptInPublishResult> {
  const watchMs = opts.watchMs ?? 10_000;
  const pollMs = opts.pollMs ?? 400;
  const getUrl = opts.urlGetter ?? (() => doc.location?.href ?? "");

  const preCheck = inspectPlatformPageState(platform, doc, getUrl());
  if (preCheck.needsLogin) {
    return {
      clicked: false,
      published: false,
      needsVerification: true,
      message: preCheck.reason ?? "页面需要重新登录，已暂停自动发布",
    };
  }
  if (preCheck.hasCaptcha) {
    return {
      clicked: false,
      published: false,
      needsVerification: true,
      message: preCheck.reason ?? "检测到安全验证，已暂停自动发布等待人工处理",
    };
  }

  const publishTarget = findPrimaryPublishButton(platform, doc);
  if (!publishTarget) {
    return {
      clicked: false,
      published: false,
      needsVerification: false,
      message: `未找到「${PLATFORM_PUBLISH_LABELS[platform][0]}」按钮，请手动核对页面后发布`,
    };
  }
  if (publishTarget.disabled) {
    return {
      clicked: false,
      published: false,
      needsVerification: false,
      message: `「${publishTarget.label}」按钮当前处于禁用状态（可能视频仍在处理或必填项未通过校验）`,
    };
  }

  const beforeUrl = getUrl();
  publishTarget.trigger();
  let handledBiliProtocol = false;

  const deadline = Date.now() + watchMs;
  while (Date.now() < deadline) {
    await sleep(pollMs);

    // Handle Bilibili creator protocol confirmation dialog if it pops up on submit
    if (platform === "bilibili" && !handledBiliProtocol) {
      const protocolFooter = queryAllDeep<HTMLElement>(".up-protocol-footer", doc).find((el) =>
        isElementVisible(el),
      );
      if (protocolFooter) {
        const agreeBox = queryAllDeep<HTMLElement>(
          '.up-protocol-content-agree input[type="checkbox"], .up-protocol-content-agree .bcc-checkbox, .up-protocol-content-agree label',
          doc,
        ).find((el) => isElementVisible(el));
        if (agreeBox) {
          agreeBox.click();
          await sleep(150);
        }
        const protoSubmit = queryAllDeep<HTMLElement>(
          "button, .bcc-button, [role='button']",
          protocolFooter,
        ).find((el) => isElementVisible(el) && !isDisabledControl(el));
        if (protoSubmit) {
          handledBiliProtocol = true;
          clickElementNatively(protoSubmit);
          continue;
        }
      }
    }

    const postCaptcha = detectCaptchaOrVerification(doc);
    if (postCaptcha) {
      return {
        clicked: true,
        published: false,
        needsVerification: true,
        message: postCaptcha,
      };
    }

    const currentUrl = getUrl();
    if (currentUrl && beforeUrl && currentUrl !== beforeUrl) {
      const loginAfter = detectLoginWall(platform, currentUrl, doc);
      if (loginAfter) {
        return {
          clicked: true,
          published: false,
          needsVerification: true,
          message: loginAfter,
        };
      }
      return {
        clicked: true,
        published: true,
        needsVerification: false,
        publishedUrl: currentUrl,
        message: "已点击发布且页面跳转至发布完成状态",
      };
    }

    const dialogTexts = collectVisibleDialogTexts(doc);
    for (const text of dialogTexts) {
      if (SUCCESS_TEXT_RE.test(text)) {
        return {
          clicked: true,
          published: true,
          needsVerification: false,
          publishedUrl: currentUrl || undefined,
          message: `平台提示发布成功（${text.slice(0, 40)}）`,
        };
      }
      if (PUBLISH_ERROR_TEXT_RE.test(text)) {
        return {
          clicked: true,
          published: false,
          needsVerification: false,
          message: `点击发布后平台提示校验错误：${text.slice(0, 80)}`,
        };
      }
    }
  }

  // Fallback check: did the publish button disappear from the DOM after clicking?
  const buttonStillVisible =
    publishTarget.element.isConnected && isElementVisible(publishTarget.element);
  if (!buttonStillVisible) {
    return {
      clicked: true,
      published: true,
      needsVerification: false,
      publishedUrl: getUrl() || undefined,
      message: "已点击发布且发布表单已提交关闭",
    };
  }

  const clickedHint = `${publishTarget.element.tagName.toLowerCase()}${
    publishTarget.element.className
      ? `.${String(publishTarget.element.className).trim().split(/\s+/).slice(0, 2).join(".")}`
      : ""
  }「${publishTarget.label}」`;
  return {
    clicked: true,
    published: false,
    needsVerification: true,
    message: `已点击 ${clickedHint}，但未在 10 秒内检测到明确的成功跳转或提示，请在浏览器中确认发布状态`,
  };
}
