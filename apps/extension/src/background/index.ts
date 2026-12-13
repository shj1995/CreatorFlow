import {
  detectPlatformFromUrl,
  PLATFORM_IDS,
  PLATFORM_RULES,
  type FillReport,
  type FillStepResult,
  type PlatformId,
  type TagPlacement,
} from "@creatorflow/shared";
import {
  checkApiHealth,
  fetchLocalAppSettings,
  getWorkById,
  listLocalAccounts,
  listWorks,
  prepareFillAssets,
  pushLocalCustomSelectors,
  revealVideoInFinder,
  saveFillLog,
  streamWorkVideoToTab,
  updatePublishState,
} from "../shared/api-gateway";
import type {
  ActiveTabInfo,
  BackgroundRequest,
  BroadcastEvent,
  ContentRequest,
  PipelineStage,
  VideoUploadPhase,
} from "../shared/messages";
import {
  getExtensionSettings,
  onExtensionSettingsChanged,
  saveExtensionSettings,
} from "../shared/storage";
import {
  AccountRunnerController,
  handlePairingTabIfMatched,
  RUNNER_KEEPALIVE_ALARM,
} from "./runner";
import { runUploadThenWaitForReady, startBilibiliPrefill } from "./upload-wait";

const SIDEPANEL_PATH = "sidepanel.html";

const CREATOR_DOMAIN_MAP: Array<{ host: string; platform: PlatformId }> = [
  { host: "member.bilibili.com", platform: "bilibili" },
  { host: "creator.douyin.com", platform: "douyin" },
  { host: "creator.xiaohongshu.com", platform: "xiaohongshu" },
  { host: "channels.weixin.qq.com", platform: "channels" },
  { host: "cp.kuaishou.com", platform: "kuaishou" },
];

function detectPlatformLoose(url: string | undefined): {
  platform: PlatformId | null;
  isUploadPage: boolean;
} {
  if (!url) return { platform: null, isUploadPage: false };
  const strict = detectPlatformFromUrl(url);
  if (strict) {
    return { platform: strict, isUploadPage: true };
  }
  try {
    const parsed = new URL(url);
    const match = CREATOR_DOMAIN_MAP.find((item) => parsed.hostname === item.host);
    if (match) {
      return { platform: match.platform, isUploadPage: false };
    }
  } catch {
    // ignore malformed URLs (chrome://, about:, etc.)
  }
  return { platform: null, isUploadPage: false };
}

async function updateBadgeForTab(
  tabId: number,
  url?: string,
  autoHide?: boolean,
): Promise<void> {
  const { platform } = detectPlatformLoose(url);
  try {
    if (platform) {
      const rule = PLATFORM_RULES[platform];
      await chrome.action.setBadgeText({ tabId, text: rule.badgeChar });
      await chrome.action.setBadgeBackgroundColor({ tabId, color: rule.color });
      if (chrome.action.setBadgeTextColor) {
        await chrome.action.setBadgeTextColor({ tabId, color: "#FFFFFF" });
      }
      await chrome.action.setTitle({
        tabId,
        title: `打开 CreatorFlow 创流侧边栏（${rule.shortName}）`,
      });
    } else {
      await chrome.action.setBadgeText({ tabId, text: "" });
      const shouldAutoHide =
        autoHide !== undefined ? autoHide : (await getExtensionSettings()).autoHideSidePanel;
      await chrome.action.setTitle({
        tabId,
        title: shouldAutoHide
          ? "CreatorFlow 创流（仅在 B站/抖音/小红书/视频号/快手 创作页面显示侧边栏）"
          : "打开 CreatorFlow 创流侧边栏",
      });
    }
  } catch {
    // Tab may have closed while updating badge
  }
}

async function syncSidePanelForTab(
  tabId: number,
  url?: string,
  autoHide?: boolean,
): Promise<void> {
  if (!chrome.sidePanel?.setOptions) return;
  const shouldAutoHide =
    autoHide !== undefined ? autoHide : (await getExtensionSettings()).autoHideSidePanel;
  const { platform } = detectPlatformLoose(url);

  try {
    if (!shouldAutoHide || platform) {
      await chrome.sidePanel.setOptions({
        tabId,
        path: SIDEPANEL_PATH,
        enabled: true,
      });
    } else {
      await chrome.sidePanel.setOptions({
        tabId,
        enabled: false,
      });
    }
  } catch {
    // Tab may have closed or be a restricted internal page
  }
}

async function syncAllTabsSidePanel(autoHide?: boolean): Promise<void> {
  if (!chrome.sidePanel?.setOptions) return;
  const shouldAutoHide =
    autoHide !== undefined ? autoHide : (await getExtensionSettings()).autoHideSidePanel;

  try {
    // When autoHide is on, disable the global fallback panel so non-creator tabs hide it cleanly;
    // when autoHide is off, enable the global panel across all sites.
    if (shouldAutoHide) {
      await chrome.sidePanel.setOptions({ enabled: false });
    } else {
      await chrome.sidePanel.setOptions({
        path: SIDEPANEL_PATH,
        enabled: true,
      });
    }
  } catch {
    // Ignore on Chrome builds lacking global setOptions
  }

  try {
    const tabs = await chrome.tabs.query({});
    await Promise.all(
      tabs
        .filter((t): t is chrome.tabs.Tab & { id: number } => typeof t.id === "number")
        .map(async (tab) => {
          const url = tab.url ?? tab.pendingUrl;
          await Promise.all([
            updateBadgeForTab(tab.id, url, shouldAutoHide),
            syncSidePanelForTab(tab.id, url, shouldAutoHide),
          ]);
        }),
    );
  } catch {
    // Ignore tab query errors
  }
}

function broadcastEvent(event: BroadcastEvent): void {
  chrome.runtime.sendMessage(event).catch(() => {
    // Expected when Side Panel is closed
  });
}

async function sendToTabWithInjection<TResponse>(
  tabId: number,
  message: ContentRequest,
  injectIfMissing = true,
): Promise<TResponse> {
  try {
    return (await chrome.tabs.sendMessage(tabId, message)) as TResponse;
  } catch (err) {
    if (!injectIfMissing) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    if (
      msg.includes("Receiving end does not exist") ||
      msg.includes("Could not establish connection")
    ) {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ["content.js"],
      });
      await new Promise((r) => setTimeout(r, 120));
      return (await chrome.tabs.sendMessage(tabId, message)) as TResponse;
    }
    throw err;
  }
}

async function inspectActiveTab(): Promise<ActiveTabInfo> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab?.id) {
    return {
      tabId: null,
      url: "",
      title: "",
      platform: null,
      isUploadPage: false,
      contentScriptReady: false,
    };
  }

  const url = tab.url ?? "";
  const title = tab.title ?? "";
  const { platform, isUploadPage } = detectPlatformLoose(url);
  let contentScriptReady = false;
  let resolvedPlatform = platform;

  if (platform) {
    try {
      const ping = await sendToTabWithInjection<{
        platform: PlatformId | null;
        url: string;
        title: string;
      }>(tab.id, { type: "PING_PLATFORM" });
      contentScriptReady = true;
      if (ping?.platform) {
        resolvedPlatform = ping.platform;
      }
    } catch {
      contentScriptReady = false;
    }
  }

  return {
    tabId: tab.id,
    url,
    title,
    platform: resolvedPlatform,
    isUploadPage,
    contentScriptReady,
  };
}

const runner = new AccountRunnerController({
  sendToTabWithInjection,
  broadcastEvent,
  syncSidePanelForTab,
  inspectActiveTab: async () => {
    const info = await inspectActiveTab();
    return { platform: info.platform, url: info.url };
  },
});

interface SidePanelPipelineRun {
  tabId: number;
  runId: string;
  platform: PlatformId;
  abortController: AbortController;
  skipWaitController: AbortController;
  prefill?: ReturnType<typeof startBilibiliPrefill>;
  pageChanged?: boolean;
}

const activeSidePanelPipelines = new Map<number, SidePanelPipelineRun>();

chrome.tabs.onRemoved.addListener((tabId) => {
  const existing = activeSidePanelPipelines.get(tabId);
  if (existing && !existing.abortController.signal.aborted) {
    existing.abortController.abort();
  }
});

async function scanOpenPairingTabs(): Promise<void> {
  try {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (typeof tab.id === "number" && tab.url) {
        const matched = await handlePairingTabIfMatched(tab.id, tab.url, runner);
        if (matched) break;
      }
    }
  } catch {
    // Ignore tab query errors
  }
}

// Configure Side Panel to open directly when clicking toolbar icon, and enforce per-site auto-hide
async function initSidePanelBehavior(): Promise<void> {
  try {
    if (chrome.sidePanel?.setPanelBehavior) {
      await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
    }
  } catch {
    // Ignore on Chrome builds lacking setPanelBehavior
  }
  await syncAllTabsSidePanel();
  await scanOpenPairingTabs();
  await runner.syncWithSettings(false);
}

chrome.runtime.onInstalled.addListener(() => {
  void initSidePanelBehavior();
});

chrome.runtime.onStartup.addListener(() => {
  void initSidePanelBehavior();
});

chrome.alarms?.onAlarm.addListener((alarm) => {
  if (alarm.name === RUNNER_KEEPALIVE_ALARM) {
    void runner.syncWithSettings(false);
  }
});

// Ensure existing tabs are synced even after service worker restarts
void initSidePanelBehavior();

// Re-sync all open tabs & background runner WS immediately when settings change in Options or /pair
onExtensionSettingsChanged((next) => {
  void syncAllTabsSidePanel(next.autoHideSidePanel);
  void runner.syncWithSettings(false);
});

chrome.tabs.onCreated.addListener((tab) => {
  if (typeof tab.id !== "number") return;
  const url = tab.url ?? tab.pendingUrl;
  void updateBadgeForTab(tab.id, url);
  void syncSidePanelForTab(tab.id, url);
});

// Event-driven active tab tracking, per-site Side Panel auto-hide & toolbar badge updates (zero polling)
chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  try {
    const tab = await chrome.tabs.get(tabId);
    const url = tab.url ?? tab.pendingUrl;
    await Promise.all([updateBadgeForTab(tabId, url), syncSidePanelForTab(tabId, url)]);
    const { platform, isUploadPage } = detectPlatformLoose(url);
    broadcastEvent({
      type: "ACTIVE_TAB_CHANGED",
      tab: {
        tabId,
        url: url ?? "",
        title: tab.title ?? "",
        platform,
        isUploadPage,
        contentScriptReady: Boolean(platform),
      },
    });
  } catch {
    // Ignore closed tabs
  }
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  const pipeline = activeSidePanelPipelines.get(tabId);
  if (pipeline?.platform === "bilibili" && (changeInfo.status === "loading" || changeInfo.url)) {
    pipeline.pageChanged = true;
    if (pipeline.prefill) pipeline.abortController.abort();
  }
  if (!changeInfo.url && changeInfo.status !== "complete") return;
  const url = changeInfo.url ?? tab.url ?? tab.pendingUrl;
  await Promise.all([updateBadgeForTab(tabId, url), syncSidePanelForTab(tabId, url)]);
  if (changeInfo.status === "complete") {
    void handlePairingTabIfMatched(tabId, url, runner);
  }
  if (tab.active) {
    const { platform, isUploadPage } = detectPlatformLoose(url);
    broadcastEvent({
      type: "ACTIVE_TAB_CHANGED",
      tab: {
        tabId,
        url: url ?? "",
        title: tab.title ?? "",
        platform,
        isUploadPage,
        contentScriptReady: Boolean(platform),
      },
    });
  }
});

// Event-driven Side Panel heartbeat: shares the singleton AccountRunnerController WebSocket
// so each Chrome Profile maintains exactly ONE account-bound WS connection.
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "sidepanel-heartbeat") return;

  let closed = false;

  const pingNow = async () => {
    if (closed) return;
    const settings = await getExtensionSettings();
    const result = await checkApiHealth(settings);
    broadcastEvent({ type: "HEALTH_STATUS_UPDATE", result });

    if (settings.mode === "local" && result.ok) {
      await runner.syncWithSettings(false);
    }
    broadcastEvent({ type: "RUNNER_STATUS_UPDATE", status: runner.getStatus() });
  };

  void pingNow();
  const timer = setInterval(() => {
    void pingNow();
  }, 15_000);

  port.onDisconnect.addListener(() => {
    closed = true;
    clearInterval(timer);
  });
});

interface BilibiliChapterFrameResult {
  matched: boolean;
  ok: boolean;
  saved: boolean;
  unchanged: boolean;
  chapterCount: number;
  errorMessage?: string;
}

/**
 * Self-contained script injected via chrome.scripting.executeScript(allFrames: true)
 * into Bilibili's cross-origin chapter editor iframe:
 * https://www.bilibili.com/web/player/index.html?source_type=editor&scene=chapter...
 */
async function bilibiliChapterIframeWorker(
  chaptersText: string,
  expectedCount: number,
): Promise<BilibiliChapterFrameResult | null> {
  if (
    !location.href.includes("/web/player/index.html") ||
    !location.search.includes("scene=chapter")
  ) {
    return null;
  }

  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

  const waitFor = async <T extends Element>(
    selector: string,
    timeoutMs: number,
  ): Promise<T | null> => {
    const start = Date.now();
    while (Date.now() - start <= timeoutMs) {
      const el = document.querySelector<T>(selector);
      if (el) return el;
      await sleep(80);
    }
    return null;
  };

  // 1. Wait for Vue chapter manager UI to boot
  const textEditorBtn = await waitFor<HTMLElement>(".chapter-manager-text-editor-btn", 6000);
  if (!textEditorBtn) {
    return {
      matched: true,
      ok: false,
      saved: false,
      unchanged: false,
      chapterCount: 0,
      errorMessage: "章节编辑器 iframe 未加载出「章节文本编辑器」按钮",
    };
  }

  // 2. Open bulk text editor modal ("章节文本编辑器")
  let textarea = document.querySelector<HTMLTextAreaElement>("textarea.text-area");
  if (!textarea) {
    textEditorBtn.click();
    textarea = await waitFor<HTMLTextAreaElement>("textarea.text-area", 2500);
  }
  if (!textarea) {
    return {
      matched: true,
      ok: false,
      saved: false,
      unchanged: false,
      chapterCount: 0,
      errorMessage: "点击「章节文本编辑器」后未出现文本框",
    };
  }

  // 3. Inject formatted chapter lines via native prototype setter
  textarea.focus();
  const protoDesc = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
  if (protoDesc?.set) {
    protoDesc.set.call(textarea, chaptersText);
  } else {
    textarea.value = chaptersText;
  }
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
  textarea.dispatchEvent(new Event("change", { bubbles: true }));
  await sleep(220);

  // 4. Click "转换成章节列表"
  const convertBtn = document.querySelector<HTMLButtonElement>("button.save-button");
  if (!convertBtn) {
    return {
      matched: true,
      ok: false,
      saved: false,
      unchanged: false,
      chapterCount: 0,
      errorMessage: "未找到「转换成章节列表」按钮",
    };
  }
  convertBtn.click();

  // 5. Wait for conversion to succeed (textarea closes) or validation error to appear
  const convertDeadline = Date.now() + 2500;
  let lastError = "";
  while (Date.now() < convertDeadline) {
    await sleep(100);
    const errEl = document.querySelector<HTMLElement>(".error-message, .bili-message.error");
    if (errEl && (errEl.textContent || "").trim()) {
      lastError = (errEl.textContent || "").trim();
    }
    if (!document.querySelector("textarea.text-area")) {
      lastError = "";
      break;
    }
  }

  if (document.querySelector("textarea.text-area")) {
    const errText =
      lastError ||
      (document.querySelector(".error-message")?.textContent ?? "").trim() ||
      "章节文本格式未通过 B站校验";
    document.querySelector<HTMLButtonElement>("button.close-button")?.click();
    return {
      matched: true,
      ok: false,
      saved: false,
      unchanged: false,
      chapterCount: 0,
      errorMessage: errText,
    };
  }

  await sleep(250);

  // 6. Read actual chapter count and check "保存" button state
  const countText = (document.querySelector(".chapter-manager-chapter-count")?.textContent ?? "").trim();
  const countMatch = countText.match(/(\d+)/);
  const chapterCount = countMatch ? Number.parseInt(countMatch[1], 10) : expectedCount;

  const saveBtn = await waitFor<HTMLButtonElement>("button.chapter-manager-save-btn", 1500);
  if (!saveBtn) {
    return {
      matched: true,
      ok: false,
      saved: false,
      unchanged: false,
      chapterCount,
      errorMessage: "章节已转换但未找到「保存」按钮",
    };
  }

  const isDisabled =
    saveBtn.disabled ||
    saveBtn.getAttribute("aria-disabled") === "true" ||
    saveBtn.classList.contains("is-disabled") ||
    saveBtn.classList.contains("disabled");

  if (isDisabled) {
    return {
      matched: true,
      ok: true,
      saved: true,
      unchanged: true,
      chapterCount,
    };
  }

  // Trigger 保存 asynchronously right after returning so parent closing the iframe
  // cannot abort chrome.scripting.executeScript's return channel.
  window.setTimeout(() => {
    saveBtn.click();
  }, 40);

  return {
    matched: true,
    ok: true,
    saved: true,
    unchanged: false,
    chapterCount,
  };
}

async function handleMessage(
  request: BackgroundRequest,
  sender?: chrome.runtime.MessageSender,
): Promise<unknown> {
  switch (request.type) {
    case "BG_HEALTH_CHECK": {
      const settings = await getExtensionSettings();
      return checkApiHealth(settings);
    }

    case "BG_TEST_CONNECTION": {
      return checkApiHealth(request.settings);
    }

    case "BG_LIST_WORKS": {
      try {
        const settings = await getExtensionSettings();
        const data = await listWorks(settings, request.params);
        return { ok: true, data };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }

    case "BG_GET_WORK": {
      try {
        const settings = await getExtensionSettings();
        const data = await getWorkById(settings, request.id);
        return { ok: true, data };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }

    case "BG_MARK_PUBLISHED": {
      try {
        const settings = await getExtensionSettings();
        const data = await updatePublishState(
          settings,
          request.workId,
          request.platform,
          request.input,
        );
        return { ok: true, data };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }

    case "BG_SAVE_FILL_LOG": {
      try {
        const settings = await getExtensionSettings();
        await saveFillLog(settings, request.report);
        return { ok: true, data: { saved: true } };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }

    case "BG_REVEAL_VIDEO": {
      try {
        const settings = await getExtensionSettings();
        const data = await revealVideoInFinder(settings, request.path);
        return { ok: true, data };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }

    case "BG_OPEN_PENDING_PLATFORMS": {
      try {
        const targetPlatforms =
          request.platforms ??
          PLATFORM_IDS.filter((p) => request.work.publishStates[p]?.status !== "published");
        const opened: PlatformId[] = [];
        const urls: string[] = [];
        for (const platform of targetPlatforms) {
          const url = PLATFORM_RULES[platform].uploadUrl;
          const created = await chrome.tabs.create({ url, active: false });
          if (typeof created.id === "number") {
            void syncSidePanelForTab(created.id, url);
          }
          opened.push(platform);
          urls.push(url);
        }
        return { ok: true, data: { opened, urls } };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }

    case "BG_OPEN_URL": {
      try {
        const tab = await chrome.tabs.create({ url: request.url, active: true });
        if (typeof tab.id === "number") {
          void syncSidePanelForTab(tab.id, request.url);
        }
        return { ok: true, data: { tabId: tab.id } };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }

    case "BG_PING_ACTIVE_TAB": {
      return inspectActiveTab();
    }

    case "BG_DIAGNOSE_ACTIVE_TAB": {
      try {
        const res = await sendToTabWithInjection<
          { ok: true; data: unknown } | { ok: false; error: string }
        >(request.tabId, { type: "DIAGNOSE_PAGE" });
        return res;
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }

    case "BG_CAPTURE_TAB_URL": {
      try {
        const res = await sendToTabWithInjection<
          { ok: true; url: string; title: string } | { ok: false; error: string }
        >(request.tabId, { type: "CAPTURE_CURRENT_URL" });
        if (res.ok) {
          return { ok: true, data: { url: res.url, title: res.title } };
        }
      } catch {
        // Fallback to chrome.tabs.get
      }
      try {
        const tab = await chrome.tabs.get(request.tabId);
        return { ok: true, data: { url: tab.url ?? "", title: tab.title ?? "" } };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }

    case "BG_SYNC_LOCAL_SELECTORS": {
      try {
        const settings = await getExtensionSettings();
        const remoteSettings = await fetchLocalAppSettings(settings);
        const remoteSelectors = remoteSettings?.customSelectors ?? {};
        const merged = { ...settings.customSelectors };
        for (const p of PLATFORM_IDS) {
          if (remoteSelectors[p]) {
            merged[p] = {
              ...(remoteSelectors[p] ?? {}),
              ...(settings.customSelectors[p] ?? {}),
            };
          }
        }

        const remoteTagPlacement = remoteSettings?.publishingDefaults?.tagPlacement;
        const shouldAdoptTagPlacement =
          Boolean(remoteTagPlacement) &&
          (request.forceApplyDefaults || !settings.tagPlacementOverridden);

        await saveExtensionSettings({
          customSelectors: merged,
          ...(shouldAdoptTagPlacement && remoteTagPlacement
            ? {
                fillOptions: {
                  ...settings.fillOptions,
                  tagPlacement: remoteTagPlacement,
                },
                tagPlacementOverridden: false,
              }
            : {}),
        });

        return {
          ok: true,
          data: {
            customSelectors: merged,
            publishingDefaults: remoteSettings?.publishingDefaults,
          },
        };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }

    case "BG_PUSH_LOCAL_SELECTORS": {
      try {
        const settings = await getExtensionSettings();
        if (settings.mode !== "local") {
          return { ok: true, data: { synced: false } };
        }
        await pushLocalCustomSelectors(settings, request.customSelectors);
        return { ok: true, data: { synced: true } };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }

    case "BG_TRIGGER_FILL": {
      try {
        const settings = await getExtensionSettings();
        const assets = await prepareFillAssets(settings, request.work, request.platform, {
          uploadCover: request.options.uploadCover,
          uploadVideoSmallOnly: false,
        });
        const warnings = [...assets.warnings];

        let videoTransferId: string | undefined;
        if (request.options.uploadVideoSmallOnly) {
          const streamed = await streamWorkVideoToTab(settings, request.work, (msg) =>
            sendToTabWithInjection(request.tabId, msg),
          );
          if (streamed.ok) {
            videoTransferId = streamed.transferId;
          } else {
            warnings.push(streamed.warning);
          }
        }

        // Merge local desktop custom selectors & publishing defaults (if reachable) under extension overrides
        let mergedPlatformSelectors: Record<string, string> = {
          ...(settings.customSelectors[request.platform] ?? {}),
        };
        let desktopTagPlacement: TagPlacement | undefined;
        if (settings.mode === "local") {
          try {
            const remoteAppSettings = await fetchLocalAppSettings(settings);
            const remoteSelectors = remoteAppSettings?.customSelectors;
            if (remoteSelectors?.[request.platform]) {
              mergedPlatformSelectors = {
                ...remoteSelectors[request.platform],
                ...mergedPlatformSelectors,
              };
            }
            desktopTagPlacement = remoteAppSettings?.publishingDefaults?.tagPlacement;
          } catch {
            // Non-fatal: continue with extension storage overrides
          }
        }

        const effectiveOptions = {
          ...request.options,
          tagPlacement:
            (settings.tagPlacementOverridden
              ? request.options.tagPlacement
              : (desktopTagPlacement ?? request.options.tagPlacement)) ?? "append_newline",
        };

        const response = await sendToTabWithInjection<
          { ok: true; report: FillReport } | { ok: false; error: string }
        >(request.tabId, {
          type: "EXECUTE_FILL",
          runId: request.runId,
          work: request.work,
          platform: request.platform,
          options: effectiveOptions,
          coverAsset: assets.coverAsset,
          fourByThreeCoverAsset: assets.fourByThreeCoverAsset,
          landscapeCoverAsset: assets.landscapeCoverAsset,
          portraitCoverAsset: assets.portraitCoverAsset,
          videoAsset: null,
          videoTransferId,
          customSelectors: mergedPlatformSelectors,
        });

        if (!response.ok) {
          return { ok: false, error: response.error };
        }

        // Persist fill status & report back to Local API (non-fatal if API temporarily unavailable)
        const report = response.report;
        const currentState = request.work.publishStates[request.platform];
        const nextStatus =
          currentState?.status === "published"
            ? "published"
            : report.errorCount > 0 && report.successCount === 0
              ? "failed"
              : "filled";
        const firstError = report.steps.find((s) => s.status === "error")?.message ?? null;

        try {
          await updatePublishState(settings, request.work.id, request.platform, {
            status: nextStatus,
            lastFilledAt: report.finishedAt,
            lastError: firstError,
            fillReport: report,
          });
        } catch {
          // Best-effort writeback
        }

        return { ok: true, data: { report, warnings } };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }

    case "BG_UPLOAD_VIDEO": {
      try {
        const settings = await getExtensionSettings();
        const warnings: string[] = [];
        const streamed = await streamWorkVideoToTab(settings, request.work, (msg) =>
          sendToTabWithInjection(request.tabId, msg),
        );
        let videoTransferId: string | undefined;
        if (streamed.ok) {
          videoTransferId = streamed.transferId;
        } else {
          warnings.push(streamed.warning);
        }

        let mergedPlatformSelectors: Record<string, string> = {
          ...(settings.customSelectors[request.platform] ?? {}),
        };
        if (settings.mode === "local") {
          try {
            const remoteAppSettings = await fetchLocalAppSettings(settings);
            const remoteSelectors = remoteAppSettings?.customSelectors;
            if (remoteSelectors?.[request.platform]) {
              mergedPlatformSelectors = {
                ...remoteSelectors[request.platform],
                ...mergedPlatformSelectors,
              };
            }
          } catch {
            // Non-fatal
          }
        }

        const response = await sendToTabWithInjection<
          { ok: true; step: FillStepResult } | { ok: false; error: string }
        >(request.tabId, {
          type: "EXECUTE_UPLOAD_VIDEO",
          work: request.work,
          platform: request.platform,
          videoAsset: null,
          videoTransferId,
          customSelectors: mergedPlatformSelectors,
        });

        if (!response.ok) {
          return { ok: false, error: response.error };
        }

        return { ok: true, data: { step: response.step, warnings } };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }

    case "BG_UPLOAD_AND_FILL": {
      const { tabId, work, platform } = request;
      if (activeSidePanelPipelines.has(tabId)) {
        return { ok: false, error: "当前标签页已有上传并填充任务正在执行中" };
      }

      const runId =
        request.runId?.trim() || `sp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const abortController = new AbortController();
      const skipWaitController = new AbortController();
      const pipelineRun: SidePanelPipelineRun = {
        tabId,
        runId,
        platform,
        abortController,
        skipWaitController,
      };
      activeSidePanelPipelines.set(tabId, pipelineRun);

      const emitStage = (
        stage: PipelineStage,
        message: string,
        extra?: {
          uploadProgress?: number | null;
          uploadPhase?: VideoUploadPhase;
          canSkipWait?: boolean;
        },
      ) => {
        broadcastEvent({
          type: "PIPELINE_STAGE_UPDATE",
          tabId,
          runId,
          platform,
          stage,
          message,
          uploadProgress: extra?.uploadProgress,
          uploadPhase: extra?.uploadPhase,
          canSkipWait: extra?.canSkipWait,
        });
      };

      try {
        const settings = await getExtensionSettings();

        let mergedPlatformSelectors: Record<string, string> = {
          ...(settings.customSelectors[platform] ?? {}),
        };
        let desktopTagPlacement: TagPlacement | undefined;
        if (settings.mode === "local") {
          try {
            const remoteAppSettings = await fetchLocalAppSettings(settings);
            const remoteSelectors = remoteAppSettings?.customSelectors;
            if (remoteSelectors?.[platform]) {
              mergedPlatformSelectors = {
                ...remoteSelectors[platform],
                ...mergedPlatformSelectors,
              };
            }
            desktopTagPlacement = remoteAppSettings?.publishingDefaults?.tagPlacement;
          } catch {
            // Non-fatal
          }
        }

        const baseOptions = request.options ?? settings.fillOptions;
        const effectiveOptions = {
          ...baseOptions,
          uploadVideoSmallOnly: false,
          tagPlacement:
            (settings.tagPlacementOverridden
              ? baseOptions.tagPlacement
              : (desktopTagPlacement ?? baseOptions.tagPlacement)) ?? "append_newline",
        };

        // Step 1: Upload video (if idle) & wait for platform upload/cover completion
        const waitOutcome = await runUploadThenWaitForReady({
          tabId,
          platform,
          work,
          settings,
          customSelectors: mergedPlatformSelectors,
          sendToTab: sendToTabWithInjection,
          signal: abortController.signal,
          skipWaitSignal: skipWaitController.signal,
          onBilibiliFormReady: () => {
            if (pipelineRun.pageChanged) return abortController.abort();
            pipelineRun.prefill = startBilibiliPrefill(sendToTabWithInjection, tabId, abortController.signal, {
              type: "PREFILL_BILIBILI", runId, work, options: effectiveOptions, customSelectors: mergedPlatformSelectors,
            });
          },
          onStage: (ev) => {
            emitStage(ev.stage, ev.message, {
              uploadProgress: ev.uploadProgress,
              uploadPhase: ev.uploadPhase,
              canSkipWait: ev.canSkipWait,
            });
          },
        });

        if (waitOutcome.outcome === "cancelled" || abortController.signal.aborted) {
          const message = waitOutcome.outcome === "cancelled" ? waitOutcome.stageMessage : "任务已取消";
          emitStage("cancelled", message, { canSkipWait: false });
          return {
            ok: true,
            data: {
              warnings: [],
              outcome: "cancelled",
              message,
            },
          };
        }

        if (waitOutcome.outcome === "failed") {
          emitStage("error", waitOutcome.errorMessage, { canSkipWait: false });
          return {
            ok: true,
            data: {
              warnings: [waitOutcome.errorMessage],
              outcome: "failed",
              message: waitOutcome.stageMessage,
              attentionReason: waitOutcome.errorMessage,
            },
          };
        }

        if (waitOutcome.outcome === "needs_attention") {
          emitStage("needs_attention", waitOutcome.attentionReason, { canSkipWait: false });
          return {
            ok: true,
            data: {
              warnings: [waitOutcome.attentionReason],
              outcome: "needs_attention",
              message: waitOutcome.stageMessage,
              attentionReason: waitOutcome.attentionReason,
            },
          };
        }

        // Step 2: Run full Smart Metadata Fill (never re-uploads video)
        emitStage(
          "filling",
          waitOutcome.skippedWait
            ? `已跳过等待，正在填写 ${PLATFORM_RULES[platform].shortName} 资料…`
            : `视频已上传完成，正在智能填充 ${PLATFORM_RULES[platform].shortName} 封面、标题、简介、标签与章节…`,
          { uploadPhase: "ready", uploadProgress: 100, canSkipWait: false },
        );

        const assets = await prepareFillAssets(settings, work, platform, {
          uploadCover: effectiveOptions.uploadCover,
          uploadVideoSmallOnly: false,
        });
        const warnings = [...assets.warnings];

        if (abortController.signal.aborted) {
          emitStage("cancelled", "任务已取消", { canSkipWait: false });
          return {
            ok: true,
            data: { warnings, outcome: "cancelled", message: "任务已取消" },
          };
        }

        const response = await sendToTabWithInjection<
          { ok: true; report: FillReport } | { ok: false; error: string }
        >(tabId, {
          type: "EXECUTE_FILL",
          runId,
          work,
          platform,
          options: effectiveOptions,
          expectedDocumentId: waitOutcome.uploadDocumentId,
          coverAsset: assets.coverAsset,
          fourByThreeCoverAsset: assets.fourByThreeCoverAsset,
          landscapeCoverAsset: assets.landscapeCoverAsset,
          portraitCoverAsset: assets.portraitCoverAsset,
          videoAsset: null,
          customSelectors: mergedPlatformSelectors,
        }, !pipelineRun.prefill);

        if (!response.ok) {
          emitStage("error", response.error, { canSkipWait: false });
          return { ok: false, error: response.error };
        }

        pipelineRun.prefill?.finish();
        const report = response.report;
        const currentState = work.publishStates[platform];
        const nextStatus =
          currentState?.status === "published"
            ? "published"
            : report.errorCount > 0 && report.successCount === 0
              ? "failed"
              : "filled";
        const firstError = report.steps.find((s) => s.status === "error")?.message ?? null;

        try {
          await updatePublishState(settings, work.id, platform, {
            status: nextStatus,
            lastFilledAt: report.finishedAt,
            lastError: firstError,
            fillReport: report,
          });
        } catch {
          // Best-effort writeback
        }

        emitStage(
          "done",
          `智能填充完成（${report.successCount} 成功 · ${report.warningCount} 警告 · ${report.errorCount} 失败）`,
          { uploadPhase: "ready", uploadProgress: 100, canSkipWait: false },
        );

        return {
          ok: true,
          data: {
            report,
            warnings,
            outcome: "done",
            message: "视频上传与智能填充已完成",
          },
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        emitStage("error", msg, { canSkipWait: false });
        return { ok: false, error: msg };
      } finally {
        pipelineRun.prefill?.cancel();
        if (activeSidePanelPipelines.get(tabId)?.runId === runId) {
          activeSidePanelPipelines.delete(tabId);
        }
      }
    }

    case "BG_CANCEL_UPLOAD_AND_FILL": {
      const existing = activeSidePanelPipelines.get(request.tabId);
      if (existing && !existing.abortController.signal.aborted) {
        existing.abortController.abort();
        return { ok: true, data: { cancelled: true } };
      }
      return { ok: true, data: { cancelled: false } };
    }

    case "BG_SKIP_UPLOAD_WAIT": {
      const existing = activeSidePanelPipelines.get(request.tabId);
      if (existing && !existing.skipWaitController.signal.aborted) {
        existing.skipWaitController.abort();
        return { ok: true, data: { skipped: true } };
      }
      return { ok: true, data: { skipped: false } };
    }

    case "BG_FILL_BILIBILI_CHAPTERS": {
      try {
        const tabId = sender?.tab?.id;
        if (!tabId) {
          return { ok: false, error: "无法定位当前 B站标签页 ID" };
        }

        // Retry briefly while cross-origin www.bilibili.com/web/player iframe mounts
        let matchedResult: BilibiliChapterFrameResult | null = null;
        for (let attempt = 0; attempt < 10; attempt++) {
          const results = await chrome.scripting.executeScript({
            target: { tabId, allFrames: true },
            func: bilibiliChapterIframeWorker,
            args: [request.chaptersText, request.expectedCount],
          });
          for (const frame of results) {
            const val = frame.result as BilibiliChapterFrameResult | null | undefined;
            if (val && val.matched) {
              matchedResult = val;
              break;
            }
          }
          if (matchedResult) break;
          await new Promise((r) => setTimeout(r, 400));
        }

        if (!matchedResult) {
          return {
            ok: false,
            error: "未检测到 B站章节编辑器 iframe（www.bilibili.com/web/player）",
          };
        }

        if (!matchedResult.ok) {
          return {
            ok: false,
            error: matchedResult.errorMessage ?? "B站章节填充失败",
          };
        }

        return {
          ok: true,
          data: {
            saved: matchedResult.saved,
            unchanged: matchedResult.unchanged,
            chapterCount: matchedResult.chapterCount,
          },
        };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }

    case "BG_LIST_ACCOUNTS": {
      try {
        const settings = await getExtensionSettings();
        const data = await listLocalAccounts(settings);
        return { ok: true, data };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }

    case "BG_GET_RUNNER_STATUS": {
      return runner.getStatus();
    }

    default:
      return { ok: false, error: "未知的消息类型" };
  }
}

chrome.runtime.onMessage.addListener((message: BackgroundRequest, sender, sendResponse) => {
  if (!message || typeof message.type !== "string" || !message.type.startsWith("BG_")) {
    return false;
  }
  handleMessage(message, sender)
    .then((result) => sendResponse(result))
    .catch((err) => {
      sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
    });
  return true;
});
