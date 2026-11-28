import React from 'react';
import {
  Monitor,
  Sun,
  Moon,
  Keyboard,
  AppWindow,
  Check,
  Palette,
} from 'lucide-react';
import { AppSettings, ThemePreference } from '@creatorflow/shared';
import { Switch } from '../../components/ui/Switch';

interface GeneralSectionProps {
  draft: AppSettings;
  themeMode: ThemePreference;
  onSelectTheme: (next: ThemePreference) => void;
  onUpdateDraft: (updater: (prev: AppSettings) => AppSettings) => void;
}

const THEME_OPTIONS: Array<{
  id: ThemePreference;
  label: string;
  desc: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    id: 'system',
    label: '跟随系统',
    desc: '自动同步 macOS 外观深浅切换',
    icon: Monitor,
  },
  {
    id: 'light',
    label: '浅色模式',
    desc: '明亮通透，适合日间创作与排版',
    icon: Sun,
  },
  {
    id: 'dark',
    label: '深色模式',
    desc: '护眼低眩光，专注夜间剪辑与发布',
    icon: Moon,
  },
];

const SHORTCUTS = [
  { keys: ['⌘', 'N'], win: 'Ctrl + N', label: '新建视频作品', desc: '全局快速唤起新建作品弹窗' },
  { keys: ['⌘', 'S'], win: 'Ctrl + S', label: '保存当前更改', desc: '在作品编辑器或设置页立即保存' },
  { keys: ['⌘', 'K'], win: 'Ctrl + K', label: '全局快速检索', desc: '搜索作品标题、标签或执行快捷命令' },
  { keys: ['⌘', ','], win: 'Ctrl + ,', label: '打开设置中心', desc: '从任意页面直达系统设置' },
];

export function GeneralSection({
  draft,
  themeMode,
  onSelectTheme,
  onUpdateDraft,
}: GeneralSectionProps) {
  return (
    <div className="space-y-5">
      {/* Appearance Theme */}
      <section className="cf-card p-5 space-y-4">
        <div className="flex items-start gap-3">
          <div className="h-9 w-9 rounded-xl bg-accent-soft text-accent flex items-center justify-center shrink-0">
            <Palette className="h-5 w-5" />
          </div>
          <div>
            <h3 className="text-[14.5px] font-semibold text-ink">外观与主题</h3>
            <p className="text-[12px] text-ink-muted mt-0.5">
              选择桌面工作台的界面外观，切换后立即生效并同步持久化至本地配置
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {THEME_OPTIONS.map((opt) => {
            const Icon = opt.icon;
            const selected = themeMode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => onSelectTheme(opt.id)}
                className={`group relative rounded-xl border p-3.5 text-left transition-all ${
                  selected
                    ? 'border-accent bg-accent-soft/60 ring-2 ring-accent/20 shadow-sm'
                    : 'border-line bg-subtle/25 hover:border-line-strong hover:bg-subtle/50'
                }`}
              >
                {/* Mini Theme Preview Strip */}
                <div className="mb-3 h-14 rounded-lg border border-line overflow-hidden flex">
                  {opt.id === 'system' ? (
                    <>
                      <div className="w-1/2 bg-[#FAFAFA] p-1.5 flex flex-col justify-between border-r border-black/10">
                        <div className="flex gap-1">
                          <span className="h-1.5 w-1.5 rounded-full bg-rose-400" />
                          <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                          <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                        </div>
                        <div className="space-y-1">
                          <div className="h-1.5 w-10 rounded bg-slate-800/75" />
                          <div className="h-1.5 w-7 rounded bg-indigo-500/70" />
                        </div>
                      </div>
                      <div className="w-1/2 bg-[#111318] p-1.5 flex flex-col justify-between">
                        <div className="h-1.5 w-8 rounded bg-white/20" />
                        <div className="space-y-1">
                          <div className="h-1.5 w-10 rounded bg-white/60" />
                          <div className="h-1.5 w-6 rounded bg-indigo-400/80" />
                        </div>
                      </div>
                    </>
                  ) : opt.id === 'light' ? (
                    <div className="w-full bg-[#FAFAFA] p-2 flex gap-2">
                      <div className="w-8 rounded bg-[#ECEEF2] h-full" />
                      <div className="flex-1 space-y-1.5">
                        <div className="h-2 w-16 rounded bg-slate-800/80" />
                        <div className="h-1.5 w-full rounded bg-slate-300" />
                        <div className="h-2.5 w-12 rounded bg-[#5558E6]" />
                      </div>
                    </div>
                  ) : (
                    <div className="w-full bg-[#0D0E11] p-2 flex gap-2">
                      <div className="w-8 rounded bg-[#1A1D26] h-full" />
                      <div className="flex-1 space-y-1.5">
                        <div className="h-2 w-16 rounded bg-white/80" />
                        <div className="h-1.5 w-full rounded bg-white/15" />
                        <div className="h-2.5 w-12 rounded bg-[#6C72FF]" />
                      </div>
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-ink">
                    <Icon
                      className={`h-3.5 w-3.5 ${
                        selected ? 'text-accent' : 'text-ink-muted'
                      }`}
                    />
                    {opt.label}
                  </span>
                  {selected && (
                    <span className="h-4.5 w-4.5 rounded-full bg-accent text-white flex items-center justify-center p-0.5">
                      <Check className="h-3 w-3 stroke-[2.6]" />
                    </span>
                  )}
                </div>
                <p className="mt-1 text-[11.5px] text-ink-muted leading-snug">
                  {opt.desc}
                </p>
              </button>
            );
          })}
        </div>
      </section>

      {/* Window & Tray Behavior */}
      <section className="cf-card p-5 space-y-3.5">
        <div className="flex items-start gap-3">
          <div className="h-9 w-9 rounded-xl bg-emerald-500/15 text-emerald-500 flex items-center justify-center shrink-0">
            <AppWindow className="h-5 w-5" />
          </div>
          <div>
            <h3 className="text-[14.5px] font-semibold text-ink">
              托盘常驻与窗口行为
            </h3>
            <p className="text-[12px] text-ink-muted mt-0.5">
              保持 Rust 本地 API、WebSocket 同步和内嵌 MCP 服务在后台极低内存（&lt;25MB）持续待命
            </p>
          </div>
        </div>

        <div className="space-y-2.5">
          <div className="rounded-xl border border-line bg-subtle/35 px-4 py-3">
            <Switch
              checked={draft.autoOpenTray}
              onChange={(autoOpenTray) =>
                onUpdateDraft((prev) => ({ ...prev, autoOpenTray }))
              }
              label="系统托盘后台常驻"
              description="在 macOS 顶部菜单栏显示 CreatorFlow 托盘图标，随时快速唤醒或查看服务运行状态"
            />
          </div>

          <div className="rounded-xl border border-line bg-subtle/35 px-4 py-3">
            <Switch
              checked={draft.minimizeToTrayOnClose ?? true}
              onChange={(minimizeToTrayOnClose) =>
                onUpdateDraft((prev) => ({ ...prev, minimizeToTrayOnClose }))
              }
              label="关闭窗口时最小化到托盘"
              description="点击窗口关闭按钮时隐藏主界面而非退出进程，确保 Chrome 插件与 AI Agent 随时可连接本地服务"
            />
          </div>
        </div>
      </section>

      {/* Keyboard Shortcuts Reference */}
      <section className="cf-card p-5 space-y-4">
        <div className="flex items-start gap-3">
          <div className="h-9 w-9 rounded-xl bg-indigo-500/15 text-indigo-500 flex items-center justify-center shrink-0">
            <Keyboard className="h-5 w-5" />
          </div>
          <div>
            <h3 className="text-[14.5px] font-semibold text-ink">
              常用快捷键速览
            </h3>
            <p className="text-[12px] text-ink-muted mt-0.5">
              支持 macOS (<code className="font-mono">⌘</code>) 与 Windows/Linux (<code className="font-mono">Ctrl</code>) 标准组合键
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {SHORTCUTS.map((sc) => (
            <div
              key={sc.label}
              className="rounded-xl border border-line bg-subtle/30 px-3.5 py-2.5 flex items-center justify-between gap-3"
            >
              <div className="min-w-0">
                <div className="text-[13px] font-medium text-ink">
                  {sc.label}
                </div>
                <div className="text-[11px] text-ink-muted truncate">
                  {sc.desc}
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {sc.keys.map((k) => (
                  <kbd
                    key={k}
                    className="min-w-[24px] text-center rounded-md border border-line-strong bg-surface px-1.5 py-0.5 text-[11.5px] font-mono font-semibold text-ink shadow-sm"
                  >
                    {k}
                  </kbd>
                ))}
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
