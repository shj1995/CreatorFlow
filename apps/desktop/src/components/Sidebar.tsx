import React, { useState } from 'react';
import {
  Film,
  Layers,
  CalendarClock,
  Settings,
  Plus,
  Search,
  Sun,
  Moon,
  Wifi,
  WifiOff,
  Puzzle,
  RefreshCw,
  Rocket,
  Users,
  ChevronDown,
  Check,
  Chrome,
} from 'lucide-react';
import { PLATFORM_RULES } from '@creatorflow/shared';
import { useApp } from '../context/AppContext';
import { useToast } from './ui/Toast';

export type NavSection =
  | 'works'
  | 'queue'
  | 'accounts'
  | 'templates'
  | 'logs'
  | 'settings';

interface SidebarProps {
  activeSection: NavSection;
  onSelectSection: (section: NavSection) => void;
  onOpenNewWork: () => void;
  onOpenCommandPalette: () => void;
  resolvedDark: boolean;
  onToggleTheme: () => void;
}

export function Sidebar({
  activeSection,
  onSelectSection,
  onOpenNewWork,
  onOpenCommandPalette,
  resolvedDark,
  onToggleTheme,
}: SidebarProps) {
  const {
    apiOnline,
    wsConnected,
    health,
    connection,
    extensionPresence,
    extensionSessions,
    accounts,
    activeAccount,
    activeAccountId,
    setActiveAccountId,
    publishJobs,
    works,
    templates,
    logs,
    refreshAll,
    launchAccountBrowser,
  } = useApp();
  const toast = useToast();
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);

  const scheduledCount = works.filter((w) => {
    if (w.common.scheduledAt) return true;
    return Object.values(w.platforms).some((p) => Boolean(p.scheduledAt));
  }).length;

  const activeAccountOnline = extensionSessions.some(
    (s) => s.accountId === activeAccountId,
  );
  const queueAttentionCount = publishJobs.filter(
    (j) => j.status === 'needs_attention',
  ).length;
  const queueActiveCount = publishJobs.filter(
    (j) =>
      j.status === 'queued' ||
      j.status === 'launching' ||
      j.status === 'uploading' ||
      j.status === 'waiting_parse' ||
      j.status === 'filling' ||
      j.status === 'publishing',
  ).length;

  const navItems: Array<{
    id: NavSection;
    label: string;
    sublabel: string;
    icon: React.ComponentType<{ className?: string }>;
    badge?: string | number;
    badgeAlert?: boolean;
    shortcut?: string;
  }> = [
    {
      id: 'works',
      label: '作品库',
      sublabel: 'Works',
      icon: Film,
      badge: works.length,
    },
    {
      id: 'queue',
      label: '发布队列',
      sublabel: 'Publish Queue',
      icon: Rocket,
      badge:
        queueAttentionCount > 0
          ? `! ${queueAttentionCount}`
          : queueActiveCount > 0
            ? queueActiveCount
            : publishJobs.length || undefined,
      badgeAlert: queueAttentionCount > 0,
    },
    {
      id: 'accounts',
      label: '账号矩阵',
      sublabel: 'Accounts',
      icon: Users,
      badge: accounts.length || undefined,
    },
    {
      id: 'templates',
      label: '模板预设',
      sublabel: 'Templates',
      icon: Layers,
      badge: templates.length,
    },
    {
      id: 'logs',
      label: '排期与日志',
      sublabel: 'Schedule & Logs',
      icon: CalendarClock,
      badge: scheduledCount > 0 ? scheduledCount : logs.length || undefined,
    },
    {
      id: 'settings',
      label: '设置',
      sublabel: 'Settings',
      icon: Settings,
      shortcut: '⌘,',
    },
  ];

  const portLabel = (() => {
    try {
      const u = new URL(connection.baseUrl);
      return u.port || (u.protocol === 'https:' ? '443' : '80');
    } catch {
      return '28650';
    }
  })();

  const extPlatformName = extensionPresence.lastPlatform
    ? PLATFORM_RULES[extensionPresence.lastPlatform]?.shortName
    : null;

  return (
    <aside className="w-[236px] shrink-0 h-full bg-sidebar border-r border-line flex flex-col select-none">
      {/* Brand Header */}
      <div
        data-tauri-drag-region
        className="px-4 pt-5 pb-3 flex items-center justify-between gap-2"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="h-8 w-8 rounded-xl bg-gradient-to-br from-[#5558E6] via-[#7C5CFA] to-[#EC4899] flex items-center justify-center shadow-sm shrink-0">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              className="h-[18px] w-[18px] text-white"
              stroke="currentColor"
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M4 7.5C4 5.57 5.57 4 7.5 4h9C18.43 4 20 5.57 20 7.5v9c0 1.93-1.57 3.5-3.5 3.5h-9C5.57 20 4 18.43 4 16.5v-9Z" />
              <path d="m10 8.8 5.4 3.2-5.4 3.2V8.8Z" fill="currentColor" stroke="none" />
            </svg>
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="text-[14.5px] font-semibold tracking-tight text-ink truncate">
                CreatorFlow
              </span>
              <span className="rounded px-1.5 py-0.5 text-[10px] font-semibold bg-accent-soft text-accent leading-none">
                创流
              </span>
            </div>
            <p className="text-[11px] text-ink-muted truncate">
              多平台视频发布工作台
            </p>
          </div>
        </div>
      </div>

      {/* Account Workspace Switcher */}
      <div className="px-3 pb-2.5 relative">
        <button
          type="button"
          onClick={() => setAccountMenuOpen((v) => !v)}
          className="w-full flex items-center justify-between gap-2 rounded-xl border border-line bg-surface hover:border-accent/50 px-2.5 py-2 text-left transition-colors"
          title="切换当前账号工作区（作品、模板、日志严格按账号隔离）"
        >
          <span className="flex items-center gap-2 min-w-0">
            <span
              className="h-6 w-6 rounded-lg flex items-center justify-center text-[11px] font-bold text-white shrink-0 shadow-xs"
              style={{ backgroundColor: activeAccount?.color ?? '#6366F1' }}
            >
              {(activeAccount?.name ?? '默').slice(0, 1).toUpperCase()}
            </span>
            <span className="min-w-0">
              <span className="flex items-center gap-1.5">
                <span className="text-[12.5px] font-semibold text-ink truncate">
                  {activeAccount?.name ?? '默认账号'}
                </span>
                <span
                  className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                    activeAccountOnline ? 'bg-emerald-500' : 'bg-slate-400'
                  }`}
                />
              </span>
              <span className="block text-[10px] text-ink-muted truncate">
                {activeAccountOnline ? 'Chrome 扩展在线' : '独立工作区'}
              </span>
            </span>
          </span>
          <ChevronDown
            className={`h-3.5 w-3.5 text-ink-muted shrink-0 transition-transform ${
              accountMenuOpen ? 'rotate-180' : ''
            }`}
          />
        </button>

        {accountMenuOpen && (
          <>
            <div
              className="fixed inset-0 z-30"
              onClick={() => setAccountMenuOpen(false)}
            />
            <div className="absolute left-3 right-3 top-[52px] z-40 rounded-xl border border-line bg-surface p-1.5 shadow-popover space-y-1">
              <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-ink-muted">
                切换账号工作区
              </div>
              <div className="max-h-48 overflow-y-auto space-y-0.5">
                {accounts.map((acc) => {
                  const selected = acc.id === activeAccountId;
                  const online = extensionSessions.some(
                    (s) => s.accountId === acc.id,
                  );
                  return (
                    <button
                      key={acc.id}
                      type="button"
                      onClick={() => {
                        setActiveAccountId(acc.id);
                        setAccountMenuOpen(false);
                        toast.info(`已切换到「${acc.name}」工作区`);
                      }}
                      className={`w-full flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] transition-colors ${
                        selected
                          ? 'bg-accent-soft text-accent font-medium'
                          : 'text-ink-secondary hover:bg-subtle hover:text-ink'
                      }`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <span
                          className="h-4 w-4 rounded flex items-center justify-center text-[9px] font-bold text-white shrink-0"
                          style={{ backgroundColor: acc.color }}
                        >
                          {acc.name.slice(0, 1).toUpperCase()}
                        </span>
                        <span className="truncate">{acc.name}</span>
                      </span>
                      <span className="flex items-center gap-1.5 shrink-0">
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            online ? 'bg-emerald-500' : 'bg-slate-400/60'
                          }`}
                        />
                        {selected && <Check className="h-3.5 w-3.5" />}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="pt-1 border-t border-line space-y-0.5">
                {activeAccount && (
                  <button
                    type="button"
                    onClick={() => {
                      setAccountMenuOpen(false);
                      void launchAccountBrowser(activeAccount.id)
                        .then(() =>
                          toast.success(`已启动「${activeAccount.name}」专属 Chrome`),
                        )
                        .catch((err) =>
                          toast.error(
                            '启动 Chrome 失败',
                            err instanceof Error ? err.message : '请重试',
                          ),
                        );
                    }}
                    className="w-full flex items-center gap-2 rounded-lg px-2 py-1.5 text-[11.5px] text-ink-secondary hover:bg-subtle hover:text-ink"
                  >
                    <Chrome className="h-3.5 w-3.5 text-indigo-500" />
                    <span>启动当前账号 Chrome</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setAccountMenuOpen(false);
                    onSelectSection('accounts');
                  }}
                  className="w-full flex items-center gap-2 rounded-lg px-2 py-1.5 text-[11.5px] text-accent hover:bg-accent-soft/70"
                >
                  <Users className="h-3.5 w-3.5" />
                  <span>管理账号矩阵…</span>
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Primary New Work CTA + Quick Search */}
      <div className="px-3 pb-3 space-y-2">
        <button
          type="button"
          onClick={onOpenNewWork}
          className="cf-btn-primary w-full justify-between px-3 py-2 text-[13px]"
        >
          <span className="inline-flex items-center gap-1.5">
            <Plus className="h-4 w-4 stroke-[2.3]" />
            新建作品
          </span>
          <kbd className="rounded bg-white/20 px-1.5 py-0.5 text-[10.5px] font-mono">
            ⌘N
          </kbd>
        </button>

        <button
          type="button"
          onClick={onOpenCommandPalette}
          className="w-full flex items-center justify-between gap-2 rounded-lg border border-line bg-surface/80 hover:bg-surface px-2.5 py-1.5 text-[12.5px] text-ink-muted hover:text-ink transition-colors"
        >
          <span className="inline-flex items-center gap-1.5">
            <Search className="h-3.5 w-3.5" />
            快速检索...
          </span>
          <kbd className="rounded border border-line bg-canvas px-1.5 py-0.5 text-[10px] font-mono text-ink-muted">
            ⌘K
          </kbd>
        </button>
      </div>

      {/* Navigation */}
      <nav className="flex-1 px-2.5 py-1 space-y-0.5 overflow-y-auto">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = activeSection === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectSection(item.id)}
              className={`w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition-all duration-150 ${
                active
                  ? 'bg-surface text-ink shadow-sm ring-1 ring-inset ring-line font-medium'
                  : 'text-ink-secondary hover:bg-subtle/80 hover:text-ink'
              }`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <Icon
                  className={`h-4 w-4 shrink-0 ${
                    active ? 'text-accent' : 'text-ink-muted'
                  }`}
                />
                <span className="text-[13px] truncate">{item.label}</span>
              </span>
              {item.badge !== undefined ? (
                <span
                  className={`tabular-nums rounded-full px-1.5 py-0.5 text-[10.5px] font-medium leading-none ${
                    item.badgeAlert
                      ? 'bg-amber-500 text-white font-semibold'
                      : active
                        ? 'bg-accent-soft text-accent'
                        : 'bg-subtle text-ink-muted'
                  }`}
                >
                  {item.badge}
                </span>
              ) : item.shortcut ? (
                <kbd className="rounded border border-line bg-canvas px-1.5 py-0.5 text-[10px] font-mono text-ink-muted">
                  {item.shortcut}
                </kbd>
              ) : null}
            </button>
          );
        })}
      </nav>

      {/* Bottom Live Status & Theme Controls */}
      <div className="p-3 border-t border-line space-y-2 bg-sidebar">
        {/* Local API Status Pill */}
        <button
          type="button"
          onClick={() => refreshAll()}
          title="点击刷新本地服务状态与数据"
          className={`w-full flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left transition-colors ${
            apiOnline
              ? 'border-emerald-500/20 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/15'
              : 'border-red-500/25 bg-red-500/10 text-red-600 dark:text-red-400 hover:bg-red-500/15'
          }`}
        >
          <span className="flex items-center gap-2 min-w-0">
            <span className="relative flex h-2 w-2 shrink-0">
              {apiOnline && (
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-60" />
              )}
              <span
                className={`relative inline-flex rounded-full h-2 w-2 ${
                  apiOnline ? 'bg-emerald-500' : 'bg-red-500'
                }`}
              />
            </span>
            <span className="text-[11.5px] font-medium truncate">
              {apiOnline ? `本地 API :${portLabel}` : '本地 API 离线'}
            </span>
          </span>
          {apiOnline ? (
            <span className="inline-flex items-center gap-1 text-[10.5px] opacity-80 shrink-0">
              {wsConnected ? (
                <Wifi className="h-3 w-3" />
              ) : (
                <WifiOff className="h-3 w-3 text-amber-500" />
              )}
              <RefreshCw className="h-2.5 w-2.5 opacity-60" />
            </span>
          ) : (
            <RefreshCw className="h-3 w-3 shrink-0" />
          )}
        </button>

        {/* Chrome Extension Live Presence Pill */}
        <div
          className={`w-full flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-[11.5px] ${
            extensionPresence.onlineCount > 0
              ? 'border-accent/25 bg-accent-soft text-accent'
              : 'border-line bg-surface/60 text-ink-muted'
          }`}
          title={
            extensionPresence.lastUrl
              ? `插件当前页面：${extensionPresence.lastUrl}`
              : '通过 WebSocket 实时同步浏览器插件连接状态'
          }
        >
          <span className="flex items-center gap-1.5 min-w-0">
            <Puzzle className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate font-medium">
              {extensionPresence.onlineCount > 0
                ? extPlatformName
                  ? `插件在线 · ${extPlatformName}`
                  : `插件在线 (${extensionPresence.onlineCount})`
                : '等待 Chrome 插件'}
            </span>
          </span>
          <span className="tabular-nums text-[10.5px] font-semibold shrink-0">
            {extensionPresence.onlineCount}
          </span>
        </div>

        {/* Footer row: Version & Theme toggle */}
        <div className="flex items-center justify-between pt-0.5 px-0.5">
          <span className="text-[10.5px] text-ink-muted font-mono">
            v{health?.version ?? '0.1.0'}
            {health?.ffmpegAvailable ? ' · ffmpeg' : ''}
          </span>
          <button
            type="button"
            onClick={onToggleTheme}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] text-ink-secondary hover:text-ink hover:bg-subtle transition-colors"
            title={resolvedDark ? '切换到浅色模式' : '切换到深色模式'}
          >
            {resolvedDark ? (
              <>
                <Sun className="h-3.5 w-3.5 text-amber-400" />
                <span>浅色</span>
              </>
            ) : (
              <>
                <Moon className="h-3.5 w-3.5 text-indigo-500" />
                <span>深色</span>
              </>
            )}
          </button>
        </div>
      </div>
    </aside>
  );
}
