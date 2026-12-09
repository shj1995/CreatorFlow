import React, { useEffect, useMemo, useState } from 'react';
import {
  Search,
  LayoutGrid,
  List,
  Plus,
  Copy,
  FolderOpen,
  Trash2,
  Edit3,
  Clock,
  Film,
  Upload,
  RefreshCw,
  AlertTriangle,
  Rocket,
  ArrowRightLeft,
  CheckSquare,
  Check,
} from 'lucide-react';
import {
  PLATFORM_IDS,
  PLATFORM_RULES,
  PlatformId,
  Work,
  WorkStatus,
  inFileManager,
} from '@creatorflow/shared';
import { useApp } from '../context/AppContext';
import { useToast } from '../components/ui/Toast';
import { AssetImage } from '../components/ui/AssetImage';
import { Modal } from '../components/ui/Modal';
import {
  PlatformStatusStrip,
  WorkStatusBadge,
} from '../components/PlatformBadges';
import {
  formatDateTime,
  formatDuration,
  formatRelativeTime,
  formatResolution,
} from '../lib/format';

interface WorksViewProps {
  onEditWork: (work: Work, initialPlatform?: PlatformId) => void;
  onOpenNewWork: (prefill?: { videoPath?: string; title?: string }) => void;
  onGoSettings: () => void;
  onEnqueuePublish?: (work: Work) => void;
  onTransferWorks?: (works: Work[]) => void;
}

type StatusFilter = 'all' | WorkStatus;
type PlatformFilter = 'all' | PlatformId;

export function WorksView({
  onEditWork,
  onOpenNewWork,
  onGoSettings,
  onEnqueuePublish,
  onTransferWorks,
}: WorksViewProps) {
  const {
    client,
    connection,
    apiOnline,
    activeAccountId,
    works,
    worksLoading,
    settings,
    refreshAll,
    refreshWorks,
    duplicateWork,
    deleteWork,
    revealPath,
  } = useApp();
  const toast = useToast();

  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [platformFilter, setPlatformFilter] = useState<PlatformFilter>('all');
  const [viewMode, setViewMode] = useState<'grid' | 'table'>('grid');
  const [dragOver, setDragOver] = useState(false);
  const [deletingWork, setDeletingWork] = useState<Work | null>(null);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());

  // Reset batch selection cleanly when switching accounts or when selected works are moved/deleted
  useEffect(() => {
    setSelectedIds(new Set());
    setSelectionMode(false);
  }, [activeAccountId]);

  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const validIds = new Set(works.map((w) => w.id));
      const next = new Set(Array.from(prev).filter((id) => validIds.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [works]);

  const toggleSelectWork = (workId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(workId)) next.delete(workId);
      else next.add(workId);
      return next;
    });
  };

  const filteredWorks = useMemo(() => {
    const q = query.trim().toLowerCase();
    return works.filter((w) => {
      if (statusFilter !== 'all' && w.status !== statusFilter) return false;
      if (platformFilter !== 'all') {
        const st = w.publishStates?.[platformFilter]?.status ?? 'pending';
        if (statusFilter === 'published') {
          if (st !== 'published') return false;
        } else if (st === 'published') {
          return false;
        }
      }
      if (!q) return true;
      return (
        w.common.title.toLowerCase().includes(q) ||
        w.common.shortTitle.toLowerCase().includes(q) ||
        w.common.description.toLowerCase().includes(q) ||
        w.common.tags.some((t) => t.toLowerCase().includes(q)) ||
        (w.notes ?? '').toLowerCase().includes(q)
      );
    });
  }, [works, query, statusFilter, platformFilter]);

  const statusCounts = useMemo(() => {
    const counts: Record<StatusFilter, number> = {
      all: works.length,
      draft: 0,
      ready: 0,
      partial: 0,
      published: 0,
    };
    for (const w of works) {
      if (w.status in counts) counts[w.status] += 1;
    }
    return counts;
  }, [works]);

  const handleDuplicate = async (work: Work, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      const copy = await duplicateWork(work.id);
      toast.success('已复制作品', `创建了「${copy.common.title}」`);
    } catch (err) {
      toast.error('复制失败', err instanceof Error ? err.message : '请重试');
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingWork) return;
    try {
      await deleteWork(deletingWork.id);
      toast.success('已删除作品', `「${deletingWork.common.title}」`);
      setDeletingWork(null);
    } catch (err) {
      toast.error('删除失败', err instanceof Error ? err.message : '请重试');
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    // In Electron/Tauri file drops, `path` may exist on File object; otherwise prefill title from file name
    const maybePath = (file as File & { path?: string }).path ?? '';
    const cleanTitle = file.name.replace(/\.[^/.]+$/, '');
    onOpenNewWork({ videoPath: maybePath, title: cleanTitle });
  };

  const getCoverPreview = (work: Work) => {
    const hasLandscapePath = Boolean(work.common.covers.landscapePath?.trim());
    const hasFourByThreePath = Boolean(work.common.covers.fourByThreePath?.trim());
    const hasPortraitPath = Boolean(work.common.covers.portraitPath?.trim());
    const assetUrl = hasLandscapePath
      ? client.getAssetUrl(work.id, 'cover_landscape')
      : hasFourByThreePath
        ? client.getAssetUrl(work.id, 'cover_4x3')
        : hasPortraitPath
          ? client.getAssetUrl(work.id, 'cover_portrait')
          : null;
    const externalUrl =
      work.common.covers.landscapeUrl?.trim() ||
      work.common.covers.fourByThreeUrl?.trim() ||
      work.common.covers.portraitUrl?.trim() ||
      null;
    return { assetUrl, externalUrl };
  };

  return (
    <div
      className="relative flex flex-col h-full bg-canvas overflow-hidden"
      onDragOver={(e) => {
        e.preventDefault();
        if (!dragOver) setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragOver(false);
      }}
      onDrop={handleDrop}
    >
      {/* Drag & Drop Overlay */}
      {dragOver && (
        <div
          className="absolute inset-3 z-40 rounded-2xl border-2 border-dashed border-accent bg-accent/15 backdrop-blur-sm flex flex-col items-center justify-center gap-2 pointer-events-none"
        >
          <div className="h-12 w-12 rounded-2xl bg-accent text-white flex items-center justify-center shadow-lg">
            <Upload className="h-6 w-6" />
          </div>
          <p className="text-[15px] font-semibold text-ink">
            松开鼠标，基于该视频快速创建作品
          </p>
          <p className="text-[12px] text-ink-secondary">
            自动填入文件名与路径，并支持 ffprobe 一键读取视频信息
          </p>
        </div>
      )}

      {/* Top Header */}
      <header className="shrink-0 px-6 pt-5 pb-3 border-b border-line bg-surface/60 backdrop-blur-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-[18px] font-semibold tracking-tight text-ink">
              作品库
            </h1>
            <p className="text-[12px] text-ink-muted">
              统一管理多平台视频稿件、双比例封面与章节看点，拖拽视频文件即可快速创建
            </p>
          </div>

          <div className="flex items-center gap-2">
            {/* Search Box */}
            <div className="relative w-56 sm:w-64">
              <Search className="h-3.5 w-3.5 text-ink-muted absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索标题、标签、备注..."
                className="cf-input pl-8 py-1.5"
              />
            </div>

            {/* Grid / Table Toggle */}
            <div className="flex items-center rounded-lg border border-line bg-canvas p-0.5">
              <button
                type="button"
                onClick={() => setViewMode('grid')}
                className={`rounded-md p-1.5 transition-colors ${
                  viewMode === 'grid'
                    ? 'bg-surface text-ink shadow-sm'
                    : 'text-ink-muted hover:text-ink'
                }`}
                title="网格视图"
              >
                <LayoutGrid className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setViewMode('table')}
                className={`rounded-md p-1.5 transition-colors ${
                  viewMode === 'table'
                    ? 'bg-surface text-ink shadow-sm'
                    : 'text-ink-muted hover:text-ink'
                }`}
                title="列表视图"
              >
                <List className="h-3.5 w-3.5" />
              </button>
            </div>

            {onTransferWorks && works.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setSelectionMode((v) => {
                    if (v) setSelectedIds(new Set());
                    return !v;
                  });
                }}
                className={`py-1.5 px-2.5 text-[12px] inline-flex items-center gap-1.5 rounded-lg border transition-colors ${
                  selectionMode
                    ? 'border-accent bg-accent-soft text-accent font-medium'
                    : 'border-line bg-surface text-ink-secondary hover:text-ink hover:bg-subtle'
                }`}
                title="开启多选以批量转换作品所属账号"
              >
                <CheckSquare className="h-3.5 w-3.5" />
                <span className="hidden lg:inline">
                  {selectionMode ? '退出批量' : '批量转号'}
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={() => refreshWorks()}
              className="cf-btn-secondary p-1.5"
              title="刷新作品列表"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${worksLoading ? 'animate-spin' : ''}`}
              />
            </button>

            <button
              type="button"
              onClick={() => onOpenNewWork()}
              className="cf-btn-primary py-1.5"
            >
              <Plus className="h-3.5 w-3.5" />
              新建作品
            </button>
          </div>
        </div>

        {/* Status & Platform Filters */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* Status Pills */}
          <div className="flex flex-wrap items-center gap-1">
            {(
              [
                { id: 'all', label: '全部' },
                { id: 'draft', label: '草稿' },
                { id: 'ready', label: '待发布' },
                { id: 'partial', label: '部分已发' },
                { id: 'published', label: '全部已发' },
              ] as Array<{ id: StatusFilter; label: string }>
            ).map((tab) => {
              const active = statusFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setStatusFilter(tab.id)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[12px] font-medium transition-colors ${
                    active
                      ? 'bg-accent text-white shadow-sm'
                      : 'text-ink-secondary hover:bg-subtle hover:text-ink'
                  }`}
                >
                  <span>{tab.label}</span>
                  <span
                    className={`tabular-nums text-[10.5px] ${
                      active ? 'text-white/80' : 'text-ink-muted'
                    }`}
                  >
                    {statusCounts[tab.id]}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Platform Pending Filter */}
          <div className="flex flex-wrap items-center gap-1">
            <span className="text-[11.5px] text-ink-muted mr-1">
              待发平台筛选：
            </span>
            <button
              type="button"
              onClick={() => setPlatformFilter('all')}
              className={`rounded-md border px-2 py-0.5 text-[11.5px] font-medium transition-colors ${
                platformFilter === 'all'
                  ? 'border-accent/40 bg-accent-soft text-accent'
                  : 'border-line bg-surface text-ink-secondary hover:text-ink'
              }`}
            >
              全部
            </button>
            {PLATFORM_IDS.map((pid) => {
              const rule = PLATFORM_RULES[pid];
              const active = platformFilter === pid;
              return (
                <button
                  key={pid}
                  type="button"
                  onClick={() =>
                    setPlatformFilter(active ? 'all' : pid)
                  }
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11.5px] font-medium transition-colors ${
                    active
                      ? 'text-white shadow-sm'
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
        </div>

        {/* Batch Transfer Action Bar */}
        {selectionMode && onTransferWorks && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-accent/30 bg-accent-soft/50 px-3.5 py-2 text-[12px]">
            <div className="flex items-center gap-3">
              <span className="font-semibold text-accent">
                已选择 {selectedIds.size} / {filteredWorks.length} 个作品
              </span>
              <button
                type="button"
                onClick={() =>
                  setSelectedIds(new Set(filteredWorks.map((w) => w.id)))
                }
                className="text-ink-secondary hover:text-ink underline-offset-2 hover:underline"
              >
                全选当前列表
              </button>
              {selectedIds.size > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set())}
                  className="text-ink-muted hover:text-ink"
                >
                  清空选择
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={selectedIds.size === 0}
                onClick={() => {
                  const chosen = works.filter((w) => selectedIds.has(w.id));
                  if (chosen.length > 0) onTransferWorks(chosen);
                }}
                className="cf-btn-primary py-1 px-3 text-[12px] disabled:opacity-45"
              >
                <ArrowRightLeft className="h-3.5 w-3.5" />
                <span>批量转换账号 ({selectedIds.size})</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setSelectionMode(false);
                  setSelectedIds(new Set());
                }}
                className="cf-btn-ghost py-1 px-2 text-[12px]"
              >
                取消
              </button>
            </div>
          </div>
        )}
      </header>

      {/* Main Content Area */}
      <div className="flex-1 overflow-y-auto p-6">
        {/* Offline Banner */}
        {!apiOnline && (
          <div className="mb-5 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="h-[18px] w-[18px] text-amber-500 shrink-0 mt-0.5" />
              <div>
                <p className="text-[13px] font-semibold text-ink">
                  尚未连接到本地 CreatorFlow API 服务 ({connection.baseUrl})
                </p>
                <p className="text-[12px] text-ink-secondary mt-0.5">
                  请确认桌面端 Rust 后端或 <code className="font-mono">creatorflow-server</code> 正在运行，或在设置中检查端口与 API Key。
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => refreshAll()}
                className="cf-btn-secondary text-[12px]"
              >
                重试连接
              </button>
              <button
                type="button"
                onClick={onGoSettings}
                className="cf-btn-primary text-[12px]"
              >
                API 设置
              </button>
            </div>
          </div>
        )}

        {/* Empty State */}
        {filteredWorks.length === 0 ? (
          <div className="h-[60%] min-h-[280px] flex flex-col items-center justify-center text-center px-4">
            <div className="h-14 w-14 rounded-2xl bg-subtle border border-line flex items-center justify-center mb-3">
              <Film className="h-6 w-6 text-ink-muted" />
            </div>
            <h3 className="text-[15px] font-semibold text-ink">
              {works.length === 0 ? '作品库还是空的' : '没有符合筛选条件的作品'}
            </h3>
            <p className="mt-1 text-[12.5px] text-ink-muted max-w-sm">
              {works.length === 0
                ? '点击右上角「新建作品」或直接将本地视频文件拖放到此窗口，即可开始多平台发布编排。'
                : '试试清除关键词搜索或切换状态/平台筛选条件。'}
            </p>
            {works.length === 0 && (
              <button
                type="button"
                onClick={() => onOpenNewWork()}
                className="cf-btn-primary mt-4"
              >
                <Plus className="h-4 w-4" />
                创建第一个作品
              </button>
            )}
          </div>
        ) : viewMode === 'grid' ? (
          /* Grid View */
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-4">
            {filteredWorks.map((work) => {
              const { assetUrl, externalUrl } = getCoverPreview(work);
              const resLabel = formatResolution(
                work.common.video.width,
                work.common.video.height,
              );
              const durLabel =
                work.common.video.durationSecs != null
                  ? formatDuration(work.common.video.durationSecs)
                  : '';
              const isSelected = selectedIds.has(work.id);

              return (
                <article
                  key={work.id}
                  onClick={() =>
                    selectionMode ? toggleSelectWork(work.id) : onEditWork(work)
                  }
                  className={`group cf-card overflow-hidden flex flex-col cursor-pointer transition-all duration-150 ${
                    isSelected
                      ? 'border-accent ring-2 ring-accent/40 shadow-md'
                      : 'hover:border-accent/45 hover:shadow-md'
                  }`}
                >
                  {/* Thumbnail Area */}
                  <div className="relative aspect-video bg-subtle overflow-hidden border-b border-line">
                    <AssetImage
                      assetUrl={assetUrl}
                      externalUrl={externalUrl}
                      apiKey={connection.apiKey}
                      cacheKey={`${work.updatedAt}-${work.common.covers.fourByThreePath ?? ''}-${work.common.covers.landscapePath ?? ''}-${work.common.covers.portraitPath ?? ''}`}
                      alt={work.common.title}
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                      fallback={
                        <div className="h-full w-full bg-gradient-to-br from-indigo-500/10 via-purple-500/10 to-pink-500/10 flex flex-col items-center justify-center gap-1.5 text-ink-muted">
                          <Film className="h-7 w-7 opacity-55" />
                          <span className="text-[11px] opacity-70">
                            暂未设置封面
                          </span>
                        </div>
                      }
                    />

                    {/* Top-left Status Badge */}
                    <div className="absolute top-2 left-2">
                      <WorkStatusBadge status={work.status} />
                    </div>

                    {/* Top-right Batch Selection Checkbox */}
                    {selectionMode && (
                      <div className="absolute top-2 right-2">
                        <span
                          className={`flex h-5 w-5 items-center justify-center rounded-md border shadow-sm transition-colors ${
                            isSelected
                              ? 'border-accent bg-accent text-white'
                              : 'border-white/80 bg-black/45 text-transparent backdrop-blur-xs'
                          }`}
                        >
                          <Check className="h-3.5 w-3.5 stroke-[2.8]" />
                        </span>
                      </div>
                    )}

                    {/* Bottom-right Video Duration / Resolution Badges */}
                    {(durLabel || resLabel) && (
                      <div className="absolute bottom-2 right-2 flex items-center gap-1">
                        {resLabel && (
                          <span className="rounded bg-black/65 backdrop-blur-sm px-1.5 py-0.5 text-[10px] font-mono font-medium text-white">
                            {resLabel}
                          </span>
                        )}
                        {durLabel && (
                          <span className="rounded bg-black/70 backdrop-blur-sm px-1.5 py-0.5 text-[10.5px] font-mono tabular-nums font-medium text-white">
                            {durLabel}
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Card Body */}
                  <div className="p-3.5 flex-1 flex flex-col gap-2.5">
                    <div className="min-w-0">
                      <h3 className="text-[13.5px] font-semibold text-ink line-clamp-2 leading-snug group-hover:text-accent transition-colors">
                        {work.common.title || '未命名作品'}
                      </h3>
                      {work.common.tags.length > 0 && (
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {work.common.tags.slice(0, 4).map((tag) => (
                            <span
                              key={tag}
                              className="rounded bg-subtle px-1.5 py-0.5 text-[10.5px] text-ink-secondary truncate max-w-[110px]"
                            >
                              #{tag}
                            </span>
                          ))}
                          {work.common.tags.length > 4 && (
                            <span className="rounded bg-subtle px-1.5 py-0.5 text-[10.5px] text-ink-muted">
                              +{work.common.tags.length - 4}
                            </span>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Scheduled indicator */}
                    {work.common.scheduledAt && (
                      <div className="inline-flex items-center gap-1 text-[11px] text-amber-600 dark:text-amber-400 font-mono">
                        <Clock className="h-3 w-3 shrink-0" />
                        定时：{formatDateTime(work.common.scheduledAt)}
                      </div>
                    )}

                    {/* Bottom Row: 5-Platform Pills + Quick Actions */}
                    <div className="mt-auto pt-2 border-t border-line flex items-center justify-between gap-2">
                      <PlatformStatusStrip
                        publishStates={work.publishStates}
                        onSelectPlatform={(pid) => onEditWork(work, pid)}
                      />

                      <div className="flex items-center gap-0.5 opacity-80 group-hover:opacity-100 transition-opacity">
                        {onEnqueuePublish && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onEnqueuePublish(work);
                            }}
                            className="rounded-md p-1 text-accent hover:bg-accent-soft transition-colors"
                            title="加入自动发布队列"
                          >
                            <Rocket className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {onTransferWorks && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onTransferWorks([work]);
                            }}
                            className="rounded-md p-1 text-ink-muted hover:text-accent hover:bg-accent-soft transition-colors"
                            title="转换所属账号"
                          >
                            <ArrowRightLeft className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {work.common.video.localPath?.trim() && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              revealPath(work.common.video.localPath);
                            }}
                            className="rounded-md p-1 text-ink-muted hover:text-ink hover:bg-subtle transition-colors"
                            title={`${inFileManager()}打开视频`}
                          >
                            <FolderOpen className="h-3.5 w-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={(e) => handleDuplicate(work, e)}
                          className="rounded-md p-1 text-ink-muted hover:text-ink hover:bg-subtle transition-colors"
                          title="复制作品"
                        >
                          <Copy className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setDeletingWork(work);
                          }}
                          className="rounded-md p-1 text-ink-muted hover:text-red-500 hover:bg-red-500/10 transition-colors"
                          title="删除作品"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          /* Table View */
          <div className="cf-card overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-line bg-subtle/40 text-[11.5px] font-medium text-ink-muted">
                    <th className="py-2.5 pl-4 pr-3">作品</th>
                    <th className="py-2.5 px-3">状态</th>
                    <th className="py-2.5 px-3">5 平台进度</th>
                    <th className="py-2.5 px-3">视频规格</th>
                    <th className="py-2.5 px-3">排期 / 更新</th>
                    <th className="py-2.5 pl-3 pr-4 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line text-[12.5px]">
                  {filteredWorks.map((work) => {
                    const { assetUrl, externalUrl } = getCoverPreview(work);
                    const resLabel = formatResolution(
                      work.common.video.width,
                      work.common.video.height,
                    );
                    const isSelected = selectedIds.has(work.id);
                    return (
                      <tr
                        key={work.id}
                        onClick={() =>
                          selectionMode
                            ? toggleSelectWork(work.id)
                            : onEditWork(work)
                        }
                        className={`cursor-pointer transition-colors ${
                          isSelected
                            ? 'bg-accent-soft/45 hover:bg-accent-soft/60'
                            : 'hover:bg-subtle/50'
                        }`}
                      >
                        <td className="py-2.5 pl-4 pr-3 max-w-[320px]">
                          <div className="flex items-center gap-3 min-w-0">
                            {selectionMode && (
                              <span
                                className={`flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded border transition-colors ${
                                  isSelected
                                    ? 'border-accent bg-accent text-white'
                                    : 'border-line bg-canvas text-transparent'
                                }`}
                              >
                                <Check className="h-3 w-3 stroke-[2.8]" />
                              </span>
                            )}
                            <div className="h-10 w-16 rounded-md overflow-hidden bg-subtle border border-line shrink-0 flex items-center justify-center">
                              <AssetImage
                                assetUrl={assetUrl}
                                externalUrl={externalUrl}
                                apiKey={connection.apiKey}
                                cacheKey={work.updatedAt}
                                alt={work.common.title}
                                className="h-full w-full object-cover"
                                fallback={
                                  <Film className="h-4 w-4 text-ink-muted opacity-50" />
                                }
                              />
                            </div>
                            <div className="min-w-0">
                              <div className="font-medium text-ink truncate">
                                {work.common.title || '未命名作品'}
                              </div>
                              <div className="text-[11px] text-ink-muted truncate">
                                {work.common.tags.length > 0
                                  ? work.common.tags
                                      .slice(0, 4)
                                      .map((t) => `#${t}`)
                                      .join(' ')
                                  : '无标签'}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <WorkStatusBadge status={work.status} />
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <PlatformStatusStrip
                            publishStates={work.publishStates}
                            onSelectPlatform={(pid) => onEditWork(work, pid)}
                          />
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap font-mono text-[11.5px] text-ink-secondary tabular-nums">
                          {work.common.video.durationSecs != null
                            ? `${formatDuration(work.common.video.durationSecs)}${resLabel ? ` · ${resLabel}` : ''}`
                            : work.common.video.localPath
                              ? '已绑定路径'
                              : '-'}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap text-[11.5px] text-ink-muted">
                          {work.common.scheduledAt ? (
                            <span className="text-amber-600 dark:text-amber-400 font-mono">
                              {formatDateTime(work.common.scheduledAt)}
                            </span>
                          ) : (
                            formatRelativeTime(work.updatedAt)
                          )}
                        </td>
                        <td className="py-2.5 pl-3 pr-4 whitespace-nowrap text-right">
                          <div className="inline-flex items-center gap-1">
                            {onEnqueuePublish && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onEnqueuePublish(work);
                                }}
                                className="rounded-md p-1.5 text-accent hover:bg-accent-soft"
                                title="加入自动发布队列"
                              >
                                <Rocket className="h-3.5 w-3.5" />
                              </button>
                            )}
                            {onTransferWorks && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onTransferWorks([work]);
                                }}
                                className="rounded-md p-1.5 text-ink-muted hover:text-accent hover:bg-accent-soft"
                                title="转换所属账号"
                              >
                                <ArrowRightLeft className="h-3.5 w-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onEditWork(work);
                              }}
                              className="rounded-md p-1.5 text-ink-muted hover:text-accent hover:bg-accent-soft"
                              title="编辑"
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                            </button>
                            {work.common.video.localPath?.trim() && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  revealPath(work.common.video.localPath);
                                }}
                                className="rounded-md p-1.5 text-ink-muted hover:text-ink hover:bg-subtle"
                                title={`${inFileManager()}打开视频`}
                              >
                                <FolderOpen className="h-3.5 w-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={(e) => handleDuplicate(work, e)}
                              className="rounded-md p-1.5 text-ink-muted hover:text-ink hover:bg-subtle"
                              title="复制"
                            >
                              <Copy className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setDeletingWork(work);
                              }}
                              className="rounded-md p-1.5 text-ink-muted hover:text-red-500 hover:bg-red-500/10"
                              title="删除"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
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

      {/* Delete Confirmation Modal */}
      <Modal
        open={Boolean(deletingWork)}
        onClose={() => setDeletingWork(null)}
        title="确认删除作品？"
        subtitle={
          deletingWork
            ? settings.mediaLibrary?.cleanupOnDelete
              ? `「${deletingWork.common.title}」将从本地作品库中删除，并同步清理托管媒体库内的归档副本（外部原始素材不受影响）。`
              : `「${deletingWork.common.title}」将从本地作品库中删除（原始磁盘视频文件不受影响）。`
            : undefined
        }
        maxWidthClass="max-w-md"
        footer={
          <>
            <button
              type="button"
              onClick={() => setDeletingWork(null)}
              className="cf-btn-secondary"
            >
              取消
            </button>
            <button
              type="button"
              onClick={handleConfirmDelete}
              className="cf-btn-danger"
            >
              <Trash2 className="h-3.5 w-3.5" />
              删除作品
            </button>
          </>
        }
      >
        <p className="text-[13px] text-ink-secondary">
          删除后该作品的所有平台元数据与发布记录将无法找回。
        </p>
      </Modal>
    </div>
  );
}
