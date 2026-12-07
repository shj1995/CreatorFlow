import React, { useState } from 'react';
import {
  Layers,
  Plus,
  Edit3,
  Trash2,
  Wand2,
  Hash,
  FileText,
  Loader2,
  Check,
} from 'lucide-react';
import {
  BILIBILI_CATEGORIES,
  CHANNELS_ORIGINAL_CATEGORIES,
  KUAISHOU_CATEGORIES,
  PLATFORM_IDS,
  PLATFORM_RULES,
  PartialWorkPlatforms,
  PlatformId,
  TemplatePreset,
  Work,
} from '@creatorflow/shared';
import { useApp } from '../context/AppContext';
import { useToast } from '../components/ui/Toast';
import { Modal } from '../components/ui/Modal';
import { Switch } from '../components/ui/Switch';
import { TagsInput } from '../components/editor/TagsInput';
import { formatRelativeTime } from '../lib/format';

interface TemplatesViewProps {
  onOpenWork: (work: Work) => void;
}

interface TemplateFormState {
  id?: string;
  name: string;
  description: string;
  tags: string[];
  descriptionFooter: string;
  defaultPlatforms: PartialWorkPlatforms;
}

const EMPTY_FORM: TemplateFormState = {
  name: '',
  description: '',
  tags: [],
  descriptionFooter: '',
  defaultPlatforms: {},
};

export function TemplatesView({ onOpenWork }: TemplatesViewProps) {
  const {
    templates,
    works,
    createTemplate,
    updateTemplate,
    deleteTemplate,
    applyTemplateToWork,
  } = useApp();
  const toast = useToast();

  const [editing, setEditing] = useState<TemplateFormState | null>(null);
  const [activePlatTab, setActivePlatTab] = useState<PlatformId>('bilibili');
  const [saving, setSaving] = useState(false);

  const [applyTarget, setApplyTarget] = useState<TemplatePreset | null>(null);
  const [selectedWorkId, setSelectedWorkId] = useState('');
  const [applying, setApplying] = useState(false);

  const [deleting, setDeleting] = useState<TemplatePreset | null>(null);

  const openCreate = () => {
    setEditing({ ...EMPTY_FORM, defaultPlatforms: {} });
    setActivePlatTab('bilibili');
  };

  const openEdit = (tpl: TemplatePreset) => {
    setEditing({
      id: tpl.id,
      name: tpl.name,
      description: tpl.description ?? '',
      tags: [...tpl.tags],
      descriptionFooter: tpl.descriptionFooter ?? '',
      defaultPlatforms: JSON.parse(JSON.stringify(tpl.defaultPlatforms ?? {})),
    });
    setActivePlatTab('bilibili');
  };

  const patchDefaultPlatform = <P extends PlatformId>(
    platform: P,
    patch: NonNullable<PartialWorkPlatforms[P]>,
  ) => {
    setEditing((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        defaultPlatforms: {
          ...prev.defaultPlatforms,
          [platform]: {
            ...(prev.defaultPlatforms[platform] ?? {}),
            ...patch,
          },
        },
      };
    });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    if (!editing.name.trim()) {
      toast.warning('请填写模板名称');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        name: editing.name.trim(),
        description: editing.description.trim() || undefined,
        tags: editing.tags,
        descriptionFooter: editing.descriptionFooter.trim() || undefined,
        defaultPlatforms: editing.defaultPlatforms,
      };
      if (editing.id) {
        await updateTemplate(editing.id, payload);
        toast.success(`模板「${payload.name}」已更新`);
      } else {
        await createTemplate(payload);
        toast.success(`模板「${payload.name}」已创建`);
      }
      setEditing(null);
    } catch (err) {
      toast.error(
        '保存模板失败',
        err instanceof Error ? err.message : '请检查本地服务连接',
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleting) return;
    try {
      await deleteTemplate(deleting.id);
      toast.success(`已删除模板「${deleting.name}」`);
      setDeleting(null);
    } catch (err) {
      toast.error('删除失败', err instanceof Error ? err.message : '请重试');
    }
  };

  const handleApplyToWork = async () => {
    if (!applyTarget) return;
    const work = works.find((w) => w.id === selectedWorkId);
    if (!work) {
      toast.warning('请选择要套用的目标作品');
      return;
    }
    setApplying(true);
    try {
      const updated = await applyTemplateToWork(work, applyTarget);
      toast.success(
        `已套用模板「${applyTarget.name}」`,
        `已合并到作品「${updated.common.title}」`,
      );
      setApplyTarget(null);
      onOpenWork(updated);
    } catch (err) {
      toast.error('套用失败', err instanceof Error ? err.message : '请重试');
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="flex flex-col h-full bg-canvas overflow-hidden">
      <header className="shrink-0 px-6 pt-5 pb-4 border-b border-line bg-surface/60 backdrop-blur-sm flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[18px] font-semibold tracking-tight text-ink">
            模板预设
          </h1>
          <p className="text-[12px] text-ink-muted">
            沉淀常用标签组、简介固定尾巴与 5 大平台默认参数（分区/合集/声明），新建或编辑作品时 1 键复用
          </p>
        </div>
        <button type="button" onClick={openCreate} className="cf-btn-primary">
          <Plus className="h-4 w-4" />
          新建模板
        </button>
      </header>

      <div className="flex-1 overflow-y-auto p-6">
        {templates.length === 0 ? (
          <div className="h-[60%] min-h-[260px] flex flex-col items-center justify-center text-center">
            <div className="h-14 w-14 rounded-2xl bg-subtle border border-line flex items-center justify-center mb-3">
              <Layers className="h-6 w-6 text-ink-muted" />
            </div>
            <h3 className="text-[15px] font-semibold text-ink">
              暂无模板预设
            </h3>
            <p className="mt-1 text-[12.5px] text-ink-muted max-w-sm">
              为不同栏目（如「硬核教程」「效率工具测评」「Vlog 日常」）创建专属模板，省去重复填写分区、合集和固定话术的时间。
            </p>
            <button
              type="button"
              onClick={openCreate}
              className="cf-btn-primary mt-4"
            >
              <Plus className="h-4 w-4" />
              创建第一个模板
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {templates.map((tpl) => {
              const configuredPlatforms = PLATFORM_IDS.filter(
                (pid) =>
                  tpl.defaultPlatforms?.[pid] &&
                  Object.keys(tpl.defaultPlatforms[pid] ?? {}).length > 0,
              );

              return (
                <div
                  key={tpl.id}
                  className="cf-card p-4 flex flex-col gap-3 hover:border-accent/40 transition-colors"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="text-[14.5px] font-semibold text-ink truncate">
                        {tpl.name}
                      </h3>
                      {tpl.description && (
                        <p className="text-[12px] text-ink-secondary mt-0.5 line-clamp-2">
                          {tpl.description}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-0.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => openEdit(tpl)}
                        className="rounded-md p-1.5 text-ink-muted hover:text-ink hover:bg-subtle"
                        title="编辑模板"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleting(tpl)}
                        className="rounded-md p-1.5 text-ink-muted hover:text-red-500 hover:bg-red-500/10"
                        title="删除模板"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Tags preview */}
                  <div className="space-y-1">
                    <div className="flex items-center gap-1 text-[11px] font-medium text-ink-muted">
                      <Hash className="h-3 w-3" />
                      标签组 ({tpl.tags.length})
                    </div>
                    {tpl.tags.length > 0 ? (
                      <div className="flex flex-wrap gap-1">
                        {tpl.tags.map((tag) => (
                          <span
                            key={tag}
                            className="rounded-md bg-subtle border border-line px-1.5 py-0.5 text-[11px] text-ink-secondary"
                          >
                            #{tag}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <span className="text-[11.5px] text-ink-muted">
                        未设置预设标签
                      </span>
                    )}
                  </div>

                  {/* Footer preview */}
                  {tpl.descriptionFooter && (
                    <div className="space-y-1">
                      <div className="flex items-center gap-1 text-[11px] font-medium text-ink-muted">
                        <FileText className="h-3 w-3" />
                        简介固定尾巴
                      </div>
                      <p className="rounded-lg bg-subtle/50 border border-line px-2.5 py-1.5 text-[11.5px] text-ink-secondary line-clamp-3 whitespace-pre-wrap">
                        {tpl.descriptionFooter}
                      </p>
                    </div>
                  )}

                  {/* Platform Defaults badges */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {configuredPlatforms.length > 0 ? (
                      configuredPlatforms.map((pid) => {
                        const rule = PLATFORM_RULES[pid];
                        return (
                          <span
                            key={pid}
                            className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-1.5 py-0.5 text-[11px] font-medium text-ink-secondary"
                          >
                            <span
                              className="h-1.5 w-1.5 rounded-full"
                              style={{ backgroundColor: rule.color }}
                            />
                            {rule.shortName} 默认项
                          </span>
                        );
                      })
                    ) : (
                      <span className="text-[11px] text-ink-muted">
                        未设置平台专属默认值
                      </span>
                    )}
                  </div>

                  {/* Card Footer */}
                  <div className="mt-auto pt-2.5 border-t border-line flex items-center justify-between gap-2">
                    <span className="text-[11px] text-ink-muted">
                      更新于 {formatRelativeTime(tpl.updatedAt)}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setApplyTarget(tpl);
                        setSelectedWorkId(works[0]?.id ?? '');
                      }}
                      disabled={works.length === 0}
                      className="cf-btn-secondary py-1 px-2.5 text-[12px]"
                    >
                      <Wand2 className="h-3.5 w-3.5 text-accent" />
                      应用到作品
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Create / Edit Template Modal */}
      <Modal
        open={Boolean(editing)}
        onClose={() => setEditing(null)}
        title={editing?.id ? '编辑模板预设' : '新建模板预设'}
        subtitle="定义可复用的标签组、简介尾巴及 5 平台默认参数"
        maxWidthClass="max-w-2xl"
        footer={
          <>
            <button
              type="button"
              onClick={() => setEditing(null)}
              className="cf-btn-secondary"
              disabled={saving}
            >
              取消
            </button>
            <button
              type="submit"
              form="template-editor-form"
              className="cf-btn-primary"
              disabled={saving}
            >
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Check className="h-3.5 w-3.5" />
              )}
              保存模板
            </button>
          </>
        }
      >
        {editing && (
          <form
            id="template-editor-form"
            onSubmit={handleSave}
            className="space-y-4"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="cf-label">
                  模板名称 <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  autoFocus
                  value={editing.name}
                  onChange={(e) =>
                    setEditing({ ...editing, name: e.target.value })
                  }
                  placeholder="例如：AI 效率工具测评模板"
                  className="cf-input"
                />
              </div>
              <div>
                <label className="cf-label">模板说明（可选）</label>
                <input
                  type="text"
                  value={editing.description}
                  onChange={(e) =>
                    setEditing({ ...editing, description: e.target.value })
                  }
                  placeholder="适用栏目或内容方向"
                  className="cf-input"
                />
              </div>
            </div>

            <div>
              <label className="cf-label">预设标签组</label>
              <TagsInput
                compact
                tags={editing.tags}
                onChange={(tags) => setEditing({ ...editing, tags })}
                placeholder="回车或逗号添加常用标签..."
              />
            </div>

            <div>
              <label className="cf-label">简介固定尾巴（一键追加）</label>
              <textarea
                rows={3}
                value={editing.descriptionFooter}
                onChange={(e) =>
                  setEditing({ ...editing, descriptionFooter: e.target.value })
                }
                placeholder="例如：&#10;📦 本期工具清单与源码见置顶评论&#10;🙏 觉得有帮助请一键三连支持！"
                className="cf-textarea"
              />
            </div>

            {/* Default Platform Overrides */}
            <div className="rounded-xl border border-line bg-subtle/30 p-3 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-[12.5px] font-semibold text-ink">
                  5 大平台默认覆盖配置
                </span>
                <span className="text-[11px] text-ink-muted">
                  应用模板时自动合并至目标作品
                </span>
              </div>

              <div className="grid grid-cols-5 gap-1 rounded-lg border border-line bg-canvas p-1">
                {PLATFORM_IDS.map((pid) => {
                  const r = PLATFORM_RULES[pid];
                  const active = activePlatTab === pid;
                  return (
                    <button
                      key={pid}
                      type="button"
                      onClick={() => setActivePlatTab(pid)}
                      className={`rounded-md py-1 text-[12px] font-medium transition-colors flex items-center justify-center gap-1 ${
                        active
                          ? 'bg-surface text-ink shadow-sm ring-1 ring-inset ring-line'
                          : 'text-ink-secondary hover:text-ink'
                      }`}
                    >
                      <span
                        className="h-1.5 w-1.5 rounded-full"
                        style={{ backgroundColor: r.color }}
                      />
                      {r.shortName}
                    </button>
                  );
                })}
              </div>

              {activePlatTab === 'bilibili' && (
                <div className="space-y-2.5">
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="cf-label">默认一级分区</label>
                      <select
                        value={editing.defaultPlatforms.bilibili?.category?.[0] ?? ''}
                        onChange={(e) => {
                          const p = e.target.value;
                          const subs = BILIBILI_CATEGORIES[p] ?? [];
                          patchDefaultPlatform('bilibili', {
                            category: p ? [p, subs[0] ?? ''] : undefined,
                          });
                        }}
                        className="cf-select w-full"
                      >
                        <option value="">不覆盖</option>
                        {Object.keys(BILIBILI_CATEGORIES).map((k) => (
                          <option key={k} value={k}>
                            {k}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="cf-label">默认二级分区</label>
                      <select
                        value={editing.defaultPlatforms.bilibili?.category?.[1] ?? ''}
                        onChange={(e) => {
                          const p =
                            editing.defaultPlatforms.bilibili?.category?.[0] ??
                            '科技';
                          patchDefaultPlatform('bilibili', {
                            category: [p, e.target.value],
                          });
                        }}
                        className="cf-select w-full"
                      >
                        <option value="">不覆盖</option>
                        {(
                          BILIBILI_CATEGORIES[
                            editing.defaultPlatforms.bilibili?.category?.[0] ??
                              '科技'
                          ] ?? []
                        ).map((sub) => (
                          <option key={sub} value={sub}>
                            {sub}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="cf-label">默认合集</label>
                      <input
                        type="text"
                        value={editing.defaultPlatforms.bilibili?.collection ?? ''}
                        onChange={(e) =>
                          patchDefaultPlatform('bilibili', {
                            collection: e.target.value || undefined,
                          })
                        }
                        placeholder="合集名称"
                        className="cf-input"
                      />
                    </div>
                    <div>
                      <label className="cf-label">默认粉丝动态语</label>
                      <input
                        type="text"
                        value={editing.defaultPlatforms.bilibili?.dynamicText ?? ''}
                        onChange={(e) =>
                          patchDefaultPlatform('bilibili', {
                            dynamicText: e.target.value || undefined,
                          })
                        }
                        placeholder="新视频上线啦！"
                        className="cf-input"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3 pt-1">
                    <Switch
                      checked={editing.defaultPlatforms.bilibili?.noWatermark ?? false}
                      onChange={(v) =>
                        patchDefaultPlatform('bilibili', { noWatermark: v })
                      }
                      label="默认自制无水印"
                      description="关闭 B站「添加水印」（默认关闭）"
                    />
                    <Switch
                      checked={
                        editing.defaultPlatforms.bilibili?.enableChapters ?? true
                      }
                      onChange={(v) =>
                        patchDefaultPlatform('bilibili', { enableChapters: v })
                      }
                      label="默认开启分段看点"
                    />
                  </div>
                </div>
              )}

              {activePlatTab === 'douyin' && (
                <div className="space-y-2.5">
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="cf-label">默认合集</label>
                      <input
                        type="text"
                        value={editing.defaultPlatforms.douyin?.collection ?? ''}
                        onChange={(e) =>
                          patchDefaultPlatform('douyin', {
                            collection: e.target.value || undefined,
                          })
                        }
                        placeholder="抖音合集名称"
                        className="cf-input"
                      />
                    </div>
                    <div>
                      <label className="cf-label">默认可见性</label>
                      <select
                        value={editing.defaultPlatforms.douyin?.visibility ?? 'public'}
                        onChange={(e) =>
                          patchDefaultPlatform('douyin', {
                            visibility: e.target.value as
                              | 'public'
                              | 'friends'
                              | 'private',
                          })
                        }
                        className="cf-select w-full"
                      >
                        <option value="public">公开</option>
                        <option value="friends">好友可见</option>
                        <option value="private">私密</option>
                      </select>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                    <Switch
                      checked={editing.defaultPlatforms.douyin?.isOriginal ?? true}
                      onChange={(v) =>
                        patchDefaultPlatform('douyin', { isOriginal: v })
                      }
                      label="默认原创声明"
                    />
                    <Switch
                      checked={editing.defaultPlatforms.douyin?.allowDownload ?? true}
                      onChange={(v) =>
                        patchDefaultPlatform('douyin', { allowDownload: v })
                      }
                      label="允许保存下载"
                    />
                    <Switch
                      checked={
                        editing.defaultPlatforms.douyin?.enableChapters ?? true
                      }
                      onChange={(v) =>
                        patchDefaultPlatform('douyin', { enableChapters: v })
                      }
                      label="默认启用视频章节"
                    />
                  </div>
                </div>
              )}

              {activePlatTab === 'xiaohongshu' && (
                <div className="space-y-2.5">
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="cf-label">默认合集</label>
                      <input
                        type="text"
                        value={editing.defaultPlatforms.xiaohongshu?.collection ?? ''}
                        onChange={(e) =>
                          patchDefaultPlatform('xiaohongshu', {
                            collection: e.target.value || undefined,
                          })
                        }
                        placeholder="小红书合集名称"
                        className="cf-input"
                      />
                    </div>
                    <div>
                      <label className="cf-label">默认可见范围</label>
                      <select
                        value={
                          editing.defaultPlatforms.xiaohongshu?.visibility ?? 'public'
                        }
                        onChange={(e) =>
                          patchDefaultPlatform('xiaohongshu', {
                            visibility: e.target.value as 'public' | 'private',
                          })
                        }
                        className="cf-select w-full"
                      >
                        <option value="public">公开</option>
                        <option value="private">私密</option>
                      </select>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3 pt-1">
                    <Switch
                      checked={
                        editing.defaultPlatforms.xiaohongshu?.isOriginal ?? true
                      }
                      onChange={(v) =>
                        patchDefaultPlatform('xiaohongshu', { isOriginal: v })
                      }
                      label="默认声明原创"
                    />
                    <Switch
                      checked={
                        editing.defaultPlatforms.xiaohongshu?.enableChapters ??
                        true
                      }
                      onChange={(v) =>
                        patchDefaultPlatform('xiaohongshu', {
                          enableChapters: v,
                        })
                      }
                      label="默认启用视频章节"
                    />
                  </div>
                </div>
              )}

              {activePlatTab === 'channels' && (
                <div className="space-y-2.5">
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="cf-label">默认原创类型</label>
                      <select
                        value={
                          editing.defaultPlatforms.channels?.originalCategory ?? ''
                        }
                        onChange={(e) =>
                          patchDefaultPlatform('channels', {
                            originalCategory: e.target.value || undefined,
                          })
                        }
                        className="cf-select w-full"
                      >
                        <option value="">不覆盖</option>
                        {CHANNELS_ORIGINAL_CATEGORIES.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="cf-label">默认合集</label>
                      <input
                        type="text"
                        value={editing.defaultPlatforms.channels?.collection ?? ''}
                        onChange={(e) =>
                          patchDefaultPlatform('channels', {
                            collection: e.target.value || undefined,
                          })
                        }
                        placeholder="视频号合集名称"
                        className="cf-input"
                      />
                    </div>
                  </div>
                  <Switch
                    checked={editing.defaultPlatforms.channels?.isOriginal ?? true}
                    onChange={(v) =>
                      patchDefaultPlatform('channels', { isOriginal: v })
                    }
                    label="默认声明原创"
                  />
                </div>
              )}

              {activePlatTab === 'kuaishou' && (
                <div className="space-y-2.5">
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="cf-label">默认一级领域</label>
                      <select
                        value={editing.defaultPlatforms.kuaishou?.category?.[0] ?? ''}
                        onChange={(e) => {
                          const p = e.target.value;
                          const subs = KUAISHOU_CATEGORIES[p] ?? [];
                          patchDefaultPlatform('kuaishou', {
                            category: p ? [p, subs[0] ?? ''] : undefined,
                          });
                        }}
                        className="cf-select w-full"
                      >
                        <option value="">不覆盖</option>
                        {Object.keys(KUAISHOU_CATEGORIES).map((k) => (
                          <option key={k} value={k}>
                            {k}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="cf-label">默认合集</label>
                      <input
                        type="text"
                        value={editing.defaultPlatforms.kuaishou?.collection ?? ''}
                        onChange={(e) =>
                          patchDefaultPlatform('kuaishou', {
                            collection: e.target.value || undefined,
                          })
                        }
                        placeholder="快手合集名称"
                        className="cf-input"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-2 pt-1">
                    <Switch
                      checked={editing.defaultPlatforms.kuaishou?.isOriginal ?? true}
                      onChange={(v) =>
                        patchDefaultPlatform('kuaishou', { isOriginal: v })
                      }
                      label="原创保护"
                    />
                    <Switch
                      checked={
                        editing.defaultPlatforms.kuaishou?.allowDownload ?? true
                      }
                      onChange={(v) =>
                        patchDefaultPlatform('kuaishou', { allowDownload: v })
                      }
                      label="允许下载"
                    />
                    <Switch
                      checked={editing.defaultPlatforms.kuaishou?.allowDuet ?? true}
                      onChange={(v) =>
                        patchDefaultPlatform('kuaishou', { allowDuet: v })
                      }
                      label="允许合拍"
                    />
                  </div>
                </div>
              )}
            </div>
          </form>
        )}
      </Modal>

      {/* Apply Template to Work Modal */}
      <Modal
        open={Boolean(applyTarget)}
        onClose={() => setApplyTarget(null)}
        title={`套用模板「${applyTarget?.name ?? ''}」到作品`}
        subtitle="将自动合并标签（去重）、追加简介尾巴并应用平台默认配置"
        maxWidthClass="max-w-md"
        footer={
          <>
            <button
              type="button"
              onClick={() => setApplyTarget(null)}
              className="cf-btn-secondary"
              disabled={applying}
            >
              取消
            </button>
            <button
              type="button"
              onClick={handleApplyToWork}
              disabled={applying || !selectedWorkId}
              className="cf-btn-primary"
            >
              {applying ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Wand2 className="h-3.5 w-3.5" />
              )}
              应用并打开作品
            </button>
          </>
        }
      >
        <div className="space-y-3">
          <div>
            <label className="cf-label">选择目标作品</label>
            <select
              value={selectedWorkId}
              onChange={(e) => setSelectedWorkId(e.target.value)}
              className="cf-select w-full"
            >
              {works.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.common.title || '未命名作品'}
                </option>
              ))}
            </select>
          </div>
          {applyTarget && (
            <div className="rounded-lg border border-line bg-subtle/40 p-2.5 text-[12px] text-ink-secondary space-y-1">
              <div>• 追加 {applyTarget.tags.length} 个预设标签（自动去重）</div>
              {applyTarget.descriptionFooter && (
                <div>• 简介末尾追加预设尾巴文案</div>
              )}
              <div>• 合并 5 平台默认分区 / 合集 / 声明开关</div>
            </div>
          )}
        </div>
      </Modal>

      {/* Delete Template Confirmation */}
      <Modal
        open={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        title="确认删除模板？"
        subtitle={`删除「${deleting?.name ?? ''}」不会影响已经套用过该模板的作品。`}
        maxWidthClass="max-w-sm"
        footer={
          <>
            <button
              type="button"
              onClick={() => setDeleting(null)}
              className="cf-btn-secondary"
            >
              取消
            </button>
            <button
              type="button"
              onClick={handleDelete}
              className="cf-btn-danger"
            >
              删除模板
            </button>
          </>
        }
      >
        <p className="text-[12.5px] text-ink-secondary">确定要移除该模板预设吗？</p>
      </Modal>
    </div>
  );
}
