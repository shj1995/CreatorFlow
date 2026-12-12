import {
  countGraphemes,
  inFileManager,
  PLATFORM_IDS,
  PLATFORM_RULES,
  resolvePlatformPayload,
  revealVideoLabel,
  validateWorkForPlatform,
  type FillOptions,
  type FillReport,
  type FillStepResult,
  type PlatformId,
  type TagPlacement,
  type Work,
} from "@creatorflow/shared";
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Edit3,
  ExternalLink,
  FastForward,
  FolderOpen,
  Info,
  Layers,
  Loader2,
  RotateCcw,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { MAX_INLINE_VIDEO_BYTES } from "../../shared/api-gateway";
import { sendBackgroundMessage, type ActiveTabInfo } from "../../shared/messages";
import type { SidePanelPipelineStatus } from "../App";
import { DiagnosticProbe } from "./DiagnosticProbe";
import { StepLogPanel } from "./StepLogPanel";

const REVEAL_VIDEO_LABEL = revealVideoLabel();
const IN_FILE_MANAGER = inFileManager();

interface WorkFillViewProps {
  work: Work;
  activeTab: ActiveTabInfo;
  fillOptions: FillOptions;
  running: boolean;
  uploadingVideo: boolean;
  pipelineStatus?: SidePanelPipelineStatus | null;
  steps: FillStepResult[];
  lastReport: FillReport | null;
  lastWarnings: string[];
  onBack: () => void;
  onChangeFillOptions: (patch: Partial<FillOptions>) => void;
  onUploadVideo: (
    effectiveWork: Work,
    platform: PlatformId,
  ) => Promise<{ ok: boolean; message: string }>;
  onExecuteFill: (effectiveWork: Work, platform: PlatformId) => Promise<void>;
  onUploadAndFill: (
    effectiveWork: Work,
    platform: PlatformId,
  ) => Promise<{ ok: boolean; message: string }>;
  onCancelUploadAndFill: () => Promise<void>;
  onSkipUploadWait: () => Promise<void>;
  onWorkUpdated: (updated: Work) => void;
}

interface InlineOverrides {
  title?: string;
  shortTitle?: string;
  description?: string;
  tagsText?: string;
  enableChapters?: boolean;
}

type BooleanFillOptionKey = Exclude<keyof FillOptions, "tagPlacement" | "uploadVideoSmallOnly">;

const STEP_CHECKBOXES: Array<{ key: BooleanFillOptionKey; label: string; hint?: string }> = [
  { key: "fillTitle", label: "标题" },
  { key: "fillDescription", label: "简介正文" },
  { key: "fillTags", label: "话题标签" },
  { key: "uploadCover", label: "封面图片" },
  { key: "fillOriginal", label: "原创声明" },
  { key: "fillChapters", label: "章节进度" },
  { key: "fillExtra", label: "平台专属" },
  { key: "fillSchedule", label: "定时发布" },
];

export const WorkFillView: React.FC<WorkFillViewProps> = ({
  work,
  activeTab,
  fillOptions,
  running,
  uploadingVideo,
  pipelineStatus,
  steps,
  lastReport,
  lastWarnings,
  onBack,
  onChangeFillOptions,
  onUploadVideo,
  onExecuteFill,
  onUploadAndFill,
  onCancelUploadAndFill,
  onSkipUploadWait,
  onWorkUpdated,
}) => {
  const [selectedPlatform, setSelectedPlatform] = useState<PlatformId | null>(null);
  const prevPlatformRef = useRef<PlatformId | null>(activeTab.platform);
  useEffect(() => {
    if (activeTab.platform && activeTab.platform !== prevPlatformRef.current) {
      setSelectedPlatform(null);
      setOverrides({});
    }
    if (activeTab.platform) {
      prevPlatformRef.current = activeTab.platform;
    }
  }, [activeTab.platform]);
  const targetPlatform: PlatformId = selectedPlatform ?? activeTab.platform ?? "bilibili";
  const rule = PLATFORM_RULES[targetPlatform];
  const isTabMatched = activeTab.platform === targetPlatform && activeTab.tabId !== null;
  const isPipelineActive = Boolean(
    pipelineStatus &&
      pipelineStatus.stage !== "done" &&
      pipelineStatus.stage !== "error" &&
      pipelineStatus.stage !== "cancelled" &&
      pipelineStatus.stage !== "needs_attention",
  );
  const isPipelineBusy = running || isPipelineActive;

  const [overrides, setOverrides] = useState<InlineOverrides>({});
  const [editorOpen, setEditorOpen] = useState(false);
  const [complianceExpanded, setComplianceExpanded] = useState(false);
  const [actionToast, setActionToast] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const [markingPublished, setMarkingPublished] = useState(false);

  const showToast = (type: "ok" | "err", text: string) => {
    setActionToast({ type, text });
    setTimeout(() => setActionToast(null), 3000);
  };

  const hasInlineOverrides = Object.values(overrides).some((v) => v !== undefined);

  // Merge temporary inline edits onto a cloned Work without mutating the source database
  const effectiveWork = useMemo<Work>(() => {
    if (!hasInlineOverrides) return work;
    const parsedTags =
      overrides.tagsText !== undefined
        ? overrides.tagsText
            .split(/[,，\s#]+/)
            .map((t) => t.trim())
            .filter(Boolean)
        : undefined;

    const clonedPlatforms: Work["platforms"] = {
      bilibili: { ...work.platforms.bilibili },
      douyin: { ...work.platforms.douyin },
      xiaohongshu: { ...work.platforms.xiaohongshu },
      channels: { ...work.platforms.channels },
      kuaishou: { ...work.platforms.kuaishou },
    };

    if (overrides.title !== undefined) {
      if (targetPlatform === "bilibili") clonedPlatforms.bilibili.titleOverride = overrides.title;
      else if (targetPlatform === "douyin") clonedPlatforms.douyin.titleOverride = overrides.title;
      else if (targetPlatform === "xiaohongshu")
        clonedPlatforms.xiaohongshu.titleOverride = overrides.title;
    }
    if (overrides.shortTitle !== undefined) {
      if (targetPlatform === "channels") {
        clonedPlatforms.channels.shortTitleOverride = overrides.shortTitle;
      } else if (targetPlatform === "xiaohongshu") {
        clonedPlatforms.xiaohongshu.titleOverride = overrides.shortTitle;
      }
    }
    if (overrides.description !== undefined) {
      clonedPlatforms[targetPlatform].descriptionOverride = overrides.description;
    }
    if (parsedTags !== undefined) {
      clonedPlatforms[targetPlatform].tagsOverride = parsedTags;
    }
    if (overrides.enableChapters !== undefined) {
      if (targetPlatform === "bilibili") {
        clonedPlatforms.bilibili.enableChapters = overrides.enableChapters;
      } else if (targetPlatform === "douyin") {
        clonedPlatforms.douyin.enableChapters = overrides.enableChapters;
      } else if (targetPlatform === "xiaohongshu") {
        clonedPlatforms.xiaohongshu.enableChapters = overrides.enableChapters;
      } else if (targetPlatform === "kuaishou") {
        clonedPlatforms.kuaishou.enableChapters = overrides.enableChapters;
      }
    }

    return {
      ...work,
      common: {
        ...work.common,
        ...(overrides.title !== undefined ? { title: overrides.title } : {}),
        ...(overrides.shortTitle !== undefined ? { shortTitle: overrides.shortTitle } : {}),
        ...(overrides.description !== undefined ? { description: overrides.description } : {}),
        ...(parsedTags !== undefined ? { tags: parsedTags } : {}),
      },
      platforms: clonedPlatforms,
    };
  }, [work, overrides, hasInlineOverrides, targetPlatform]);

  const effectiveTagPlacement: TagPlacement = fillOptions.tagPlacement ?? "append_newline";

  const resolved = useMemo(
    () =>
      resolvePlatformPayload(effectiveWork, targetPlatform, {
        tagPlacement: effectiveTagPlacement,
      }),
    [effectiveWork, targetPlatform, effectiveTagPlacement],
  );
  const validation = useMemo(
    () => validateWorkForPlatform(effectiveWork, targetPlatform),
    [effectiveWork, targetPlatform],
  );

  const hasVideoPath = Boolean(work.common.video.localPath?.trim());
  const videoTooLarge = Boolean(
    work.common.video.sizeBytes && work.common.video.sizeBytes > MAX_INLINE_VIDEO_BYTES,
  );
  const videoSizeLabel = work.common.video.sizeBytes
    ? `${(work.common.video.sizeBytes / (1024 * 1024)).toFixed(1)}MB`
    : null;
  const publishState = work.publishStates[targetPlatform];

  const handleUploadVideoClick = async () => {
    if (!hasVideoPath) {
      showToast("err", "该作品尚未绑定本地视频路径");
      return;
    }
    if (videoTooLarge) {
      showToast("err", `视频超过 512MB 直传上限，请点下方「${REVEAL_VIDEO_LABEL}」手动拖入`);
      return;
    }
    const res = await onUploadVideo(effectiveWork, targetPlatform);
    showToast(res.ok ? "ok" : "err", res.message);
  };

  const handleUploadAndFillClick = async () => {
    const res = await onUploadAndFill(effectiveWork, targetPlatform);
    showToast(res.ok ? "ok" : "err", res.message);
  };

  const handleRevealVideo = async () => {
    const videoPath = work.common.video.localPath?.trim();
    if (!videoPath) {
      showToast("err", "该作品尚未绑定本地视频路径");
      return;
    }
    const res = await sendBackgroundMessage({ type: "BG_REVEAL_VIDEO", path: videoPath });
    if (res.ok) {
      showToast("ok", `已${IN_FILE_MANAGER}高亮定位视频文件`);
    } else {
      showToast("err", res.error);
    }
  };

  const handleOpenPendingPlatforms = async () => {
    const res = await sendBackgroundMessage({
      type: "BG_OPEN_PENDING_PLATFORMS",
      work,
    });
    if (res.ok) {
      if (res.data.opened.length === 0) {
        showToast("ok", "全部 5 个平台均已标记发布！");
      } else {
        showToast("ok", `已打开 ${res.data.opened.length} 个待发平台上传页`);
      }
    } else {
      showToast("err", res.error);
    }
  };

  const handleOpenTargetPlatform = async () => {
    await sendBackgroundMessage({ type: "BG_OPEN_URL", url: rule.uploadUrl });
  };

  const handleMarkPublished = async () => {
    setMarkingPublished(true);
    try {
      let publishedUrl: string | null = publishState?.publishedUrl ?? null;
      if (activeTab.tabId && isTabMatched) {
        const cap = await sendBackgroundMessage({
          type: "BG_CAPTURE_TAB_URL",
          tabId: activeTab.tabId,
        });
        if (cap.ok && cap.data.url) {
          publishedUrl = cap.data.url;
        }
      }
      const res = await sendBackgroundMessage({
        type: "BG_MARK_PUBLISHED",
        workId: work.id,
        platform: targetPlatform,
        input: {
          status: "published",
          publishedUrl,
          publishedAt: new Date().toISOString(),
          fillReport: lastReport ?? undefined,
        },
      });
      if (res.ok) {
        onWorkUpdated(res.data);
        showToast("ok", `已将「${rule.shortName}」标记为已发布`);
      } else {
        showToast("err", res.error);
      }
    } finally {
      setMarkingPublished(false);
    }
  };

  const primaryTitleText =
    targetPlatform === "channels" || targetPlatform === "xiaohongshu"
      ? resolved.shortTitle
      : resolved.title;
  const titleCount = countGraphemes(primaryTitleText);
  const titleMax =
    targetPlatform === "channels"
      ? rule.limits.shortTitleMax
      : rule.limits.titleMax;

  return (
    <div className="flex flex-col gap-2.5 p-3 pb-6">
      {/* Header: Back + Title */}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onBack}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300"
          title="返回作品列表"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
        </button>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[13px] font-semibold text-slate-900 dark:text-slate-100">
            {work.common.title || "未命名作品"}
          </h2>
          <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
            <span>目标：{rule.shortName}</span>
            {publishState?.status === "published" && (
              <span className="rounded bg-emerald-100 px-1.5 py-0.2 text-[10px] font-medium text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300">
                已发布
              </span>
            )}
            {publishState?.status === "filled" && (
              <span className="rounded bg-amber-100 px-1.5 py-0.2 text-[10px] font-medium text-amber-700 dark:bg-amber-500/20 dark:text-amber-300">
                已填充
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Platform Switcher Pills */}
      <div className="grid grid-cols-5 gap-1">
        {PLATFORM_IDS.map((pid) => {
          const pRule = PLATFORM_RULES[pid];
          const selected = pid === targetPlatform;
          const isCurrentTab = pid === activeTab.platform;
          const state = work.publishStates[pid]?.status ?? "pending";
          return (
            <button
              key={pid}
              type="button"
              onClick={() => {
                setSelectedPlatform(pid);
                setOverrides({});
              }}
              className={`relative flex flex-col items-center gap-0.5 rounded-xl border py-1.5 text-[11px] font-medium transition ${
                selected
                  ? "border-indigo-500 bg-indigo-50/80 text-indigo-700 dark:border-indigo-400 dark:bg-indigo-500/15 dark:text-indigo-300"
                  : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300"
              }`}
            >
              <span
                className="flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-bold text-white"
                style={{ backgroundColor: pRule.color }}
              >
                {pRule.badgeChar}
              </span>
              <span className="truncate text-[10px]">{pRule.shortName}</span>
              {isCurrentTab && (
                <span
                  title="当前活动标签页"
                  className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-emerald-500"
                />
              )}
              {state === "published" && (
                <span
                  title="已发布"
                  className="absolute left-1 top-1 h-1.5 w-1.5 rounded-full bg-emerald-400"
                />
              )}
            </button>
          );
        })}
      </div>

      {/* Toast feedback */}
      {actionToast && (
        <div
          className={`rounded-xl px-3 py-2 text-xs font-medium ${
            actionToast.type === "ok"
              ? "border border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800/60 dark:bg-emerald-950/60 dark:text-emerald-300"
              : "border border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-800/60 dark:bg-rose-950/60 dark:text-rose-300"
          }`}
        >
          {actionToast.text}
        </div>
      )}

      {/* Compliance Check Banner */}
      <div
        className={`rounded-xl border px-3 py-2 ${
          validation.errors.length > 0
            ? "border-rose-200 bg-rose-50/80 dark:border-rose-900/60 dark:bg-rose-950/40"
            : validation.warnings.length > 0
              ? "border-amber-200 bg-amber-50/80 dark:border-amber-900/60 dark:bg-amber-950/30"
              : "border-emerald-200 bg-emerald-50/70 dark:border-emerald-900/50 dark:bg-emerald-950/30"
        }`}
      >
        <button
          type="button"
          onClick={() => setComplianceExpanded((v) => !v)}
          className="flex w-full items-center justify-between gap-2 text-left"
        >
          <div className="flex items-center gap-1.5 text-xs font-medium">
            {validation.errors.length > 0 ? (
              <>
                <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-500" />
                <span className="text-rose-700 dark:text-rose-300">
                  合规体检：{validation.errors.length} 项需修正
                  {validation.warnings.length > 0 ? ` · ${validation.warnings.length} 项建议` : ""}
                </span>
              </>
            ) : validation.warnings.length > 0 ? (
              <>
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                <span className="text-amber-800 dark:text-amber-300">
                  合规体检：{validation.warnings.length} 项提示（可直接填充）
                </span>
              </>
            ) : (
              <>
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                <span className="text-emerald-700 dark:text-emerald-300">
                  已通过 {rule.shortName} 发布合规体检
                </span>
              </>
            )}
          </div>
          {validation.issues.length > 0 &&
            (complianceExpanded ? (
              <ChevronUp className="h-3.5 w-3.5 text-slate-400" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
            ))}
        </button>

        {complianceExpanded && validation.issues.length > 0 && (
          <ul className="mt-2 space-y-1 border-t border-black/5 pt-2 text-[11px] dark:border-white/10">
            {validation.issues.map((issue, i) => (
              <li key={`${issue.code}-${i}`} className="flex items-start gap-1.5">
                {issue.severity === "error" ? (
                  <AlertCircle className="mt-0.5 h-3 w-3 shrink-0 text-rose-500" />
                ) : issue.severity === "warning" ? (
                  <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0 text-amber-500" />
                ) : (
                  <Info className="mt-0.5 h-3 w-3 shrink-0 text-sky-500" />
                )}
                <span className="text-slate-700 dark:text-slate-200">{issue.message}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Preview + Inline Temporary Override Editor */}
      <section className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-xs font-semibold text-slate-800 dark:text-slate-100">
            即将填充内容预览
          </span>
          <div className="flex items-center gap-1.5">
            {hasInlineOverrides && (
              <button
                type="button"
                onClick={() => setOverrides({})}
                className="flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium text-amber-600 hover:bg-amber-50 dark:text-amber-400 dark:hover:bg-amber-500/10"
              >
                <RotateCcw className="h-2.5 w-2.5" />
                还原
              </button>
            )}
            <button
              type="button"
              onClick={() => setEditorOpen((v) => !v)}
              className="flex items-center gap-1 rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700 transition hover:bg-indigo-50 hover:text-indigo-600 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-indigo-500/20 dark:hover:text-indigo-300"
            >
              <Edit3 className="h-3 w-3" />
              <span>{editorOpen ? "收起编辑" : "临时微调"}</span>
            </button>
          </div>
        </div>

        {!editorOpen ? (
          <div className="space-y-1.5 text-xs">
            {(rule.features.supportsTitle || rule.features.supportsShortTitle) && (
              <div>
                <div className="flex items-center justify-between text-[10px] text-slate-400">
                  <span>{targetPlatform === "channels" ? "短标题 (6-16字)" : "标题"}</span>
                  {titleMax && (
                    <span className={titleCount > titleMax ? "text-rose-500" : ""}>
                      {titleCount}/{titleMax}
                    </span>
                  )}
                </div>
                <div className="mt-0.5 line-clamp-2 font-medium text-slate-800 dark:text-slate-100">
                  {primaryTitleText || <span className="italic text-slate-400">（空）</span>}
                </div>
              </div>
            )}

            <div>
              <div className="flex items-center justify-between text-[10px] text-slate-400">
                <span>简介正文</span>
                <span>
                  {countGraphemes(resolved.description)}/{rule.limits.descriptionMax}
                </span>
              </div>
              <div className="mt-0.5 line-clamp-2 whitespace-pre-wrap text-[11px] text-slate-600 dark:text-slate-300">
                {resolved.description || <span className="italic text-slate-400">（空）</span>}
              </div>
            </div>

            {resolved.tags.length > 0 && (
              <div className="flex flex-wrap gap-1 pt-0.5">
                {resolved.tags.map((t) => (
                  <span
                    key={t}
                    className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300"
                  >
                    #{t}
                  </span>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-1.5 text-[10px] text-slate-500 dark:border-slate-800 dark:text-slate-400">
              <span>
                封面：
                {resolved.coverKind === "four_by_three"
                  ? "4:3 横版"
                  : resolved.coverKind === "landscape"
                    ? "16:9 宽屏"
                    : "3:4 竖版"}
                {rule.features.supportsDualCover &&
                  (resolved.secondaryCoverPath || resolved.secondaryCoverUrl) &&
                  ` + ${
                    resolved.secondaryCoverKind === "four_by_three"
                      ? "4:3"
                      : resolved.secondaryCoverKind === "landscape"
                        ? "16:9"
                        : "3:4"
                  }`}
              </span>
              <span>· {resolved.isOriginal ? "原创" : "非原创"}</span>
              {rule.features.supportsChapters && effectiveWork.common.chapters.length > 0 && (
                <span>
                  · {resolved.chapters.length > 0
                    ? `${resolved.chapters.length} 个视频章节`
                    : `${effectiveWork.common.chapters.length} 章节（已关闭）`}
                </span>
              )}
              {resolved.collection && <span>· 合集:{resolved.collection}</span>}
            </div>

            {rule.features.supportsChapters && effectiveWork.common.chapters.length > 0 && (
              <div className="mt-1.5 space-y-1 rounded-lg bg-slate-50 px-2 py-1.5 text-[11px] dark:bg-slate-800/60">
                <div className="flex items-center justify-between">
                  <div className="min-w-0 truncate text-slate-600 dark:text-slate-300">
                    <span className="font-medium text-slate-700 dark:text-slate-200">
                      {targetPlatform === "xiaohongshu" ? "小红书视频章节" : "视频章节"}
                    </span>
                    <span className="ml-1.5 text-[10px] text-slate-400">
                      共 {effectiveWork.common.chapters.length} 段（首段 {effectiveWork.common.chapters[0]?.time}）
                    </span>
                  </div>
                  <label className="ml-2 flex shrink-0 cursor-pointer items-center gap-1 text-[10px] font-medium text-indigo-600 select-none dark:text-indigo-400">
                    <input
                      type="checkbox"
                      checked={resolved.extra.enableChapters !== false && fillOptions.fillChapters}
                      onChange={(e) => {
                        const nextEnabled = e.target.checked;
                        setOverrides((prev) => ({ ...prev, enableChapters: nextEnabled }));
                        if (nextEnabled && !fillOptions.fillChapters) {
                          onChangeFillOptions({ fillChapters: true });
                        }
                      }}
                      className="h-3 w-3 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 dark:border-slate-600 dark:bg-slate-800"
                    />
                    <span>启用</span>
                  </label>
                </div>
                <div className="max-h-20 space-y-0.5 overflow-y-auto text-[10px] text-slate-500 dark:text-slate-400">
                  {effectiveWork.common.chapters.slice(0, 4).map((ch, idx) => (
                    <div key={`${ch.time}-${idx}`} className="truncate">
                      <span className="font-mono text-indigo-500 dark:text-indigo-400">{ch.time}</span>{" "}
                      <span className="font-medium text-slate-700 dark:text-slate-200">{ch.title}</span>
                      {ch.description?.trim() && (
                        <span className="text-slate-400"> · {ch.description.trim()}</span>
                      )}
                    </div>
                  ))}
                  {effectiveWork.common.chapters.length > 4 && (
                    <div className="text-slate-400">
                      …还有 {effectiveWork.common.chapters.length - 4} 段
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-2 text-xs">
            {(rule.features.supportsTitle || rule.features.supportsShortTitle) && (
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-300">
                  {targetPlatform === "channels"
                    ? "临时短标题（6-16 字）"
                    : targetPlatform === "xiaohongshu"
                      ? "临时短标题（≤20 字）"
                      : `临时标题（≤${rule.limits.titleMax ?? 80} 字）`}
                </label>
                <input
                  type="text"
                  value={
                    targetPlatform === "channels"
                      ? (overrides.shortTitle ?? resolved.shortTitle)
                      : (overrides.title ?? primaryTitleText)
                  }
                  onChange={(e) =>
                    setOverrides((prev) =>
                      targetPlatform === "channels"
                        ? { ...prev, shortTitle: e.target.value }
                        : { ...prev, title: e.target.value },
                    )
                  }
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs focus:border-indigo-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:focus:bg-slate-900"
                />
              </div>
            )}

            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-300">
                临时简介正文
              </label>
              <textarea
                rows={3}
                value={overrides.description ?? resolved.description}
                onChange={(e) =>
                  setOverrides((prev) => ({ ...prev, description: e.target.value }))
                }
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs focus:border-indigo-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:focus:bg-slate-900"
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-300">
                临时标签（逗号或空格分隔）
              </label>
              <input
                type="text"
                value={overrides.tagsText ?? resolved.tags.join(", ")}
                onChange={(e) =>
                  setOverrides((prev) => ({ ...prev, tagsText: e.target.value }))
                }
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs focus:border-indigo-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:focus:bg-slate-900"
              />
            </div>
          </div>
        )}
      </section>

      {/* Granular Fill Checkboxes */}
      <section className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-2 text-xs font-semibold text-slate-800 dark:text-slate-100">
          填充步骤选择
        </div>
        <div className="grid grid-cols-3 gap-x-2 gap-y-1.5">
          {STEP_CHECKBOXES.map(({ key, label, hint }) => {
            const checked = Boolean(fillOptions[key]);
            return (
              <label
                key={key}
                className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-700 select-none dark:text-slate-300"
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={(e) => onChangeFillOptions({ [key]: e.target.checked })}
                  className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 dark:border-slate-600 dark:bg-slate-800"
                />
                <span className="truncate">
                  {targetPlatform === "bilibili" && key === "fillOriginal" ? "创作声明" : label}
                  {hint && <span className="ml-0.5 text-[9px] text-slate-400">{hint}</span>}
                </span>
              </label>
            );
          })}
        </div>
        {fillOptions.fillTags && rule.features.supportsHashtagsInDescription && (
          <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-slate-100 pt-2 dark:border-slate-800">
            <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
              #话题位置
            </span>
            <div className="flex rounded-lg border border-slate-200 p-0.5 text-[10px] dark:border-slate-700">
              <button
                type="button"
                onClick={() => onChangeFillOptions({ tagPlacement: "append_newline" })}
                className={`rounded-md px-2 py-0.5 font-medium transition ${
                  effectiveTagPlacement === "append_newline"
                    ? "bg-indigo-600 text-white"
                    : "text-slate-600 hover:text-slate-900 dark:text-slate-400"
                }`}
              >
                末尾换行追加
              </button>
              <button
                type="button"
                onClick={() => onChangeFillOptions({ tagPlacement: "append_inline" })}
                className={`rounded-md px-2 py-0.5 font-medium transition ${
                  effectiveTagPlacement === "append_inline"
                    ? "bg-indigo-600 text-white"
                    : "text-slate-600 hover:text-slate-900 dark:text-slate-400"
                }`}
              >
                末尾同行追加
              </button>
            </div>
          </div>
        )}

        {videoTooLarge && (
          <div className="mt-2 rounded-lg bg-amber-50 px-2 py-1 text-[10px] text-amber-700 dark:bg-amber-500/10 dark:text-amber-300">
            ⚠️ 当前视频体积（{videoSizeLabel}）超过 512MB 直传上限，请先点下方「{REVEAL_VIDEO_LABEL}」手动拖入上传；拖入后可直接点一键上传并智能填充，插件会自动等待传完再填表。
          </div>
        )}
      </section>

      {/* Primary Upload-First-Then-Fill CTA + Secondary Manual Controls */}
      <div className="space-y-2">
        {isTabMatched ? (
          <div className="space-y-1.5">
            <button
              type="button"
              disabled={isPipelineBusy || uploadingVideo}
              onClick={handleUploadAndFillClick}
              title="自动检测页面状态：未上传则先传视频并等待传完，已传完则直接智能填充资料"
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-indigo-600 via-violet-600 to-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-md shadow-indigo-500/20 transition hover:brightness-110 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isPipelineBusy ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span className="truncate">
                    {pipelineStatus?.stage === "uploading"
                      ? "正在上传视频…"
                      : pipelineStatus?.stage === "waiting_upload"
                        ? typeof pipelineStatus.uploadProgress === "number"
                          ? `等待上传完成 (${Math.round(pipelineStatus.uploadProgress)}%)…`
                          : "等待视频上传完成…"
                        : pipelineStatus?.stage === "waiting_chapters"
                          ? "等待章节入口解锁…"
                          : `智能填充中 (${steps.length})…`}
                  </span>
                </>
              ) : (
                <>
                  <Sparkles className="h-4 w-4" />
                  <span>一键上传并智能填充 · {rule.shortName}</span>
                </>
              )}
            </button>

            {/* Secondary manual granular buttons */}
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                disabled={uploadingVideo || isPipelineBusy || !hasVideoPath || videoTooLarge}
                onClick={handleUploadVideoClick}
                title={
                  !hasVideoPath
                    ? "该作品未绑定本地视频路径"
                    : videoTooLarge
                      ? `超过 512MB 请点下方「${REVEAL_VIDEO_LABEL}」拖入`
                      : "仅注入上传视频文件，不自动等待或填充"
                }
                className="flex items-center justify-center gap-1.5 rounded-xl border border-sky-200 bg-sky-50/80 px-2.5 py-1.5 text-[11px] font-medium text-sky-800 transition hover:bg-sky-100 disabled:cursor-not-allowed disabled:opacity-55 dark:border-sky-500/35 dark:bg-sky-500/10 dark:text-sky-200 dark:hover:bg-sky-500/20"
              >
                {uploadingVideo ? (
                  <>
                    <Loader2 className="h-3 w-3 animate-spin" />
                    <span>注入视频中…</span>
                  </>
                ) : (
                  <>
                    <Upload className="h-3 w-3" />
                    <span className="truncate">
                      仅上传视频{videoSizeLabel ? ` (${videoSizeLabel})` : ""}
                    </span>
                  </>
                )}
              </button>

              <button
                type="button"
                disabled={isPipelineBusy || uploadingVideo}
                onClick={() => void onExecuteFill(effectiveWork, targetPlatform)}
                title="跳过视频上传检测，直接立即填充当前页面表单资料"
                className="flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 transition hover:border-indigo-300 hover:text-indigo-600 disabled:cursor-not-allowed disabled:opacity-55 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-indigo-500/40 dark:hover:text-indigo-300"
              >
                <Sparkles className="h-3 w-3 text-indigo-500" />
                <span>仅填充资料</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-2.5 dark:border-indigo-500/30 dark:bg-indigo-500/10">
            <p className="text-[11px] text-indigo-800 dark:text-indigo-200">
              当前标签页不是 <strong>{rule.shortName}</strong> 创作页面，请先切换或打开上传页：
            </p>
            <button
              type="button"
              onClick={handleOpenTargetPlatform}
              className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-indigo-500"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              <span>打开 {rule.shortName} 上传页</span>
            </button>
          </div>
        )}

        {/* Live Upload / Wait Progress Banner with Skip-Wait & Cancel Controls (visible even after tab switch or panel reopen) */}
        {isPipelineActive && pipelineStatus && (
          <div className="rounded-xl border border-indigo-200 bg-indigo-50/80 p-2.5 text-xs dark:border-indigo-500/30 dark:bg-indigo-950/50">
            <div className="flex items-start justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5 font-medium text-indigo-800 dark:text-indigo-200">
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-indigo-500" />
                <span className="break-words text-[11px]">
                  {pipelineStatus.tabId !== activeTab.tabId
                    ? `[${PLATFORM_RULES[pipelineStatus.platform].shortName}] ${pipelineStatus.message}`
                    : pipelineStatus.message}
                </span>
              </div>
              {typeof pipelineStatus.uploadProgress === "number" && (
                <span className="shrink-0 font-mono text-[11px] font-semibold text-indigo-600 dark:text-indigo-300">
                  {Math.round(pipelineStatus.uploadProgress)}%
                </span>
              )}
            </div>

            {typeof pipelineStatus.uploadProgress === "number" && (
              <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-indigo-200/70 dark:bg-indigo-900/80">
                <div
                  className="h-full rounded-full bg-indigo-600 transition-all duration-300 dark:bg-indigo-400"
                  style={{
                    width: `${Math.max(2, Math.min(100, pipelineStatus.uploadProgress))}%`,
                  }}
                />
              </div>
            )}

            <div className="mt-2 flex items-center justify-end gap-1.5">
              {pipelineStatus.canSkipWait && (
                <button
                  type="button"
                  onClick={() => void onSkipUploadWait()}
                  className="inline-flex items-center gap-1 rounded-lg border border-indigo-300 bg-white px-2 py-1 text-[10.5px] font-medium text-indigo-700 transition hover:bg-indigo-50 dark:border-indigo-500/40 dark:bg-slate-900 dark:text-indigo-300 dark:hover:bg-indigo-500/15"
                >
                  <FastForward className="h-3 w-3" />
                  <span>跳过等待立即填充</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => void onCancelUploadAndFill()}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[10.5px] font-medium text-slate-600 transition hover:border-rose-300 hover:text-rose-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:border-rose-500/40 dark:hover:text-rose-400"
              >
                <X className="h-3 w-3" />
                <span>取消</span>
              </button>
            </div>
          </div>
        )}

        <p className="text-center text-[10px] text-slate-400">
          {targetPlatform === "bilibili"
            ? "自动上传时预填标题、简介和标签，传完复核并补全 · 不自动投稿"
            : "自动先上传视频，待上传完成再填写封面/标题/标签/章节 · 绝不自动点击发布"}
        </p>

        {/* Secondary CTAs */}
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={handleRevealVideo}
            className="flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-[11px] font-medium text-slate-700 transition hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <FolderOpen className="h-3.5 w-3.5 text-amber-500" />
            <span>{REVEAL_VIDEO_LABEL}</span>
          </button>

          <button
            type="button"
            onClick={handleOpenPendingPlatforms}
            className="flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-[11px] font-medium text-slate-700 transition hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <Layers className="h-3.5 w-3.5 text-indigo-500" />
            <span>打开所有待发平台</span>
          </button>
        </div>

        <button
          type="button"
          disabled={markingPublished}
          onClick={handleMarkPublished}
          className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700 transition hover:bg-emerald-100 disabled:opacity-50 dark:border-emerald-800/60 dark:bg-emerald-500/10 dark:text-emerald-300 dark:hover:bg-emerald-500/20"
        >
          {markingPublished ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <CheckCircle2 className="h-3.5 w-3.5" />
          )}
          <span>标记「{rule.shortName}」已发布并回写链接</span>
        </button>
      </div>

      {/* Live Step-by-Step Execution Log */}
      <StepLogPanel
        running={isPipelineBusy || uploadingVideo}
        runningLabel={
          uploadingVideo
            ? "正在上传视频文件..."
            : (pipelineStatus?.message ?? "正在执行智能填充...")
        }
        uploadProgress={pipelineStatus?.uploadProgress ?? null}
        steps={steps}
        report={lastReport}
        warnings={lastWarnings}
      />

      {/* Collapsible DOM Diagnostic Probe */}
      <DiagnosticProbe tabId={activeTab.tabId} platform={targetPlatform} />
    </div>
  );
};
