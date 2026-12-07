import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRightLeft,
  Check,
  CopyPlus,
  Loader2,
  RotateCcw,
  Users,
} from 'lucide-react';
import { DEFAULT_ACCOUNT_ID, Work } from '@creatorflow/shared';
import { useApp } from '../context/AppContext';
import { Modal } from './ui/Modal';
import { useToast } from './ui/Toast';

interface TransferWorkAccountModalProps {
  open: boolean;
  works: Work[];
  onClose: () => void;
  onGoAccounts?: () => void;
  onTransferred?: (result: {
    targetAccountId: string;
    mode: 'move' | 'copy';
    count: number;
    switchedWorkspace: boolean;
  }) => void;
}

export function TransferWorkAccountModal({
  open,
  works,
  onClose,
  onGoAccounts,
  onTransferred,
}: TransferWorkAccountModalProps) {
  const {
    accounts,
    activeAccountId,
    extensionSessions,
    setActiveAccountId,
    transferWorksAccount,
  } = useApp();
  const toast = useToast();

  const sourceAccountId =
    works[0]?.accountId ?? activeAccountId ?? DEFAULT_ACCOUNT_ID;
  const sourceAccount = useMemo(
    () => accounts.find((a) => a.id === sourceAccountId) ?? null,
    [accounts, sourceAccountId],
  );
  const candidateAccounts = useMemo(
    () => accounts.filter((a) => a.id !== sourceAccountId),
    [accounts, sourceAccountId],
  );

  const [targetAccountId, setTargetAccountId] = useState<string>('');
  const [mode, setMode] = useState<'move' | 'copy'>('move');
  const [resetPublishStates, setResetPublishStates] = useState(false);
  const [switchAfter, setSwitchAfter] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setMode('move');
    setResetPublishStates(false);
    setSwitchAfter(false);
    setTargetAccountId(candidateAccounts[0]?.id ?? '');
  }, [open, candidateAccounts]);

  const targetAccount = useMemo(
    () => accounts.find((a) => a.id === targetAccountId) ?? null,
    [accounts, targetAccountId],
  );

  const handleConfirm = async () => {
    if (!targetAccountId || works.length === 0) return;
    setSubmitting(true);
    try {
      const result = await transferWorksAccount(works, targetAccountId, {
        mode,
        resetPublishStates: mode === 'copy' ? true : resetPublishStates,
      });

      const targetName = targetAccount?.name ?? targetAccountId;
      if (mode === 'copy') {
        toast.success(
          `已复制 ${result.length} 个作品到「${targetName}」`,
          '原账号作品已保留，副本发布状态已重置为待发布',
        );
      } else {
        toast.success(
          `已将 ${result.length} 个作品转换至「${targetName}」`,
          resetPublishStates ? '5 平台发布状态已重置为待发布' : '媒体文件与平台配置已完整保留',
        );
      }

      if (switchAfter) {
        setActiveAccountId(targetAccountId);
      }

      onClose();
      onTransferred?.({
        targetAccountId,
        mode,
        count: result.length,
        switchedWorkspace: switchAfter,
      });
    } catch (err) {
      toast.error(
        '转换账号失败',
        err instanceof Error ? err.message : '请检查本地服务状态后重试',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={
        works.length > 1
          ? `批量转换账号（已选 ${works.length} 个作品）`
          : '转换作品所属账号'
      }
      subtitle="将作品归属转移或复制到其他账号工作区，本地视频与三比例封面路径自动保留"
      maxWidthClass="max-w-lg"
      footer={
        candidateAccounts.length > 0 ? (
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
              disabled={submitting || !targetAccountId || works.length === 0}
              onClick={() => void handleConfirm()}
              className="cf-btn-primary px-4 py-1.5 text-[12.5px] disabled:opacity-50"
            >
              {submitting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : mode === 'copy' ? (
                <CopyPlus className="h-3.5 w-3.5" />
              ) : (
                <ArrowRightLeft className="h-3.5 w-3.5" />
              )}
              <span>
                {mode === 'copy'
                  ? `复制到「${targetAccount?.name ?? '目标账号'}」`
                  : `转换到「${targetAccount?.name ?? '目标账号'}」`}
              </span>
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={onClose}
            className="cf-btn-secondary px-3.5 py-1.5 text-[12.5px]"
          >
            关闭
          </button>
        )
      }
    >
      <div className="space-y-4">
        {/* Source Works Summary */}
        <div className="rounded-xl border border-line bg-subtle/40 px-3.5 py-2.5 space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-[11.5px] text-ink-muted">
            <span>当前所属账号</span>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-2 py-0.5 text-[11px] font-medium text-ink">
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: sourceAccount?.color ?? '#6366F1' }}
              />
              {sourceAccount?.name ?? sourceAccountId}
            </span>
          </div>

          {works.length === 1 ? (
            <div className="text-[13px] font-semibold text-ink truncate">
              {works[0].common.title || '未命名作品'}
            </div>
          ) : (
            <div className="space-y-1 max-h-24 overflow-y-auto pt-0.5">
              {works.slice(0, 6).map((w) => (
                <div
                  key={w.id}
                  className="text-[12px] text-ink truncate flex items-center gap-1.5"
                >
                  <span className="h-1 w-1 rounded-full bg-ink-muted shrink-0" />
                  <span className="truncate">{w.common.title || '未命名作品'}</span>
                </div>
              ))}
              {works.length > 6 && (
                <div className="text-[11px] text-ink-muted pl-2.5">
                  …等共 {works.length} 个作品
                </div>
              )}
            </div>
          )}
        </div>

        {/* No other accounts state */}
        {candidateAccounts.length === 0 ? (
          <div className="rounded-xl border border-dashed border-line bg-subtle/25 px-4 py-6 text-center space-y-2.5">
            <div className="mx-auto h-10 w-10 rounded-xl bg-accent-soft text-accent flex items-center justify-center">
              <Users className="h-5 w-5" />
            </div>
            <div>
              <div className="text-[13px] font-semibold text-ink">
                暂无其他可转换的账号
              </div>
              <p className="mt-1 text-[12px] text-ink-secondary">
                请先在「账号矩阵」中创建一个新账号，即可将作品转换或复制到新账号工作区。
              </p>
            </div>
            {onGoAccounts && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onGoAccounts();
                }}
                className="cf-btn-primary px-3.5 py-1.5 text-[12px]"
              >
                <Users className="h-3.5 w-3.5" />
                <span>前往账号矩阵新建账号</span>
              </button>
            )}
          </div>
        ) : (
          <>
            {/* Target Account Picker */}
            <div>
              <label className="block text-[12px] font-medium text-ink-secondary mb-2">
                选择目标账号
              </label>
              <div className="space-y-1.5 max-h-48 overflow-y-auto pr-0.5">
                {candidateAccounts.map((acc) => {
                  const selected = acc.id === targetAccountId;
                  const online = extensionSessions.some(
                    (s) => s.accountId === acc.id,
                  );
                  return (
                    <button
                      key={acc.id}
                      type="button"
                      onClick={() => setTargetAccountId(acc.id)}
                      className={`w-full flex items-center justify-between gap-3 rounded-xl border px-3 py-2.5 text-left transition-all ${
                        selected
                          ? 'border-accent bg-accent-soft/60 ring-1 ring-accent/30'
                          : 'border-line bg-surface hover:border-ink-muted/40'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className="h-7 w-7 rounded-lg flex items-center justify-center text-[12px] font-bold text-white shrink-0"
                          style={{ backgroundColor: acc.color || '#6366F1' }}
                        >
                          {acc.name.slice(0, 1).toUpperCase()}
                        </span>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-[13px] font-semibold text-ink truncate">
                              {acc.name}
                            </span>
                            <span
                              className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                                online ? 'bg-emerald-500' : 'bg-slate-400/70'
                              }`}
                              title={online ? 'Chrome 扩展在线' : 'Chrome 扩展离线'}
                            />
                          </div>
                          <div className="text-[11px] text-ink-muted truncate">
                            {acc.chromeProfileMode === 'isolated_dir'
                              ? '独立 Chrome 目录'
                              : `Chrome Profile: ${acc.chromeProfileDirectory || 'Default'}`}
                            {acc.notes ? ` · ${acc.notes}` : ''}
                          </div>
                        </div>
                      </div>
                      <span
                        className={`flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-full border ${
                          selected
                            ? 'border-accent bg-accent text-white'
                            : 'border-line bg-canvas'
                        }`}
                      >
                        {selected && <Check className="h-3 w-3 stroke-[2.8]" />}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Transfer Mode: Move vs Copy */}
            <div>
              <label className="block text-[12px] font-medium text-ink-secondary mb-2">
                转换方式
              </label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setMode('move')}
                  className={`rounded-xl border p-2.5 text-left transition-all ${
                    mode === 'move'
                      ? 'border-accent bg-accent-soft/60 ring-1 ring-accent/30'
                      : 'border-line bg-surface hover:border-ink-muted/40'
                  }`}
                >
                  <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-ink">
                    <ArrowRightLeft className="h-3.5 w-3.5 text-accent" />
                    <span>转移归属（移动）</span>
                  </div>
                  <p className="mt-1 text-[11px] text-ink-secondary">
                    将作品从当前账号移至目标账号
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setMode('copy')}
                  className={`rounded-xl border p-2.5 text-left transition-all ${
                    mode === 'copy'
                      ? 'border-accent bg-accent-soft/60 ring-1 ring-accent/30'
                      : 'border-line bg-surface hover:border-ink-muted/40'
                  }`}
                >
                  <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-ink">
                    <CopyPlus className="h-3.5 w-3.5 text-indigo-500" />
                    <span>复制到目标账号</span>
                  </div>
                  <p className="mt-1 text-[11px] text-ink-secondary">
                    保留原作品，在目标账号生成独立副本
                  </p>
                </button>
              </div>
            </div>

            {/* Extra Options */}
            <div className="space-y-2 pt-1">
              {mode === 'move' && (
                <label className="flex items-center gap-2 text-[12px] text-ink-secondary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={resetPublishStates}
                    onChange={(e) => setResetPublishStates(e.target.checked)}
                    className="rounded border-line text-accent focus:ring-accent"
                  />
                  <RotateCcw className="h-3.5 w-3.5 text-ink-muted shrink-0" />
                  <span>同时重置 5 平台发布状态为「待发布」（适合把已发作品迁移到新号重发）</span>
                </label>
              )}

              <label className="flex items-center gap-2 text-[12px] text-ink-secondary cursor-pointer">
                <input
                  type="checkbox"
                  checked={switchAfter}
                  onChange={(e) => setSwitchAfter(e.target.checked)}
                  className="rounded border-line text-accent focus:ring-accent"
                />
                <span>完成后立即切换到目标账号工作区</span>
              </label>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
