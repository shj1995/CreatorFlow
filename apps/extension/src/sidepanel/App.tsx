import {
  PLATFORM_RULES,
  type FillOptions,
  type FillReport,
  type FillStepResult,
  type PlatformId,
  type Work,
} from "@creatorflow/shared";
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  sendBackgroundMessage,
  type ActiveTabInfo,
  type BroadcastEvent,
  type HealthCheckResult,
} from "../shared/messages";
import {
  createDefaultExtensionSettings,
  getExtensionSettings,
  getSelectedWorkId,
  onExtensionSettingsChanged,
  onSelectedWorkIdChanged,
  saveExtensionSettings,
  saveSelectedWorkId,
  type ExtensionSettings,
  type ThemeMode,
} from "../shared/storage";
import { subscribeSystemTheme } from "../shared/theme";
import { TopBar } from "./components/TopBar";
import { WorkFillView } from "./components/WorkFillView";
import { WorkSelector } from "./components/WorkSelector";

const EMPTY_TAB: ActiveTabInfo = {
  tabId: null,
  url: "",
  title: "",
  platform: null,
  isUploadPage: false,
  contentScriptReady: false,
};

export const SidePanelApp: React.FC = () => {
  const [settings, setSettings] = useState<ExtensionSettings>(createDefaultExtensionSettings);
  const [activeTab, setActiveTab] = useState<ActiveTabInfo>(EMPTY_TAB);
  const [health, setHealth] = useState<HealthCheckResult | null>(null);
  const [works, setWorks] = useState<Work[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedWorkId, setSelectedWorkId] = useState<string | null>(null);

  // Live execution log state
  const [running, setRunning] = useState(false);
  const [uploadingVideo, setUploadingVideo] = useState(false);
  const [steps, setSteps] = useState<FillStepResult[]>([]);
  const [lastReport, setLastReport] = useState<FillReport | null>(null);
  const [lastWarnings, setLastWarnings] = useState<string[]>([]);
  const activeRunIdRef = useRef<string | null>(null);

  // Theme application
  useEffect(() => {
    return subscribeSystemTheme(settings.theme);
  }, [settings.theme]);

  const refreshAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [tabInfo, healthRes, worksRes] = await Promise.all([
        sendBackgroundMessage({ type: "BG_PING_ACTIVE_TAB" }),
        sendBackgroundMessage({ type: "BG_HEALTH_CHECK" }),
        sendBackgroundMessage({ type: "BG_LIST_WORKS", params: { limit: 100 } }),
      ]);
      setActiveTab(tabInfo);
      setHealth(healthRes);
      if (worksRes.ok) {
        setWorks(worksRes.data.items);
      } else {
        setError(worksRes.error);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  // Load settings + connect Side Panel heartbeat port (only alive while Side Panel is open)
  useEffect(() => {
    void getExtensionSettings().then((loaded) => {
      setSettings(loaded);
      if (loaded.mode === "local") {
        void sendBackgroundMessage({ type: "BG_SYNC_LOCAL_SELECTORS" }).catch(() => {
          // Best-effort initial sync when local desktop server is running
        });
      }
    });
    const unsubSettings = onExtensionSettingsChanged((next) => {
      setSettings(next);
      void refreshAll();
    });

    // Restore & sync selected work across per-tab Side Panel instances
    void getSelectedWorkId().then((id) => {
      if (id) setSelectedWorkId(id);
    });
    const unsubSelectedWork = onSelectedWorkIdChanged((id) => {
      setSelectedWorkId(id);
    });

    let port: chrome.runtime.Port | null = null;
    try {
      port = chrome.runtime.connect({ name: "sidepanel-heartbeat" });
    } catch {
      // ignore outside extension runtime
    }

    void refreshAll();

    return () => {
      unsubSettings();
      unsubSelectedWork();
      port?.disconnect();
    };
  }, [refreshAll]);

  // Listen to live broadcasts (ACTIVE_TAB_CHANGED, FILL_STEP_PROGRESS, HEALTH_STATUS_UPDATE)
  useEffect(() => {
    const listener = (message: BroadcastEvent) => {
      if (!message || typeof message.type !== "string") return;

      if (message.type === "ACTIVE_TAB_CHANGED") {
        setActiveTab(message.tab);
      } else if (message.type === "HEALTH_STATUS_UPDATE") {
        setHealth(message.result);
      } else if (message.type === "REMOTE_DATA_CHANGED") {
        void sendBackgroundMessage({ type: "BG_LIST_WORKS", params: { limit: 100 } }).then(
          (res) => {
            if (res.ok) setWorks(res.data.items);
          },
        );
      } else if (message.type === "FILL_STEP_PROGRESS") {
        if (activeRunIdRef.current && message.runId === activeRunIdRef.current) {
          setSteps((prev) => [...prev, message.step]);
        }
      }
    };

    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, []);

  const selectedWork = works.find((w) => w.id === selectedWorkId) ?? null;

  const handleToggleTheme = async () => {
    const prefersDark =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-color-scheme: dark)").matches;
    const currentlyDark =
      settings.theme === "dark" || (settings.theme === "system" && prefersDark);
    const nextTheme: ThemeMode = currentlyDark ? "light" : "dark";
    const updated = await saveExtensionSettings({ theme: nextTheme });
    setSettings(updated);
  };

  const handleOpenOptions = () => {
    if (chrome.runtime?.openOptionsPage) {
      chrome.runtime.openOptionsPage();
    } else {
      window.open("options.html", "_blank");
    }
  };

  const handleOpenPlatformUrl = async (platform: PlatformId) => {
    await sendBackgroundMessage({
      type: "BG_OPEN_URL",
      url: PLATFORM_RULES[platform].uploadUrl,
    });
  };

  const handleChangeFillOptions = async (patch: Partial<FillOptions>) => {
    const updated = await saveExtensionSettings({
      fillOptions: { ...settings.fillOptions, ...patch },
      ...(patch.tagPlacement !== undefined ? { tagPlacementOverridden: true } : {}),
    });
    setSettings(updated);
  };

  const handleUploadVideo = async (
    effectiveWork: Work,
    platform: PlatformId,
  ): Promise<{ ok: boolean; message: string }> => {
    if (!activeTab.tabId) {
      return { ok: false, message: "当前标签页未连接" };
    }
    setUploadingVideo(true);
    setSteps([]);
    setLastReport(null);
    setLastWarnings([]);

    try {
      const res = await sendBackgroundMessage({
        type: "BG_UPLOAD_VIDEO",
        tabId: activeTab.tabId,
        work: effectiveWork,
        platform,
      });

      if (res.ok) {
        setSteps([res.data.step]);
        setLastWarnings(res.data.warnings);
        return {
          ok: res.data.step.status === "success",
          message: res.data.step.message,
        };
      }
      const msg = `上传视频失败: ${res.error}`;
      setLastWarnings([msg]);
      return { ok: false, message: msg };
    } catch (err) {
      const msg = `上传视频异常: ${err instanceof Error ? err.message : String(err)}`;
      setLastWarnings([msg]);
      return { ok: false, message: msg };
    } finally {
      setUploadingVideo(false);
    }
  };

  const handleExecuteFill = async (effectiveWork: Work, platform: PlatformId) => {
    if (!activeTab.tabId) return;
    const runId = `run-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    activeRunIdRef.current = runId;
    setRunning(true);
    setSteps([]);
    setLastReport(null);
    setLastWarnings([]);

    try {
      const res = await sendBackgroundMessage({
        type: "BG_TRIGGER_FILL",
        tabId: activeTab.tabId,
        runId,
        work: effectiveWork,
        platform,
        // Video upload is now an independent Step-1 button; metadata fill NEVER re-uploads video
        options: { ...settings.fillOptions, uploadVideoSmallOnly: false },
      });

      if (res.ok) {
        setLastReport(res.data.report);
        setLastWarnings(res.data.warnings);
        // Ensure final steps match report exactly even if any progress event arrived out of order
        setSteps(res.data.report.steps);
        // Refresh work publish status silently
        const fresh = await sendBackgroundMessage({ type: "BG_GET_WORK", id: effectiveWork.id });
        if (fresh.ok) {
          setWorks((prev) => prev.map((w) => (w.id === fresh.data.id ? fresh.data : w)));
        }
      } else {
        setLastWarnings([`执行失败: ${res.error}`]);
      }
    } catch (err) {
      setLastWarnings([`执行异常: ${err instanceof Error ? err.message : String(err)}`]);
    } finally {
      setRunning(false);
    }
  };

  const handleWorkUpdated = (updated: Work) => {
    setWorks((prev) => prev.map((w) => (w.id === updated.id ? updated : w)));
  };

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <TopBar
        activeTab={activeTab}
        health={health}
        loading={loading}
        theme={settings.theme}
        onRefresh={refreshAll}
        onToggleTheme={handleToggleTheme}
        onOpenOptions={handleOpenOptions}
        onOpenPlatformUrl={handleOpenPlatformUrl}
      />

      <main className="flex-1">
        {selectedWork ? (
          <WorkFillView
            work={selectedWork}
            activeTab={activeTab}
            fillOptions={settings.fillOptions}
            running={running}
            uploadingVideo={uploadingVideo}
            steps={steps}
            lastReport={lastReport}
            lastWarnings={lastWarnings}
            onBack={() => {
              setSelectedWorkId(null);
              void saveSelectedWorkId(null);
              setSteps([]);
              setLastReport(null);
              setLastWarnings([]);
            }}
            onChangeFillOptions={handleChangeFillOptions}
            onUploadVideo={handleUploadVideo}
            onExecuteFill={handleExecuteFill}
            onWorkUpdated={handleWorkUpdated}
          />
        ) : (
          <WorkSelector
            works={works}
            loading={loading}
            error={error}
            health={health}
            activePlatform={activeTab.platform}
            onSelectWork={(w) => {
              setSelectedWorkId(w.id);
              void saveSelectedWorkId(w.id);
              setSteps([]);
              setLastReport(null);
              setLastWarnings([]);
            }}
            onRefresh={refreshAll}
            onOpenOptions={handleOpenOptions}
          />
        )}
      </main>
    </div>
  );
};
