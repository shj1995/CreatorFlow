import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Clock,
  Layers,
  Loader2,
  Rocket,
  ShieldCheck,
  Sparkles,
  Zap,
} from 'lucide-react';
import {
  DEFAULT_ACCOUNT_ID,
  PLATFORM_IDS,
  PLATFORM_RULES,
  PlatformId,
  PublishDispatchMode,
  PublishJobMode,
  Work,
} from '@creatorflow/shared';
import { useApp } from '../context/AppContext';
import { Modal } from './ui/Modal';
import { useToast } from './ui/Toast';

interface EnqueuePublishModalProps {
  open: boolean;
  initialWork?: Work | null;
  onClose: () => void;
  onEnqueued?: () => void;
}

const STAGGER_PRESETS = [
  { value: 15, label: '15 秒', hint: '轻度错峰' },
  { value: 30, label: '30 秒（推荐）', hint: '平衡节奏与安全' },
  { value: 60, label: '60 秒', hint: '稳妥低频' },
  { value: 180, label: '3 分钟', hint: '高保守风控' },
];

export function EnqueuePublishModal({
  open,
  initialWork = null,
  onClose,
  onEnqueued,
}: EnqueuePublishModalProps) {
  const {
    works,
    accounts,
    activeAccountId,
    extensionSessions,
    settings,
    enqueuePublishJobs,
  } = useApp();
  const toast = useToast();

  const defaultDispatchMode: PublishDispatchMode =
    settings.publishingDefaults?.defaultDispatchMode ?? 'concurrent';
  const defaultStaggerSeconds =
    settings.publishingDefaults?.defaultStaggerSeconds ?? 30;

  const [selectedWorkId, setSelectedWorkId] = useState<string>('');
  const [selectedPlatforms, setSelectedPlatforms] = useState<PlatformId[]>([]);
  const [mode, setMode] = useState<PublishJobMode>('review');
  const [dispatchMode, setDispatchMode] =
    useState<PublishDispatchMode>(defaultDispatchMode);
  const [staggerSeconds, setStaggerSeconds] = useState<number>(
    defaultStaggerSeconds,
  );
  const [submitting, setSubmitting] = useState(false);
  const wasOpenRef = useRef(false);

  const selectedWork = useMemo(() => {
    if (initialWork && (!selectedWorkId || selectedWorkId === initialWork.id)) {
      return initialWork;
    }
    return works.find((w) => w.id === selectedWorkId) ?? initialWork ?? works[0] ?? null;
  }, [initialWork, works, selectedWorkId]);

  const targetAccountId =
    selectedWork?.accountId ?? activeAccountId ?? DEFAULT_ACCOUNT_ID;
  const targetAccount = useMemo(
    () => accounts.find((a) => a.id === targetAccountId) ?? null,
    [accounts, targetAccountId],
  );
  const accountOnline = useMemo(
    () => extensionSessions.some((s) => s.accountId === targetAccountId),
    [extensionSessions, targetAccountId],
  );

  // Initialize selections whenever modal opens
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;

    const work = initialWork ?? works[0] ?? null;
    setSelectedWorkId(work?.id ?? '');
    setMode('review');
    setDispatchMode(defaultDispatchMode);
    setStaggerSeconds(defaultStaggerSeconds);
    if (work) {
      const workAccountId =
        work.accountId ?? activeAccountId ?? DEFAULT_ACCOUNT_ID;
      const workAccount = accounts.find((a) => a.id === workAccountId) ?? null;
      const enabledByAccount = workAccount?.enabledPlatforms;
      const pending = PLATFORM_IDS.filter((pid) => {
        const st = work.publishStates?.[pid]?.status ?? 'pending';
        const allowed =
          !enabledByAccount || enabledByAccount.length === 0
            ? true
            : enabledByAccount.includes(pid);
        return st !== 'published' && allowed;
      });
      setSelectedPlatforms(pending.length > 0 ? pending : [...PLATFORM_IDS]);
    } else {
      setSelectedPlatforms([]);
    }
  }, [
    open,
    initialWork,
    works,
    accounts,
    activeAccountId,
    defaultDispatchMode,
    defaultStaggerSeconds,
  ]);

  const togglePlatform = (pid: PlatformId) => {
    setSelectedPlatforms((prev) =>
      prev.includes(pid) ? prev.filter((p) => p !== pid) : [...prev, pid],
    );
  };

  const selectUnpublished = () => {
    if (!selectedWork) return;
    const pending = PLATFORM_IDS.filter(
      (pid) => selectedWork.publishStates?.[pid]?.status !== 'published',
    );
    setSelectedPlatforms(pending);
  };

  const handleSubmit = async () => {
    if (!selectedWork) {
      toast.warning('请先选择一个作品');
      return;
    }
    if (selectedPlatforms.length === 0) {
      toast.warning('请至少勾选一个目标平台');
      return;
    }
    setSubmitting(true);
    try {
      const res = await enqueuePublishJobs({
        workIds: [selectedWork.id],
        accountId: targetAccountId,
        platforms: selectedPlatforms,
        mode,
        dispatchMode,
        staggerSeconds: dispatchMode === 'staggered' ? staggerSeconds : 0,
      });
      const createdCount = res.jobs.length;
      const skippedCount = res.skipped.length;
      const dispatchSummary =
        dispatchMode === 'concurrent'
          ? '跨平台并发执行（先上传视频，待传完后自动填写资料）'
          : `按 ${staggerSeconds}s 错峰串行执行（先上传视频，待传完后自动填写资料）`;
      toast.success(
        `已加入 ${createdCount} 个平台发布队列`,
        skippedCount > 0
          ? `跳过 ${skippedCount} 个已在队列中的平台`
          : accountOnline
            ? `检测到该账号 Chrome 扩展在线，队列将立即${dispatchSummary}`
            : `队列将自动拉起该账号专属 Chrome 窗口，${dispatchSummary}`,
      );
      onClose();
      onEnqueued?.();
    } catch (err) {
      toast.error(
        '入队失败',
        err instanceof Error ? err.message : '请检查本地服务连接',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const videoSizeMb = selectedWork?.common.video.sizeBytes
    ? selectedWork.common.video.sizeBytes / (1024 * 1024)
    : null;
  const videoTooLarge = videoSizeMb !== null && videoSizeMb > 512;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="加入自动发布队列"
      subtitle="支持多平台并发或错峰串行：自动拉起专属 Chrome → 先上传视频 → 等待视频上传完成 → 自动填写资料"
      maxWidthClass="max-w-xl"
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            className="cf-btn-secondary px-3.5 py-1.5 text-[12.5px]"
          >
            取消
          </button>
          <button
            type="button"
            disabled={submitting || !selectedWork || selectedPlatforms.length === 0}
            onClick={handleSubmit}
            className="cf-btn-primary px-4 py-1.5 text-[12.5px] disabled:opacity-50"
          >
            {submitting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Rocket className="h-3.5 w-3.5" />
            )}
            <span>
              加入队列（{selectedPlatforms.length} 平台）
            </span>
          </button>
        </>
      }
    >
      <div className="space-y-5">
        {/* Work selector (if opened from QueueView) or summary */}
        <div>
          <label className="block text-[12px] font-medium text-ink-secondary mb-1.5">
            目标作品
          </label>
          {initialWork ? (
            <div className="rounded-xl border border-line bg-subtle/40 px-3.5 py-2.5 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-[13px] font-semibold text-ink truncate">
                  {initialWork.common.title || '未命名作品'}
                </div>
                <div className="mt-0.5 flex items-center gap-2 text-[11px] text-ink-muted">
                  <span>账号：{targetAccount?.name ?? targetAccountId}</span>
                  <span>·</span>
                  <span
                    className={
                      accountOnline
                        ? 'text-emerald-600 dark:text-emerald-400 font-medium'
                        : 'text-amber-600 dark:text-amber-400'
                    }
                  >
                    {accountOnline ? '专属 Chrome 在线' : '将自动拉起专属 Chrome'}
                  </span>
                </div>
              </div>
              {videoSizeMb !== null && (
                <span className="shrink-0 rounded-md bg-surface border border-line px-2 py-0.5 text-[11px] font-mono text-ink-muted">
                  {videoSizeMb.toFixed(1)} MB
                </span>
              )}
            </div>
          ) : (
            <select
              value={selectedWork?.id ?? ''}
              onChange={(e) => {
                const next = works.find((w) => w.id === e.target.value);
                setSelectedWorkId(e.target.value);
                if (next) {
                  const pending = PLATFORM_IDS.filter(
                    (pid) => next.publishStates?.[pid]?.status !== 'published',
                  );
                  setSelectedPlatforms(pending.length > 0 ? pending : [...PLATFORM_IDS]);
                }
              }}
              className="cf-select w-full py-2 text-[13px]"
            >
              {works.length === 0 ? (
                <option value="">当前账号工作区暂无作品</option>
              ) : (
                works.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.common.title || '未命名作品'}
                  </option>
                ))
              )}
            </select>
          )}
        </div>

        {/* Large video advisory */}
        {videoTooLarge && (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 flex items-start gap-2.5 text-[12px] text-amber-700 dark:text-amber-300">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            <div>
              当前视频体积为 <strong>{videoSizeMb?.toFixed(1)} MB</strong>（超过 512 MB 分片直传上限）。队列会自动打开各平台页面并暂停提醒你手动拖入视频，拖完点击「继续执行」即可自动等待视频上传完成并填写资料。
            </div>
          </div>
        )}

        {/* Platform Selection */}
        <div>
          <div className="flex items-center justify-between mb-2">
            <label className="text-[12px] font-medium text-ink-secondary">
              {dispatchMode === 'concurrent'
                ? '选择目标平台（跨平台并发执行，同平台自动串行）'
                : '选择目标平台（按所选间隔错峰串行执行）'}
            </label>
            <div className="flex items-center gap-2 text-[11.5px]">
              <button
                type="button"
                onClick={selectUnpublished}
                className="text-accent hover:underline"
              >
                全选未发
              </button>
              <span className="text-line">|</span>
              <button
                type="button"
                onClick={() => setSelectedPlatforms([...PLATFORM_IDS])}
                className="text-ink-secondary hover:text-ink"
              >
                全选
              </button>
              <span className="text-line">|</span>
              <button
                type="button"
                onClick={() => setSelectedPlatforms([])}
                className="text-ink-muted hover:text-ink"
              >
                清空
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {PLATFORM_IDS.map((pid) => {
              const rule = PLATFORM_RULES[pid];
              const checked = selectedPlatforms.includes(pid);
              const pubStatus = selectedWork?.publishStates?.[pid]?.status ?? 'pending';
              return (
                <button
                  key={pid}
                  type="button"
                  onClick={() => togglePlatform(pid)}
                  className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left transition-all ${
                    checked
                      ? 'border-accent bg-accent-soft/70 ring-1 ring-accent/30'
                      : 'border-line bg-surface hover:border-ink-muted/40'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold text-white"
                      style={{ backgroundColor: rule.color }}
                    >
                      {rule.badgeChar}
                    </span>
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-medium text-ink truncate">
                        {rule.shortName}
                      </div>
                      <div className="text-[10px] text-ink-muted">
                        {pubStatus === 'published'
                          ? '已发布'
                          : pubStatus === 'filled'
                            ? '已填充'
                            : '待发布'}
                      </div>
                    </div>
                  </div>
                  <span
                    className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                      checked
                        ? 'border-accent bg-accent text-white'
                        : 'border-line bg-canvas'
                    }`}
                  >
                    {checked && <Check className="h-3 w-3 stroke-[2.6]" />}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Publish Mode */}
        <div>
          <label className="block text-[12px] font-medium text-ink-secondary mb-2">
            执行模式
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => setMode('review')}
              className={`rounded-xl border p-3 text-left transition-all ${
                mode === 'review'
                  ? 'border-accent bg-accent-soft/60 ring-1 ring-accent/30'
                  : 'border-line bg-surface hover:border-ink-muted/40'
              }`}
            >
              <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-ink">
                <ShieldCheck className="h-4 w-4 text-emerald-500" />
                <span>半自动终审（默认推荐）</span>
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-ink-secondary">
                先上传视频并等待视频上传完成，再自动填写封面/标题/简介/标签/章节，最后停在发布页等你人工复核并点击发布，0 误发风险。
              </p>
            </button>

            <button
              type="button"
              onClick={() => setMode('auto_publish')}
              className={`rounded-xl border p-3 text-left transition-all ${
                mode === 'auto_publish'
                  ? 'border-amber-500 bg-amber-500/10 ring-1 ring-amber-500/30'
                  : 'border-line bg-surface hover:border-ink-muted/40'
              }`}
            >
              <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-ink">
                <Sparkles className="h-4 w-4 text-amber-500" />
                <span>全自动点击发布</span>
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-ink-secondary">
                先上传视频并等待视频上传完成，再自动填写全部资料；仅在 0 报错且无验证码/登录拦截时随机停顿后自动点击发布，遇验证立即暂停交给你接管。
              </p>
            </button>
          </div>
        </div>

        {/* Dispatch Mode */}
        <div>
          <label className="flex items-center gap-1.5 text-[12px] font-medium text-ink-secondary mb-2">
            <Layers className="h-3.5 w-3.5" />
            <span>同账号多平台调度方式</span>
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => setDispatchMode('concurrent')}
              className={`rounded-xl border p-3 text-left transition-all ${
                dispatchMode === 'concurrent'
                  ? 'border-accent bg-accent-soft/60 ring-1 ring-accent/30'
                  : 'border-line bg-surface hover:border-ink-muted/40'
              }`}
            >
              <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-ink">
                <Zap className="h-4 w-4 text-accent" />
                <span>并发发布（默认）</span>
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-ink-secondary">
                不同平台间无关联风控，同时打开多平台标签页并行上传与填写资料；同一平台的多个任务仍自动串行防冲突。
              </p>
            </button>

            <button
              type="button"
              onClick={() => setDispatchMode('staggered')}
              className={`rounded-xl border p-3 text-left transition-all ${
                dispatchMode === 'staggered'
                  ? 'border-indigo-500 bg-indigo-500/10 ring-1 ring-indigo-500/30'
                  : 'border-line bg-surface hover:border-ink-muted/40'
              }`}
            >
              <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-ink">
                <Clock className="h-4 w-4 text-indigo-500" />
                <span>错峰串行</span>
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-ink-secondary">
                按平台逐个串行执行，每个平台完成后间隔指定时长（+0~5s 随机抖动）再启动下一平台，适合带宽受限或保守风控。
              </p>
            </button>
          </div>

          {dispatchMode === 'staggered' && (
            <div className="mt-3 rounded-xl border border-line bg-subtle/35 p-3">
              <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-ink-secondary mb-2">
                <Clock className="h-3.5 w-3.5 text-indigo-500" />
                <span>同账号平台间错峰间隔（反风控随机抖动 +0~5s）</span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {STAGGER_PRESETS.map((preset) => (
                  <button
                    key={preset.value}
                    type="button"
                    onClick={() => setStaggerSeconds(preset.value)}
                    className={`rounded-lg border px-2.5 py-2 text-center transition-all ${
                      staggerSeconds === preset.value
                        ? 'border-accent bg-accent-soft text-accent font-semibold'
                        : 'border-line bg-surface text-ink-secondary hover:text-ink'
                    }`}
                  >
                    <div className="text-[12px]">{preset.label}</div>
                    <div className="text-[10px] opacity-75 mt-0.5">{preset.hint}</div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
