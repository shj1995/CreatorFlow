import React, { useMemo, useState } from 'react';
import {
  Wrench,
  RotateCcw,
  Search,
  X,
  Code2,
  Sliders,
  Info,
  Save,
  Loader2,
  Check,
} from 'lucide-react';
import {
  CustomSelectorsMap,
  PLATFORM_IDS,
  PLATFORM_RULES,
  PlatformId,
} from '@creatorflow/shared';
import { CUSTOM_SELECTOR_FIELDS } from './types';
import { useToast } from '../../components/ui/Toast';

interface SelectorsSectionProps {
  customSelectors: CustomSelectorsMap;
  onChange: (next: CustomSelectorsMap) => void;
  onSave: () => Promise<void>;
  saving: boolean;
  apiOnline: boolean;
}

export function SelectorsSection({
  customSelectors,
  onChange,
  onSave,
  saving,
  apiOnline,
}: SelectorsSectionProps) {
  const toast = useToast();
  const [activePlatform, setActivePlatform] = useState<PlatformId>('bilibili');
  const [search, setSearch] = useState('');
  const [jsonMode, setJsonMode] = useState(false);
  const [jsonText, setJsonText] = useState('');
  const [jsonError, setJsonError] = useState<string | null>(null);

  const platformCounts = useMemo(() => {
    const map: Record<PlatformId, number> = {
      bilibili: 0,
      douyin: 0,
      xiaohongshu: 0,
      channels: 0,
      kuaishou: 0,
    };
    for (const pid of PLATFORM_IDS) {
      const entries = Object.values(customSelectors?.[pid] ?? {}).filter(
        (v) => typeof v === 'string' && v.trim().length > 0,
      );
      map[pid] = entries.length;
    }
    return map;
  }, [customSelectors]);

  const totalOverrides = useMemo(
    () => Object.values(platformCounts).reduce((a, b) => a + b, 0),
    [platformCounts],
  );

  const currentMap = customSelectors?.[activePlatform] ?? {};
  const rule = PLATFORM_RULES[activePlatform];

  const filteredFields = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return CUSTOM_SELECTOR_FIELDS;
    return CUSTOM_SELECTOR_FIELDS.filter(
      (f) =>
        f.key.toLowerCase().includes(q) ||
        f.label.toLowerCase().includes(q) ||
        f.placeholder.toLowerCase().includes(q),
    );
  }, [search]);

  const updateField = (fieldKey: string, value: string) => {
    const nextPlatformMap = { ...currentMap };
    if (value.trim() === '') {
      delete nextPlatformMap[fieldKey];
    } else {
      nextPlatformMap[fieldKey] = value;
    }
    const nextAll: CustomSelectorsMap = { ...customSelectors };
    if (Object.keys(nextPlatformMap).length === 0) {
      delete nextAll[activePlatform];
    } else {
      nextAll[activePlatform] = nextPlatformMap;
    }
    onChange(nextAll);
  };

  const handleResetPlatform = () => {
    if (platformCounts[activePlatform] === 0) return;
    const nextAll: CustomSelectorsMap = { ...customSelectors };
    delete nextAll[activePlatform];
    onChange(nextAll);
    toast.info(`已重置 ${rule.shortName} 的全部自定义选择器（请点击保存生效）`);
  };

  const toggleJsonMode = () => {
    if (!jsonMode) {
      setJsonText(JSON.stringify(customSelectors ?? {}, null, 2));
      setJsonError(null);
      setJsonMode(true);
    } else {
      setJsonMode(false);
    }
  };

  const applyJsonDraft = () => {
    try {
      const parsed = JSON.parse(jsonText);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setJsonError('JSON 根对象必须是平台键值映射（例如 {"bilibili": {...}}）');
        return;
      }
      onChange(parsed as CustomSelectorsMap);
      setJsonError(null);
      setJsonMode(false);
      toast.success('已应用 JSON 选择器草稿（请点击保存生效）');
    } catch (err) {
      setJsonError(
        err instanceof Error ? `JSON 解析失败：${err.message}` : 'JSON 格式无效',
      );
    }
  };

  return (
    <div className="space-y-5">
      {/* Intro Banner */}
      <section className="cf-card p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="h-9 w-9 rounded-xl bg-amber-500/15 text-amber-500 flex items-center justify-center shrink-0">
              <Wrench className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-[14.5px] font-semibold text-ink">
                  DOM 选择器热修复覆盖
                </h3>
                <span className="rounded-full bg-subtle border border-line px-2 py-0.5 text-[11px] font-mono tabular-nums text-ink-secondary">
                  已配置 {totalOverrides} 项
                </span>
              </div>
              <p className="text-[12px] text-ink-muted mt-0.5 leading-relaxed">
                当五大创作后台前端改版导致自动填充无法命中某个字段时，可在此覆盖对应 CSS 选择器（支持逗号分隔多个备选），无需等待插件发版即可立即修复。留空则使用内置多级智能定位规则。
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={toggleJsonMode}
              className="cf-btn-secondary text-[12px]"
            >
              {jsonMode ? (
                <>
                  <Sliders className="h-3.5 w-3.5" />
                  可视化表单
                </>
              ) : (
                <>
                  <Code2 className="h-3.5 w-3.5" />
                  原始 JSON
                </>
              )}
            </button>
            <button
              type="button"
              onClick={onSave}
              disabled={saving || !apiOnline}
              className="cf-btn-primary text-[12px]"
            >
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              保存选择器
            </button>
          </div>
        </div>

        <div className="rounded-xl border border-blue-500/20 bg-blue-500/10 px-3.5 py-2.5 flex items-start gap-2 text-[12px] text-blue-700 dark:text-blue-300">
          <Info className="h-4 w-4 shrink-0 mt-0.5" />
          <span>
            提示：在 Chrome 扩展侧边栏的「DOM 诊断探针」中可以一键检测当前创作者页面的元素并生成 CSS 选择器，保存后 Chrome 扩展会在同步或下次填充时自动拉取此配置。
          </span>
        </div>
      </section>

      {jsonMode ? (
        <section className="cf-card p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h4 className="text-[13.5px] font-semibold text-ink">
                自定义选择器 JSON（5 平台全量）
              </h4>
              <p className="text-[11.5px] text-ink-muted">
                格式：<code className="font-mono">{`{ "xiaohongshu": { "original": "...", "chapters": "..." } }`}</code>
              </p>
            </div>
            <button
              type="button"
              onClick={applyJsonDraft}
              className="cf-btn-primary text-[12px]"
            >
              <Check className="h-3.5 w-3.5" />
              应用 JSON 到表单
            </button>
          </div>
          {jsonError && (
            <div className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-[12px] text-red-500">
              {jsonError}
            </div>
          )}
          <textarea
            rows={16}
            value={jsonText}
            onChange={(e) => setJsonText(e.target.value)}
            className="cf-textarea font-mono text-[12px]"
            spellCheck={false}
          />
        </section>
      ) : (
        <section className="cf-card p-5 space-y-4">
          {/* 5-Platform Tab Switcher */}
          <div className="grid grid-cols-5 gap-1.5 rounded-xl border border-line bg-canvas p-1">
            {PLATFORM_IDS.map((pid) => {
              const pRule = PLATFORM_RULES[pid];
              const active = activePlatform === pid;
              const count = platformCounts[pid];
              return (
                <button
                  key={pid}
                  type="button"
                  onClick={() => setActivePlatform(pid)}
                  className={`flex items-center justify-center gap-1.5 rounded-lg py-2 px-2 text-[12.5px] font-medium transition-all ${
                    active
                      ? 'bg-surface text-ink shadow-sm ring-1 ring-inset ring-line'
                      : 'text-ink-secondary hover:text-ink hover:bg-subtle/60'
                  }`}
                >
                  <span
                    className="h-2 w-2 rounded-full shrink-0"
                    style={{ backgroundColor: pRule.color }}
                  />
                  <span className="truncate">{pRule.shortName}</span>
                  {count > 0 && (
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[10px] font-mono font-semibold leading-none ${
                        active
                          ? 'bg-accent-soft text-accent'
                          : 'bg-subtle text-ink-muted'
                      }`}
                    >
                      {count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Active Platform Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1">
            <div className="relative flex-1 min-w-[200px] max-w-sm">
              <Search className="h-3.5 w-3.5 text-ink-muted absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={`筛选 ${rule.shortName} 的 17 个标准字段...`}
                className="cf-input pl-8 py-1.5 text-[12.5px]"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-ink-muted hover:text-ink"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              <span className="text-[11.5px] text-ink-muted">
                {rule.name} · 已覆盖 {platformCounts[activePlatform]}/17 项
              </span>
              <button
                type="button"
                onClick={handleResetPlatform}
                disabled={platformCounts[activePlatform] === 0}
                className="cf-btn-danger py-1 px-2.5 text-[12px]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                重置 {rule.shortName}
              </button>
            </div>
          </div>

          {/* 17 Fields Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {filteredFields.map((field) => {
              const val = currentMap[field.key] ?? '';
              const hasValue = val.trim().length > 0;
              return (
                <div
                  key={field.key}
                  className={`rounded-xl border p-3 transition-colors ${
                    hasValue
                      ? 'border-accent/35 bg-accent-soft/40'
                      : 'border-line bg-subtle/25'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <label
                      htmlFor={`sel-${activePlatform}-${field.key}`}
                      className="text-[12.5px] font-medium text-ink truncate"
                    >
                      {field.label}
                    </label>
                    <span className="rounded bg-canvas border border-line px-1.5 py-0.5 text-[10.5px] font-mono text-ink-muted shrink-0">
                      {field.key}
                    </span>
                  </div>
                  <div className="relative">
                    <input
                      id={`sel-${activePlatform}-${field.key}`}
                      type="text"
                      value={val}
                      onChange={(e) => updateField(field.key, e.target.value)}
                      placeholder={field.placeholder}
                      className="cf-input pr-7 font-mono text-[12px]"
                    />
                    {hasValue && (
                      <button
                        type="button"
                        onClick={() => updateField(field.key, '')}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-ink-muted hover:text-red-500"
                        title="清除此字段覆盖"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
