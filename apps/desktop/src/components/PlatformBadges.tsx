import React from 'react';
import {
  PLATFORM_IDS,
  PLATFORM_RULES,
  PlatformId,
  PlatformPublishState,
  PublishStatus,
  WorkStatus,
} from '@creatorflow/shared';
import { Check, AlertCircle, Sparkles } from 'lucide-react';
import { formatDateTime } from '../lib/format';

export const WORK_STATUS_META: Record<
  WorkStatus,
  { label: string; badgeClass: string; dotClass: string }
> = {
  draft: {
    label: '草稿',
    badgeClass:
      'bg-zinc-500/10 text-zinc-600 dark:text-zinc-300 border-zinc-500/20',
    dotClass: 'bg-zinc-400',
  },
  ready: {
    label: '待发布',
    badgeClass:
      'bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/20',
    dotClass: 'bg-blue-500',
  },
  partial: {
    label: '部分已发',
    badgeClass:
      'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20',
    dotClass: 'bg-amber-500',
  },
  published: {
    label: '全部已发',
    badgeClass:
      'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20',
    dotClass: 'bg-emerald-500',
  },
};

export const PUBLISH_STATUS_META: Record<
  PublishStatus,
  { label: string; badgeClass: string }
> = {
  pending: {
    label: '待发布',
    badgeClass:
      'bg-zinc-500/10 text-zinc-600 dark:text-zinc-300 border-zinc-500/20',
  },
  filled: {
    label: '已填充待发',
    badgeClass:
      'bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/20',
  },
  published: {
    label: '已发布',
    badgeClass:
      'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20',
  },
  failed: {
    label: '填充失败',
    badgeClass:
      'bg-red-500/10 text-red-600 dark:text-red-400 border-red-500/20',
  },
};

export function WorkStatusBadge({ status }: { status: WorkStatus }) {
  const meta = WORK_STATUS_META[status] ?? WORK_STATUS_META.draft;
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium ${meta.badgeClass}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${meta.dotClass}`} />
      {meta.label}
    </span>
  );
}

export function PublishStatusBadge({ status }: { status: PublishStatus }) {
  const meta = PUBLISH_STATUS_META[status] ?? PUBLISH_STATUS_META.pending;
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${meta.badgeClass}`}
    >
      {meta.label}
    </span>
  );
}

interface PlatformPillProps {
  platform: PlatformId;
  state?: PlatformPublishState;
  size?: 'sm' | 'md';
  onClick?: (e: React.MouseEvent) => void;
}

export function PlatformPill({
  platform,
  state,
  size = 'sm',
  onClick,
}: PlatformPillProps) {
  const rule = PLATFORM_RULES[platform];
  const status: PublishStatus = state?.status ?? 'pending';

  const tooltipLines = [
    `${rule.shortName} · ${PUBLISH_STATUS_META[status].label}`,
  ];
  if (state?.publishedAt) {
    tooltipLines.push(`发布于 ${formatDateTime(state.publishedAt)}`);
  } else if (state?.lastFilledAt) {
    tooltipLines.push(`填充于 ${formatDateTime(state.lastFilledAt)}`);
  }
  if (state?.lastError) {
    tooltipLines.push(`错误: ${state.lastError}`);
  }

  const dim = size === 'sm' ? 'h-6 min-w-[24px] px-1.5 text-[11px]' : 'h-7 px-2 text-[12px]';

  let style: React.CSSProperties | undefined;
  let extraClass = '';

  if (status === 'published') {
    style = { backgroundColor: rule.color, color: '#ffffff', borderColor: rule.color };
  } else if (status === 'filled') {
    style = {
      backgroundColor: `${rule.color}1F`,
      color: rule.color,
      borderColor: `${rule.color}66`,
    };
  } else if (status === 'failed') {
    extraClass = 'bg-red-500/15 text-red-500 border-red-500/45';
  } else {
    extraClass = 'bg-subtle text-ink-muted border-line hover:border-line-strong';
  }

  return (
    <span
      title={tooltipLines.join('\n')}
      onClick={onClick}
      style={style}
      className={`inline-flex items-center justify-center gap-0.5 rounded-md border font-semibold transition-all duration-150 select-none ${dim} ${extraClass} ${
        onClick ? 'cursor-pointer hover:scale-105' : ''
      }`}
    >
      <span>{rule.badgeChar}</span>
      {status === 'published' && <Check className="h-2.5 w-2.5 stroke-[3]" />}
      {status === 'filled' && <Sparkles className="h-2.5 w-2.5" />}
      {status === 'failed' && <AlertCircle className="h-2.5 w-2.5" />}
    </span>
  );
}

export function PlatformStatusStrip({
  publishStates,
  onSelectPlatform,
}: {
  publishStates: Record<PlatformId, PlatformPublishState>;
  onSelectPlatform?: (platform: PlatformId) => void;
}) {
  return (
    <div className="flex items-center gap-1">
      {PLATFORM_IDS.map((pid) => (
        <PlatformPill
          key={pid}
          platform={pid}
          state={publishStates?.[pid]}
          onClick={
            onSelectPlatform
              ? (e) => {
                  e.stopPropagation();
                  onSelectPlatform(pid);
                }
              : undefined
          }
        />
      ))}
    </div>
  );
}
