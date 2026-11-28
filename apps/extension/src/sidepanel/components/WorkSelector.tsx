import {
  formatSecsToTimestamp,
  PLATFORM_IDS,
  PLATFORM_RULES,
  type PlatformId,
  type PublishStatus,
  type Work,
} from "@creatorflow/shared";
import {
  CalendarClock,
  ChevronRight,
  Film,
  ListTree,
  Search,
  Settings,
  WifiOff,
} from "lucide-react";
import React, { useMemo, useState } from "react";
import type { HealthCheckResult } from "../../shared/messages";

type FilterTab = "pending" | "all" | "published";

interface WorkSelectorProps {
  works: Work[];
  loading: boolean;
  error: string | null;
  health: HealthCheckResult | null;
  activePlatform: PlatformId | null;
  onSelectWork: (work: Work) => void;
  onRefresh: () => void;
  onOpenOptions: () => void;
}

function formatBytesShort(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)}GB`;
  return `${Math.round(bytes / (1024 * 1024))}MB`;
}

function getStatusDotStyle(status: PublishStatus, isActivePlatform: boolean): string {
  const ring = isActivePlatform ? " ring-2 ring-indigo-500 ring-offset-1 dark:ring-offset-slate-900" : "";
  switch (status) {
    case "published":
      return `bg-emerald-500 text-white${ring}`;
    case "filled":
      return `bg-amber-500 text-white${ring}`;
    case "failed":
      return `bg-rose-500 text-white${ring}`;
    default:
      return `bg-slate-200 text-slate-600 dark:bg-slate-700 dark:text-slate-300${ring}`;
  }
}

function getStatusLabel(status: PublishStatus): string {
  switch (status) {
    case "published":
      return "已发布";
    case "filled":
      return "已填充";
    case "failed":
      return "填充异常";
    default:
      return "待发布";
  }
}

export const WorkSelector: React.FC<WorkSelectorProps> = ({
  works,
  loading,
  error,
  health,
  activePlatform,
  onSelectWork,
  onRefresh,
  onOpenOptions,
}) => {
  const [query, setQuery] = useState("");
  const [filterTab, setFilterTab] = useState<FilterTab>("pending");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return works.filter((work) => {
      if (q) {
        const hit =
          work.common.title.toLowerCase().includes(q) ||
          work.common.shortTitle.toLowerCase().includes(q) ||
          work.common.tags.some((t) => t.toLowerCase().includes(q)) ||
          (work.common.video.fileName ?? "").toLowerCase().includes(q);
        if (!hit) return false;
      }

      if (filterTab === "pending") {
        if (activePlatform) {
          return work.publishStates[activePlatform]?.status !== "published";
        }
        return work.status !== "published";
      }
      if (filterTab === "published") {
        if (activePlatform) {
          return work.publishStates[activePlatform]?.status === "published";
        }
        return work.status === "published";
      }
      return true;
    });
  }, [works, query, filterTab, activePlatform]);

  const counts = useMemo(() => {
    const pending = works.filter((w) =>
      activePlatform
        ? w.publishStates[activePlatform]?.status !== "published"
        : w.status !== "published",
    ).length;
    const published = works.length - pending;
    return { pending, all: works.length, published };
  }, [works, activePlatform]);

  if (health && !health.ok && works.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center px-5 py-12 text-center">
        <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-rose-50 text-rose-500 dark:bg-rose-500/10 dark:text-rose-400">
          <WifiOff className="h-6 w-6" />
        </div>
        <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100">
          无法连接到作品数据源
        </h3>
        <p className="mt-1.5 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
          {health.error || error || "请确认 CreatorFlow 本地桌面端已启动（默认 127.0.0.1:28650），或在设置中配置外部 Web API。"}
        </p>
        <div className="mt-4 flex items-center gap-2">
          <button
            type="button"
            onClick={onRefresh}
            className="rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-medium text-white shadow-sm transition hover:bg-indigo-500"
          >
            重试连接
          </button>
          <button
            type="button"
            onClick={onOpenOptions}
            className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          >
            <Settings className="h-3.5 w-3.5" />
            <span>数据源设置</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2.5 p-3">
      {/* Search box */}
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索作品标题、标签或文件名..."
          className="w-full rounded-xl border border-slate-200 bg-white py-2 pl-8 pr-3 text-xs text-slate-800 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100"
        />
      </div>

      {/* Filter tabs */}
      <div className="grid grid-cols-3 gap-1 rounded-xl bg-slate-200/70 p-1 dark:bg-slate-800/80">
        {(
          [
            { key: "pending", label: activePlatform ? `${PLATFORM_RULES[activePlatform].shortName}待发` : "待发", count: counts.pending },
            { key: "all", label: "全部", count: counts.all },
            { key: "published", label: "已发", count: counts.published },
          ] as const
        ).map((tab) => {
          const active = filterTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => setFilterTab(tab.key)}
              className={`flex items-center justify-center gap-1 rounded-lg py-1.5 text-xs font-medium transition ${
                active
                  ? "bg-white text-indigo-600 shadow-sm dark:bg-slate-900 dark:text-indigo-400"
                  : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200"
              }`}
            >
              <span className="truncate">{tab.label}</span>
              <span
                className={`rounded-full px-1.5 text-[10px] ${
                  active
                    ? "bg-indigo-50 text-indigo-600 dark:bg-indigo-500/20 dark:text-indigo-300"
                    : "bg-slate-300/60 text-slate-600 dark:bg-slate-700 dark:text-slate-300"
                }`}
              >
                {tab.count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Error inline banner */}
      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-2 text-xs text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/50 dark:text-rose-300">
          {error}
        </div>
      )}

      {/* Works list */}
      {loading && works.length === 0 ? (
        <div className="space-y-2 py-2">
          {[1, 2, 3].map((i) => (
            <div
              key={i}
              className="h-24 animate-pulse rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
            />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white/60 px-4 py-10 text-center dark:border-slate-700 dark:bg-slate-900/40">
          <p className="text-xs font-medium text-slate-600 dark:text-slate-300">
            {query.trim() ? "没有匹配的作品" : "当前筛选下暂无作品"}
          </p>
          <p className="mt-1 text-[11px] text-slate-400">
            在 CreatorFlow 桌面端新建作品后，点击右上角刷新即可同步。
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.map((work) => {
            const videoMeta = work.common.video;
            const durationStr =
              videoMeta.durationSecs && videoMeta.durationSecs > 0
                ? formatSecsToTimestamp(videoMeta.durationSecs)
                : "";
            const sizeStr = formatBytesShort(videoMeta.sizeBytes);

            return (
              <button
                key={work.id}
                type="button"
                onClick={() => onSelectWork(work)}
                className="group flex w-full flex-col gap-2 rounded-xl border border-slate-200/90 bg-white p-3 text-left shadow-sm transition hover:border-indigo-400 hover:shadow-md dark:border-slate-800 dark:bg-slate-900 dark:hover:border-indigo-500/70"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <h3 className="line-clamp-2 text-[13px] font-semibold leading-snug text-slate-800 group-hover:text-indigo-600 dark:text-slate-100 dark:group-hover:text-indigo-400">
                      {work.common.title || "未命名作品"}
                    </h3>
                  </div>
                  <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-slate-300 transition group-hover:translate-x-0.5 group-hover:text-indigo-500 dark:text-slate-600" />
                </div>

                {/* Metadata badges */}
                <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                  {(videoMeta.fileName || durationStr || sizeStr) && (
                    <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-1.5 py-0.5 dark:bg-slate-800">
                      <Film className="h-3 w-3 text-slate-400" />
                      <span className="max-w-[130px] truncate">
                        {videoMeta.fileName || "已绑定视频"}
                      </span>
                      {durationStr && <span>· {durationStr}</span>}
                      {sizeStr && <span>· {sizeStr}</span>}
                    </span>
                  )}
                  {work.common.chapters.length > 0 && (
                    <span className="inline-flex items-center gap-0.5 rounded-md bg-indigo-50 px-1.5 py-0.5 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300">
                      <ListTree className="h-3 w-3" />
                      {work.common.chapters.length} 章节
                    </span>
                  )}
                  {work.common.scheduledAt && (
                    <span className="inline-flex items-center gap-0.5 rounded-md bg-amber-50 px-1.5 py-0.5 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300">
                      <CalendarClock className="h-3 w-3" />
                      定时
                    </span>
                  )}
                </div>

                {/* Tags + 5-platform status dots */}
                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <div className="flex min-w-0 flex-wrap items-center gap-1">
                    {work.common.tags.slice(0, 3).map((tag) => (
                      <span
                        key={tag}
                        className="max-w-[72px] truncate rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                      >
                        #{tag}
                      </span>
                    ))}
                    {work.common.tags.length > 3 && (
                      <span className="text-[10px] text-slate-400">
                        +{work.common.tags.length - 3}
                      </span>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    {PLATFORM_IDS.map((pid) => {
                      const state = work.publishStates[pid]?.status ?? "pending";
                      const rule = PLATFORM_RULES[pid];
                      return (
                        <span
                          key={pid}
                          title={`${rule.shortName}: ${getStatusLabel(state)}`}
                          className={`flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-bold transition ${getStatusDotStyle(
                            state,
                            pid === activePlatform,
                          )}`}
                        >
                          {rule.badgeChar}
                        </span>
                      );
                    })}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
