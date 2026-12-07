import React, { useEffect, useState } from 'react';
import {
  Check,
  Chrome,
  Edit3,
  ExternalLink,
  FolderCog,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  Shield,
  Star,
  Trash2,
  Users,
} from 'lucide-react';
import {
  Account,
  ChromeProfileMode,
  DetectedChromeProfile,
  PLATFORM_IDS,
  PLATFORM_RULES,
  PlatformId,
} from '@creatorflow/shared';
import { useApp } from '../context/AppContext';
import { Modal } from '../components/ui/Modal';
import { useToast } from '../components/ui/Toast';

const COLOR_SWATCHES = [
  '#6366F1',
  '#EC4899',
  '#10B981',
  '#F59E0B',
  '#3B82F6',
  '#8B5CF6',
  '#EF4444',
  '#14B8A6',
];

interface AccountFormState {
  name: string;
  color: string;
  chromeProfileMode: ChromeProfileMode;
  chromeUserDataDir: string;
  chromeProfileDirectory: string;
  enabledPlatforms: PlatformId[];
  notes: string;
  isDefault: boolean;
}

const DEFAULT_FORM: AccountFormState = {
  name: '',
  color: '#6366F1',
  chromeProfileMode: 'isolated_dir',
  chromeUserDataDir: '',
  chromeProfileDirectory: 'Default',
  enabledPlatforms: [...PLATFORM_IDS],
  notes: '',
  isDefault: false,
};

export function AccountsView() {
  const {
    accounts,
    accountsLoading,
    activeAccountId,
    setActiveAccountId,
    extensionSessions,
    refreshAccounts,
    refreshExtensionSessions,
    createAccount,
    updateAccount,
    deleteAccount,
    detectChromeProfiles,
    launchAccountBrowser,
  } = useApp();
  const toast = useToast();

  const [modalOpen, setModalOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<Account | null>(null);
  const [form, setForm] = useState<AccountFormState>(DEFAULT_FORM);
  const [saving, setSaving] = useState(false);

  const [detectedProfiles, setDetectedProfiles] = useState<DetectedChromeProfile[]>([]);
  const [loadingProfiles, setLoadingProfiles] = useState(false);

  const [launchingId, setLaunchingId] = useState<string | null>(null);
  const [deletingAccount, setDeletingAccount] = useState<Account | null>(null);

  const loadDetectedProfiles = async () => {
    setLoadingProfiles(true);
    try {
      const list = await detectChromeProfiles();
      setDetectedProfiles(list);
    } catch {
      setDetectedProfiles([]);
    } finally {
      setLoadingProfiles(false);
    }
  };

  useEffect(() => {
    if (modalOpen) {
      void loadDetectedProfiles();
    }
  }, [modalOpen]);

  const openCreateModal = () => {
    setEditingAccount(null);
    setForm({
      ...DEFAULT_FORM,
      color: COLOR_SWATCHES[accounts.length % COLOR_SWATCHES.length],
    });
    setModalOpen(true);
  };

  const openEditModal = (acc: Account) => {
    setEditingAccount(acc);
    setForm({
      name: acc.name,
      color: acc.color || '#6366F1',
      chromeProfileMode: acc.chromeProfileMode,
      chromeUserDataDir: acc.chromeUserDataDir || '',
      chromeProfileDirectory: acc.chromeProfileDirectory || 'Default',
      enabledPlatforms:
        acc.enabledPlatforms?.length > 0 ? [...acc.enabledPlatforms] : [...PLATFORM_IDS],
      notes: acc.notes || '',
      isDefault: acc.isDefault,
    });
    setModalOpen(true);
  };

  const toggleFormPlatform = (pid: PlatformId) => {
    setForm((prev) => {
      const exists = prev.enabledPlatforms.includes(pid);
      const next = exists
        ? prev.enabledPlatforms.filter((p) => p !== pid)
        : [...prev.enabledPlatforms, pid];
      return { ...prev, enabledPlatforms: next };
    });
  };

  const handleSave = async () => {
    const cleanName = form.name.trim();
    if (!cleanName) {
      toast.warning('请输入账号名称');
      return;
    }
    if (form.enabledPlatforms.length === 0) {
      toast.warning('请至少启用一个平台');
      return;
    }
    setSaving(true);
    try {
      if (editingAccount) {
        await updateAccount(editingAccount.id, {
          name: cleanName,
          color: form.color,
          chromeProfileMode: form.chromeProfileMode,
          chromeUserDataDir: form.chromeUserDataDir.trim() || undefined,
          chromeProfileDirectory:
            form.chromeProfileMode === 'chrome_profile'
              ? form.chromeProfileDirectory.trim() || 'Default'
              : null,
          enabledPlatforms: form.enabledPlatforms,
          notes: form.notes.trim(),
          isDefault: form.isDefault,
        });
        toast.success('账号配置已更新', `「${cleanName}」`);
      } else {
        const created = await createAccount({
          name: cleanName,
          color: form.color,
          chromeProfileMode: form.chromeProfileMode,
          chromeUserDataDir: form.chromeUserDataDir.trim() || undefined,
          chromeProfileDirectory:
            form.chromeProfileMode === 'chrome_profile'
              ? form.chromeProfileDirectory.trim() || 'Default'
              : undefined,
          enabledPlatforms: form.enabledPlatforms,
          notes: form.notes.trim() || undefined,
          isDefault: form.isDefault,
        });
        toast.success(
          '已创建账号工作区',
          `「${created.name}」已就绪，点击「绑定扩展配对页」即可开启专属 Chrome`,
        );
      }
      setModalOpen(false);
    } catch (err) {
      toast.error('保存账号失败', err instanceof Error ? err.message : '请重试');
    } finally {
      setSaving(false);
    }
  };

  const handleLaunchBrowser = async (acc: Account, openPairingPage: boolean) => {
    setLaunchingId(`${acc.id}:${openPairingPage ? 'pair' : 'launch'}`);
    try {
      const res = await launchAccountBrowser(acc.id, {
        openPairing: openPairingPage,
      });
      toast.success(
        openPairingPage ? `已打开「${acc.name}」绑定配对页` : `已启动「${acc.name}」专属 Chrome`,
        res.chromeProfileMode === 'isolated_dir'
          ? `独立目录：${res.profilePath}`
          : `Chrome Profile：${res.profilePath}`,
      );
    } catch (err) {
      toast.error('启动 Chrome 失败', err instanceof Error ? err.message : '请确认本机已安装 Google Chrome');
    } finally {
      setLaunchingId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingAccount) return;
    try {
      await deleteAccount(deletingAccount.id);
      toast.success('已删除账号', `原属于「${deletingAccount.name}」的作品已安全转移到默认账号`);
      setDeletingAccount(null);
    } catch (err) {
      toast.error('删除失败', err instanceof Error ? err.message : '请重试');
    }
  };

  return (
    <div className="flex flex-col h-full bg-canvas overflow-hidden">
      {/* Header */}
      <header className="shrink-0 px-6 py-4 border-b border-line bg-surface/80 backdrop-blur-sm flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Users className="h-4.5 w-4.5 text-accent" />
            <h1 className="text-[16px] font-semibold text-ink tracking-tight">
              账号矩阵与浏览器环境
            </h1>
            <span className="rounded-full bg-subtle px-2 py-0.5 text-[11px] font-medium text-ink-muted tabular-nums">
              {accounts.length} 个账号
            </span>
          </div>
          <p className="mt-0.5 text-[12px] text-ink-secondary">
            每个账号拥有独立作品库、模板、日志与真实 Google Chrome Profile（零 WebDriver/CDP 注入，最大程度规避风控）
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              void refreshAccounts();
              void refreshExtensionSessions();
            }}
            className="cf-btn-secondary px-3 py-1.5 text-[12.5px]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${accountsLoading ? 'animate-spin' : ''}`} />
            <span>刷新状态</span>
          </button>
          <button
            type="button"
            onClick={openCreateModal}
            className="cf-btn-primary px-3.5 py-1.5 text-[12.5px]"
          >
            <Plus className="h-4 w-4" />
            <span>新建账号</span>
          </button>
        </div>
      </header>

      {/* Main Content */}
      <div className="flex-1 overflow-y-auto p-6 space-y-5">
        {/* Zero-risk-control architecture callout */}
        <div className="rounded-2xl border border-indigo-500/20 bg-indigo-500/5 px-4 py-3.5 flex items-start gap-3">
          <Shield className="h-5 w-5 text-indigo-500 shrink-0 mt-0.5" />
          <div className="text-[12.5px] leading-relaxed text-ink-secondary">
            <span className="font-semibold text-ink">为什么采用「真实 Chrome 多 Profile + 原生插件」方案？</span>{' '}
            相比 Playwright / Puppeteer，每个账号通过真实 Chrome 独立用户目录启动，保留完整的浏览器指纹、Cookie 与日常登录态，绝不注入{' '}
            <code className="rounded bg-surface border border-line px-1 py-0.5 text-[11px] font-mono">
              navigator.webdriver
            </code>
            。首次启动新账号时点击「配对扩展」加载一次扩展，以后永久记住并自动上线。
          </div>
        </div>

        {/* Account Cards Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {accounts.map((acc) => {
            const isActive = acc.id === activeAccountId;
            const sessions = extensionSessions.filter((s) => s.accountId === acc.id);
            const isOnline = sessions.length > 0;
            const activePlatform = sessions[0]?.platform
              ? PLATFORM_RULES[sessions[0].platform]?.shortName
              : null;

            return (
              <div
                key={acc.id}
                className={`cf-card p-5 flex flex-col gap-4 transition-all ${
                  isActive ? 'ring-2 ring-accent/50 border-accent/60' : ''
                }`}
              >
                {/* Top Identity Row */}
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className="h-11 w-11 rounded-xl flex items-center justify-center text-white font-bold text-[16px] shadow-sm shrink-0"
                      style={{ backgroundColor: acc.color || '#6366F1' }}
                    >
                      {acc.name.slice(0, 1).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h2 className="text-[14.5px] font-semibold text-ink truncate">
                          {acc.name}
                        </h2>
                        {isActive && (
                          <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[10.5px] font-semibold text-accent">
                            当前工作区
                          </span>
                        )}
                        {acc.isDefault && (
                          <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10.5px] font-medium text-amber-600 dark:text-amber-400">
                            <Star className="h-2.5 w-2.5 fill-current" />
                            默认
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 text-[11px] font-mono text-ink-muted truncate">
                        ID: {acc.id}
                      </div>
                    </div>
                  </div>

                  {/* Live Chrome Extension Presence Pill */}
                  <div
                    className={`shrink-0 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium ${
                      isOnline
                        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                        : 'border-line bg-subtle/60 text-ink-muted'
                    }`}
                  >
                    <span
                      className={`h-2 w-2 rounded-full ${
                        isOnline ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'
                      }`}
                    />
                    <span>
                      {isOnline
                        ? activePlatform
                          ? `在线 · ${activePlatform}`
                          : 'Chrome 在线'
                        : '未启动 / 离线'}
                    </span>
                  </div>
                </div>

                {/* Chrome Profile Details */}
                <div className="rounded-xl border border-line bg-subtle/35 px-3.5 py-2.5 space-y-1.5 text-[11.5px]">
                  <div className="flex items-center gap-2 text-ink-secondary">
                    <FolderCog className="h-3.5 w-3.5 text-ink-muted shrink-0" />
                    <span className="font-medium text-ink">
                      {acc.chromeProfileMode === 'isolated_dir'
                        ? '独立用户目录（Isolated Dir）'
                        : `本机 Chrome Profile：${acc.chromeProfileDirectory || 'Default'}`}
                    </span>
                  </div>
                  {acc.chromeProfileMode === 'isolated_dir' && (
                    <div className="font-mono text-[10.5px] text-ink-muted break-all pl-5.5">
                      {acc.chromeUserDataDir}
                    </div>
                  )}
                  {acc.notes && (
                    <div className="text-ink-secondary pt-0.5">{acc.notes}</div>
                  )}
                </div>

                {/* Enabled Platforms Strip */}
                <div className="flex items-center gap-1.5 flex-wrap">
                  {(acc.enabledPlatforms?.length ? acc.enabledPlatforms : PLATFORM_IDS).map(
                    (pid) => {
                      const rule = PLATFORM_RULES[pid];
                      return (
                        <span
                          key={pid}
                          className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2 py-0.5 text-[11px] text-ink-secondary"
                        >
                          <span
                            className="h-2 w-2 rounded-full"
                            style={{ backgroundColor: rule.color }}
                          />
                          {rule.shortName}
                        </span>
                      );
                    },
                  )}
                </div>

                {/* Action Footer */}
                <div className="mt-auto pt-3 border-t border-line flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    {!isActive && (
                      <button
                        type="button"
                        onClick={() => {
                          setActiveAccountId(acc.id);
                          toast.success(`已切换到「${acc.name}」工作区`);
                        }}
                        className="cf-btn-primary px-3 py-1.5 text-[12px]"
                      >
                        <Check className="h-3.5 w-3.5" />
                        <span>切换工作区</span>
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={launchingId !== null}
                      onClick={() => void handleLaunchBrowser(acc, false)}
                      className="cf-btn-secondary px-3 py-1.5 text-[12px]"
                      title="启动该账号专属的真实 Google Chrome 窗口"
                    >
                      {launchingId === `${acc.id}:launch` ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Chrome className="h-3.5 w-3.5 text-indigo-500" />
                      )}
                      <span>启动 Chrome</span>
                    </button>

                    <button
                      type="button"
                      disabled={launchingId !== null}
                      onClick={() => void handleLaunchBrowser(acc, true)}
                      className="cf-btn-ghost px-2.5 py-1.5 text-[12px]"
                      title="在该账号 Chrome 中打开 /pair 自动绑定扩展页面"
                    >
                      {launchingId === `${acc.id}:pair` ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Link2 className="h-3.5 w-3.5" />
                      )}
                      <span>配对扩展</span>
                    </button>
                  </div>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => openEditModal(acc)}
                      className="rounded-lg p-1.5 text-ink-muted hover:text-ink hover:bg-subtle transition-colors"
                      title="编辑账号配置"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={accounts.length <= 1}
                      onClick={() => setDeletingAccount(acc)}
                      className="rounded-lg p-1.5 text-ink-muted hover:text-red-500 hover:bg-red-500/10 disabled:opacity-35 transition-colors"
                      title={accounts.length <= 1 ? '至少保留一个账号' : '删除账号'}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Create / Edit Account Modal */}
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editingAccount ? `编辑账号：${editingAccount.name}` : '新建账号工作区'}
        subtitle="为该账号配置独立的工作区与真实 Google Chrome 环境"
        maxWidthClass="max-w-xl"
        footer={
          <>
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="cf-btn-secondary px-3.5 py-1.5 text-[12.5px]"
            >
              取消
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave()}
              className="cf-btn-primary px-4 py-1.5 text-[12.5px] disabled:opacity-50"
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{editingAccount ? '保存更改' : '创建账号'}</span>
            </button>
          </>
        }
      >
        <div className="space-y-4">
          {/* Name & Color */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <label className="block text-[12px] font-medium text-ink-secondary mb-1.5">
                账号名称 *
              </label>
              <input
                type="text"
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="例如：数码主号 / 历史科普矩阵号"
                className="cf-input w-full"
              />
            </div>

            <div>
              <label className="block text-[12px] font-medium text-ink-secondary mb-1.5">
                标识颜色
              </label>
              <div className="flex items-center gap-1.5 flex-wrap pt-1">
                {COLOR_SWATCHES.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    onClick={() => setForm((f) => ({ ...f, color: hex }))}
                    className={`h-6 w-6 rounded-full transition-transform ${
                      form.color === hex
                        ? 'scale-110 ring-2 ring-offset-2 ring-accent ring-offset-surface'
                        : 'opacity-80 hover:opacity-100'
                    }`}
                    style={{ backgroundColor: hex }}
                    aria-label={hex}
                  />
                ))}
              </div>
            </div>
          </div>

          {/* Chrome Profile Mode */}
          <div>
            <label className="block text-[12px] font-medium text-ink-secondary mb-1.5">
              Chrome 环境隔离方式
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setForm((f) => ({ ...f, chromeProfileMode: 'isolated_dir' }))}
                className={`rounded-xl border p-3 text-left transition-all ${
                  form.chromeProfileMode === 'isolated_dir'
                    ? 'border-accent bg-accent-soft/60 ring-1 ring-accent/30'
                    : 'border-line bg-surface hover:border-ink-muted/40'
                }`}
              >
                <div className="text-[12.5px] font-semibold text-ink">
                  自动创建独立目录（推荐）
                </div>
                <p className="mt-1 text-[11px] text-ink-secondary">
                  使用独立 <code className="font-mono">--user-data-dir</code>，与你日常 Chrome 彻底隔离，互不串号。
                </p>
              </button>

              <button
                type="button"
                onClick={() => setForm((f) => ({ ...f, chromeProfileMode: 'chrome_profile' }))}
                className={`rounded-xl border p-3 text-left transition-all ${
                  form.chromeProfileMode === 'chrome_profile'
                    ? 'border-accent bg-accent-soft/60 ring-1 ring-accent/30'
                    : 'border-line bg-surface hover:border-ink-muted/40'
                }`}
              >
                <div className="text-[12.5px] font-semibold text-ink">
                  复用本机已有 Chrome Profile
                </div>
                <p className="mt-1 text-[11px] text-ink-secondary">
                  直接复用你已在 Chrome 中登录好各平台的配置档（如 Default / Profile 1）。
                </p>
              </button>
            </div>

            {form.chromeProfileMode === 'isolated_dir' ? (
              <div className="mt-3">
                <label className="block text-[11.5px] text-ink-muted mb-1">
                  独立用户数据目录路径（留空则自动生成在应用数据目录下）
                </label>
                <input
                  type="text"
                  value={form.chromeUserDataDir}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, chromeUserDataDir: e.target.value }))
                  }
                  placeholder="留空自动创建：~/Library/Application Support/CreatorFlow/chrome-profiles/<accountId>"
                  className="cf-input w-full font-mono text-[12px]"
                />
              </div>
            ) : (
              <div className="mt-3">
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11.5px] text-ink-muted">
                    选择本机检测到的 Chrome Profile
                  </label>
                  <button
                    type="button"
                    onClick={() => void loadDetectedProfiles()}
                    className="text-[11px] text-accent hover:underline inline-flex items-center gap-1"
                  >
                    <ExternalLink className="h-3 w-3" />
                    {loadingProfiles ? '扫描中…' : '重新扫描'}
                  </button>
                </div>
                {detectedProfiles.length > 0 ? (
                  <select
                    value={form.chromeProfileDirectory}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, chromeProfileDirectory: e.target.value }))
                    }
                    className="cf-select w-full text-[12.5px]"
                  >
                    {detectedProfiles.map((p) => (
                      <option key={p.profileDirectory} value={p.profileDirectory}>
                        {p.name} ({p.profileDirectory}
                        {p.userName ? ` · ${p.userName}` : ''})
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="text"
                    value={form.chromeProfileDirectory}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, chromeProfileDirectory: e.target.value }))
                    }
                    placeholder="例如：Default 或 Profile 1"
                    className="cf-input w-full font-mono text-[12px]"
                  />
                )}
              </div>
            )}
          </div>

          {/* Enabled Platforms */}
          <div>
            <label className="block text-[12px] font-medium text-ink-secondary mb-1.5">
              该账号默认发布的平台
            </label>
            <div className="flex items-center gap-2 flex-wrap">
              {PLATFORM_IDS.map((pid) => {
                const rule = PLATFORM_RULES[pid];
                const on = form.enabledPlatforms.includes(pid);
                return (
                  <button
                    key={pid}
                    type="button"
                    onClick={() => toggleFormPlatform(pid)}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[12px] transition-colors ${
                      on
                        ? 'border-accent bg-accent-soft text-accent font-medium'
                        : 'border-line bg-surface text-ink-muted hover:text-ink'
                    }`}
                  >
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: rule.color }}
                    />
                    {rule.shortName}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Notes & Default */}
          <div>
            <label className="block text-[12px] font-medium text-ink-secondary mb-1.5">
              备注（可选）
            </label>
            <input
              type="text"
              value={form.notes}
              onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
              placeholder="例如：负责科技数码垂类日更"
              className="cf-input w-full"
            />
          </div>

          <label className="flex items-center gap-2 text-[12.5px] text-ink cursor-pointer">
            <input
              type="checkbox"
              checked={form.isDefault}
              onChange={(e) => setForm((f) => ({ ...f, isDefault: e.target.checked }))}
              className="rounded border-line text-accent focus:ring-accent"
            />
            <span>设为默认账号工作区</span>
          </label>
        </div>
      </Modal>

      {/* Confirm Delete Modal */}
      <Modal
        open={Boolean(deletingAccount)}
        onClose={() => setDeletingAccount(null)}
        title="确认删除账号？"
        subtitle="删除账号不会丢失你的作品数据"
        footer={
          <>
            <button
              type="button"
              onClick={() => setDeletingAccount(null)}
              className="cf-btn-secondary px-3.5 py-1.5 text-[12.5px]"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => void handleConfirmDelete()}
              className="rounded-lg bg-red-600 hover:bg-red-500 text-white px-4 py-1.5 text-[12.5px] font-medium transition-colors"
            >
              确认删除
            </button>
          </>
        }
      >
        <p className="text-[13px] leading-relaxed text-ink-secondary">
          确定删除账号「<strong className="text-ink">{deletingAccount?.name}</strong>」吗？该账号下原有的作品、模板与日志会自动转移到其他默认账号，不会删除硬盘上的视频与 Chrome Profile 目录。
        </p>
      </Modal>
    </div>
  );
}
