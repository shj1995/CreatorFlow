import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Chrome,
  Clock,
  ExternalLink,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Rocket,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
  XCircle,
  Zap,
} from 'lucide-react';
import {
  PLATFORM_RULES,
  PlatformId,
  PublishJob,
  PublishJobStatus,
  Work,
} from '@creatorflow/shared';
import { useApp } from '../context/AppContext';
import { useToast } from '../components/ui/Toast';
import { formatRelativeTime } from '../lib/format';

interface QueueViewProps {
  onOpenWork: (work: Work, platform?: PlatformId) => void;
  onOpenEnqueueModal: () => void;
}

type QueueFilter = 'all' | 'active' | 'review' | 'attention' | 'finished';

const STAGES: Array<{ key: string; label: string }> = [
  { key: 'queued', label: '排队' },
  { key: 'launching', label: '拉起浏览器' },
  { key: 'uploading', label: '上传视频' },
  { key: 'waiting_parse', label: '等待传完' },
  { key: 'filling', label: '填写资料' },
  { key: 'done', label: '终审 / 发布' },
];

function stageIndexForStatus(status: PublishJobStatus): number {
  switch (status) {
    case 'queued':
      return 0;
    case 'launching':
      return 1;
    case 'uploading':
      return 2;
    case 'waiting_parse':
      return 3;
    case 'filling':
      return 4;
    case 'ready_to_publish':
    case 'publishing':
    case 'published':
      return 5;
    case 'needs_attention':
    case 'failed':
    case 'cancelled':
      return -1;
  }
}

function statusMeta(status: PublishJobStatus): {
  label: string;
  badgeClass: string;
  spinning?: boolean;
} {
  switch (status) {
    case 'queued':
      return {
        label: '排队中',
        badgeClass: 'bg-subtle text-ink-secondary border-line',
      };
    case 'launching':
      return {
        label: '拉起 Chrome',
        badgeClass: 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 border-indigo-500/30',
        spinning: true,
      };
    case 'uploading':
      return {
        label: '上传视频',
        badgeClass: 'bg-blue-500/15 text-blue-600 dark:text-blue-300 border-blue-500/30',
        spinning: true,
      };
    case 'waiting_parse':
      return {
        label: '等待上传完成',
        badgeClass: 'bg-sky-500/15 text-sky-600 dark:text-sky-300 border-sky-500/30',
        spinning: true,
      };
    case 'filling':
      return {
        label: '填写资料中',
        badgeClass: 'bg-violet-500/15 text-violet-600 dark:text-violet-300 border-violet-500/30',
        spinning: true,
      };
    case 'ready_to_publish':
      return {
        label: '待人工终审',
        badgeClass: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
      };
    case 'publishing':
      return {
        label: '自动发布中',
        badgeClass: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
        spinning: true,
      };
    case 'published':
      return {
        label: '已发布',
        badgeClass: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
      };
    case 'needs_attention':
      return {
        label: '需人工接管',
        badgeClass: 'bg-amber-500/20 text-amber-700 dark:text-amber-300 border-amber-500/40',
      };
    case 'failed':
      return {
        label: '执行失败',
        badgeClass: 'bg-red-500/15 text-red-600 dark:text-red-400 border-red-500/30',
      };
    case 'cancelled':
      return {
        label: '已取消',
        badgeClass: 'bg-subtle text-ink-muted border-line',
      };
  }
}

function isRunningStatus(status: PublishJobStatus): boolean {
  return (
    status === 'launching' ||
    status === 'uploading' ||
    status === 'waiting_parse' ||
    status === 'filling' ||
    status === 'publishing'
  );
}

function isTerminalStatus(status: PublishJobStatus): boolean {
  return (
    status === 'ready_to_publish' ||
    status === 'published' ||
    status === 'failed' ||
    status === 'cancelled'
  );
}

function formatStaggerDuration(seconds: number): string {
  if (seconds >= 120 && seconds % 60 === 0) {
    return `${seconds / 60}分钟`;
  }
  return `${seconds}s`;
}

export function QueueView({ onOpenWork, onOpenEnqueueModal }: QueueViewProps) {
  const {
    publishJobs,
    publishJobsLoading,
    accounts,
    activeAccountId,
    activeAccount,
    works,
    extensionSessions,
    refreshPublishJobs,
    cancelPublishJob,
    retryPublishJob,
    resumePublishJob,
    deletePublishJob,
    clearFinishedPublishJobs,
    launchAccountBrowser,
  } = useApp();
  const toast = useToast();

  const [scope, setScope] = useState<'account' | 'all'>('account');
  const [filter, setFilter] = useState<QueueFilter>('all');
  const [busyJobIds, setBusyJobIds] = useState<Record<string, boolean>>({});
  const [nowMs, setNowMs] = useState(() => Date.now());

  const scopedJobs = useMemo(
    () =>
      scope === 'all'
        ? publishJobs
        : publishJobs.filter((j) => j.accountId === activeAccountId),
    [publishJobs, scope, activeAccountId],
  );

  // Live 1s countdown ticker ONLY when any queued job has a future runAfter timestamp
  const hasFutureStagger = useMemo(
    () =>
      scopedJobs.some(
        (j) =>
          j.status === 'queued' &&
          j.runAfter &&
          Date.parse(j.runAfter) > nowMs,
      ),
    [scopedJobs, nowMs],
  );

  useEffect(() => {
    if (!hasFutureStagger) return;
    const t = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [hasFutureStagger]);

  const counts = useMemo(() => {
    let queued = 0;
    let running = 0;
    let review = 0;
    let attention = 0;
    let published = 0;
    let finished = 0;
    for (const j of scopedJobs) {
      if (j.status === 'queued') queued++;
      else if (isRunningStatus(j.status)) running++;
      else if (j.status === 'ready_to_publish') {
        review++;
        finished++;
      } else if (j.status === 'needs_attention') attention++;
      else if (j.status === 'published') {
        published++;
        finished++;
      } else if (j.status === 'failed' || j.status === 'cancelled') {
        finished++;
      }
    }
    return { queued, running, review, attention, published, finished };
  }, [scopedJobs]);

  const filteredJobs = useMemo(() => {
    return scopedJobs.filter((j) => {
      switch (filter) {
        case 'active':
          return j.status === 'queued' || isRunningStatus(j.status);
        case 'review':
          return j.status === 'ready_to_publish';
        case 'attention':
          return j.status === 'needs_attention' || j.status === 'failed';
        case 'finished':
          return j.status === 'published' || j.status === 'cancelled' || j.status === 'ready_to_publish';
        default:
          return true;
      }
    });
  }, [scopedJobs, filter]);

  const accountMap = useMemo(
    () => new Map(accounts.map((a) => [a.id, a])),
    [accounts],
  );
  const workMap = useMemo(() => new Map(works.map((w) => [w.id, w])), [works]);

  const setJobBusy = (jobId: string, busy: boolean) => {
    setBusyJobIds((prev) => {
      if (busy) return { ...prev, [jobId]: true };
      const next = { ...prev };
      delete next[jobId];
      return next;
    });
  };

  const runAction = async (
    jobId: string,
    fn: () => Promise<unknown>,
    successMsg: string,
  ) => {
    setJobBusy(jobId, true);
    try {
      await fn();
      toast.success(successMsg);
    } catch (err) {
      toast.error('操作失败', err instanceof Error ? err.message : '请重试');
    } finally {
      setJobBusy(jobId, false);
    }
  };

  const handleOpenAccountChrome = async (job: PublishJob) => {
    setJobBusy(job.id, true);
    try {
      const url = PLATFORM_RULES[job.platform].uploadUrl;
      await launchAccountBrowser(job.accountId, {
        urls: [url],
        openPairing: false,
      });
      toast.success(
        `已拉起账号专属 Chrome`,
        `打开 ${PLATFORM_RULES[job.platform].shortName} 发布页`,
      );
    } catch (err) {
      toast.error('打开 Chrome 失败', err instanceof Error ? err.message : '请重试');
    } finally {
      setJobBusy(job.id, false);
    }
  };

  const handleClearFinished = async () => {
    try {
      const deleted = await clearFinishedPublishJobs(
        scope === 'account' ? activeAccountId : undefined,
      );
      toast.success(`已清理 ${deleted} 条已结束的任务记录`);
    } catch (err) {
      toast.error('清理失败', err instanceof Error ? err.message : '请重试');
    }
  };

  return (
    <div className="flex flex-col h-full bg-canvas overflow-hidden">
      {/* Header */}
      <header className="shrink-0 px-6 py-4 border-b border-line bg-surface/80 backdrop-blur-sm flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Rocket className="h-4.5 w-4.5 text-accent" />
            <h1 className="text-[16px] font-semibold text-ink tracking-tight">
              自动发布队列
            </h1>
            <div className="ml-2 inline-flex rounded-lg border border-line bg-canvas p-0.5 text-[11.5px]">
              <button
                type="button"
                onClick={() => setScope('account')}
                className={`rounded-md px-2.5 py-0.5 transition-colors ${
                  scope === 'account'
                    ? 'bg-surface text-ink font-medium shadow-sm'
                    : 'text-ink-muted hover:text-ink'
                }`}
              >
                {activeAccount?.name ?? '当前账号'}
              </button>
              <button
                type="button"
                onClick={() => setScope('all')}
                className={`rounded-md px-2.5 py-0.5 transition-colors ${
                  scope === 'all'
                    ? 'bg-surface text-ink font-medium shadow-sm'
                    : 'text-ink-muted hover:text-ink'
                }`}
              >
                全部账号 ({publishJobs.length})
              </button>
            </div>
          </div>
          <p className="mt-0.5 text-[12px] text-ink-secondary">
            同账号跨平台默认并发执行（同平台自动串行防冲突），支持按需切换错峰串行；严格先上传视频待传完再填资料，遇登录过期、验证或大文件自动暂停接管
          </p>
        </div>

        <div className="flex items-center gap-2">
          {counts.finished > 0 && (
            <button
              type="button"
              onClick={() => void handleClearFinished()}
              className="cf-btn-ghost px-2.5 py-1.5 text-[12px] text-ink-secondary"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>清理已结束</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void refreshPublishJobs()}
            className="cf-btn-secondary px-3 py-1.5 text-[12.5px]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${publishJobsLoading ? 'animate-spin' : ''}`} />
            <span>刷新</span>
          </button>
          <button
            type="button"
            onClick={onOpenEnqueueModal}
            className="cf-btn-primary px-3.5 py-1.5 text-[12.5px]"
          >
            <Plus className="h-4 w-4" />
            <span>添加发布任务</span>
          </button>
        </div>
      </header>

      {/* Summary & Filter Bar */}
      <div className="shrink-0 px-6 py-3 border-b border-line bg-surface/40 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 flex-wrap">
          {(
            [
              { id: 'all', label: '全部', count: scopedJobs.length },
              { id: 'active', label: '队列 / 执行中', count: counts.queued + counts.running },
              { id: 'review', label: '待人工终审', count: counts.review },
              { id: 'attention', label: '需人工接管', count: counts.attention },
              { id: 'finished', label: '已结束', count: counts.finished },
            ] as Array<{ id: QueueFilter; label: string; count: number }>
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[12px] transition-colors ${
                filter === tab.id
                  ? 'bg-accent-soft text-accent font-semibold'
                  : 'text-ink-secondary hover:bg-subtle hover:text-ink'
              }`}
            >
              <span>{tab.label}</span>
              <span
                className={`tabular-nums rounded-full px-1.5 py-0.5 text-[10.5px] leading-none ${
                  tab.id === 'attention' && tab.count > 0
                    ? 'bg-amber-500 text-white'
                    : filter === tab.id
                      ? 'bg-accent/20 text-accent'
                      : 'bg-subtle text-ink-muted'
                }`}
              >
                {tab.count}
              </span>
            </button>
          ))}
        </div>

        <div className="flex items-center gap-3 text-[11.5px] text-ink-muted">
          <span className={counts.running > 0 ? 'text-accent font-medium' : ''}>
            进行中：{counts.running}
          </span>
          <span>排队：{counts.queued}</span>
          <span className="text-emerald-600 dark:text-emerald-400">
            已发布：{counts.published}
          </span>
        </div>
      </div>

      {/* Queue List */}
      <div className="flex-1 overflow-y-auto p-6 space-y-3">
        {filteredJobs.length === 0 ? (
          <div className="cf-card p-12 text-center flex flex-col items-center justify-center gap-3">
            <div className="h-12 w-12 rounded-2xl bg-accent-soft text-accent flex items-center justify-center">
              <Rocket className="h-6 w-6" />
            </div>
            <div>
              <h3 className="text-[14.5px] font-semibold text-ink">暂无发布任务</h3>
              <p className="mt-1 text-[12.5px] text-ink-secondary max-w-md">
                你可以从作品卡片或作品编辑页点击「加入队列」，或直接点击下方按钮选择作品与平台开始自动发布流程。
              </p>
            </div>
            <button
              type="button"
              onClick={onOpenEnqueueModal}
              className="cf-btn-primary mt-1 px-4 py-2 text-[12.5px]"
            >
              <Plus className="h-4 w-4" />
              <span>新建自动发布任务</span>
            </button>
          </div>
        ) : (
          filteredJobs.map((job) => {
            const rule = PLATFORM_RULES[job.platform];
            const acc = accountMap.get(job.accountId);
            const work = workMap.get(job.workId);
            const meta = statusMeta(job.status);
            const activeStageIdx = stageIndexForStatus(job.status);
            const isOnline = extensionSessions.some((s) => s.accountId === job.accountId);
            const staggerRemainingSec =
              job.status === 'queued' && job.runAfter
                ? Math.max(0, Math.ceil((Date.parse(job.runAfter) - nowMs) / 1000))
                : 0;
            const isStaggered =
              job.dispatchMode === 'staggered' ||
              (!job.dispatchMode && job.staggerSeconds > 0);
            const isRunning = isRunningStatus(job.status);
            const isBusy = Boolean(busyJobIds[job.id]);

            return (
              <div
                key={job.id}
                className={`cf-card p-4 space-y-3 transition-all ${
                  job.status === 'needs_attention'
                    ? 'border-amber-500/50 ring-1 ring-amber-500/20'
                    : job.status === 'ready_to_publish'
                      ? 'border-emerald-500/40'
                      : isRunning
                        ? 'border-accent/35'
                        : ''
                }`}
              >
                {/* Row 1: Identity & Status */}
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex flex-1 items-start gap-3 min-w-0">
                    <span
                      className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-[13px] font-bold text-white shadow-sm"
                      style={{ backgroundColor: rule.color }}
                    >
                      {rule.badgeChar}
                    </span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[13.5px] font-semibold text-ink">
                          {rule.shortName}
                        </span>
                        <span className="text-ink-muted">·</span>
                        {work ? (
                          <button
                            type="button"
                            onClick={() => onOpenWork(work, job.platform)}
                            className="text-[13.5px] font-medium text-ink hover:text-accent truncate max-w-[340px] text-left"
                          >
                            {work.common.title || job.workTitle || '未命名作品'}
                          </button>
                        ) : (
                          <span className="text-[13px] font-medium text-ink-secondary truncate max-w-[340px]">
                            {job.workTitle || job.workId}
                          </span>
                        )}

                        {acc && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-line bg-subtle/60 px-2 py-0.5 text-[10.5px] text-ink-secondary">
                            <span
                              className="h-1.5 w-1.5 rounded-full"
                              style={{ backgroundColor: acc.color }}
                            />
                            {acc.name}
                            <span
                              className={`ml-0.5 h-1.5 w-1.5 rounded-full ${
                                isOnline ? 'bg-emerald-500' : 'bg-slate-400'
                              }`}
                              title={isOnline ? '该账号 Chrome 扩展在线' : '该账号 Chrome 扩展离线'}
                            />
                          </span>
                        )}

                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                            job.mode === 'auto_publish'
                              ? 'bg-amber-500/10 text-amber-700 dark:text-amber-300'
                              : 'bg-subtle text-ink-muted'
                          }`}
                        >
                          {job.mode === 'auto_publish' ? (
                            <Sparkles className="h-2.5 w-2.5" />
                          ) : (
                            <ShieldCheck className="h-2.5 w-2.5" />
                          )}
                          {job.mode === 'auto_publish' ? '全自动发布' : '半自动终审'}
                        </span>

                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                            isStaggered
                              ? 'bg-indigo-500/10 text-indigo-700 dark:text-indigo-300'
                              : 'bg-sky-500/10 text-sky-700 dark:text-sky-300'
                          }`}
                          title={
                            isStaggered
                              ? `同账号平台间错峰串行执行（间隔 ${job.staggerSeconds}s + 0~5s 随机抖动）`
                              : '同账号跨平台并发执行，同平台任务自动串行'
                          }
                        >
                          {isStaggered ? (
                            <Clock className="h-2.5 w-2.5" />
                          ) : (
                            <Zap className="h-2.5 w-2.5" />
                          )}
                          {isStaggered
                            ? job.staggerSeconds > 0
                              ? `错峰 ${formatStaggerDuration(job.staggerSeconds)}`
                              : '错峰串行'
                            : '并发'}
                        </span>
                      </div>

                      <div className="mt-1 flex items-center gap-3 text-[11.5px] text-ink-secondary flex-wrap">
                        <span>{job.stageMessage || '等待调度器派发…'}</span>
                        {staggerRemainingSec > 0 && (
                          <span className="inline-flex items-center gap-1 rounded-md bg-indigo-500/10 px-1.5 py-0.5 text-[11px] font-mono text-indigo-600 dark:text-indigo-300">
                            <Clock className="h-3 w-3" />
                            {isStaggered
                              ? `反风控错峰等待 ${staggerRemainingSec}s`
                              : `计划等待 ${staggerRemainingSec}s`}
                          </span>
                        )}
                        <span className="text-ink-muted">
                          更新于 {formatRelativeTime(job.updatedAt)}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Status Pill */}
                  <span
                    className={`shrink-0 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11.5px] font-semibold ${meta.badgeClass}`}
                  >
                    {meta.spinning ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : job.status === 'published' || job.status === 'ready_to_publish' ? (
                      <CheckCircle2 className="h-3 w-3" />
                    ) : job.status === 'needs_attention' ? (
                      <AlertTriangle className="h-3 w-3" />
                    ) : job.status === 'failed' || job.status === 'cancelled' ? (
                      <XCircle className="h-3 w-3" />
                    ) : (
                      <Clock className="h-3 w-3" />
                    )}
                    {meta.label}
                  </span>
                </div>

                {/* Row 2: 6-Stage Progress Strip */}
                {activeStageIdx >= 0 && (
                  <div className="grid grid-cols-6 gap-1.5 pt-1">
                    {STAGES.map((stage, idx) => {
                      const completed = idx < activeStageIdx || job.status === 'published' || job.status === 'ready_to_publish';
                      const current = idx === activeStageIdx && !isTerminalStatus(job.status);
                      return (
                        <div key={stage.key} className="space-y-1">
                          <div
                            className={`h-1.5 rounded-full transition-colors ${
                              completed
                                ? 'bg-emerald-500'
                                : current
                                  ? 'bg-accent animate-pulse'
                                  : 'bg-subtle'
                            }`}
                          />
                          <div
                            className={`text-[10px] truncate ${
                              current
                                ? 'text-accent font-semibold'
                                : completed
                                  ? 'text-ink-secondary'
                                  : 'text-ink-muted'
                            }`}
                          >
                            {stage.label}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Row 3: Needs Attention / Error Callout */}
                {(job.attentionReason || job.errorMessage) && (
                  <div
                    className={`rounded-xl border px-3.5 py-2.5 flex items-start gap-2.5 text-[12px] ${
                      job.status === 'needs_attention'
                        ? 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-200'
                        : 'border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300'
                    }`}
                  >
                    <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                    <div className="leading-relaxed">
                      {job.attentionReason || job.errorMessage}
                    </div>
                  </div>
                )}

                {/* Row 4: Action Controls */}
                <div className="pt-2 border-t border-line flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    {job.status === 'needs_attention' && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          void runAction(
                            job.id,
                            () => resumePublishJob(job.id),
                            '已重新加入队列继续执行',
                          )
                        }
                        className="cf-btn-primary px-3 py-1 text-[12px]"
                      >
                        {isBusy ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Play className="h-3.5 w-3.5" />
                        )}
                        <span>继续执行</span>
                      </button>
                    )}

                    {(job.status === 'failed' || job.status === 'cancelled') && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          void runAction(
                            job.id,
                            () => retryPublishJob(job.id),
                            '已重新入队重试',
                          )
                        }
                        className="cf-btn-primary px-3 py-1 text-[12px]"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>重试任务</span>
                      </button>
                    )}

                    {(job.status === 'ready_to_publish' ||
                      job.status === 'needs_attention' ||
                      job.status === 'launching') && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleOpenAccountChrome(job)}
                        className="cf-btn-secondary px-3 py-1 text-[12px]"
                      >
                        <Chrome className="h-3.5 w-3.5 text-indigo-500" />
                        <span>打开账号 Chrome</span>
                      </button>
                    )}

                    {job.publishedUrl && (
                      <a
                        href={job.publishedUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="cf-btn-ghost px-2.5 py-1 text-[12px] text-accent"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        <span>打开发布页面</span>
                      </a>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5">
                    {!isTerminalStatus(job.status) && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          void runAction(
                            job.id,
                            () => cancelPublishJob(job.id),
                            '已取消该发布任务',
                          )
                        }
                        className="cf-btn-ghost px-2.5 py-1 text-[12px] text-ink-muted hover:text-red-500"
                      >
                        <XCircle className="h-3.5 w-3.5" />
                        <span>取消</span>
                      </button>
                    )}

                    {isTerminalStatus(job.status) && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          void runAction(
                            job.id,
                            () => deletePublishJob(job.id),
                            '已删除任务记录',
                          )
                        }
                        className="cf-btn-ghost px-2 py-1 text-[12px] text-ink-muted hover:text-red-500"
                        title="删除记录"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
