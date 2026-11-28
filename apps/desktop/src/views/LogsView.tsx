import React, { useMemo, useState } from 'react';
import {
  CalendarClock,
  Activity,
  ChevronDown,
  ChevronRight,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  SkipForward,
  RefreshCw,
  ArrowUpRight,
  Clock,
} from 'lucide-react';
import {
  FillReport,
  PLATFORM_IDS,
  PLATFORM_RULES,
  PlatformId,
  Work,
} from '@creatorflow/shared';
import { useApp } from '../context/AppContext';
import { WorkStatusBadge } from '../components/PlatformBadges';
import { formatDateTime } from '../lib/format';

interface LogsViewProps {
  onOpenWork: (work: Work, platform?: PlatformId) => void;
}

interface ScheduleItem {
  key: string;
  work: Work;
  platform: PlatformId | 'all';
  scheduledAt: string;
  timestamp: number;
  isPast: boolean;
}

export function LogsView({ onOpenWork }: LogsViewProps) {
  const { works, logs, logsLoading, refreshLogs } = useApp();
  const [tab, setTab] = useState<'logs' | 'schedule'>('logs');
  const [platformFilter, setPlatformFilter] = useState<'all' | PlatformId>('all');
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());

  const worksById = useMemo(() => {
    const map = new Map<string, Work>();
    for (const w of works) map.set(w.id, w);
    return map;
  }, [works]);

  // Scheduled works timeline (global + per-platform schedules)
  const scheduleItems = useMemo<ScheduleItem[]>(() => {
    const now = Date.now();
    const list: ScheduleItem[] = [];

    for (const work of works) {
      let hasPlatformOverride = false;
      for (const pid of PLATFORM_IDS) {
        const pSched = work.platforms[pid]?.scheduledAt;
        if (pSched) {
          hasPlatformOverride = true;
          const ts = new Date(pSched).getTime();
          if (!Number.isNaN(ts)) {
            list.push({
              key: `${work.id}-${pid}`,
              work,
              platform: pid,
              scheduledAt: pSched,
              timestamp: ts,
              isPast: ts < now,
            });
          }
        }
      }
      if (work.common.scheduledAt && !hasPlatformOverride) {
        const ts = new Date(work.common.scheduledAt).getTime();
        if (!Number.isNaN(ts)) {
          list.push({
            key: `${work.id}-all`,
            work,
            platform: 'all',
            scheduledAt: work.common.scheduledAt,
            timestamp: ts,
            isPast: ts < now,
          });
        }
      }
    }

    return list.sort((a, b) => a.timestamp - b.timestamp);
  }, [works]);

  const filteredLogs = useMemo(() => {
    if (platformFilter === 'all') return logs;
    return logs.filter((l) => l.platform === platformFilter);
  }, [logs, platformFilter]);

  const toggleExpand = (key: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const getReportDurationMs = (report: FillReport): number => {
    const s = new Date(report.startedAt).getTime();
    const e = new Date(report.finishedAt).getTime();
    if (!Number.isNaN(s) && !Number.isNaN(e) && e >= s) return e - s;
    return report.steps.reduce((acc, st) => acc + (st.durationMs || 0), 0);
  };

  return (
    <div className="flex flex-col h-full bg-canvas overflow-hidden">
      <header className="shrink-0 px-6 pt-5 pb-3 border-b border-line bg-surface/60 backdrop-blur-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-[18px] font-semibold tracking-tight text-ink">
              发布排期与填充日志
            </h1>
            <p className="text-[12px] text-ink-muted">
              追踪定时发布时间线与 Chrome 插件每次自动填充的逐步执行诊断报告
            </p>
          </div>

          <div className="flex items-center gap-2">
            <div className="flex items-center rounded-lg border border-line bg-canvas p-0.5">
              <button
                type="button"
                onClick={() => setTab('logs')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-[12.5px] font-medium transition-colors ${
                  tab === 'logs'
                    ? 'bg-surface text-ink shadow-sm'
                    : 'text-ink-secondary hover:text-ink'
                }`}
              >
                <Activity className="h-3.5 w-3.5 text-accent" />
                自动填充日志
                <span className="tabular-nums text-[11px] text-ink-muted">
                  ({logs.length})
                </span>
              </button>
              <button
                type="button"
                onClick={() => setTab('schedule')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-[12.5px] font-medium transition-colors ${
                  tab === 'schedule'
                    ? 'bg-surface text-ink shadow-sm'
                    : 'text-ink-secondary hover:text-ink'
                }`}
              >
                <CalendarClock className="h-3.5 w-3.5 text-amber-500" />
                发布排期时间线
                <span className="tabular-nums text-[11px] text-ink-muted">
                  ({scheduleItems.length})
                </span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => refreshLogs()}
              className="cf-btn-secondary p-1.5"
              title="刷新日志"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${logsLoading ? 'animate-spin' : ''}`}
              />
            </button>
          </div>
        </div>

        {tab === 'logs' && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11.5px] text-ink-muted mr-1">平台筛选：</span>
            <button
              type="button"
              onClick={() => setPlatformFilter('all')}
              className={`rounded-md border px-2 py-0.5 text-[11.5px] font-medium transition-colors ${
                platformFilter === 'all'
                  ? 'border-accent/40 bg-accent-soft text-accent'
                  : 'border-line bg-surface text-ink-secondary hover:text-ink'
              }`}
            >
              全部平台
            </button>
            {PLATFORM_IDS.map((pid) => {
              const rule = PLATFORM_RULES[pid];
              const active = platformFilter === pid;
              return (
                <button
                  key={pid}
                  type="button"
                  onClick={() => setPlatformFilter(active ? 'all' : pid)}
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11.5px] font-medium transition-colors ${
                    active
                      ? 'text-white'
                      : 'border-line bg-surface text-ink-secondary hover:text-ink'
                  }`}
                  style={
                    active
                      ? { backgroundColor: rule.color, borderColor: rule.color }
                      : undefined
                  }
                >
                  {!active && (
                    <span
                      className="h-1.5 w-1.5 rounded-full"
                      style={{ backgroundColor: rule.color }}
                    />
                  )}
                  {rule.shortName}
                </button>
              );
            })}
          </div>
        )}
      </header>

      <div className="flex-1 overflow-y-auto p-6">
        {tab === 'schedule' ? (
          /* Schedule Timeline */
          scheduleItems.length === 0 ? (
            <div className="h-[60%] min-h-[240px] flex flex-col items-center justify-center text-center">
              <div className="h-14 w-14 rounded-2xl bg-subtle border border-line flex items-center justify-center mb-3">
                <CalendarClock className="h-6 w-6 text-ink-muted" />
              </div>
              <h3 className="text-[15px] font-semibold text-ink">
                暂无排期中的作品
              </h3>
              <p className="mt-1 text-[12.5px] text-ink-muted max-w-sm">
                在作品编辑器中设置「默认定时发布时间」或单平台定时时间，即可在此按时间线总览排期。
              </p>
            </div>
          ) : (
            <div className="max-w-4xl space-y-3">
              {scheduleItems.map((item) => {
                const rule =
                  item.platform === 'all' ? null : PLATFORM_RULES[item.platform];
                return (
                  <div
                    key={item.key}
                    onClick={() =>
                      onOpenWork(
                        item.work,
                        item.platform === 'all' ? undefined : item.platform,
                      )
                    }
                    className="cf-card p-4 flex flex-wrap items-center justify-between gap-3 cursor-pointer hover:border-accent/45 transition-colors"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <div
                        className={`rounded-xl border px-3 py-2 text-center shrink-0 min-w-[138px] ${
                          item.isPast
                            ? 'border-line bg-subtle/50 text-ink-muted'
                            : 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                        }`}
                      >
                        <div className="text-[10.5px] font-medium">
                          {item.isPast ? '已过排期时间' : '计划发布'}
                        </div>
                        <div className="text-[12.5px] font-mono font-semibold tabular-nums mt-0.5">
                          {formatDateTime(item.scheduledAt)}
                        </div>
                      </div>

                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-[14px] font-semibold text-ink truncate">
                            {item.work.common.title || '未命名作品'}
                          </span>
                          <WorkStatusBadge status={item.work.status} />
                          {rule ? (
                            <span
                              className="rounded-md px-1.5 py-0.5 text-[11px] font-semibold text-white"
                              style={{ backgroundColor: rule.color }}
                            >
                              {rule.shortName}
                            </span>
                          ) : (
                            <span className="rounded-md bg-accent-soft px-1.5 py-0.5 text-[11px] font-medium text-accent">
                              全平台通用排期
                            </span>
                          )}
                        </div>
                        {item.work.common.tags.length > 0 && (
                          <p className="mt-1 text-[11.5px] text-ink-muted truncate">
                            {item.work.common.tags
                              .slice(0, 5)
                              .map((t) => `#${t}`)
                              .join(' ')}
                          </p>
                        )}
                      </div>
                    </div>

                    <button
                      type="button"
                      className="cf-btn-ghost text-[12px] shrink-0"
                    >
                      打开编辑
                      <ArrowUpRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )
        ) : /* Fill Logs */
        filteredLogs.length === 0 ? (
          <div className="h-[60%] min-h-[240px] flex flex-col items-center justify-center text-center">
            <div className="h-14 w-14 rounded-2xl bg-subtle border border-line flex items-center justify-center mb-3">
              <Activity className="h-6 w-6 text-ink-muted" />
            </div>
            <h3 className="text-[15px] font-semibold text-ink">
              暂无自动填充执行日志
            </h3>
            <p className="mt-1 text-[12.5px] text-ink-muted max-w-md">
              当你使用 Chrome 扩展在 B站 / 抖音 / 小红书 / 视频号 / 快手创作者后台执行一键填充时，完整的每步耗时与选择器诊断记录会实时同步到这里。
            </p>
          </div>
        ) : (
          <div className="max-w-5xl space-y-2.5">
            {filteredLogs.map((report, idx) => {
              const key = report.id ?? `${report.workId}-${report.startedAt}-${idx}`;
              const expanded = expandedIds.has(key);
              const rule = PLATFORM_RULES[report.platform];
              const work = worksById.get(report.workId);
              const totalMs = getReportDurationMs(report);

              return (
                <div key={key} className="cf-card overflow-hidden">
                  {/* Summary Header Row */}
                  <button
                    type="button"
                    onClick={() => toggleExpand(key)}
                    className="w-full px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-left hover:bg-subtle/40 transition-colors"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      {expanded ? (
                        <ChevronDown className="h-4 w-4 text-ink-muted shrink-0" />
                      ) : (
                        <ChevronRight className="h-4 w-4 text-ink-muted shrink-0" />
                      )}
                      <span
                        className="rounded-md px-2 py-0.5 text-[11px] font-semibold text-white shrink-0"
                        style={{ backgroundColor: rule?.color ?? '#6366f1' }}
                      >
                        {rule?.shortName ?? report.platform}
                      </span>
                      <span className="text-[13.5px] font-medium text-ink truncate max-w-[320px]">
                        {work?.common.title ?? `作品 ${report.workId}`}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-3 text-[12px]">
                      <div className="flex items-center gap-2 font-mono tabular-nums">
                        <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          {report.successCount}
                        </span>
                        <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400">
                          <AlertTriangle className="h-3.5 w-3.5" />
                          {report.warningCount}
                        </span>
                        <span className="inline-flex items-center gap-1 text-red-500">
                          <XCircle className="h-3.5 w-3.5" />
                          {report.errorCount}
                        </span>
                      </div>

                      <span className="inline-flex items-center gap-1 text-[11.5px] font-mono tabular-nums text-ink-muted">
                        <Clock className="h-3 w-3" />
                        {totalMs}ms
                      </span>

                      <span className="text-[11.5px] text-ink-muted font-mono tabular-nums">
                        {formatDateTime(report.startedAt)}
                      </span>
                    </div>
                  </button>

                  {/* Expanded Step-by-Step Breakdown */}
                  {expanded && (
                    <div className="border-t border-line bg-subtle/25 px-4 py-3 space-y-2.5 cf-fade-in">
                      <div className="flex items-center justify-between text-[11.5px] text-ink-muted">
                        <span>
                          共 {report.steps.length} 个填充步骤 · 开始于{' '}
                          {formatDateTime(report.startedAt)} · 完成于{' '}
                          {formatDateTime(report.finishedAt)}
                        </span>
                        {work && (
                          <button
                            type="button"
                            onClick={() => onOpenWork(work, report.platform)}
                            className="inline-flex items-center gap-1 text-accent hover:underline font-medium"
                          >
                            打开对应作品
                            <ArrowUpRight className="h-3 w-3" />
                          </button>
                        )}
                      </div>

                      <div className="rounded-xl border border-line bg-surface overflow-hidden">
                        <table className="w-full text-left border-collapse text-[12px]">
                          <thead>
                            <tr className="border-b border-line bg-subtle/40 text-[11px] font-medium text-ink-muted">
                              <th className="py-2 pl-3 pr-2 w-24">状态</th>
                              <th className="py-2 px-2 w-36">步骤</th>
                              <th className="py-2 px-2">执行结果</th>
                              <th className="py-2 px-2 w-48">命中选择器</th>
                              <th className="py-2 pl-2 pr-3 w-20 text-right">耗时</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-line">
                            {report.steps.map((step, sIdx) => {
                              const icon =
                                step.status === 'success' ? (
                                  <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
                                    <CheckCircle2 className="h-3.5 w-3.5" />
                                    成功
                                  </span>
                                ) : step.status === 'warning' ? (
                                  <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400 font-medium">
                                    <AlertTriangle className="h-3.5 w-3.5" />
                                    警告
                                  </span>
                                ) : step.status === 'error' ? (
                                  <span className="inline-flex items-center gap-1 text-red-500 font-medium">
                                    <XCircle className="h-3.5 w-3.5" />
                                    失败
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-1 text-ink-muted">
                                    <SkipForward className="h-3.5 w-3.5" />
                                    跳过
                                  </span>
                                );

                              return (
                                <tr key={`${step.step}-${sIdx}`}>
                                  <td className="py-2 pl-3 pr-2 whitespace-nowrap">
                                    {icon}
                                  </td>
                                  <td className="py-2 px-2 font-medium text-ink whitespace-nowrap">
                                    {step.label || step.step}
                                  </td>
                                  <td className="py-2 px-2 text-ink-secondary">
                                    {step.message}
                                  </td>
                                  <td className="py-2 px-2 font-mono text-[11px] text-ink-muted truncate max-w-[200px]" title={step.selectorUsed ?? ''}>
                                    {step.selectorUsed || '-'}
                                  </td>
                                  <td className="py-2 pl-2 pr-3 text-right font-mono tabular-nums text-ink-muted">
                                    {step.durationMs}ms
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
