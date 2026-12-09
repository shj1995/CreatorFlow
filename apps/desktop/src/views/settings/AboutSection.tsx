import React, { useState } from 'react';
import {
  Activity,
  Wifi,
  WifiOff,
  Puzzle,
  Film,
  Database,
  HardDrive,
  FolderOpen,
  RefreshCw,
  CheckCircle2,
  XCircle,
  BookOpen,
  CalendarClock,
  Bot,
  Loader2,
} from 'lucide-react';
import { PLATFORM_RULES, inFileManager } from '@creatorflow/shared';
import { useApp } from '../../context/AppContext';
import { useToast } from '../../components/ui/Toast';
import { formatStorageBytes, formatUptime } from '../../lib/format';
import { getEffectiveMediaRootDir } from '../../lib/media';

interface AboutSectionProps {
  onOpenLogs: () => void;
  onOpenApiDocs: () => void;
}

export function AboutSection({ onOpenLogs, onOpenApiDocs }: AboutSectionProps) {
  const {
    client,
    connection,
    apiOnline,
    wsConnected,
    health,
    healthLatencyMs,
    extensionPresence,
    settings,
    mediaStats,
    works,
    templates,
    logs,
    refreshAll,
    revealPath,
  } = useApp();
  const toast = useToast();

  const [refreshing, setRefreshing] = useState(false);

  const effectiveMediaDir =
    getEffectiveMediaRootDir(settings, mediaStats) || '~/Movies/CreatorFlow';

  const handleRefreshDiagnostics = async () => {
    setRefreshing(true);
    await refreshAll();
    setRefreshing(false);
    toast.success('系统诊断状态已刷新');
  };

  const handleOpenMediaDir = async () => {
    try {
      const res = await client.openDirectory(effectiveMediaDir);
      toast.success(`已${inFileManager()}打开媒体库目录`, res.path);
    } catch (err) {
      toast.error(
        '无法打开媒体库目录',
        err instanceof Error ? err.message : '请确认本地服务在线',
      );
    }
  };

  const extPlatformName = extensionPresence.lastPlatform
    ? PLATFORM_RULES[extensionPresence.lastPlatform]?.shortName
    : null;

  return (
    <div className="space-y-5">
      {/* Brand & Version Card */}
      <section className="cf-card p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="h-12 w-12 rounded-2xl bg-gradient-to-br from-[#5558E6] via-[#7C5CFA] to-[#EC4899] flex items-center justify-center shadow-md shrink-0">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              className="h-7 w-7 text-white"
              stroke="currentColor"
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M4 7.5C4 5.57 5.57 4 7.5 4h9C18.43 4 20 5.57 20 7.5v9c0 1.93-1.57 3.5-3.5 3.5h-9C5.57 20 4 18.43 4 16.5v-9Z" />
              <path
                d="m10 8.8 5.4 3.2-5.4 3.2V8.8Z"
                fill="currentColor"
                stroke="none"
              />
            </svg>
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-[16px] font-semibold tracking-tight text-ink">
                CreatorFlow 创流
              </h3>
              <span className="rounded-full bg-accent-soft text-accent px-2 py-0.5 text-[11px] font-mono font-semibold">
                v{health?.version ?? '0.2.0'}
              </span>
              <span className="rounded-full border border-line bg-subtle px-2 py-0.5 text-[10.5px] text-ink-muted">
                Local-First · Rust + Tauri v2 + MCP
              </span>
            </div>
            <p className="text-[12px] text-ink-muted mt-1">
              本地优先、极低内存的多平台视频创作与自动填充工作台（B站 · 抖音 · 小红书 · 视频号 · 快手）
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={handleRefreshDiagnostics}
          disabled={refreshing}
          className="cf-btn-secondary text-[12px]"
        >
          {refreshing ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <RefreshCw className="h-3.5 w-3.5" />
          )}
          刷新诊断状态
        </button>
      </section>

      {/* Live Services & Runtime Diagnostics */}
      <section className="cf-card p-5 space-y-4">
        <div className="flex items-center gap-2">
          <Activity className="h-4 w-4 text-accent" />
          <h3 className="text-[14.5px] font-semibold text-ink">
            实时运行与连接诊断
          </h3>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {/* Local API */}
          <DiagnosticTile
            icon={Activity}
            title="本地 Rust API 服务"
            ok={apiOnline}
            statusText={
              apiOnline
                ? `在线 · ${healthLatencyMs ?? 1} ms`
                : '离线 / 未连接'
            }
            detail={`${connection.baseUrl} · 已运行 ${formatUptime(health?.uptimeSecs)}`}
          />

          {/* WebSocket */}
          <DiagnosticTile
            icon={wsConnected ? Wifi : WifiOff}
            title="WebSocket 实时同步通道"
            ok={wsConnected}
            statusText={
              wsConnected
                ? `已连接 · ${health?.wsClients ?? 1} 活跃连接`
                : '断线重连中'
            }
            detail="桌面端、Chrome 插件与 MCP 工具变更实时双向推送"
          />

          {/* Chrome Extension */}
          <DiagnosticTile
            icon={Puzzle}
            title="Chrome 浏览器扩展"
            ok={extensionPresence.onlineCount > 0}
            neutralWhenOff
            statusText={
              extensionPresence.onlineCount > 0
                ? extPlatformName
                  ? `在线 · 当前 ${extPlatformName}`
                  : `在线 (${extensionPresence.onlineCount})`
                : '等待连接'
            }
            detail={
              extensionPresence.lastUrl ||
              '打开任意创作者后台或扩展侧边栏后自动建立心跳连接'
            }
          />

          {/* MCP Service */}
          <DiagnosticTile
            icon={Bot}
            title="内嵌 MCP 协议服务"
            ok={apiOnline && (settings.mcp?.httpEnabled ?? true)}
            statusText={
              settings.mcp?.httpEnabled ?? true
                ? apiOnline
                  ? 'HTTP /mcp 已就绪'
                  : '等待 API 启动'
                : 'HTTP 端点已禁用'
            }
            detail={
              mediaStats?.mcpBinaryPath
                ? `Stdio 二进制已就绪 · ${mediaStats.mcpHttpUrl}`
                : mediaStats?.mcpHttpUrl || `${connection.baseUrl}/mcp`
            }
          />
        </div>

        {/* FFmpeg / FFprobe Status */}
        <div className="rounded-xl border border-line bg-subtle/30 p-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Film className="h-4.5 w-4.5 text-indigo-500 shrink-0" />
            <div>
              <div className="text-[13px] font-medium text-ink">
                音视频处理引擎（ffmpeg / ffprobe）
              </div>
              <p className="text-[11.5px] text-ink-muted">
                用于自动解析视频元信息与按时间点截取 16:9 / 3:4 封面图
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 text-[11.5px] font-mono">
            <BinaryBadge
              name="ffmpeg"
              available={Boolean(health?.ffmpegAvailable)}
            />
            <BinaryBadge
              name="ffprobe"
              available={Boolean(health?.ffprobeAvailable)}
            />
          </div>
        </div>

        {health && (!health.ffmpegAvailable || !health.ffprobeAvailable) && (
          <p className="text-[11.5px] text-amber-600 dark:text-amber-400">
            提示：未检测到完整 ffmpeg 套件，可在 macOS 终端运行{' '}
            <code className="font-mono rounded bg-amber-500/10 px-1.5 py-0.5">
              brew install ffmpeg
            </code>{' '}
            安装后重启应用。
          </p>
        )}
      </section>

      {/* Storage Paths & Data Summary */}
      <section className="cf-card p-5 space-y-4">
        <div className="flex items-center gap-2">
          <Database className="h-4 w-4 text-emerald-500" />
          <h3 className="text-[14.5px] font-semibold text-ink">
            本地数据与存储路径
          </h3>
        </div>

        <div className="space-y-2.5">
          {/* SQLite DB */}
          <div className="rounded-xl border border-line bg-subtle/25 p-3.5 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="text-[12.5px] font-semibold text-ink">
                  SQLite 本地数据库
                </span>
                <span className="rounded bg-surface border border-line px-1.5 py-0.5 text-[11px] font-mono tabular-nums text-ink-secondary">
                  {formatStorageBytes(mediaStats?.dbBytes)}
                </span>
                <span className="text-[11px] text-ink-muted">
                  {works.length} 作品 · {templates.length} 模板 · {logs.length} 日志
                </span>
              </div>
              <div className="mt-1 font-mono text-[11.5px] text-ink-muted truncate">
                {mediaStats?.dbPath || '等待本地 API 返回数据库路径...'}
              </div>
            </div>
            {mediaStats?.dbPath && (
              <button
                type="button"
                onClick={() => revealPath(mediaStats.dbPath)}
                className="cf-btn-secondary py-1 px-2.5 text-[12px] shrink-0"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                {inFileManager()}定位
              </button>
            )}
          </div>

          {/* Media Library Dir */}
          <div className="rounded-xl border border-line bg-subtle/25 p-3.5 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <HardDrive className="h-3.5 w-3.5 text-accent shrink-0" />
                <span className="text-[12.5px] font-semibold text-ink">
                  托管媒体库根目录
                </span>
                <span className="rounded bg-surface border border-line px-1.5 py-0.5 text-[11px] font-mono tabular-nums text-ink-secondary">
                  {formatStorageBytes(mediaStats?.totalBytes)}
                </span>
                {mediaStats && (
                  <span className="text-[11px] text-ink-muted">
                    {mediaStats.videoCount} 视频 · {mediaStats.coverCount} 封面 ·{' '}
                    {mediaStats.workFolderCount} 目录
                  </span>
                )}
              </div>
              <div className="mt-1 font-mono text-[11.5px] text-ink-muted truncate">
                {effectiveMediaDir}
              </div>
            </div>
            <button
              type="button"
              onClick={handleOpenMediaDir}
              disabled={!apiOnline}
              className="cf-btn-secondary py-1 px-2.5 text-[12px] shrink-0"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              {inFileManager()}打开
            </button>
          </div>
        </div>

        {/* Quick Diagnostic Shortcuts */}
        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-line">
          <button
            type="button"
            onClick={onOpenLogs}
            className="cf-btn-secondary text-[12px]"
          >
            <CalendarClock className="h-3.5 w-3.5 text-amber-500" />
            查看填充执行日志 ({logs.length})
          </button>
          <button
            type="button"
            onClick={onOpenApiDocs}
            className="cf-btn-secondary text-[12px]"
          >
            <BookOpen className="h-3.5 w-3.5 text-accent" />
            浏览 OpenAPI 3.0 接口文档
          </button>
        </div>
      </section>
    </div>
  );
}

function DiagnosticTile({
  icon: Icon,
  title,
  ok,
  neutralWhenOff = false,
  statusText,
  detail,
}: {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  ok: boolean;
  neutralWhenOff?: boolean;
  statusText: string;
  detail: string;
}) {
  const badgeClass = ok
    ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
    : neutralWhenOff
      ? 'border-line bg-surface text-ink-muted'
      : 'border-red-500/25 bg-red-500/10 text-red-600 dark:text-red-400';

  return (
    <div className="rounded-xl border border-line bg-subtle/25 p-3.5 space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-ink">
          <Icon className="h-3.5 w-3.5 text-accent shrink-0" />
          {title}
        </span>
        <span
          className={`rounded-full border px-2 py-0.5 text-[10.5px] font-medium shrink-0 ${badgeClass}`}
        >
          {statusText}
        </span>
      </div>
      <p className="text-[11.5px] text-ink-muted truncate" title={detail}>
        {detail}
      </p>
    </div>
  );
}

function BinaryBadge({
  name,
  available,
}: {
  name: string;
  available: boolean;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-medium ${
        available
          ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
          : 'border-amber-500/25 bg-amber-500/10 text-amber-700 dark:text-amber-300'
      }`}
    >
      {available ? (
        <CheckCircle2 className="h-3 w-3" />
      ) : (
        <XCircle className="h-3 w-3" />
      )}
      {name} {available ? '可用' : '未检测'}
    </span>
  );
}
