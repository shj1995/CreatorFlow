import React from 'react';
import {
  Send,
  Hash,
  Check,
  CheckCircle2,
  XCircle,
  ExternalLink,
  SlidersHorizontal,
  Info,
  Sparkles,
  Layers,
  Zap,
  Clock,
} from 'lucide-react';
import {
  AppSettings,
  PLATFORM_IDS,
  PLATFORM_RULES,
  PublishDispatchMode,
  TagPlacement,
  createDefaultPublishingDefaultsSettings,
} from '@creatorflow/shared';
import { Switch } from '../../components/ui/Switch';
import { openExternalUrl } from '../../lib/runtime';

interface PublishingSectionProps {
  draft: AppSettings;
  onUpdateDraft: (updater: (prev: AppSettings) => AppSettings) => void;
}

const DISPATCH_MODE_OPTIONS: Array<{
  id: PublishDispatchMode;
  title: string;
  badge?: string;
  desc: string;
}> = [
  {
    id: 'concurrent',
    title: '并发发布（默认）',
    badge: '推荐',
    desc: '同一账号下不同平台间无关联风控，入队后同时打开多平台标签页并行上传视频与填写资料；同一平台的多个任务仍会自动串行防冲突。',
  },
  {
    id: 'staggered',
    title: '错峰串行',
    desc: '同一账号下按平台逐个串行执行，每个平台完成后间隔指定时长（附加 0~5s 随机抖动）再启动下一平台，适合带宽受限或保守风控场景。',
  },
];

const DEFAULT_STAGGER_PRESETS = [
  { value: 15, label: '15 秒', hint: '轻度错峰' },
  { value: 30, label: '30 秒（推荐）', hint: '平衡节奏与安全' },
  { value: 60, label: '60 秒', hint: '稳妥低频' },
  { value: 180, label: '3 分钟', hint: '高保守风控' },
];

const TAG_PLACEMENT_OPTIONS: Array<{
  id: TagPlacement;
  title: string;
  badge?: string;
  desc: string;
  preview: string;
}> = [
  {
    id: 'append_newline',
    title: '正文末尾另起一行追加',
    badge: '推荐',
    desc: '在简介正文末尾空行后统一追加 #话题 串，版面清晰且与绝大多数创作者排版习惯一致',
    preview: '本期带你实测本地优先多平台发布工作流。\n\n#效率工具 #视频创作 #开源软件',
  },
  {
    id: 'append_inline',
    title: '正文末尾空格紧跟',
    desc: '紧跟正文最后一个字符后加空格追加 #话题，适合偏紧凑的短视频文案风格',
    preview: '本期带你实测本地优先多平台发布工作流。 #效率工具 #视频创作 #开源软件',
  },
];

export function PublishingSection({
  draft,
  onUpdateDraft,
}: PublishingSectionProps) {
  const pub =
    draft.publishingDefaults ?? createDefaultPublishingDefaultsSettings();
  const defaultDispatchMode: PublishDispatchMode =
    pub.defaultDispatchMode ?? 'concurrent';
  const defaultStaggerSeconds = pub.defaultStaggerSeconds ?? 30;

  const updatePub = (
    patch: Partial<NonNullable<AppSettings['publishingDefaults']>>,
  ) => {
    onUpdateDraft((prev) => ({
      ...prev,
      publishingDefaults: {
        ...(prev.publishingDefaults ?? createDefaultPublishingDefaultsSettings()),
        ...patch,
      },
    }));
  };

  return (
    <div className="space-y-5">
      {/* Default Queue Dispatch Mode */}
      <section className="cf-card p-5 space-y-4">
        <div className="flex items-start gap-3">
          <div className="h-9 w-9 rounded-xl bg-sky-500/15 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
            <Layers className="h-5 w-5" />
          </div>
          <div>
            <h3 className="text-[14.5px] font-semibold text-ink">
              发布队列默认调度方式
            </h3>
            <p className="text-[12px] text-ink-muted mt-0.5">
              设置同一账号向多个平台加入发布队列时的默认调度策略，入队弹窗中仍可按需临时切换
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {DISPATCH_MODE_OPTIONS.map((opt) => {
            const selected = defaultDispatchMode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() =>
                  updatePub(
                    opt.id === 'staggered'
                      ? {
                          defaultDispatchMode: 'staggered',
                          defaultStaggerSeconds,
                        }
                      : { defaultDispatchMode: 'concurrent' },
                  )
                }
                className={`rounded-xl border p-4 text-left transition-all flex flex-col gap-2 ${
                  selected
                    ? 'border-accent bg-accent-soft/55 ring-2 ring-accent/20 shadow-sm'
                    : 'border-line bg-subtle/25 hover:border-line-strong hover:bg-subtle/50'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    {opt.id === 'concurrent' ? (
                      <Zap className="h-4 w-4 text-accent shrink-0" />
                    ) : (
                      <Clock className="h-4 w-4 text-indigo-500 shrink-0" />
                    )}
                    <span className="text-[13px] font-semibold text-ink">
                      {opt.title}
                    </span>
                    {opt.badge && (
                      <span className="rounded-full bg-accent/15 text-accent px-1.5 py-0.5 text-[10px] font-semibold leading-none">
                        {opt.badge}
                      </span>
                    )}
                  </div>
                  {selected && (
                    <span className="h-4.5 w-4.5 rounded-full bg-accent text-white flex items-center justify-center p-0.5 shrink-0">
                      <Check className="h-3 w-3 stroke-[2.6]" />
                    </span>
                  )}
                </div>

                <p className="text-[11.5px] text-ink-muted leading-relaxed">
                  {opt.desc}
                </p>
              </button>
            );
          })}
        </div>

        {defaultDispatchMode === 'staggered' && (
          <div className="rounded-xl border border-line bg-subtle/35 p-3.5 space-y-2.5">
            <div className="flex items-center gap-1.5 text-[12px] font-medium text-ink-secondary">
              <Clock className="h-3.5 w-3.5 text-indigo-500" />
              <span>默认平台间错峰间隔（反风控随机抖动 +0~5s）</span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {DEFAULT_STAGGER_PRESETS.map((preset) => (
                <button
                  key={preset.value}
                  type="button"
                  onClick={() =>
                    updatePub({ defaultStaggerSeconds: preset.value })
                  }
                  className={`rounded-lg border px-2.5 py-2 text-center transition-all ${
                    defaultStaggerSeconds === preset.value
                      ? 'border-accent bg-accent-soft text-accent font-semibold'
                      : 'border-line bg-surface text-ink-secondary hover:text-ink'
                  }`}
                >
                  <div className="text-[12px]">{preset.label}</div>
                  <div className="text-[10px] opacity-75 mt-0.5">
                    {preset.hint}
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="rounded-xl border border-blue-500/20 bg-blue-500/10 px-3.5 py-2.5 flex items-start gap-2 text-[12px] text-blue-700 dark:text-blue-300">
          <Info className="h-4 w-4 shrink-0 mt-0.5" />
          <span>
            无论采用并发发布还是错峰串行，队列与扩展均严格遵循「先上传视频 → 等待视频上传完成 → 自动填写资料」流程，避免上传未完导致封面、章节或标签被覆盖。
          </span>
        </div>
      </section>

      {/* Tag Placement */}
      <section className="cf-card p-5 space-y-4">
        <div className="flex items-start gap-3">
          <div className="h-9 w-9 rounded-xl bg-accent-soft text-accent flex items-center justify-center shrink-0">
            <Hash className="h-5 w-5" />
          </div>
          <div>
            <h3 className="text-[14.5px] font-semibold text-ink">
              话题标签插入位置
            </h3>
            <p className="text-[12px] text-ink-muted mt-0.5">
              控制抖音、小红书、微信视频号、快手等内联话题编辑器中 <code className="font-mono">#话题</code> 的自动拼接位置
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {TAG_PLACEMENT_OPTIONS.map((opt) => {
            const selected = pub.tagPlacement === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => updatePub({ tagPlacement: opt.id })}
                className={`rounded-xl border p-4 text-left transition-all flex flex-col gap-2.5 ${
                  selected
                    ? 'border-accent bg-accent-soft/55 ring-2 ring-accent/20 shadow-sm'
                    : 'border-line bg-subtle/25 hover:border-line-strong hover:bg-subtle/50'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[13px] font-semibold text-ink">
                      {opt.title}
                    </span>
                    {opt.badge && (
                      <span className="rounded-full bg-accent/15 text-accent px-1.5 py-0.5 text-[10px] font-semibold leading-none">
                        {opt.badge}
                      </span>
                    )}
                  </div>
                  {selected && (
                    <span className="h-4.5 w-4.5 rounded-full bg-accent text-white flex items-center justify-center p-0.5 shrink-0">
                      <Check className="h-3 w-3 stroke-[2.6]" />
                    </span>
                  )}
                </div>

                <p className="text-[11.5px] text-ink-muted leading-relaxed">
                  {opt.desc}
                </p>

                <pre className="mt-auto rounded-lg border border-line bg-canvas px-2.5 py-2 text-[11.5px] font-sans text-ink-secondary whitespace-pre-wrap leading-relaxed">
                  {opt.preview}
                </pre>
              </button>
            );
          })}
        </div>

        <div className="rounded-xl border border-blue-500/20 bg-blue-500/10 px-3.5 py-2.5 flex items-start gap-2 text-[12px] text-blue-700 dark:text-blue-300">
          <Info className="h-4 w-4 shrink-0 mt-0.5" />
          <span>
            Chrome 扩展同步此项设置后，会在富文本编辑器（ProseMirror / TipTap / Draft.js / contenteditable）中将光标精准定位至正文最末尾再依次插入话题，绝不会误插到正文开头；B站仍使用其独立的标签栏逐条写入。
          </span>
        </div>
      </section>

      {/* New Work & Extension Defaults */}
      <section className="cf-card p-5 space-y-3.5">
        <div className="flex items-start gap-3">
          <div className="h-9 w-9 rounded-xl bg-indigo-500/15 text-indigo-500 flex items-center justify-center shrink-0">
            <SlidersHorizontal className="h-5 w-5" />
          </div>
          <div>
            <h3 className="text-[14.5px] font-semibold text-ink">
              新建作品与发布工作流默认项
            </h3>
            <p className="text-[12px] text-ink-muted mt-0.5">
              减少重复勾选操作，同时同步给 Chrome 扩展的批量打开与自动填充引擎
            </p>
          </div>
        </div>

        <div className="space-y-2.5">
          <div className="rounded-xl border border-line bg-subtle/35 px-4 py-3">
            <Switch
              checked={pub.defaultIsOriginal}
              onChange={(defaultIsOriginal) => updatePub({ defaultIsOriginal })}
              label="新建作品默认勾选「原创内容」"
              description="在桌面端新建作品时自动开启全局原创声明及各平台默认原创选项，减少漏勾选"
            />
          </div>

          <div className="rounded-xl border border-line bg-subtle/35 px-4 py-3">
            <Switch
              checked={pub.autoOpenPendingInBackground}
              onChange={(autoOpenPendingInBackground) =>
                updatePub({ autoOpenPendingInBackground })
              }
              label="后台打开待发平台标签页"
              description="在 Chrome 扩展中一键批量打开多个未发布平台后台时，在后台静默加载标签页，避免频繁抢占当前浏览器焦点"
            />
          </div>
        </div>
      </section>

      {/* 5-Platform Capabilities Matrix */}
      <section className="cf-card p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="h-9 w-9 rounded-xl bg-emerald-500/15 text-emerald-500 flex items-center justify-center shrink-0">
              <Send className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-[14.5px] font-semibold text-ink">
                  5 大平台支持能力总览
                </h3>
                <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/10 border border-rose-500/20 px-2 py-0.5 text-[10.5px] font-medium text-rose-600 dark:text-rose-400">
                  <Sparkles className="h-3 w-3" />
                  已支持小红书视频章节
                </span>
              </div>
              <p className="text-[12px] text-ink-muted mt-0.5">
                CreatorFlow 内置各平台实时合规校验规则与自动填充适配矩阵（默认半自动终审只填资料不误发，亦可在队列中按需选择全自动发布）
              </p>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3">
          {PLATFORM_IDS.map((pid) => {
            const r = PLATFORM_RULES[pid];
            const titleSpec = r.features.supportsShortTitle
              ? `短标题 ${r.limits.shortTitleMin ? `${r.limits.shortTitleMin}–` : '≤'}${r.limits.shortTitleMax} 字`
              : r.features.supportsTitle
                ? `标题 ≤${r.limits.titleMax} 字`
                : '无独立标题栏';

            return (
              <div
                key={pid}
                className="rounded-xl border border-line bg-subtle/25 p-3.5 space-y-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span
                      className="h-2.5 w-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: r.color }}
                    />
                    <span className="text-[13.5px] font-semibold text-ink">
                      {r.name}
                    </span>
                    <span className="rounded-md border border-line bg-surface px-1.5 py-0.5 text-[11px] font-mono text-ink-secondary">
                      {titleSpec}
                    </span>
                    <span className="rounded-md border border-line bg-surface px-1.5 py-0.5 text-[11px] font-mono text-ink-secondary">
                      简介 ≤{r.limits.descriptionMax} 字
                    </span>
                    <span className="rounded-md border border-line bg-surface px-1.5 py-0.5 text-[11px] font-mono text-ink-secondary">
                      标签 ≤{r.limits.maxTags} 个
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={() => openExternalUrl(r.uploadUrl)}
                    className="cf-btn-ghost py-0.5 px-2 text-[11.5px]"
                  >
                    <ExternalLink className="h-3 w-3" />
                    创作后台
                  </button>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-ink-secondary">
                  <span>
                    推荐封面：
                    <span className="text-ink font-medium">
                      {r.coverAspectHint}
                    </span>
                  </span>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <CapabilityChip
                      label={
                        r.features.supportsChapters
                          ? `视频章节 (≤${r.limits.maxChapters ?? 30})`
                          : '视频章节'
                      }
                      supported={r.features.supportsChapters}
                      highlight={pid === 'xiaohongshu'}
                    />
                    <CapabilityChip
                      label="原创声明"
                      supported={r.features.supportsOriginalFlag}
                    />
                    <CapabilityChip
                      label={`定时 (≤${r.limits.maxScheduleLeadDays}天)`}
                      supported={r.features.supportsSchedule}
                    />
                    <CapabilityChip
                      label={
                        r.features.supportsSeparateTagInput
                          ? '独立标签栏'
                          : '正文末尾 #话题'
                      }
                      supported
                    />
                    {r.features.supportsDualCover && (
                      <CapabilityChip label="双封面填充" supported />
                    )}
                  </div>
                </div>

                {r.chaptersNote && (
                  <p className="text-[11px] text-ink-muted bg-canvas/80 rounded-lg border border-line px-2.5 py-1.5">
                    章节说明：{r.chaptersNote}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}

function CapabilityChip({
  label,
  supported,
  highlight = false,
}: {
  label: string;
  supported: boolean;
  highlight?: boolean;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${
        supported
          ? highlight
            ? 'border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-400'
            : 'border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
          : 'border-line bg-canvas text-ink-muted line-through opacity-65'
      }`}
    >
      {supported ? (
        <CheckCircle2 className="h-3 w-3 shrink-0" />
      ) : (
        <XCircle className="h-3 w-3 shrink-0" />
      )}
      {label}
    </span>
  );
}
