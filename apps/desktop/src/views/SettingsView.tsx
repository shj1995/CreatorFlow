import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  SlidersHorizontal,
  HardDrive,
  Send,
  Bot,
  Server,
  Wrench,
  Info,
  Save,
  RotateCcw,
  Loader2,
  CheckCircle2,
} from 'lucide-react';
import { AppSettings, ThemePreference } from '@creatorflow/shared';
import { useApp } from '../context/AppContext';
import { useToast } from '../components/ui/Toast';
import { SettingsCategory } from './settings/types';
import { GeneralSection } from './settings/GeneralSection';
import { MediaLibrarySection } from './settings/MediaLibrarySection';
import { PublishingSection } from './settings/PublishingSection';
import { McpSection } from './settings/McpSection';
import {
  ApiAndExternalSection,
  ApiSubTab,
  HeaderRow,
} from './settings/ApiAndExternalSection';
import { SelectorsSection } from './settings/SelectorsSection';
import { AboutSection } from './settings/AboutSection';

interface SettingsViewProps {
  initialCategory?: SettingsCategory;
  themeMode: ThemePreference;
  onChangeTheme: (next: ThemePreference) => void;
  onOpenLogs: () => void;
}

const CATEGORIES: Array<{
  id: SettingsCategory;
  label: string;
  subtitle: string;
  icon: React.ComponentType<{ className?: string }>;
  group: 'app' | 'integration' | 'system';
  editable: boolean;
}> = [
  {
    id: 'general',
    label: '常规设置',
    subtitle: '外观主题、托盘后台常驻与全局快捷键',
    icon: SlidersHorizontal,
    group: 'app',
    editable: true,
  },
  {
    id: 'media',
    label: '媒体库与存储',
    subtitle: '默认托管目录、APFS 入库策略、归档结构与全量备份',
    icon: HardDrive,
    group: 'app',
    editable: true,
  },
  {
    id: 'publishing',
    label: '发布与平台默认',
    subtitle: '发布队列默认调度、话题标签插入位置、默认原创与 5 大平台能力总览',
    icon: Send,
    group: 'app',
    editable: true,
  },
  {
    id: 'mcp',
    label: 'AI / MCP 集成',
    subtitle: 'Streamable HTTP / Stdio 配置预设与在线工具诊断',
    icon: Bot,
    group: 'integration',
    editable: true,
  },
  {
    id: 'api',
    label: '本地 API 与外部源',
    subtitle: '本地服务端口、鉴权 Key、外部作品 API 同步与 OpenAPI 文档',
    icon: Server,
    group: 'integration',
    editable: true,
  },
  {
    id: 'selectors',
    label: '选择器热修复',
    subtitle: '5 大平台 × 17 项标准字段 CSS 选择器可视化热修复覆盖',
    icon: Wrench,
    group: 'integration',
    editable: true,
  },
  {
    id: 'about',
    label: '关于与诊断',
    subtitle: '应用版本、服务在线状态、ffmpeg 检测与本地数据路径',
    icon: Info,
    group: 'system',
    editable: false,
  },
];

const GROUP_LABELS: Record<'app' | 'integration' | 'system', string> = {
  app: '基础与工作流',
  integration: 'AI · API · 扩展集成',
  system: '系统与状态',
};

export function SettingsView({
  initialCategory = 'general',
  themeMode,
  onChangeTheme,
  onOpenLogs,
}: SettingsViewProps) {
  const { settings, apiOnline, saveSettings, refreshMediaStats } = useApp();
  const toast = useToast();

  const [activeCategory, setActiveCategory] =
    useState<SettingsCategory>(initialCategory);
  const [apiSubTab, setApiSubTab] = useState<ApiSubTab>('server');

  const [draft, setDraft] = useState<AppSettings>(settings);
  const [extraHeaders, setExtraHeaders] = useState<HeaderRow[]>([]);
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const [justSaved, setJustSaved] = useState(false);

  useEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty]);

  // Sync external navigation request into SettingsView
  useEffect(() => {
    setActiveCategory(initialCategory);
  }, [initialCategory]);

  // Sync backend settings into editable draft without clobbering unsaved edits (e.g. when toggling theme)
  useEffect(() => {
    if (!dirtyRef.current) {
      setDraft(settings);
      const hdrs = settings.externalApi?.headers ?? {};
      setExtraHeaders(
        Object.entries(hdrs).map(([key, value]) => ({ key, value })),
      );
    } else if (settings.theme) {
      setDraft((prev) =>
        prev.theme === settings.theme ? prev : { ...prev, theme: settings.theme },
      );
    }
  }, [settings]);

  // Refresh media stats when entering media / mcp / about tabs
  useEffect(() => {
    if (
      apiOnline &&
      (activeCategory === 'media' ||
        activeCategory === 'mcp' ||
        activeCategory === 'about')
    ) {
      refreshMediaStats();
    }
  }, [activeCategory, apiOnline, refreshMediaStats]);

  const updateDraft = useCallback(
    (updater: (prev: AppSettings) => AppSettings) => {
      setDraft((prev) => updater(prev));
      setDirty(true);
      setJustSaved(false);
    },
    [],
  );

  const handleChangeExtraHeaders: React.Dispatch<
    React.SetStateAction<HeaderRow[]>
  > = useCallback((action) => {
    setExtraHeaders(action);
    setDirty(true);
    setJustSaved(false);
  }, []);

  const buildSettingsPayload = useCallback((): AppSettings => {
    const headersObj: Record<string, string> = {};
    for (const row of extraHeaders) {
      if (row.key.trim()) {
        headersObj[row.key.trim()] = row.value;
      }
    }
    return {
      ...draft,
      externalApi: {
        ...draft.externalApi,
        headers: headersObj,
      },
    };
  }, [draft, extraHeaders]);

  const handleSave = useCallback(async () => {
    setSaving(true);
    try {
      const payload = buildSettingsPayload();
      const saved = await saveSettings(payload);
      setDraft(saved);
      const hdrs = saved.externalApi?.headers ?? {};
      setExtraHeaders(
        Object.entries(hdrs).map(([key, value]) => ({ key, value })),
      );
      setDirty(false);
      setJustSaved(true);
      toast.success('设置已保存');
      window.setTimeout(() => setJustSaved(false), 2200);
      if (activeCategory === 'media' || activeCategory === 'mcp') {
        refreshMediaStats();
      }
    } catch (err) {
      toast.error(
        '保存设置失败',
        err instanceof Error ? err.message : '请确认本地 API 服务在线',
      );
    } finally {
      setSaving(false);
    }
  }, [
    buildSettingsPayload,
    saveSettings,
    toast,
    activeCategory,
    refreshMediaStats,
  ]);

  const handleDiscard = () => {
    setDraft(settings);
    const hdrs = settings.externalApi?.headers ?? {};
    setExtraHeaders(
      Object.entries(hdrs).map(([key, value]) => ({ key, value })),
    );
    setDirty(false);
    toast.info('已还原未保存的更改');
  };

  // Cmd/Ctrl + S shortcut inside SettingsView
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (!saving && apiOnline) {
          handleSave();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleSave, saving, apiOnline]);

  // Immediate theme application + draft sync + persistence
  const handleSelectTheme = useCallback(
    (next: ThemePreference) => {
      setDraft((prev) => ({ ...prev, theme: next }));
      onChangeTheme(next);
    },
    [onChangeTheme],
  );

  const activeMeta = useMemo(
    () => CATEGORIES.find((c) => c.id === activeCategory) ?? CATEGORIES[0],
    [activeCategory],
  );

  const selectorOverrideCount = useMemo(() => {
    let total = 0;
    for (const map of Object.values(draft.customSelectors ?? {})) {
      if (!map) continue;
      total += Object.values(map).filter((v) => v && v.trim()).length;
    }
    return total;
  }, [draft.customSelectors]);

  const groups: Array<'app' | 'integration' | 'system'> = [
    'app',
    'integration',
    'system',
  ];

  return (
    <div className="flex h-full bg-canvas overflow-hidden">
      {/* Left Settings Category Sidebar */}
      <aside className="w-[228px] shrink-0 h-full border-r border-line bg-surface/45 flex flex-col select-none">
        <div className="px-4 pt-5 pb-3 border-b border-line">
          <h1 className="text-[16px] font-semibold tracking-tight text-ink">
            设置
          </h1>
          <p className="text-[11.5px] text-ink-muted mt-0.5">
            Preferences &amp; Integrations
          </p>
        </div>

        <nav className="flex-1 overflow-y-auto px-2.5 py-3 space-y-4">
          {groups.map((grp) => (
            <div key={grp} className="space-y-1">
              <div className="px-2.5 text-[10.5px] font-semibold uppercase tracking-wider text-ink-muted">
                {GROUP_LABELS[grp]}
              </div>
              <div className="space-y-0.5">
                {CATEGORIES.filter((c) => c.group === grp).map((cat) => {
                  const Icon = cat.icon;
                  const active = activeCategory === cat.id;
                  return (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => setActiveCategory(cat.id)}
                      className={`w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition-all duration-150 ${
                        active
                          ? 'bg-surface text-ink shadow-sm ring-1 ring-inset ring-line font-medium'
                          : 'text-ink-secondary hover:bg-subtle/75 hover:text-ink'
                      }`}
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <Icon
                          className={`h-4 w-4 shrink-0 ${
                            active ? 'text-accent' : 'text-ink-muted'
                          }`}
                        />
                        <span className="text-[13px] truncate">{cat.label}</span>
                      </span>
                      {cat.id === 'selectors' && selectorOverrideCount > 0 && (
                        <span className="rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400 px-1.5 py-0.5 text-[10px] font-mono font-semibold leading-none">
                          {selectorOverrideCount}
                        </span>
                      )}
                      {cat.id === 'mcp' && (draft.mcp?.httpEnabled ?? true) && (
                        <span
                          className="h-1.5 w-1.5 rounded-full bg-emerald-500 shrink-0"
                          title="MCP HTTP 已启用"
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>
      </aside>

      {/* Right Content Canvas */}
      <div className="flex-1 min-w-0 flex flex-col h-full overflow-hidden">
        {/* Sticky Category Header + Unified Save Controls */}
        <header className="shrink-0 px-6 py-4 border-b border-line bg-surface/75 backdrop-blur-md flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <h2 className="text-[17px] font-semibold tracking-tight text-ink">
                {activeMeta.label}
              </h2>
              {dirty && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 border border-amber-500/25 px-2 py-0.5 text-[11px] font-medium text-amber-600 dark:text-amber-400">
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                  未保存更改
                </span>
              )}
              {justSaved && !dirty && (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 border border-emerald-500/25 px-2 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                  <CheckCircle2 className="h-3 w-3" />
                  已保存
                </span>
              )}
            </div>
            <p className="text-[12px] text-ink-muted mt-0.5">
              {activeMeta.subtitle}
            </p>
          </div>

          {activeMeta.editable && (
            <div className="flex items-center gap-2 shrink-0">
              {dirty && (
                <button
                  type="button"
                  onClick={handleDiscard}
                  disabled={saving}
                  className="cf-btn-ghost text-[12px]"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  撤销更改
                </button>
              )}
              <button
                type="button"
                onClick={handleSave}
                disabled={saving || !apiOnline}
                className="cf-btn-primary text-[12.5px] px-3.5"
              >
                {saving ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                保存设置
                <kbd className="hidden sm:inline rounded bg-white/20 px-1 py-0.5 text-[10px] font-mono">
                  ⌘S
                </kbd>
              </button>
            </div>
          )}
        </header>

        {/* Scrollable Category Canvas */}
        <div className="flex-1 overflow-y-auto px-6 py-5">
          <div className="max-w-4xl cf-fade-in" key={activeCategory}>
            {activeCategory === 'general' && (
              <GeneralSection
                draft={draft}
                themeMode={themeMode}
                onSelectTheme={handleSelectTheme}
                onUpdateDraft={updateDraft}
              />
            )}

            {activeCategory === 'media' && (
              <MediaLibrarySection
                draft={draft}
                onUpdateDraft={updateDraft}
                onSaveSettings={handleSave}
              />
            )}

            {activeCategory === 'publishing' && (
              <PublishingSection draft={draft} onUpdateDraft={updateDraft} />
            )}

            {activeCategory === 'mcp' && (
              <McpSection
                draft={draft}
                onUpdateDraft={updateDraft}
                onSaveSettings={handleSave}
              />
            )}

            {activeCategory === 'api' && (
              <ApiAndExternalSection
                draft={draft}
                onUpdateDraft={updateDraft}
                extraHeaders={extraHeaders}
                onChangeExtraHeaders={handleChangeExtraHeaders}
                onSaveSettings={handleSave}
                buildSettingsPayload={buildSettingsPayload}
                saving={saving}
                initialSubTab={apiSubTab}
              />
            )}

            {activeCategory === 'selectors' && (
              <SelectorsSection
                customSelectors={draft.customSelectors ?? {}}
                onChange={(customSelectors) =>
                  updateDraft((prev) => ({ ...prev, customSelectors }))
                }
                onSave={handleSave}
                saving={saving}
                apiOnline={apiOnline}
              />
            )}

            {activeCategory === 'about' && (
              <AboutSection
                onOpenLogs={onOpenLogs}
                onOpenApiDocs={() => {
                  setApiSubTab('docs');
                  setActiveCategory('api');
                }}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
