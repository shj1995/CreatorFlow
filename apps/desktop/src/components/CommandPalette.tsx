import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Search,
  Film,
  Plus,
  Layers,
  CalendarClock,
  Settings,
  HardDrive,
  Bot,
  Sun,
  Moon,
  RefreshCw,
  CornerDownLeft,
  Rocket,
  Users,
} from 'lucide-react';
import { Work } from '@creatorflow/shared';
import { useApp } from '../context/AppContext';
import { PlatformStatusStrip, WorkStatusBadge } from './PlatformBadges';
import { NavSection } from './Sidebar';
import { SettingsCategory } from '../views/settings/types';

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onSelectWork: (work: Work) => void;
  onNavigate: (section: NavSection, settingsCategory?: SettingsCategory) => void;
  onCreateNew: () => void;
  resolvedDark: boolean;
  onToggleTheme: () => void;
}

type PaletteEntry =
  | { kind: 'work'; id: string; work: Work }
  | {
      kind: 'action';
      id: string;
      label: string;
      hint: string;
      icon: React.ComponentType<{ className?: string }>;
      run: () => void;
    };

export function CommandPalette({
  open,
  onClose,
  onSelectWork,
  onNavigate,
  onCreateNew,
  resolvedDark,
  onToggleTheme,
}: CommandPaletteProps) {
  const { works, refreshAll } = useApp();
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
      window.setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [open]);

  const entries = useMemo<PaletteEntry[]>(() => {
    const q = query.trim().toLowerCase();
    const matchedWorks = works
      .filter((w) => {
        if (!q) return true;
        return (
          w.common.title.toLowerCase().includes(q) ||
          w.common.shortTitle.toLowerCase().includes(q) ||
          w.common.tags.some((t) => t.toLowerCase().includes(q)) ||
          (w.notes ?? '').toLowerCase().includes(q)
        );
      })
      .slice(0, 8)
      .map<PaletteEntry>((work) => ({ kind: 'work', id: `work-${work.id}`, work }));

    const allActions: Extract<PaletteEntry, { kind: 'action' }>[] = [
      {
        kind: 'action',
        id: 'act-new',
        label: '新建作品',
        hint: '⌘N',
        icon: Plus,
        run: () => {
          onClose();
          onCreateNew();
        },
      },
      {
        kind: 'action',
        id: 'act-works',
        label: '前往：作品库',
        hint: 'Works',
        icon: Film,
        run: () => {
          onClose();
          onNavigate('works');
        },
      },
      {
        kind: 'action',
        id: 'act-queue',
        label: '前往：自动发布队列',
        hint: 'Queue',
        icon: Rocket,
        run: () => {
          onClose();
          onNavigate('queue');
        },
      },
      {
        kind: 'action',
        id: 'act-accounts',
        label: '前往：账号矩阵与 Chrome 环境',
        hint: 'Accounts',
        icon: Users,
        run: () => {
          onClose();
          onNavigate('accounts');
        },
      },
      {
        kind: 'action',
        id: 'act-templates',
        label: '前往：模板预设',
        hint: 'Templates',
        icon: Layers,
        run: () => {
          onClose();
          onNavigate('templates');
        },
      },
      {
        kind: 'action',
        id: 'act-logs',
        label: '前往：发布排期与填充日志',
        hint: 'Logs',
        icon: CalendarClock,
        run: () => {
          onClose();
          onNavigate('logs');
        },
      },
      {
        kind: 'action',
        id: 'act-settings',
        label: '前往：设置中心',
        hint: '⌘,',
        icon: Settings,
        run: () => {
          onClose();
          onNavigate('settings');
        },
      },
      {
        kind: 'action',
        id: 'act-settings-media',
        label: '设置：媒体库与存储管理',
        hint: 'Media Library',
        icon: HardDrive,
        run: () => {
          onClose();
          onNavigate('settings', 'media');
        },
      },
      {
        kind: 'action',
        id: 'act-settings-mcp',
        label: '设置：AI / MCP 集成与工具测试',
        hint: 'MCP',
        icon: Bot,
        run: () => {
          onClose();
          onNavigate('settings', 'mcp');
        },
      },
      {
        kind: 'action',
        id: 'act-theme',
        label: resolvedDark ? '切换到浅色模式' : '切换到深色模式',
        hint: 'Theme',
        icon: resolvedDark ? Sun : Moon,
        run: () => {
          onToggleTheme();
          onClose();
        },
      },
      {
        kind: 'action',
        id: 'act-refresh',
        label: '刷新所有本地数据',
        hint: 'Sync',
        icon: RefreshCw,
        run: () => {
          refreshAll();
          onClose();
        },
      },
    ];

    const actions: PaletteEntry[] = allActions.filter(
      (a) =>
        !q ||
        a.label.toLowerCase().includes(q) ||
        a.hint.toLowerCase().includes(q),
    );

    return [...matchedWorks, ...actions];
  }, [
    works,
    query,
    onClose,
    onCreateNew,
    onNavigate,
    resolvedDark,
    onToggleTheme,
    refreshAll,
  ]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  const executeEntry = (entry?: PaletteEntry) => {
    if (!entry) return;
    if (entry.kind === 'work') {
      onSelectWork(entry.work);
      onClose();
    } else {
      entry.run();
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[80] flex items-start justify-center pt-[12vh] px-4 bg-black/45 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="cf-fade-in w-full max-w-xl rounded-2xl border border-line bg-surface shadow-popover overflow-hidden">
        <div className="flex items-center gap-2.5 px-4 py-3 border-b border-line">
          <Search className="h-4 w-4 text-ink-muted shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActiveIndex((i) =>
                  entries.length ? (i + 1) % entries.length : 0,
                );
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveIndex((i) =>
                  entries.length ? (i - 1 + entries.length) % entries.length : 0,
                );
              } else if (e.key === 'Enter') {
                e.preventDefault();
                executeEntry(entries[activeIndex]);
              }
            }}
            placeholder="搜索作品标题、标签，或输入快捷操作..."
            className="w-full bg-transparent text-[14px] text-ink placeholder:text-ink-muted focus:outline-none"
          />
          <kbd className="rounded border border-line bg-canvas px-1.5 py-0.5 text-[10px] font-mono text-ink-muted">
            ESC
          </kbd>
        </div>

        <div className="max-h-[380px] overflow-y-auto p-2 space-y-0.5">
          {entries.length === 0 ? (
            <div className="py-10 text-center text-[13px] text-ink-muted">
              没有找到匹配的作品或命令
            </div>
          ) : (
            entries.map((entry, idx) => {
              const selected = idx === activeIndex;
              if (entry.kind === 'work') {
                return (
                  <button
                    key={entry.id}
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => executeEntry(entry)}
                    className={`w-full flex items-center justify-between gap-3 rounded-xl px-3 py-2 text-left transition-colors ${
                      selected
                        ? 'bg-accent-soft text-ink'
                        : 'hover:bg-subtle text-ink'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <Film className="h-3.5 w-3.5 text-accent shrink-0" />
                        <span className="text-[13px] font-medium truncate">
                          {entry.work.common.title || '未命名作品'}
                        </span>
                        <WorkStatusBadge status={entry.work.status} />
                      </div>
                      {entry.work.common.tags.length > 0 && (
                        <p className="mt-0.5 pl-5 text-[11.5px] text-ink-muted truncate">
                          {entry.work.common.tags.map((t) => `#${t}`).join(' ')}
                        </p>
                      )}
                    </div>
                    <PlatformStatusStrip
                      publishStates={entry.work.publishStates}
                    />
                  </button>
                );
              }

              const Icon = entry.icon;
              return (
                <button
                  key={entry.id}
                  type="button"
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => executeEntry(entry)}
                  className={`w-full flex items-center justify-between gap-3 rounded-xl px-3 py-2 text-left transition-colors ${
                    selected
                      ? 'bg-accent-soft text-ink'
                      : 'hover:bg-subtle text-ink-secondary'
                  }`}
                >
                  <span className="flex items-center gap-2.5 text-[13px]">
                    <Icon className="h-3.5 w-3.5 text-ink-muted" />
                    <span className="font-medium text-ink">{entry.label}</span>
                  </span>
                  <span className="flex items-center gap-1.5 text-[11px] font-mono text-ink-muted">
                    {entry.hint}
                    {selected && <CornerDownLeft className="h-3 w-3 text-accent" />}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
