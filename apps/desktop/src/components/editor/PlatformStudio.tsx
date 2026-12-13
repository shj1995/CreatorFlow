import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Info,
  Eye,
  ExternalLink,
  Copy,
  Check,
  Loader2,
  Send,
  ShieldCheck,
  Clock,
  ListOrdered,
  ArrowUpLeft,
} from 'lucide-react';
import {
  BILIBILI_CATEGORIES,
  BilibiliConfig,
  CHANNELS_ORIGINAL_CATEGORIES,
  Chapter,
  ChannelsConfig,
  DouyinConfig,
  KUAISHOU_CATEGORIES,
  KuaishouConfig,
  PLATFORM_IDS,
  PLATFORM_RULES,
  PlatformId,
  PublishStatus,
  Work,
  XiaohongshuConfig,
  countGraphemes,
  resolvePlatformPayload,
  validateWorkAllPlatforms,
} from '@creatorflow/shared';
import { Switch } from '../ui/Switch';
import { TagsInput } from './TagsInput';
import { PUBLISH_STATUS_META } from '../PlatformBadges';
import { useApp } from '../../context/AppContext';
import { useToast } from '../ui/Toast';
import {
  copyToClipboard,
  openExternalUrl,
} from '../../lib/runtime';
import {
  datetimeLocalToIso,
  formatDateTime,
  isoToDatetimeLocal,
} from '../../lib/format';

interface PlatformStudioProps {
  work: Work;
  activePlatform: PlatformId;
  onSelectPlatform: (p: PlatformId) => void;
  onChangePlatformConfig: <P extends PlatformId>(
    platform: P,
    patch: Partial<Work['platforms'][P]>,
  ) => void;
  onPublishStateSaved: (updatedWork: Work) => void;
  onScrollToChapters?: () => void;
}

export function PlatformStudio({
  work,
  activePlatform,
  onSelectPlatform,
  onChangePlatformConfig,
  onPublishStateSaved,
  onScrollToChapters,
}: PlatformStudioProps) {
  const { settings, updatePublishState } = useApp();
  const toast = useToast();

  const [copiedPreview, setCopiedPreview] = useState(false);
  const [savingPublish, setSavingPublish] = useState(false);

  const allValidations = useMemo(() => validateWorkAllPlatforms(work), [work]);
  const validation = allValidations[activePlatform];
  const rule = PLATFORM_RULES[activePlatform];
  const tagPlacement =
    settings.publishingDefaults?.tagPlacement ?? 'append_newline';
  const resolved = useMemo(
    () => resolvePlatformPayload(work, activePlatform, { tagPlacement }),
    [work, activePlatform, tagPlacement],
  );

  const pubState = work.publishStates[activePlatform] ?? { status: 'pending' };
  const [pubUrlDraft, setPubUrlDraft] = useState<Record<PlatformId, string>>({
    bilibili: work.publishStates.bilibili?.publishedUrl ?? '',
    douyin: work.publishStates.douyin?.publishedUrl ?? '',
    xiaohongshu: work.publishStates.xiaohongshu?.publishedUrl ?? '',
    channels: work.publishStates.channels?.publishedUrl ?? '',
    kuaishou: work.publishStates.kuaishou?.publishedUrl ?? '',
  });

  // Sync draft URL when switching work
  React.useEffect(() => {
    setPubUrlDraft({
      bilibili: work.publishStates.bilibili?.publishedUrl ?? '',
      douyin: work.publishStates.douyin?.publishedUrl ?? '',
      xiaohongshu: work.publishStates.xiaohongshu?.publishedUrl ?? '',
      channels: work.publishStates.channels?.publishedUrl ?? '',
      kuaishou: work.publishStates.kuaishou?.publishedUrl ?? '',
    });
  }, [work.id, work.publishStates]);

  const handleUpdatePublish = async (
    nextStatus: PublishStatus,
    urlOverride?: string,
  ) => {
    setSavingPublish(true);
    try {
      const urlVal = (urlOverride ?? pubUrlDraft[activePlatform] ?? '').trim();
      const updated = await updatePublishState(work.id, activePlatform, {
        status: nextStatus,
        publishedUrl: urlVal || null,
        publishedAt:
          nextStatus === 'published'
            ? pubState.publishedAt || new Date().toISOString()
            : pubState.publishedAt ?? null,
        lastError: nextStatus === 'failed' ? pubState.lastError ?? '手动标记失败' : null,
      });
      onPublishStateSaved(updated);
      toast.success(
        `${rule.shortName}状态已更新为「${PUBLISH_STATUS_META[nextStatus].label}」`,
      );
    } catch (err) {
      toast.error(
        '更新发布状态失败',
        err instanceof Error ? err.message : '请检查本地服务连接',
      );
    } finally {
      setSavingPublish(false);
    }
  };

  const handleCopyPayload = async () => {
    const lines: string[] = [];
    if (rule.features.supportsTitle && resolved.title) {
      lines.push(`标题：${resolved.title}`);
    }
    if (rule.features.supportsShortTitle && resolved.shortTitle) {
      lines.push(`短标题：${resolved.shortTitle}`);
    }
    const finalDesc = rule.features.supportsHashtagsInDescription
      ? resolved.descriptionWithHashtags
      : resolved.description;
    if (finalDesc) {
      lines.push(`\n${finalDesc}`);
    }
    if (rule.features.supportsSeparateTagInput && resolved.tags.length > 0) {
      lines.push(`\n标签：${resolved.tags.join(', ')}`);
    }
    if (resolved.chaptersText && rule.features.supportsChapters) {
      lines.push(`\n章节：\n${resolved.chaptersText}`);
    }
    const ok = await copyToClipboard(lines.join('\n').trim());
    if (ok) {
      setCopiedPreview(true);
      toast.success(`已复制 ${rule.shortName} 最终文案`);
      window.setTimeout(() => setCopiedPreview(false), 1800);
    }
  };

  return (
    <div className="flex flex-col h-full">
      {/* 5-Platform Tab Bar */}
      <div className="sticky top-0 z-10 bg-canvas/95 backdrop-blur-md pb-3 pt-0.5">
        <div className="grid grid-cols-5 gap-1.5 rounded-xl border border-line bg-surface p-1">
          {PLATFORM_IDS.map((pid) => {
            const pRule = PLATFORM_RULES[pid];
            const pVal = allValidations[pid];
            const pPub = work.publishStates[pid]?.status ?? 'pending';
            const active = activePlatform === pid;

            return (
              <button
                key={pid}
                type="button"
                onClick={() => onSelectPlatform(pid)}
                className={`relative flex flex-col items-center justify-center gap-0.5 rounded-lg py-2 px-1 transition-all duration-150 ${
                  active
                    ? 'bg-subtle text-ink shadow-sm ring-1 ring-inset ring-line-strong'
                    : 'text-ink-secondary hover:bg-subtle/60 hover:text-ink'
                }`}
              >
                <div className="flex items-center gap-1">
                  <span
                    className="h-2 w-2 rounded-full shrink-0"
                    style={{ backgroundColor: pRule.color }}
                  />
                  <span className="text-[12.5px] font-semibold">
                    {pRule.shortName}
                  </span>
                </div>

                <div className="flex items-center gap-1 text-[10px]">
                  {pVal.errors.length > 0 ? (
                    <span className="text-red-500 font-semibold tabular-nums">
                      {pVal.errors.length} 错误
                    </span>
                  ) : pVal.warnings.length > 0 ? (
                    <span className="text-amber-500 font-medium tabular-nums">
                      {pVal.warnings.length} 提醒
                    </span>
                  ) : (
                    <span className="text-emerald-500 font-medium">合规</span>
                  )}
                </div>

                {/* Publish status corner dot */}
                {pPub === 'published' && (
                  <span
                    className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-emerald-500"
                    title="已发布"
                  />
                )}
                {pPub === 'filled' && (
                  <span
                    className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-blue-500"
                    title="已填充"
                  />
                )}
                {pPub === 'failed' && (
                  <span
                    className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-red-500"
                    title="填充失败"
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Active Platform Content */}
      <div className="space-y-4 pb-6">
        {/* 1. Compliance Check Card */}
        <section className="cf-card p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldCheck
                className={`h-4 w-4 ${
                  validation.errors.length > 0
                    ? 'text-red-500'
                    : validation.warnings.length > 0
                      ? 'text-amber-500'
                      : 'text-emerald-500'
                }`}
              />
              <h4 className="text-[13px] font-semibold text-ink">
                {rule.shortName} 合规体检
              </h4>
            </div>
            <div className="flex items-center gap-1.5 text-[11px]">
              {validation.errors.length === 0 &&
              validation.warnings.length === 0 ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 font-medium text-emerald-600 dark:text-emerald-400">
                  <CheckCircle2 className="h-3 w-3" />
                  全部通过，可直接填充
                </span>
              ) : (
                <>
                  {validation.errors.length > 0 && (
                    <span className="rounded-full bg-red-500/15 px-2 py-0.5 font-semibold text-red-500 tabular-nums">
                      {validation.errors.length} 错误
                    </span>
                  )}
                  {validation.warnings.length > 0 && (
                    <span className="rounded-full bg-amber-500/15 px-2 py-0.5 font-medium text-amber-600 dark:text-amber-400 tabular-nums">
                      {validation.warnings.length} 警告
                    </span>
                  )}
                </>
              )}
            </div>
          </div>

          {validation.issues.length === 0 ? (
            <p className="text-[12px] text-ink-muted">
              当前作品标题、简介、标签、封面及{rule.shortName}专属字段均符合平台规范。
            </p>
          ) : (
            <ul className="space-y-1.5">
              {validation.issues.map((issue, idx) => {
                const Icon =
                  issue.severity === 'error'
                    ? XCircle
                    : issue.severity === 'warning'
                      ? AlertTriangle
                      : Info;
                const cls =
                  issue.severity === 'error'
                    ? 'bg-red-500/10 border-red-500/20 text-red-600 dark:text-red-400'
                    : issue.severity === 'warning'
                      ? 'bg-amber-500/10 border-amber-500/20 text-amber-700 dark:text-amber-300'
                      : 'bg-blue-500/10 border-blue-500/20 text-blue-600 dark:text-blue-400';

                return (
                  <li
                    key={`${issue.code}-${idx}`}
                    className={`flex items-start gap-2 rounded-lg border px-2.5 py-1.5 text-[12px] leading-snug ${cls}`}
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                    <span>{issue.message}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* 2. Platform-Specific Configuration Form */}
        <section className="cf-card p-4 space-y-3.5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span
                className="h-2.5 w-2.5 rounded-full"
                style={{ backgroundColor: rule.color }}
              />
              <h4 className="text-[13px] font-semibold text-ink">
                {rule.name} 专属配置
              </h4>
            </div>
            <span className="text-[11px] text-ink-muted">
              留空则自动继承通用资料
            </span>
          </div>

          {activePlatform === 'bilibili' && (
            <BilibiliFields
              config={work.platforms.bilibili}
              chapters={work.common.chapters}
              onScrollToChapters={onScrollToChapters}
              onChange={(patch) => onChangePlatformConfig('bilibili', patch)}
            />
          )}
          {activePlatform === 'douyin' && (
            <DouyinFields
              config={work.platforms.douyin}
              commonOriginal={work.common.isOriginal}
              chapters={work.common.chapters}
              onScrollToChapters={onScrollToChapters}
              onChange={(patch) => onChangePlatformConfig('douyin', patch)}
            />
          )}
          {activePlatform === 'xiaohongshu' && (
            <XiaohongshuFields
              config={work.platforms.xiaohongshu}
              commonOriginal={work.common.isOriginal}
              fallbackTitle={work.common.shortTitle || work.common.title}
              chapters={work.common.chapters}
              onScrollToChapters={onScrollToChapters}
              onChange={(patch) => onChangePlatformConfig('xiaohongshu', patch)}
            />
          )}
          {activePlatform === 'channels' && (
            <ChannelsFields
              config={work.platforms.channels}
              commonOriginal={work.common.isOriginal}
              fallbackShortTitle={work.common.shortTitle || work.common.title}
              onChange={(patch) => onChangePlatformConfig('channels', patch)}
            />
          )}
          {activePlatform === 'kuaishou' && (
            <KuaishouFields
              config={work.platforms.kuaishou}
              commonOriginal={work.common.isOriginal}
              onChange={(patch) => onChangePlatformConfig('kuaishou', patch)}
            />
          )}
        </section>

        {/* 3. Live Resolved Fill Payload Preview */}
        <section className="cf-card p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Eye className="h-4 w-4 text-accent" />
              <h4 className="text-[13px] font-semibold text-ink">
                实际填充效果预览
              </h4>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleCopyPayload}
                className="cf-btn-secondary py-1 px-2 text-[11.5px]"
              >
                {copiedPreview ? (
                  <>
                    <Check className="h-3 w-3 text-emerald-500" />
                    已复制
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" />
                    复制最终文案
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => openExternalUrl(rule.uploadUrl)}
                className="cf-btn-secondary py-1 px-2 text-[11.5px]"
              >
                <ExternalLink className="h-3 w-3" />
                打开{rule.shortName}后台
              </button>
            </div>
          </div>

          <div className="rounded-xl border border-line bg-subtle/40 p-3 space-y-2.5 text-[12px]">
            {rule.features.supportsTitle && (
              <div>
                <div className="text-[11px] text-ink-muted mb-0.5">
                  写入标题 ({countGraphemes(resolved.title)}
                  {rule.limits.titleMax ? `/${rule.limits.titleMax}` : ''} 字)
                </div>
                <div className="font-medium text-ink">
                  {resolved.title || <span className="text-ink-muted italic">（空）</span>}
                </div>
              </div>
            )}

            {rule.features.supportsShortTitle && (
              <div>
                <div className="text-[11px] text-ink-muted mb-0.5">
                  写入短标题 ({countGraphemes(resolved.shortTitle)}
                  {rule.limits.shortTitleMax
                    ? `/${rule.limits.shortTitleMax}`
                    : ''}{' '}
                  字)
                </div>
                <div className="font-medium text-ink">
                  {resolved.shortTitle || (
                    <span className="text-ink-muted italic">（空）</span>
                  )}
                </div>
              </div>
            )}

            <div>
              <div className="text-[11px] text-ink-muted mb-0.5">
                {rule.features.supportsHashtagsInDescription
                  ? '写入正文 + 自动内联 #话题串'
                  : '写入简介正文'}
              </div>
              <pre className="whitespace-pre-wrap break-words font-sans text-[12px] text-ink-secondary bg-canvas rounded-lg border border-line p-2 max-h-36 overflow-y-auto">
                {(rule.features.supportsHashtagsInDescription
                  ? resolved.descriptionWithHashtags
                  : resolved.description) || '（空）'}
              </pre>
            </div>

            {rule.features.supportsSeparateTagInput && (
              <div>
                <div className="text-[11px] text-ink-muted mb-1">
                  独立标签栏写入 ({resolved.tags.length}/{rule.limits.maxTags})
                </div>
                <div className="flex flex-wrap gap-1">
                  {resolved.tags.length > 0 ? (
                    resolved.tags.map((t) => (
                      <span
                        key={t}
                        className="rounded bg-surface border border-line px-1.5 py-0.5 text-[11px] text-ink"
                      >
                        #{t}
                      </span>
                    ))
                  ) : (
                    <span className="text-ink-muted">无标签</span>
                  )}
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2 pt-1 border-t border-line text-[11.5px]">
              <div>
                <span className="text-ink-muted">选用封面：</span>
                <span className="font-medium text-ink">
                  {resolved.coverPath || resolved.coverUrl
                    ? resolved.coverKind === 'four_by_three'
                      ? '4:3 横版'
                      : resolved.coverKind === 'landscape'
                        ? '16:9 宽屏'
                        : '3:4 竖版'
                    : '未配置'}
                  {rule.features.supportsDualCover &&
                    (resolved.secondaryCoverPath || resolved.secondaryCoverUrl) &&
                    ` + ${
                      resolved.secondaryCoverKind === 'four_by_three'
                        ? '4:3 横版'
                        : resolved.secondaryCoverKind === 'landscape'
                          ? '16:9 宽屏'
                          : '3:4 竖版'
                    }双封面`}
                </span>
              </div>
              <div>
                <span className="text-ink-muted">原创声明：</span>
                <span className="font-medium text-ink">
                  {resolved.isOriginal ? '开启原创' : '非原创 / 转载'}
                </span>
              </div>
              {resolved.scheduledAt && (
                <div className="col-span-2">
                  <span className="text-ink-muted">定时发布：</span>
                  <span className="font-mono font-medium text-ink">
                    {formatDateTime(resolved.scheduledAt)}
                  </span>
                </div>
              )}
              {rule.features.supportsChapters && (
                <div className="col-span-2">
                  <span className="text-ink-muted">视频章节：</span>
                  <span className="font-medium text-ink">
                    {resolved.chapters.length > 0
                      ? `启用 · 将填充 ${resolved.chapters.length} 个章节`
                      : work.common.chapters.length > 0
                        ? '当前平台已关闭章节填充'
                        : '未配置章节'}
                  </span>
                </div>
              )}
            </div>

            {resolved.adjustments.length > 0 && (
              <div className="rounded-lg bg-amber-500/10 border border-amber-500/20 px-2.5 py-1.5 text-[11.5px] text-amber-700 dark:text-amber-300 space-y-0.5">
                {resolved.adjustments.map((adj, i) => (
                  <div key={i}>• {adj}</div>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* 4. Publish Status Management Card */}
        <section className="cf-card p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Send className="h-4 w-4 text-accent" />
              <h4 className="text-[13px] font-semibold text-ink">
                {rule.shortName} 发布状态管理
              </h4>
            </div>
            {savingPublish && (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
            )}
          </div>

          <div className="grid grid-cols-4 gap-1.5">
            {(
              ['pending', 'filled', 'published', 'failed'] as PublishStatus[]
            ).map((st) => {
              const active = pubState.status === st;
              return (
                <button
                  key={st}
                  type="button"
                  disabled={savingPublish}
                  onClick={() => handleUpdatePublish(st)}
                  className={`rounded-lg border py-1.5 text-[12px] font-medium transition-all ${
                    active
                      ? 'border-accent bg-accent text-white shadow-sm'
                      : 'border-line bg-canvas text-ink-secondary hover:bg-subtle hover:text-ink'
                  }`}
                >
                  {PUBLISH_STATUS_META[st].label}
                </button>
              );
            })}
          </div>

          <div className="flex gap-2">
            <input
              type="url"
              value={pubUrlDraft[activePlatform] ?? ''}
              onChange={(e) =>
                setPubUrlDraft((prev) => ({
                  ...prev,
                  [activePlatform]: e.target.value,
                }))
              }
              placeholder={`记录 ${rule.shortName} 已发布作品链接 (https://...)`}
              className="cf-input flex-1 text-[12px]"
            />
            <button
              type="button"
              disabled={savingPublish}
              onClick={() =>
                handleUpdatePublish(
                  pubUrlDraft[activePlatform]?.trim()
                    ? 'published'
                    : pubState.status,
                  pubUrlDraft[activePlatform],
                )
              }
              className="cf-btn-secondary shrink-0 text-[12px]"
            >
              保存链接
            </button>
            {pubUrlDraft[activePlatform]?.trim() && (
              <button
                type="button"
                onClick={() => openExternalUrl(pubUrlDraft[activePlatform])}
                className="cf-btn-ghost shrink-0 px-2"
                title="在浏览器中打开"
              >
                <ExternalLink className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-ink-muted">
            <span className="inline-flex items-center gap-1">
              <Clock className="h-3 w-3" />
              上次填充：{formatDateTime(pubState.lastFilledAt)}
            </span>
            <span>发布时间：{formatDateTime(pubState.publishedAt)}</span>
          </div>

          {pubState.lastError && (
            <div className="rounded-lg border border-red-500/25 bg-red-500/10 px-2.5 py-1.5 text-[12px] text-red-600 dark:text-red-400">
              最近报错：{pubState.lastError}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

/* ---------- Shared Chapters Preview Box for Bilibili / Douyin / Xiaohongshu ---------- */

function PlatformChaptersBox({
  platform,
  chapters,
  enabled,
  onScrollToChapters,
}: {
  platform: 'bilibili' | 'douyin' | 'xiaohongshu';
  chapters: Chapter[];
  enabled: boolean;
  onScrollToChapters?: () => void;
}) {
  const pRule = PLATFORM_RULES[platform];
  return (
    <div
      className={`rounded-xl border px-3 py-2.5 space-y-2 transition-opacity ${
        enabled
          ? 'border-line bg-subtle/35'
          : 'border-line bg-subtle/20 opacity-65'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[12px] font-medium text-ink">
          <ListOrdered className="h-3.5 w-3.5 text-amber-500 shrink-0" />
          <span>
            视频章节预览 ({chapters.length} 个)
          </span>
          {!enabled && (
            <span className="rounded bg-subtle border border-line px-1.5 py-0.5 text-[10px] text-ink-muted">
              当前平台已关闭
            </span>
          )}
        </div>
        {onScrollToChapters && (
          <button
            type="button"
            onClick={onScrollToChapters}
            className="inline-flex items-center gap-1 text-[11px] text-accent hover:underline font-medium"
          >
            <ArrowUpLeft className="h-3 w-3" />
            前往左侧编辑章节
          </button>
        )}
      </div>

      {chapters.length === 0 ? (
        <p className="text-[11.5px] text-ink-muted">
          当前作品尚未添加通用章节，在左侧「章节看点与时间轴」录入后将自动同步至{pRule.shortName}。
        </p>
      ) : (
        <div className="space-y-1.5 max-h-36 overflow-y-auto pr-1">
          {chapters.slice(0, 8).map((ch, idx) => (
            <div
              key={`${ch.time}-${idx}`}
              className="flex items-start gap-2 text-[11.5px]"
            >
              <span className="font-mono tabular-nums text-accent bg-accent-soft rounded px-1.5 py-0.5 text-[10.5px] shrink-0 mt-0.5">
                {ch.time || '--:--'}
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-ink font-medium truncate">
                  {ch.title || '（未命名章节）'}
                </div>
                {ch.description?.trim() && (
                  <div className="text-[11px] text-ink-muted truncate">
                    {ch.description}
                  </div>
                )}
              </div>
            </div>
          ))}
          {chapters.length > 8 && (
            <div className="text-[11px] text-ink-muted pl-1">
              …还有 {chapters.length - 8} 个章节
            </div>
          )}
        </div>
      )}

      {pRule.chaptersNote && (
        <p className="text-[11px] text-ink-muted leading-snug">
          {pRule.chaptersNote}
        </p>
      )}
    </div>
  );
}

/* ---------- Individual Platform Field Forms ---------- */

function BilibiliFields({
  config,
  chapters,
  onScrollToChapters,
  onChange,
}: {
  config: BilibiliConfig;
  chapters: Chapter[];
  onScrollToChapters?: () => void;
  onChange: (patch: Partial<BilibiliConfig>) => void;
}) {
  const primaries = Object.keys(BILIBILI_CATEGORIES);
  const currentPrimary = config.category?.[0] ?? '科技';
  const subList = BILIBILI_CATEGORIES[currentPrimary] ?? [];
  const currentSecondary = config.category?.[1] ?? subList[0] ?? '';

  return (
    <div className="space-y-3">
      {/* Copyright & Reprint Source */}
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="cf-label">稿件类型</label>
          <div className="grid grid-cols-2 rounded-lg border border-line bg-canvas p-0.5">
            {(['original', 'reprint'] as const).map((type) => (
              <button
                key={type}
                type="button"
                onClick={() => onChange({ copyright: type })}
                className={`rounded-md py-1 text-[12px] font-medium transition-colors ${
                  config.copyright === type
                    ? 'bg-accent text-white shadow-sm'
                    : 'text-ink-secondary hover:text-ink'
                }`}
              >
                {type === 'original' ? '自制' : '转载'}
              </button>
            ))}
          </div>
        </div>

        <div>
          <label className="cf-label">投稿话题（可选）</label>
          <input
            type="text"
            value={config.activityTag ?? ''}
            onChange={(e) => onChange({ activityTag: e.target.value })}
            placeholder="填写完整话题名"
            className="cf-input"
          />
        </div>
      </div>

      {config.copyright === 'reprint' ? (
        <div>
          <label className="cf-label">
            转载来源 <span className="text-red-500">*</span>
          </label>
          <input
            type="text"
            value={config.reprintSource ?? ''}
            onChange={(e) => onChange({ reprintSource: e.target.value })}
            placeholder="填写原作者或原始视频 URL"
            className="cf-input"
          />
        </div>
      ) : (
        <div>
          <label htmlFor="bilibili-reprint-rights" className="cf-label">
            内容授权声明（仅自制）
          </label>
          <select
            id="bilibili-reprint-rights"
            value={config.allowReprint ? 'allow' : 'deny'}
            onChange={(e) => onChange({ allowReprint: e.target.value === 'allow' })}
            className="cf-select w-full"
          >
            <option value="deny">未经作者允许，禁止转载</option>
            <option value="allow">不添加（允许转载）</option>
          </select>
        </div>
      )}

      <div>
        <label htmlFor="bilibili-creation-statement" className="cf-label">
          创作声明（可选）
        </label>
        <select
          id="bilibili-creation-statement"
          value={config.creationStatement ?? ''}
          onChange={(e) => onChange({
            creationStatement: (e.target.value || null) as BilibiliConfig['creationStatement'],
          })}
          className="cf-select w-full"
        >
          <option value="">未设置（沿用默认行为）</option>
          <option value="ai_generated">含AI生成内容</option>
          <option value="none">内容无需标注</option>
        </select>
      </div>

      {/* Two-level Category */}
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="cf-label">一级分区</label>
          <select
            value={primaries.includes(currentPrimary) ? currentPrimary : ''}
            onChange={(e) => {
              const p = e.target.value;
              const subs = BILIBILI_CATEGORIES[p] ?? [];
              onChange({ category: p ? [p, subs[0] ?? ''] : [] });
            }}
            className="cf-select w-full"
          >
            {primaries.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="cf-label">二级分区</label>
          <select
            value={subList.includes(currentSecondary) ? currentSecondary : ''}
            onChange={(e) =>
              onChange({ category: [currentPrimary, e.target.value] })
            }
            className="cf-select w-full"
          >
            {subList.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Title & Dynamic & Collection */}
      <div>
        <label className="cf-label">B站标题覆盖（留空使用主标题，≤80 字）</label>
        <input
          type="text"
          value={config.titleOverride ?? ''}
          onChange={(e) => onChange({ titleOverride: e.target.value })}
          placeholder="留空则使用左侧主标题"
          className="cf-input"
        />
      </div>

      <div>
        <label className="cf-label">粉丝动态文案</label>
        <textarea
          rows={2}
          value={config.dynamicText ?? ''}
          onChange={(e) => onChange({ dynamicText: e.target.value })}
          placeholder="发布后同步推送给粉丝的动态语，例如：新视频上线，三连支持一下！"
          className="cf-textarea"
        />
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="cf-label">加入合集</label>
          <input
            type="text"
            value={config.collection ?? ''}
            onChange={(e) => onChange({ collection: e.target.value })}
            placeholder="合集名称（需与后台一致）"
            className="cf-input"
          />
        </div>
        <div>
          <label className="cf-label">B站定时发布覆盖</label>
          <input
            type="datetime-local"
            value={isoToDatetimeLocal(config.scheduledAt)}
            onChange={(e) =>
              onChange({ scheduledAt: datetimeLocalToIso(e.target.value) })
            }
            className="cf-input"
          />
        </div>
      </div>

      <div>
        <label className="cf-label">B站简介覆盖（可选）</label>
        <textarea
          rows={2}
          value={config.descriptionOverride ?? ''}
          onChange={(e) => onChange({ descriptionOverride: e.target.value })}
          placeholder="留空使用通用简介"
          className="cf-textarea"
        />
      </div>

      <div>
        <label className="cf-label">B站标签覆盖（可选，留空继承通用标签）</label>
        <TagsInput
          compact
          tags={config.tagsOverride ?? []}
          onChange={(tags) =>
            onChange({ tagsOverride: tags.length > 0 ? tags : undefined })
          }
          placeholder="添加 B站专属标签覆盖..."
        />
      </div>

      {/* Switches */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1 border-t border-line">
        <Switch
          checked={config.enableChapters ?? true}
          onChange={(v) => onChange({ enableChapters: v })}
          label="开启分段看点"
        />
        <Switch
          checked={config.noWatermark ?? false}
          onChange={(v) => onChange({ noWatermark: v })}
          label="自制声明无水印"
          description="开启后将关闭 B站「添加水印」（默认关闭，保留水印）"
        />
        <Switch
          checked={config.allowRemix ?? config.allowReprint ?? false}
          onChange={(v) => onChange({ allowRemix: v })}
          label="允许他人二创"
        />
        <Switch
          checked={config.openSubtitle ?? false}
          onChange={(v) => onChange({ openSubtitle: v })}
          label="开启智能字幕"
        />
      </div>

      <PlatformChaptersBox
        platform="bilibili"
        chapters={chapters}
        enabled={config.enableChapters ?? true}
        onScrollToChapters={onScrollToChapters}
      />
    </div>
  );
}

function DouyinFields({
  config,
  commonOriginal,
  chapters,
  onScrollToChapters,
  onChange,
}: {
  config: DouyinConfig;
  commonOriginal: boolean;
  chapters: Chapter[];
  onScrollToChapters?: () => void;
  onChange: (patch: Partial<DouyinConfig>) => void;
}) {
  return (
    <div className="space-y-3">
      <div>
        <label className="cf-label">抖音标题覆盖（≤30 字，留空使用主标题）</label>
        <input
          type="text"
          value={config.titleOverride ?? ''}
          onChange={(e) => onChange({ titleOverride: e.target.value })}
          placeholder="留空使用通用主标题"
          className="cf-input"
        />
      </div>

      <div>
        <label className="cf-label">抖音正文覆盖（可选）</label>
        <textarea
          rows={2}
          value={config.descriptionOverride ?? ''}
          onChange={(e) => onChange({ descriptionOverride: e.target.value })}
          placeholder="留空使用通用简介"
          className="cf-textarea"
        />
      </div>

      <div>
        <label className="cf-label">抖音话题覆盖（可选，最多 5 个）</label>
        <TagsInput
          compact
          tags={config.tagsOverride ?? []}
          onChange={(tags) =>
            onChange({ tagsOverride: tags.length > 0 ? tags : undefined })
          }
          placeholder="添加抖音专属话题..."
        />
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="cf-label">合集名称</label>
          <input
            type="text"
            value={config.collection ?? ''}
            onChange={(e) => onChange({ collection: e.target.value })}
            placeholder="抖音合集名称"
            className="cf-input"
          />
        </div>
        <div>
          <label className="cf-label">添加位置 (POI)</label>
          <input
            type="text"
            value={config.location ?? ''}
            onChange={(e) => onChange({ location: e.target.value })}
            placeholder="留空继承通用位置"
            className="cf-input"
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="cf-label">可见性设置</label>
          <select
            value={config.visibility ?? 'public'}
            onChange={(e) =>
              onChange({
                visibility: e.target.value as 'public' | 'friends' | 'private',
              })
            }
            className="cf-select w-full"
          >
            <option value="public">公开（所有人可见）</option>
            <option value="friends">互关朋友可见</option>
            <option value="private">仅自己可见</option>
          </select>
        </div>
        <div>
          <label className="cf-label">抖音定时发布覆盖</label>
          <input
            type="datetime-local"
            value={isoToDatetimeLocal(config.scheduledAt)}
            onChange={(e) =>
              onChange({ scheduledAt: datetimeLocalToIso(e.target.value) })
            }
            className="cf-input"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1 border-t border-line">
        <Switch
          checked={config.isOriginal ?? commonOriginal}
          onChange={(v) => onChange({ isOriginal: v })}
          label="原创声明"
        />
        <Switch
          checked={config.allowDownload ?? true}
          onChange={(v) => onChange({ allowDownload: v })}
          label="允许保存下载"
        />
        <Switch
          checked={config.enableChapters ?? true}
          onChange={(v) => onChange({ enableChapters: v })}
          label="填充视频章节"
        />
      </div>

      <PlatformChaptersBox
        platform="douyin"
        chapters={chapters}
        enabled={config.enableChapters ?? true}
        onScrollToChapters={onScrollToChapters}
      />
    </div>
  );
}

function XiaohongshuFields({
  config,
  commonOriginal,
  fallbackTitle,
  chapters,
  onScrollToChapters,
  onChange,
}: {
  config: XiaohongshuConfig;
  commonOriginal: boolean;
  fallbackTitle: string;
  chapters: Chapter[];
  onScrollToChapters?: () => void;
  onChange: (patch: Partial<XiaohongshuConfig>) => void;
}) {
  const effective = config.titleOverride?.trim() || fallbackTitle;
  const len = countGraphemes(effective);

  return (
    <div className="space-y-3">
      <div>
        <div className="flex items-center justify-between mb-1">
          <label className="cf-label mb-0">
            小红书短标题覆盖（严格限制 ≤20 字）
          </label>
          <span
            className={`text-[11px] font-mono tabular-nums font-semibold ${
              len > 20 ? 'text-red-500' : 'text-emerald-500'
            }`}
          >
            生效 {len}/20 字
          </span>
        </div>
        <input
          type="text"
          value={config.titleOverride ?? ''}
          onChange={(e) => onChange({ titleOverride: e.target.value })}
          placeholder="留空自动使用左侧短标题 / 主标题"
          className="cf-input"
        />
      </div>

      <div>
        <label className="cf-label">小红书正文覆盖（可选）</label>
        <textarea
          rows={2}
          value={config.descriptionOverride ?? ''}
          onChange={(e) => onChange({ descriptionOverride: e.target.value })}
          placeholder="留空使用通用简介"
          className="cf-textarea"
        />
      </div>

      <div>
        <label className="cf-label">小红书话题覆盖（可选，最多 10 个）</label>
        <TagsInput
          compact
          tags={config.tagsOverride ?? []}
          onChange={(tags) =>
            onChange({ tagsOverride: tags.length > 0 ? tags : undefined })
          }
          placeholder="添加小红书专属话题..."
        />
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="cf-label">合集名称</label>
          <input
            type="text"
            value={config.collection ?? ''}
            onChange={(e) => onChange({ collection: e.target.value })}
            placeholder="小红书合集"
            className="cf-input"
          />
        </div>
        <div>
          <label className="cf-label">添加地点</label>
          <input
            type="text"
            value={config.location ?? ''}
            onChange={(e) => onChange({ location: e.target.value })}
            placeholder="留空继承通用位置"
            className="cf-input"
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="cf-label">可见范围</label>
          <select
            value={config.visibility ?? 'public'}
            onChange={(e) =>
              onChange({ visibility: e.target.value as 'public' | 'private' })
            }
            className="cf-select w-full"
          >
            <option value="public">公开可见</option>
            <option value="private">仅自己可见</option>
          </select>
        </div>
        <div>
          <label className="cf-label">小红书定时发布覆盖</label>
          <input
            type="datetime-local"
            value={isoToDatetimeLocal(config.scheduledAt)}
            onChange={(e) =>
              onChange({ scheduledAt: datetimeLocalToIso(e.target.value) })
            }
            className="cf-input"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1 border-t border-line">
        <Switch
          checked={config.isOriginal ?? commonOriginal}
          onChange={(v) => onChange({ isOriginal: v })}
          label="开启原创声明"
        />
        <Switch
          checked={config.enableChapters ?? true}
          onChange={(v) => onChange({ enableChapters: v })}
          label="启用视频章节"
        />
      </div>

      <PlatformChaptersBox
        platform="xiaohongshu"
        chapters={chapters}
        enabled={config.enableChapters ?? true}
        onScrollToChapters={onScrollToChapters}
      />
    </div>
  );
}

function ChannelsFields({
  config,
  commonOriginal,
  fallbackShortTitle,
  onChange,
}: {
  config: ChannelsConfig;
  commonOriginal: boolean;
  fallbackShortTitle: string;
  onChange: (patch: Partial<ChannelsConfig>) => void;
}) {
  const effective = config.shortTitleOverride?.trim() || fallbackShortTitle;
  const len = countGraphemes(effective);
  const badLen = len > 0 && (len < 6 || len > 16);

  return (
    <div className="space-y-3">
      <div>
        <div className="flex items-center justify-between mb-1">
          <label className="cf-label mb-0">
            视频号短标题覆盖（严格 6–16 字）
          </label>
          <span
            className={`text-[11px] font-mono tabular-nums font-semibold ${
              badLen
                ? 'text-red-500'
                : len >= 6
                  ? 'text-emerald-500'
                  : 'text-amber-500'
            }`}
          >
            生效 {len} 字 (6-16)
          </span>
        </div>
        <input
          type="text"
          value={config.shortTitleOverride ?? ''}
          onChange={(e) => onChange({ shortTitleOverride: e.target.value })}
          placeholder="留空自动使用左侧短标题（6-16字）"
          className="cf-input"
        />
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="cf-label">原创声明类型</label>
          <select
            value={config.originalCategory ?? ''}
            onChange={(e) => onChange({ originalCategory: e.target.value })}
            className="cf-select w-full"
          >
            <option value="">请选择原创分类</option>
            {CHANNELS_ORIGINAL_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="cf-label">合集名称</label>
          <input
            type="text"
            value={config.collection ?? ''}
            onChange={(e) => onChange({ collection: e.target.value })}
            placeholder="视频号合集"
            className="cf-input"
          />
        </div>
      </div>

      <div>
        <label className="cf-label">扩展链接（公众号文章 URL）</label>
        <input
          type="url"
          value={config.extLink ?? ''}
          onChange={(e) => onChange({ extLink: e.target.value })}
          placeholder="https://mp.weixin.qq.com/s/..."
          className="cf-input font-mono text-[12px]"
        />
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="cf-label">位置标注</label>
          <input
            type="text"
            value={config.location ?? ''}
            onChange={(e) => onChange({ location: e.target.value })}
            placeholder="留空继承通用位置"
            className="cf-input"
          />
        </div>
        <div>
          <label className="cf-label">视频号定时发布覆盖</label>
          <input
            type="datetime-local"
            value={isoToDatetimeLocal(config.scheduledAt)}
            onChange={(e) =>
              onChange({ scheduledAt: datetimeLocalToIso(e.target.value) })
            }
            className="cf-input"
          />
        </div>
      </div>

      <div>
        <label className="cf-label">视频号描述覆盖（可选）</label>
        <textarea
          rows={2}
          value={config.descriptionOverride ?? ''}
          onChange={(e) => onChange({ descriptionOverride: e.target.value })}
          placeholder="留空使用通用简介"
          className="cf-textarea"
        />
      </div>

      <div>
        <label className="cf-label">视频号话题覆盖（可选）</label>
        <TagsInput
          compact
          tags={config.tagsOverride ?? []}
          onChange={(tags) =>
            onChange({ tagsOverride: tags.length > 0 ? tags : undefined })
          }
          placeholder="添加视频号专属话题..."
        />
      </div>

      <div className="pt-1 border-t border-line">
        <Switch
          checked={config.isOriginal ?? commonOriginal}
          onChange={(v) => onChange({ isOriginal: v })}
          label="声明原创"
          description="勾选后插件会自动勾选视频号原创声明并选择上方原创类型"
        />
      </div>
    </div>
  );
}

function KuaishouFields({
  config,
  commonOriginal,
  onChange,
}: {
  config: KuaishouConfig;
  commonOriginal: boolean;
  onChange: (patch: Partial<KuaishouConfig>) => void;
}) {
  const primaries = Object.keys(KUAISHOU_CATEGORIES);
  const currentPrimary = config.category?.[0] ?? '科技数码';
  const subList = KUAISHOU_CATEGORIES[currentPrimary] ?? [];
  const currentSecondary = config.category?.[1] ?? subList[0] ?? '';

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="cf-label">所属领域（一级）</label>
          <select
            value={primaries.includes(currentPrimary) ? currentPrimary : ''}
            onChange={(e) => {
              const p = e.target.value;
              const subs = KUAISHOU_CATEGORIES[p] ?? [];
              onChange({ category: p ? [p, subs[0] ?? ''] : [] });
            }}
            className="cf-select w-full"
          >
            {primaries.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="cf-label">细分分类（二级）</label>
          <select
            value={subList.includes(currentSecondary) ? currentSecondary : ''}
            onChange={(e) =>
              onChange({ category: [currentPrimary, e.target.value] })
            }
            className="cf-select w-full"
          >
            {subList.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div>
        <label className="cf-label">快手作品描述覆盖（≤500 字，无独立标题栏）</label>
        <textarea
          rows={2}
          value={config.descriptionOverride ?? ''}
          onChange={(e) => onChange({ descriptionOverride: e.target.value })}
          placeholder="留空使用通用简介"
          className="cf-textarea"
        />
      </div>

      <div>
        <label className="cf-label">快手话题覆盖（可选，最多 4 个）</label>
        <TagsInput
          compact
          tags={config.tagsOverride ?? []}
          onChange={(tags) =>
            onChange({ tagsOverride: tags.length > 0 ? tags : undefined })
          }
          placeholder="添加快手专属话题..."
        />
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="cf-label">合集名称</label>
          <input
            type="text"
            value={config.collection ?? ''}
            onChange={(e) => onChange({ collection: e.target.value })}
            placeholder="快手合集"
            className="cf-input"
          />
        </div>
        <div>
          <label className="cf-label">所在位置</label>
          <input
            type="text"
            value={config.location ?? ''}
            onChange={(e) => onChange({ location: e.target.value })}
            placeholder="留空继承通用位置"
            className="cf-input"
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="cf-label">作品权限</label>
          <select
            value={config.visibility ?? 'public'}
            onChange={(e) =>
              onChange({
                visibility: e.target.value as 'public' | 'friends' | 'private',
              })
            }
            className="cf-select w-full"
          >
            <option value="public">公开（所有人可见）</option>
            <option value="friends">好友可见</option>
            <option value="private">仅自己可见</option>
          </select>
        </div>
        <div>
          <label className="cf-label">快手定时发布覆盖</label>
          <input
            type="datetime-local"
            value={isoToDatetimeLocal(config.scheduledAt)}
            onChange={(e) =>
              onChange({ scheduledAt: datetimeLocalToIso(e.target.value) })
            }
            className="cf-input"
          />
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1 border-t border-line">
        <Switch
          checked={config.isOriginal ?? commonOriginal}
          onChange={(v) => onChange({ isOriginal: v })}
          label="原创保护"
        />
        <Switch
          checked={config.allowDownload ?? true}
          onChange={(v) => onChange({ allowDownload: v })}
          label="允许下载"
        />
        <Switch
          checked={config.allowDuet ?? true}
          onChange={(v) => onChange({ allowDuet: v })}
          label="允许合拍"
        />
        <Switch
          checked={config.enableChapters ?? true}
          onChange={(v) => onChange({ enableChapters: v })}
          label="启用视频章节"
        />
      </div>
    </div>
  );
}
