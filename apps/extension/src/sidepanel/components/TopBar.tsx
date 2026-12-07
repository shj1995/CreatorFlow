import {
  PLATFORM_IDS,
  PLATFORM_RULES,
  type PlatformId,
} from "@creatorflow/shared";
import {
  ExternalLink,
  Moon,
  RefreshCw,
  Settings,
  Sun,
  Wifi,
  WifiOff,
} from "lucide-react";
import React, { useState } from "react";
import type {
  ActiveTabInfo,
  HealthCheckResult,
  RunnerStatusSnapshot,
} from "../../shared/messages";
import type { ThemeMode } from "../../shared/storage";

interface TopBarProps {
  activeTab: ActiveTabInfo;
  health: HealthCheckResult | null;
  runnerStatus?: RunnerStatusSnapshot | null;
  accountName?: string;
  loading: boolean;
  theme: ThemeMode;
  onRefresh: () => void;
  onToggleTheme: () => void;
  onOpenOptions: () => void;
  onOpenPlatformUrl: (platform: PlatformId) => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  activeTab,
  health,
  runnerStatus,
  accountName,
  loading,
  theme,
  onRefresh,
  onToggleTheme,
  onOpenOptions,
  onOpenPlatformUrl,
}) => {
  const [jumpOpen, setJumpOpen] = useState(false);
  const platformRule = activeTab.platform ? PLATFORM_RULES[activeTab.platform] : null;
  const isOnline = health?.ok === true;
  const isDark =
    theme === "dark" ||
    (theme === "system" &&
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-color-scheme: dark)").matches);

  const connectionTitle = health
    ? health.ok
      ? health.mode === "local"
        ? `本地桌面端已连接 (${health.latencyMs}ms · ${health.health?.worksCount ?? 0} 条作品)`
        : `外部 API 已连接 (${health.latencyMs}ms · ${health.externalCount ?? 0} 条作品)`
      : `连接失败: ${health.error ?? "未知错误"}`
    : "正在检测 API 连接...";

  return (
    <header className="sticky top-0 z-20 border-b border-slate-200/80 bg-white/95 backdrop-blur dark:border-slate-800/80 dark:bg-slate-900/95">
      <div className="flex items-center justify-between gap-2 px-3 py-2.5">
        {/* Left: Platform Badge or Quick Jump */}
        <div className="relative flex min-w-0 items-center gap-2">
          {platformRule ? (
            <button
              type="button"
              onClick={() => setJumpOpen((v) => !v)}
              className="flex min-w-0 items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 py-1 pl-1.5 pr-2.5 text-left transition hover:border-slate-300 dark:border-slate-700 dark:bg-slate-800/90 dark:hover:border-slate-600"
              title={`当前页面: ${platformRule.name}${activeTab.isUploadPage ? "（发布页）" : "（创作者中心）"}`}
            >
              <span
                className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold text-white shadow-sm"
                style={{ backgroundColor: platformRule.color }}
              >
                {platformRule.badgeChar}
              </span>
              <span className="truncate text-xs font-semibold text-slate-800 dark:text-slate-100">
                {platformRule.shortName}
              </span>
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  activeTab.isUploadPage ? "bg-emerald-500" : "bg-amber-400"
                }`}
              />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setJumpOpen((v) => !v)}
              className="flex items-center gap-1.5 rounded-full border border-dashed border-slate-300 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-600 transition hover:border-indigo-400 hover:text-indigo-600 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-300 dark:hover:border-indigo-400"
              title="当前不是支持的创作上传页，点击快速打开平台上传页"
            >
              <span className="h-2 w-2 rounded-full bg-slate-400" />
              <span>切换平台</span>
            </button>
          )}

          {jumpOpen && (
            <>
              <div
                className="fixed inset-0 z-20"
                onClick={() => setJumpOpen(false)}
              />
              <div className="absolute left-0 top-9 z-30 w-52 rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl dark:border-slate-700 dark:bg-slate-900">
                <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  快速打开创作上传页
                </div>
                {PLATFORM_IDS.map((pid) => {
                  const rule = PLATFORM_RULES[pid];
                  return (
                    <button
                      key={pid}
                      type="button"
                      onClick={() => {
                        setJumpOpen(false);
                        onOpenPlatformUrl(pid);
                      }}
                      className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-xs text-slate-700 transition hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                      <span className="flex items-center gap-2">
                        <span
                          className="flex h-4 w-4 items-center justify-center rounded-full text-[10px] font-bold text-white"
                          style={{ backgroundColor: rule.color }}
                        >
                          {rule.badgeChar}
                        </span>
                        <span>{rule.shortName}</span>
                      </span>
                      <ExternalLink className="h-3 w-3 text-slate-400" />
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>

        {/* Right: Account + Connection indicator & toolbar controls */}
        <div className="flex shrink-0 items-center gap-1">
          {accountName && health?.mode !== "external" && (
            <button
              type="button"
              onClick={onOpenOptions}
              title={`当前 Chrome 窗口已绑定账号：${accountName}${runnerStatus?.connected ? "（自动队列执行器在线）" : "（执行器未连接）"}，点击可在设置中切换`}
              className="flex max-w-[92px] items-center gap-1 rounded-full border border-indigo-200/80 bg-indigo-50/70 px-2 py-0.5 text-[10px] font-semibold text-indigo-700 transition hover:bg-indigo-100/80 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300"
            >
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  runnerStatus?.connected ? "bg-emerald-500" : "bg-slate-400"
                }`}
              />
              <span className="truncate">{accountName}</span>
            </button>
          )}
          <div
            title={connectionTitle}
            className={`flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-medium ${
              health === null
                ? "bg-amber-50 text-amber-600 dark:bg-amber-500/10 dark:text-amber-400"
                : isOnline
                  ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-400"
                  : "bg-rose-50 text-rose-600 dark:bg-rose-500/10 dark:text-rose-400"
            }`}
          >
            {isOnline ? (
              <Wifi className="h-3 w-3" />
            ) : (
              <WifiOff className="h-3 w-3" />
            )}
            <span>
              {health === null
                ? "检测中"
                : isOnline
                  ? health.mode === "local"
                    ? "本地"
                    : "外部"
                  : "离线"}
            </span>
          </div>

          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            title="刷新作品与当前页面状态"
            className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-500 transition hover:bg-slate-100 hover:text-slate-800 disabled:opacity-50 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>

          <button
            type="button"
            onClick={onToggleTheme}
            title={isDark ? "切换为浅色外观" : "切换为深色外观"}
            className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-500 transition hover:bg-slate-100 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
          >
            {isDark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          </button>

          <button
            type="button"
            onClick={onOpenOptions}
            title="打开数据源与自定义选择器设置"
            className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-500 transition hover:bg-slate-100 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
          >
            <Settings className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </header>
  );
};
