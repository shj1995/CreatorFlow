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
  type ActiveRunnerJobSummary,
  type ActiveTabInfo,
  type BroadcastEvent,
  type HealthCheckResult,
  type PipelineStage,
  type RunnerStatusSnapshot,
  type VideoUploadPhase,
} from "../shared/messages";
import {
  createDefaultExtensionSettings,
  getExtensionSettings,
  getSelectedWorkId,
  isLocalQueryTarget,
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

export interface SidePanelPipelineStatus {
  tabId: number;
  runId: string;
  platform: PlatformId;
  stage: PipelineStage;
  message: string;
  uploadProgress?: number | null;
  uploadPhase?: VideoUploadPhase;
  canSkipWait?: boolean;
}

export const SidePanelApp: React.FC = () => {
  const [settings, setSettings] = useState<ExtensionSettings>(createDefaultExtensionSettings);
  const [activeTab, setActiveTab] = useState<ActiveTabInfo>(EMPTY_TAB);
  const activeTabRef = useRef<ActiveTabInfo>(EMPTY_TAB);
  activeTabRef.current = activeTab;
  const [health, setHealth] = useState<HealthCheckResult | null>(null);
  const [runnerStatus, setRunnerStatus] = useState<RunnerStatusSnapshot | null>(null);
  const [works, setWorks] = useState<Work[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedWorkId, setSelectedWorkId] = useState<string | null>(null);

  // Live execution log & upload-wait pipeline state
  const [running, setRunning] = useState(false);
  const runningRef = useRef(false);
  runningRef.current = running;
  const [uploadingVideo, setUploadingVideo] = useState(false);
  const [pipelineStatus, setPipelineStatus] = useState<SidePanelPipelineStatus | null>(null);
  const pipelineStatusRef = useRef<SidePanelPipelineStatus | null>(null);
  pipelineStatusRef.current = pipelineStatus;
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
      const [tabInfo, healthRes, worksRes, runnerRes] = await Promise.all([
        sendBackgroundMessage({ type: "BG_PING_ACTIVE_TAB" }),
        sendBackgroundMessage({ type: "BG_HEALTH_CHECK" }),
        sendBackgroundMessage({ type: "BG_LIST_WORKS", params: { limit: 100 } }),
        sendBackgroundMessage({ type: "BG_GET_RUNNER_STATUS" }),
      ]);
      setActiveTab(tabInfo);
      setHealth(healthRes);
      setRunnerStatus(runnerRes);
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
      } else if (message.type === "RUNNER_STATUS_UPDATE") {
        setRunnerStatus(message.status);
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
      } else if (message.type === "PIPELINE_STAGE_UPDATE") {
        const isTerminal =
          message.stage === "done" ||
          message.stage === "error" ||
          message.stage === "cancelled" ||
          message.stage === "needs_attention";
        const matchesRun = Boolean(
          activeRunIdRef.current && message.runId === activeRunIdRef.current,
        );
        const matchesPipelineTab =
          pipelineStatusRef.current !== null && message.tabId === pipelineStatusRef.current.tabId;
        const matchesTab =
          activeTabRef.current.tabId !== null && message.tabId === activeTabRef.current.tabId;
        if (matchesRun || matchesPipelineTab || matchesTab) {
          if (isTerminal) {
            pipelineStatusRef.current = null;
            setPipelineStatus(null);
            if (!runningRef.current) {
              if (activeRunIdRef.current === message.runId) {
                activeRunIdRef.current = null;
              }
              if (message.stage === "error" || message.stage === "needs_attention") {
                setLastWarnings([message.message]);
              } else if (message.stage === "done") {
                void sendBackgroundMessage({
                  type: "BG_LIST_WORKS",
                  params: { limit: 100 },
                }).then((res) => {
                  if (res.ok) setWorks(res.data.items);
                });
              }
            }
          } else {
            if (!activeRunIdRef.current) {
              activeRunIdRef.current = message.runId;
            }
            const nextStatus: SidePanelPipelineStatus = {
              tabId: message.tabId,
              runId: message.runId,
              platform: message.platform,
              stage: message.stage,
              message: message.message,
              uploadProgress: message.uploadProgress,
              uploadPhase: message.uploadPhase,
              canSkipWait: message.canSkipWait,
            };
            pipelineStatusRef.current = nextStatus;
            setPipelineStatus(nextStatus);
          }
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
      if (activeRunIdRef.current === runId) {
        activeRunIdRef.current = null;
      }
    }
  };

  const handleUploadAndFill = async (
    effectiveWork: Work,
    platform: PlatformId,
  ): Promise<{ ok: boolean; message: string }> => {
    const targetTabId = activeTab.tabId;
    if (!targetTabId) {
      return { ok: false, message: "当前标签页未连接" };
    }
    const runId = `sp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    activeRunIdRef.current = runId;
    setRunning(true);
    setSteps([]);
    setLastReport(null);
    setLastWarnings([]);
    const initialStatus: SidePanelPipelineStatus = {
      tabId: targetTabId,
      runId,
      platform,
      stage: "probing",
      message: `正在检测 ${PLATFORM_RULES[platform].shortName} 页面状态…`,
      canSkipWait: false,
    };
    pipelineStatusRef.current = initialStatus;
    setPipelineStatus(initialStatus);

    try {
      const res = await sendBackgroundMessage({
        type: "BG_UPLOAD_AND_FILL",
        tabId: targetTabId,
        workId: effectiveWork.id,
        work: effectiveWork,
        platform,
        runId,
        options: { ...settings.fillOptions, uploadVideoSmallOnly: false },
      });

      if (res.ok) {
        setLastWarnings(res.data.warnings);
        if (res.data.report) {
          setLastReport(res.data.report);
          setSteps(res.data.report.steps);
          const fresh = await sendBackgroundMessage({ type: "BG_GET_WORK", id: effectiveWork.id });
          if (fresh.ok) {
            setWorks((prev) => prev.map((w) => (w.id === fresh.data.id ? fresh.data : w)));
          }
        }
        if (res.data.outcome === "done") {
          return { ok: true, message: res.data.message ?? "视频上传与智能填充已完成" };
        }
        if (res.data.outcome === "cancelled") {
          return { ok: false, message: res.data.message ?? "已取消上传并填充" };
        }
        return {
          ok: false,
          message: res.data.attentionReason ?? res.data.message ?? "请检查页面状态后重试",
        };
      }

      const msg = `执行失败: ${res.error}`;
      setLastWarnings([msg]);
      return { ok: false, message: msg };
    } catch (err) {
      const msg = `执行异常: ${err instanceof Error ? err.message : String(err)}`;
      setLastWarnings([msg]);
      return { ok: false, message: msg };
    } finally {
      setRunning(false);
      pipelineStatusRef.current = null;
      setPipelineStatus(null);
      if (activeRunIdRef.current === runId) {
        activeRunIdRef.current = null;
      }
    }
  };

  const handleCancelUploadAndFill = async () => {
    const targetTabId = pipelineStatusRef.current?.tabId ?? activeTabRef.current.tabId;
    if (targetTabId === null) return;
    const res = await sendBackgroundMessage({
      type: "BG_CANCEL_UPLOAD_AND_FILL",
      tabId: targetTabId,
    }).catch(() => null);
    if (!runningRef.current && res?.ok && !res.data.cancelled) {
      pipelineStatusRef.current = null;
      setPipelineStatus(null);
      activeRunIdRef.current = null;
    }
  };

  const handleSkipUploadWait = async () => {
    const targetTabId = pipelineStatusRef.current?.tabId ?? activeTabRef.current.tabId;
    if (targetTabId === null) return;
    await sendBackgroundMessage({
      type: "BG_SKIP_UPLOAD_WAIT",
      tabId: targetTabId,
    }).catch(() => {});
  };

  const handleWorkUpdated = (updated: Work) => {
    setWorks((prev) => prev.map((w) => (w.id === updated.id ? updated : w)));
  };

  const activeRunnerJobs: ActiveRunnerJobSummary[] =
    runnerStatus?.activeJobs && runnerStatus.activeJobs.length > 0
      ? runnerStatus.activeJobs
      : runnerStatus?.activeJobId && runnerStatus.activePlatform
        ? [
            {
              jobId: runnerStatus.activeJobId,
              platform: runnerStatus.activePlatform,
              stage: "running",
              stageMessage: runnerStatus.activeStage ?? "处理中…",
            },
          ]
        : [];
  const highlightedRunnerJob =
    activeRunnerJobs.find(
      (j) =>
        (activeTab.tabId !== null && j.tabId === activeTab.tabId) ||
        (activeTab.platform !== null && j.platform === activeTab.platform),
    ) ?? activeRunnerJobs[0];
  const queryStatus =
    activeTab.platform === "bilibili" && settings.enableBackgroundRunner &&
    isLocalQueryTarget(settings) && runnerStatus?.enabled && runnerStatus.connected &&
    runnerStatus.accountId && runnerStatus.accountId === settings.accountId
      ? runnerStatus.bilibiliQueryStatus
      : undefined;

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <TopBar
        activeTab={activeTab}
        health={health}
        runnerStatus={runnerStatus}
        accountName={settings.mode === "local" ? settings.accountName : undefined}
        loading={loading}
        theme={settings.theme}
        onRefresh={refreshAll}
        onToggleTheme={handleToggleTheme}
        onOpenOptions={handleOpenOptions}
        onOpenPlatformUrl={handleOpenPlatformUrl}
      />

      {(queryStatus === "login" || queryStatus === "blocked") && (
        <div role="status" className="bg-amber-50 px-3 py-1.5 text-xs text-amber-800 dark:bg-amber-950/60 dark:text-amber-200">
          {queryStatus === "login" ? "查询话题和标签需登录 B 站。" : "B 站话题和标签查询受限。"}
          <a href="https://member.bilibili.com/" target="_blank" rel="noopener noreferrer" className="font-medium underline">
            {queryStatus === "login" ? "前往登录" : "去创作中心处理"}
          </a>
        </div>
      )}

      {activeRunnerJobs.length > 0 && highlightedRunnerJob && (
        <div className="border-b border-indigo-200 bg-indigo-50 px-3 py-1.5 text-[11px] font-medium text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-950/60 dark:text-indigo-200">
          {activeRunnerJobs.length > 1 ? (
            <div className="space-y-0.5">
              <div className="flex items-center gap-2">
                <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-indigo-500" />
                <span className="truncate font-semibold">
                  并发执行中 ({activeRunnerJobs.length} 个平台)：
                  {activeRunnerJobs
                    .map((j) => PLATFORM_RULES[j.platform]?.shortName ?? j.platform)
                    .join(" / ")}
                </span>
              </div>
              <div className="truncate pl-4 text-[10px] opacity-85">
                {PLATFORM_RULES[highlightedRunnerJob.platform]?.shortName}：
                {highlightedRunnerJob.stageMessage ?? "处理中…"}
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-indigo-500" />
              <span className="truncate">
                队列执行中 · {PLATFORM_RULES[highlightedRunnerJob.platform]?.shortName}：
                {highlightedRunnerJob.stageMessage ?? "处理中…"}
              </span>
            </div>
          )}
        </div>
      )}

      <main className="flex-1">
        {selectedWork ? (
          <WorkFillView
            work={selectedWork}
            activeTab={activeTab}
            fillOptions={settings.fillOptions}
            running={running}
            uploadingVideo={uploadingVideo}
            pipelineStatus={pipelineStatus}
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
            onUploadAndFill={handleUploadAndFill}
            onCancelUploadAndFill={handleCancelUploadAndFill}
            onSkipUploadWait={handleSkipUploadWait}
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
