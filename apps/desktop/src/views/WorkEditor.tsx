import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Save,
  Copy,
  Trash2,
  FolderOpen,
  Layers,
  Loader2,
  Scissors,
  ListPlus,
  FileText,
  Sparkles,
  Globe,
  RefreshCw,
  Rocket,
  ArrowRightLeft,
} from 'lucide-react';
import {
  CoverOrientation,
  PlatformId,
  TemplatePreset,
  Work,
  WorkCommon,
  WorkStatus,
  countGraphemes,
  formatChaptersText,
  inFileManager,
  truncateGraphemes,
} from '@creatorflow/shared';
import { useApp } from '../context/AppContext';
import { useToast } from '../components/ui/Toast';
import { Modal } from '../components/ui/Modal';
import { Switch } from '../components/ui/Switch';
import { TagsInput } from '../components/editor/TagsInput';
import { VideoAssetCard } from '../components/editor/VideoAssetCard';
import { CoversCard } from '../components/editor/CoversCard';
import { ChaptersEditor } from '../components/editor/ChaptersEditor';
import { PlatformStudio } from '../components/editor/PlatformStudio';
import { datetimeLocalToIso, isoToDatetimeLocal } from '../lib/format';

interface WorkEditorProps {
  work: Work;
  initialPlatform?: PlatformId;
  onBack: () => void;
  onOpenWork: (work: Work) => void;
  onEnqueuePublish?: (work: Work) => void;
  onTransferAccount?: (work: Work) => void;
}

export function WorkEditor({
  work,
  initialPlatform = 'bilibili',
  onBack,
  onOpenWork,
  onEnqueuePublish,
  onTransferAccount,
}: WorkEditorProps) {
  const {
    templates,
    settings,
    updateWork,
    deleteWork,
    duplicateWork,
    applyTemplateToWork,
    revealPath,
    lastRemoteWorkUpdate,
  } = useApp();
  const toast = useToast();

  const chaptersSectionRef = useRef<HTMLDivElement>(null);
  const [chaptersHighlighted, setChaptersHighlighted] = useState(false);

  const scrollToChapters = useCallback(() => {
    chaptersSectionRef.current?.scrollIntoView({
      behavior: 'smooth',
      block: 'center',
    });
    setChaptersHighlighted(true);
    window.setTimeout(() => setChaptersHighlighted(false), 1400);
  }, []);

  const [draft, setDraft] = useState<Work>(work);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [activePlatform, setActivePlatform] =
    useState<PlatformId>(initialPlatform);

  const [showTplDropdown, setShowTplDropdown] = useState(false);
  const [showFooterDropdown, setShowFooterDropdown] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [remotePending, setRemotePending] = useState<Work | null>(null);

  // Reset draft whenever switching to a different work ID
  useEffect(() => {
    setDraft(work);
    setDirty(false);
    setRemotePending(null);
  }, [work.id]);

  useEffect(() => {
    setActivePlatform(initialPlatform);
  }, [initialPlatform]);

  // Handle incoming live WS updates for the currently open work
  useEffect(() => {
    if (!lastRemoteWorkUpdate) return;
    if (lastRemoteWorkUpdate.work.id !== draft.id) return;
    const remote = lastRemoteWorkUpdate.work;
    if (!dirty) {
      setDraft(remote);
      setRemotePending(null);
    } else {
      // Always merge publishStates cleanly without clobbering unsaved metadata edits
      setDraft((prev) => ({
        ...prev,
        publishStates: remote.publishStates,
      }));
      setRemotePending(remote);
    }
  }, [lastRemoteWorkUpdate]);

  const patchCommon = useCallback((patch: Partial<WorkCommon>) => {
    setDraft((prev) => ({
      ...prev,
      common: { ...prev.common, ...patch },
    }));
    setDirty(true);
  }, []);

  const patchPlatform = useCallback(
    <P extends PlatformId>(
      platform: P,
      patch: Partial<Work['platforms'][P]>,
    ) => {
      setDraft((prev) => ({
        ...prev,
        platforms: {
          ...prev.platforms,
          [platform]: { ...prev.platforms[platform], ...patch },
        },
      }));
      setDirty(true);
    },
    [],
  );

  const handleSave = useCallback(async () => {
    setSaving(true);
    try {
      const saved = await updateWork(draft.id, {
        status: draft.status,
        common: draft.common,
        platforms: draft.platforms,
        notes: draft.notes,
      });
      setDraft(saved);
      setDirty(false);
      setRemotePending(null);
      toast.success('作品已保存');
    } catch (err) {
      toast.error(
        '保存失败',
        err instanceof Error ? err.message : '请检查本地 API 服务状态',
      );
    } finally {
      setSaving(false);
    }
  }, [draft, updateWork, toast]);

  // Cmd/Ctrl+S shortcut inside WorkEditor
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (!saving) {
          handleSave();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleSave, saving]);

  const handleApplyTemplate = async (tpl: TemplatePreset) => {
    setShowTplDropdown(false);
    try {
      // Persist current draft first if dirty, or apply cleanly against draft
      const base = dirty
        ? await updateWork(draft.id, {
            status: draft.status,
            common: draft.common,
            platforms: draft.platforms,
            notes: draft.notes,
          })
        : draft;
      const updated = await applyTemplateToWork(base, tpl);
      setDraft(updated);
      setDirty(false);
      toast.success(`已套用模板「${tpl.name}」`);
    } catch (err) {
      toast.error(
        '套用模板失败',
        err instanceof Error ? err.message : '请重试',
      );
    }
  };

  const handleDuplicate = async () => {
    try {
      const copy = await duplicateWork(draft.id);
      toast.success('已复制作品', `正在打开「${copy.common.title}」`);
      onOpenWork(copy);
    } catch (err) {
      toast.error('复制失败', err instanceof Error ? err.message : '请重试');
    }
  };

  const handleDelete = async () => {
    try {
      await deleteWork(draft.id);
      toast.success('已删除作品');
      setConfirmDelete(false);
      onBack();
    } catch (err) {
      toast.error('删除失败', err instanceof Error ? err.message : '请重试');
    }
  };

  const handleInsertFooter = (footer: string) => {
    setShowFooterDropdown(false);
    if (!footer.trim()) return;
    const cur = draft.common.description.trim();
    patchCommon({
      description: cur ? `${cur}\n\n${footer.trim()}` : footer.trim(),
    });
    toast.success('已插入模板尾巴');
  };

  const handleAppendChaptersToDesc = () => {
    const chText = formatChaptersText(draft.common.chapters);
    if (!chText) {
      toast.warning('当前作品尚未配置章节');
      return;
    }
    const cur = draft.common.description.trim();
    const block = `⏱ 章节导航：\n${chText}`;
    patchCommon({
      description: cur ? `${cur}\n\n${block}` : block,
    });
    toast.success('已追加章节时间戳到简介');
  };

  const handleAssetArchived = useCallback((updatedWork: Work) => {
    setDraft((prev) => ({
      ...prev,
      updatedAt: updatedWork.updatedAt,
      common: {
        ...prev.common,
        video: updatedWork.common.video,
        covers: updatedWork.common.covers,
      },
    }));
  }, []);

  const handleFrameExtracted = (
    orientation: CoverOrientation,
    coverPath: string,
  ) => {
    patchCommon({
      covers: {
        ...draft.common.covers,
        ...(orientation === 'four_by_three'
          ? { fourByThreePath: coverPath }
          : orientation === 'landscape'
            ? { landscapePath: coverPath }
            : { portraitPath: coverPath }),
      },
    });
  };

  const titleLen = countGraphemes(draft.common.title);
  const shortTitleLen = countGraphemes(draft.common.shortTitle);
  const descLen = countGraphemes(draft.common.description);

  const titleRulers = useMemo(
    () => [
      { label: 'B站', max: 80, len: titleLen },
      { label: '抖音', max: 30, len: titleLen },
      { label: '小红书', max: 20, len: shortTitleLen || titleLen },
      { label: '视频号', min: 6, max: 16, len: shortTitleLen || titleLen },
    ],
    [titleLen, shortTitleLen],
  );

  const templatesWithFooter = templates.filter((t) =>
    Boolean(t.descriptionFooter?.trim()),
  );

  return (
    <div className="flex flex-col h-full bg-canvas overflow-hidden">
      {/* Top Sticky Studio Bar */}
      <header className="shrink-0 h-14 px-5 border-b border-line bg-surface/90 backdrop-blur-md flex items-center justify-between gap-3 z-20">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="cf-btn-ghost px-2 py-1.5"
            title="返回作品库"
          >
            <ArrowLeft className="h-4 w-4" />
            <span className="hidden sm:inline">作品库</span>
          </button>

          <div className="h-4 w-px bg-line shrink-0" />

          <h2 className="text-[14px] font-semibold text-ink truncate max-w-[240px] lg:max-w-[360px]">
            {draft.common.title || '未命名作品'}
          </h2>

          <select
            value={draft.status}
            onChange={(e) => {
              setDraft((prev) => ({
                ...prev,
                status: e.target.value as WorkStatus,
              }));
              setDirty(true);
            }}
            className="cf-select py-1 text-[12px]"
            aria-label="作品状态"
          >
            <option value="draft">草稿</option>
            <option value="ready">待发布</option>
            <option value="partial">部分已发</option>
            <option value="published">全部已发</option>
          </select>

          {dirty ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 border border-amber-500/25 px-2 py-0.5 text-[11px] font-medium text-amber-600 dark:text-amber-400 shrink-0">
              <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
              未保存更改
            </span>
          ) : (
            <span className="hidden md:inline-flex items-center gap-1 text-[11.5px] text-ink-muted shrink-0">
              已同步
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {/* Apply Template Dropdown */}
          {templates.length > 0 && (
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowTplDropdown((v) => !v)}
                className="cf-btn-secondary py-1.5 text-[12px]"
              >
                <Layers className="h-3.5 w-3.5 text-accent" />
                <span className="hidden xl:inline">套用模板</span>
              </button>
              {showTplDropdown && (
                <div className="absolute right-0 top-full mt-1.5 z-40 w-64 rounded-xl border border-line bg-surface shadow-popover p-1.5 space-y-0.5">
                  <div className="px-2.5 py-1 text-[11px] font-medium text-ink-muted">
                    一键合并标签、尾巴与平台默认项
                  </div>
                  {templates.map((tpl) => (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => handleApplyTemplate(tpl)}
                      className="w-full rounded-lg px-2.5 py-1.5 text-left hover:bg-subtle transition-colors"
                    >
                      <div className="text-[12.5px] font-medium text-ink truncate">
                        {tpl.name}
                      </div>
                      {tpl.description && (
                        <div className="text-[11px] text-ink-muted truncate">
                          {tpl.description}
                        </div>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {onEnqueuePublish && (
            <button
              type="button"
              onClick={() => onEnqueuePublish(draft)}
              className="cf-btn-secondary py-1.5 text-[12px] border-accent/40 text-accent hover:bg-accent-soft/70"
              title="将当前作品加入多平台自动发布队列"
            >
              <Rocket className="h-3.5 w-3.5" />
              <span className="hidden md:inline">加入队列</span>
            </button>
          )}

          {onTransferAccount && (
            <button
              type="button"
              onClick={() => onTransferAccount(draft)}
              className="cf-btn-secondary py-1.5 text-[12px]"
              title="转换该作品所属账号（或复制到其他账号）"
            >
              <ArrowRightLeft className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">转换账号</span>
            </button>
          )}

          {draft.common.video.localPath?.trim() && (
            <button
              type="button"
              onClick={() => revealPath(draft.common.video.localPath)}
              className="cf-btn-secondary py-1.5 text-[12px]"
              title={`${inFileManager()}定位视频文件`}
            >
              <FolderOpen className="h-3.5 w-3.5" />
              <span className="hidden lg:inline">{inFileManager()}定位</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleDuplicate}
            className="cf-btn-ghost px-2 py-1.5"
            title="复制作品"
          >
            <Copy className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={() => setConfirmDelete(true)}
            className="cf-btn-ghost px-2 py-1.5 text-red-500 hover:bg-red-500/10"
            title="删除作品"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="cf-btn-primary py-1.5 px-3.5 text-[12.5px]"
          >
            {saving ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            保存
            <kbd className="hidden sm:inline rounded bg-white/20 px-1 py-0.5 text-[10px] font-mono">
              ⌘S
            </kbd>
          </button>
        </div>
      </header>

      {/* Remote Update Notice Banner */}
      {remotePending && (
        <div className="shrink-0 bg-accent-soft border-b border-accent/25 px-5 py-2 flex items-center justify-between gap-3 text-[12px]">
          <span className="text-ink">
            检测到此作品已在外部（插件或 API）更新，已自动同步最新平台发布状态。
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setDraft(remotePending);
                setDirty(false);
                setRemotePending(null);
                toast.info('已重新加载最新远端数据');
              }}
              className="cf-btn-secondary py-0.5 px-2 text-[11.5px]"
            >
              <RefreshCw className="h-3 w-3" />
              放弃本地更改并重载
            </button>
            <button
              type="button"
              onClick={() => setRemotePending(null)}
              className="text-ink-muted hover:text-ink text-[11.5px]"
            >
              忽略
            </button>
          </div>
        </div>
      )}

      {/* Two-Column Studio Workspace */}
      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 overflow-hidden">
        {/* Left Column — Common Metadata (55%) */}
        <div className="lg:col-span-7 h-full overflow-y-auto px-5 py-4 space-y-4 border-b lg:border-b-0 lg:border-r border-line">
          {/* Title & Short Title */}
          <section className="cf-card p-4 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="h-7 w-7 rounded-lg bg-indigo-500/15 text-indigo-500 flex items-center justify-center">
                  <FileText className="h-4 w-4" />
                </div>
                <h3 className="text-[13.5px] font-semibold text-ink">
                  标题与核心文案
                </h3>
              </div>
              {/* 5-Platform Title Length Rulers */}
              <div className="flex flex-wrap items-center gap-1.5">
                {titleRulers.map((r) => {
                  const over = r.len > r.max;
                  const under = r.min !== undefined && r.len > 0 && r.len < r.min;
                  const bad = over || under;
                  return (
                    <span
                      key={r.label}
                      className={`tabular-nums rounded-md border px-1.5 py-0.5 text-[10.5px] font-mono ${
                        bad
                          ? 'border-red-500/35 bg-red-500/10 text-red-500 font-semibold'
                          : 'border-line bg-subtle text-ink-secondary'
                      }`}
                    >
                      {r.label} {r.len}/{r.max}
                    </span>
                  );
                })}
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="cf-label mb-0">作品主标题</label>
                <span className="text-[11px] font-mono tabular-nums text-ink-muted">
                  {titleLen} 字
                </span>
              </div>
              <input
                type="text"
                value={draft.common.title}
                onChange={(e) => patchCommon({ title: e.target.value })}
                placeholder="输入完整作品标题（B站 ≤80 字 · 抖音 ≤30 字）..."
                className="cf-input text-[14px] font-medium py-2"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="cf-label mb-0">
                  短标题
                  <span className="ml-1.5 font-normal text-ink-muted">
                    小红书 ≤20 字 · 视频号 6–16 字
                  </span>
                </label>
                <div className="flex items-center gap-2">
                  <span
                    className={`text-[11px] font-mono tabular-nums font-medium ${
                      shortTitleLen > 20 ||
                      (shortTitleLen > 0 && shortTitleLen < 6)
                        ? 'text-red-500'
                        : shortTitleLen > 16
                          ? 'text-amber-500'
                          : shortTitleLen >= 6
                            ? 'text-emerald-500'
                            : 'text-ink-muted'
                    }`}
                  >
                    {shortTitleLen} 字
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      const cut = truncateGraphemes(
                        draft.common.title.trim(),
                        16,
                      ).value;
                      patchCommon({ shortTitle: cut });
                    }}
                    disabled={!draft.common.title.trim()}
                    className="inline-flex items-center gap-1 text-[11px] text-accent hover:underline disabled:opacity-40"
                    title="从主标题智能截取前 16 字（同时满足小红书与视频号要求）"
                  >
                    <Scissors className="h-3 w-3" />
                    从主标题截取 16 字
                  </button>
                </div>
              </div>
              <input
                type="text"
                value={draft.common.shortTitle}
                onChange={(e) => patchCommon({ shortTitle: e.target.value })}
                placeholder="建议 6–16 字精炼标题，同时兼容小红书和微信视频号..."
                className="cf-input"
              />
            </div>

            {/* Description Editor */}
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                <label className="cf-label mb-0">简介正文</label>
                <div className="flex items-center gap-1.5 relative">
                  <span className="text-[11px] font-mono tabular-nums text-ink-muted mr-1">
                    {descLen} 字（快手 ≤500 · 抖/红/视 ≤1000 · B站 ≤2000）
                  </span>

                  {templatesWithFooter.length > 0 && (
                    <div className="relative">
                      <button
                        type="button"
                        onClick={() => setShowFooterDropdown((v) => !v)}
                        className="cf-btn-ghost py-0.5 px-2 text-[11.5px]"
                      >
                        <Sparkles className="h-3 w-3 text-accent" />
                        插入模板尾巴
                      </button>
                      {showFooterDropdown && (
                        <div className="absolute right-0 top-full mt-1 z-30 w-64 rounded-xl border border-line bg-surface shadow-popover p-1.5 space-y-0.5">
                          {templatesWithFooter.map((tpl) => (
                            <button
                              key={tpl.id}
                              type="button"
                              onClick={() =>
                                handleInsertFooter(tpl.descriptionFooter ?? '')
                              }
                              className="w-full rounded-lg px-2.5 py-1.5 text-left hover:bg-subtle"
                            >
                              <div className="text-[12px] font-medium text-ink">
                                {tpl.name}
                              </div>
                              <div className="text-[11px] text-ink-muted truncate">
                                {tpl.descriptionFooter}
                              </div>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={handleAppendChaptersToDesc}
                    disabled={draft.common.chapters.length === 0}
                    className="cf-btn-ghost py-0.5 px-2 text-[11.5px]"
                  >
                    <ListPlus className="h-3 w-3 text-accent" />
                    追加章节时间戳
                  </button>
                </div>
              </div>
              <textarea
                rows={5}
                value={draft.common.description}
                onChange={(e) => patchCommon({ description: e.target.value })}
                placeholder="撰写视频简介、看点说明、相关资源链接或引导互动话术..."
                className="cf-textarea"
              />
            </div>

            {/* Tags Manager */}
            <div>
              <label className="cf-label">话题标签（通用）</label>
              <TagsInput
                tags={draft.common.tags}
                onChange={(tags) => patchCommon({ tags })}
                templates={templates}
              />
            </div>
          </section>

          {/* Video Asset Card */}
          <VideoAssetCard
            workId={draft.id}
            video={draft.common.video}
            onChangeVideo={(video) => patchCommon({ video })}
            onFrameExtracted={handleFrameExtracted}
            onWorkUpdated={handleAssetArchived}
          />

          {/* Dual Covers Card */}
          <CoversCard
            workId={draft.id}
            covers={draft.common.covers}
            updatedAt={draft.updatedAt}
            onChangeCovers={(covers) => patchCommon({ covers })}
            onWorkUpdated={handleAssetArchived}
          />

          {/* Chapters Editor */}
          <div
            ref={chaptersSectionRef}
            className={`rounded-xl transition-all duration-300 ${
              chaptersHighlighted ? 'ring-2 ring-accent shadow-glow-accent' : ''
            }`}
          >
            <ChaptersEditor
              chapters={draft.common.chapters}
              videoDurationSecs={draft.common.video.durationSecs}
              onChange={(chapters) => patchCommon({ chapters })}
            />
          </div>

          {/* Global Publish Settings & Notes */}
          <section className="cf-card p-4 space-y-3.5">
            <div className="flex items-center gap-2">
              <div className="h-7 w-7 rounded-lg bg-emerald-500/15 text-emerald-500 flex items-center justify-center">
                <Globe className="h-4 w-4" />
              </div>
              <h3 className="text-[13.5px] font-semibold text-ink">
                全局发布选项与备忘
              </h3>
            </div>

            <div className="rounded-xl border border-line bg-subtle/35 px-3 py-2.5">
              <Switch
                checked={draft.common.isOriginal}
                onChange={(isOriginal) => patchCommon({ isOriginal })}
                label="全局原创内容声明"
                description="作为各平台默认原创开关，可在右侧单个平台 Tab 中单独覆盖"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="cf-label">默认地理位置 (POI)</label>
                <input
                  type="text"
                  value={draft.common.location ?? ''}
                  onChange={(e) => patchCommon({ location: e.target.value })}
                  placeholder="例如：上海 · 陆家嘴"
                  className="cf-input"
                />
              </div>
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="cf-label mb-0">默认定时发布时间</label>
                  {draft.common.scheduledAt && (
                    <button
                      type="button"
                      onClick={() => patchCommon({ scheduledAt: null })}
                      className="text-[11px] text-ink-muted hover:text-red-500"
                    >
                      清除
                    </button>
                  )}
                </div>
                <input
                  type="datetime-local"
                  value={isoToDatetimeLocal(draft.common.scheduledAt)}
                  onChange={(e) =>
                    patchCommon({
                      scheduledAt: datetimeLocalToIso(e.target.value),
                    })
                  }
                  className="cf-input"
                />
              </div>
            </div>

            <div>
              <label className="cf-label">创作者内部备忘（不会填充到平台）</label>
              <textarea
                rows={2}
                value={draft.notes ?? ''}
                onChange={(e) => {
                  setDraft((prev) => ({ ...prev, notes: e.target.value }));
                  setDirty(true);
                }}
                placeholder="记录商单要求、素材来源、待补拍画面或发布注意事项..."
                className="cf-textarea"
              />
            </div>
          </section>
        </div>

        {/* Right Column — 5-Platform Studio (45%) */}
        <div className="lg:col-span-5 h-full overflow-y-auto px-5 py-4 bg-canvas">
          <PlatformStudio
            work={draft}
            activePlatform={activePlatform}
            onSelectPlatform={setActivePlatform}
            onChangePlatformConfig={patchPlatform}
            onScrollToChapters={scrollToChapters}
            onPublishStateSaved={(updated) => {
              setDraft((prev) => ({
                ...prev,
                status: updated.status,
                publishStates: updated.publishStates,
                updatedAt: updated.updatedAt,
              }));
            }}
          />
        </div>
      </div>

      {/* Delete Confirmation Modal */}
      <Modal
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title="确认删除该作品？"
        subtitle={
          settings.mediaLibrary?.cleanupOnDelete
            ? `「${draft.common.title || '未命名作品'}」将从本地数据库中移除，并同步清理托管媒体库内的作品副本（库外原始素材不受影响）。`
            : `「${draft.common.title || '未命名作品'}」将从本地数据库中移除，不会删除你磁盘上的原始视频文件。`
        }
        maxWidthClass="max-w-md"
        footer={
          <>
            <button
              type="button"
              onClick={() => setConfirmDelete(false)}
              className="cf-btn-secondary"
            >
              取消
            </button>
            <button
              type="button"
              onClick={handleDelete}
              className="cf-btn-danger"
            >
              <Trash2 className="h-3.5 w-3.5" />
              确认删除
            </button>
          </>
        }
      >
        <p className="text-[13px] text-ink-secondary">
          删除后该作品的 5 平台配置记录将不可恢复。是否继续？
        </p>
      </Modal>
    </div>
  );
}
