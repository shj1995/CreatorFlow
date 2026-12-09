import {
  createDefaultExternalFieldMapping,
  PLATFORM_IDS,
  PLATFORM_RULES,
  revealVideoLabel,
  type Account,
  type CustomSelectorsMap,
  type ExternalFieldMapping,
  type FillOptions,
  type PlatformId,
  type TagPlacement,
} from "@creatorflow/shared";
import {
  CheckCircle2,
  Code2,
  Database,
  Download,
  Globe,
  Laptop,
  Loader2,
  Moon,
  RotateCcw,
  Save,
  Sliders,
  Sun,
  Terminal,
  Wifi,
  XCircle,
} from "lucide-react";
import React, { useEffect, useState } from "react";
import { CUSTOM_SELECTOR_FIELDS } from "../content/core/dom-engine";
import { sendBackgroundMessage, type HealthCheckResult } from "../shared/messages";
import {
  createDefaultExtensionSettings,
  getExtensionSettings,
  saveExtensionSettings,
  type ExtensionSettings,
  type ThemeMode,
} from "../shared/storage";
import { subscribeSystemTheme } from "../shared/theme";

const MAPPING_FIELDS: Array<{
  key: keyof ExternalFieldMapping;
  label: string;
  placeholder: string;
  required?: boolean;
}> = [
  { key: "listPath", label: "列表数组路径 (listPath)", placeholder: "data.items 或 items" },
  { key: "idField", label: "唯一 ID 字段", placeholder: "id" },
  { key: "titleField", label: "标题字段 *", placeholder: "title", required: true },
  { key: "shortTitleField", label: "短标题字段", placeholder: "shortTitle" },
  { key: "descriptionField", label: "简介正文字段", placeholder: "description" },
  { key: "tagsField", label: "标签字段（数组或逗号串）", placeholder: "tags" },
  { key: "isOriginalField", label: "原创标识字段", placeholder: "isOriginal" },
  { key: "videoPathField", label: "视频路径/URL 字段", placeholder: "videoPath" },
  { key: "coverFourByThreeField", label: "4:3 封面字段", placeholder: "coverFourByThree" },
  { key: "coverLandscapeField", label: "16:9 封面字段", placeholder: "coverLandscape" },
  { key: "coverPortraitField", label: "3:4 封面字段", placeholder: "coverPortrait" },
  { key: "chaptersField", label: "章节字段", placeholder: "chapters" },
  { key: "scheduledAtField", label: "定时发布字段 (ISO)", placeholder: "scheduledAt" },
  { key: "locationField", label: "地理位置字段", placeholder: "location" },
  { key: "collectionField", label: "合集字段", placeholder: "collection" },
  { key: "bilibiliCategoryField", label: "B站分区字段", placeholder: "bilibiliCategory" },
  { key: "bilibiliDynamicField", label: "B站粉丝动态字段", placeholder: "bilibiliDynamic" },
  {
    key: "channelsOriginalCategoryField",
    label: "视频号原创类型字段",
    placeholder: "channelsOriginalCategory",
  },
];

type BooleanFillOptionKey = Exclude<keyof FillOptions, "tagPlacement">;

const FILL_OPTION_LABELS: Array<{ key: BooleanFillOptionKey; label: string }> = [
  { key: "fillTitle", label: "自动填充标题 / 短标题" },
  { key: "fillDescription", label: "自动填充简介正文" },
  { key: "fillTags", label: "自动填充话题标签" },
  { key: "uploadCover", label: "自动注入封面图并处理裁剪弹窗" },
  { key: "fillOriginal", label: "自动勾选原创声明" },
  { key: "fillChapters", label: "自动填充章节 / 分段看点" },
  { key: "fillExtra", label: "自动填充平台专属项（分区/合集/POI/权限等）" },
  { key: "fillSchedule", label: "自动填充定时发布时间" },
];

export const OptionsApp: React.FC = () => {
  const [settings, setSettings] = useState<ExtensionSettings>(createDefaultExtensionSettings);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<HealthCheckResult | null>(null);
  const [syncingSelectors, setSyncingSelectors] = useState(false);
  const [localAccounts, setLocalAccounts] = useState<Account[]>([]);
  const [loadingAccounts, setLoadingAccounts] = useState(false);

  const loadLocalAccounts = async () => {
    setLoadingAccounts(true);
    try {
      const res = await sendBackgroundMessage({ type: "BG_LIST_ACCOUNTS" });
      if (res.ok) {
        setLocalAccounts(res.data);
      }
    } catch {
      // ignore if desktop server offline
    } finally {
      setLoadingAccounts(false);
    }
  };

  const [extraHeadersText, setExtraHeadersText] = useState("{}");
  const [extraHeadersError, setExtraHeadersError] = useState<string | null>(null);

  const [activePlatform, setActivePlatform] = useState<PlatformId>("bilibili");
  const [selectorEditMode, setSelectorEditMode] = useState<"form" | "json">("form");
  const [selectorJsonText, setSelectorJsonText] = useState("{}");
  const [selectorJsonError, setSelectorJsonError] = useState<string | null>(null);

  useEffect(() => {
    void getExtensionSettings().then((s) => {
      setSettings(s);
      setExtraHeadersText(JSON.stringify(s.externalApi.headers ?? {}, null, 2));
      setSelectorJsonText(JSON.stringify(s.customSelectors ?? {}, null, 2));
      setLoaded(true);
      if (s.mode === "local") {
        void loadLocalAccounts();
      }
    });
  }, []);

  useEffect(() => {
    return subscribeSystemTheme(settings.theme);
  }, [settings.theme]);

  const showNotice = (text: string) => {
    setSavedNotice(text);
    setTimeout(() => setSavedNotice(null), 3000);
  };

  const buildDraftForSave = (): ExtensionSettings | null => {
    let parsedHeaders: Record<string, string> = settings.externalApi.headers ?? {};
    if (settings.mode === "external") {
      try {
        const raw = extraHeadersText.trim() ? JSON.parse(extraHeadersText) : {};
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          setExtraHeadersError("自定义请求头必须是 JSON 对象");
          return null;
        }
        parsedHeaders = Object.fromEntries(
          Object.entries(raw).map(([k, v]) => [k, String(v)]),
        );
        setExtraHeadersError(null);
      } catch (err) {
        setExtraHeadersError(
          `请求头 JSON 解析失败: ${err instanceof Error ? err.message : String(err)}`,
        );
        return null;
      }
    }

    let parsedSelectors: CustomSelectorsMap = settings.customSelectors;
    if (selectorEditMode === "json") {
      try {
        const raw = selectorJsonText.trim() ? JSON.parse(selectorJsonText) : {};
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          setSelectorJsonError("选择器覆盖必须是按平台分组的 JSON 对象");
          return null;
        }
        parsedSelectors = raw as CustomSelectorsMap;
        setSelectorJsonError(null);
      } catch (err) {
        setSelectorJsonError(
          `选择器 JSON 解析失败: ${err instanceof Error ? err.message : String(err)}`,
        );
        return null;
      }
    }

    return {
      ...settings,
      externalApi: {
        ...settings.externalApi,
        enabled: settings.mode === "external",
        headers: parsedHeaders,
      },
      customSelectors: parsedSelectors,
    };
  };

  const handleSave = async () => {
    const draft = buildDraftForSave();
    if (!draft) return;
    setSaving(true);
    try {
      const saved = await saveExtensionSettings(draft);
      setSettings(saved);
      setSelectorJsonText(JSON.stringify(saved.customSelectors, null, 2));
      if (saved.mode === "local") {
        void sendBackgroundMessage({
          type: "BG_PUSH_LOCAL_SELECTORS",
          customSelectors: saved.customSelectors,
        }).catch(() => {
          // Best-effort sync to local desktop server
        });
      }
      showNotice("设置已保存并立即生效");
    } finally {
      setSaving(false);
    }
  };

  const handleTestConnection = async () => {
    const draft = buildDraftForSave();
    if (!draft) return;
    setTesting(true);
    setTestResult(null);
    try {
      const res = await sendBackgroundMessage({
        type: "BG_TEST_CONNECTION",
        settings: draft,
      });
      setTestResult(res);
    } catch (err) {
      setTestResult({
        ok: false,
        mode: draft.mode,
        latencyMs: 0,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSyncLocalSelectors = async () => {
    setSyncingSelectors(true);
    try {
      const res = await sendBackgroundMessage({
        type: "BG_SYNC_LOCAL_SELECTORS",
        forceApplyDefaults: true,
      });
      if (res.ok) {
        const syncedTagPlacement = res.data.publishingDefaults?.tagPlacement;
        setSettings((prev) => ({
          ...prev,
          customSelectors: res.data.customSelectors,
          ...(syncedTagPlacement
            ? {
                fillOptions: { ...prev.fillOptions, tagPlacement: syncedTagPlacement },
                tagPlacementOverridden: false,
              }
            : {}),
        }));
        setSelectorJsonText(JSON.stringify(res.data.customSelectors, null, 2));
        showNotice("已从本地桌面端同步自定义选择器与默认发布偏好");
      } else {
        showNotice(`同步失败: ${res.error}`);
      }
    } finally {
      setSyncingSelectors(false);
    }
  };

  const updateSelectorField = (platform: PlatformId, key: string, value: string) => {
    setSettings((prev) => {
      const currentPlat = { ...(prev.customSelectors[platform] ?? {}) };
      if (value.trim()) {
        currentPlat[key] = value;
      } else {
        delete currentPlat[key];
      }
      const nextMap: CustomSelectorsMap = {
        ...prev.customSelectors,
        [platform]: currentPlat,
      };
      setSelectorJsonText(JSON.stringify(nextMap, null, 2));
      return { ...prev, customSelectors: nextMap };
    });
  };

  const resetPlatformSelectors = (platform: PlatformId) => {
    setSettings((prev) => {
      const nextMap: CustomSelectorsMap = { ...prev.customSelectors };
      delete nextMap[platform];
      setSelectorJsonText(JSON.stringify(nextMap, null, 2));
      return { ...prev, customSelectors: nextMap };
    });
  };

  const switchSelectorMode = (mode: "form" | "json") => {
    if (mode === "json") {
      setSelectorJsonText(JSON.stringify(settings.customSelectors ?? {}, null, 2));
      setSelectorJsonError(null);
      setSelectorEditMode("json");
    } else {
      try {
        const parsed = selectorJsonText.trim() ? JSON.parse(selectorJsonText) : {};
        setSettings((prev) => ({ ...prev, customSelectors: parsed as CustomSelectorsMap }));
        setSelectorJsonError(null);
        setSelectorEditMode("form");
      } catch (err) {
        setSelectorJsonError(
          `无法切换回表单，JSON 格式有误: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  };

  if (!loaded) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 dark:bg-slate-950">
        <Loader2 className="h-6 w-6 animate-spin text-indigo-600" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 pb-16 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      {/* Header */}
      <header className="sticky top-0 z-20 border-b border-slate-200/80 bg-white/90 backdrop-blur dark:border-slate-800 dark:bg-slate-900/90">
        <div className="mx-auto flex max-w-4xl items-center justify-between px-6 py-4">
          <div className="flex items-center gap-3">
            <img
              src="./icons/icon-48.png"
              alt="CreatorFlow"
              className="h-9 w-9 rounded-xl shadow-sm"
            />
            <div>
              <h1 className="text-base font-bold tracking-tight text-slate-900 dark:text-white">
                CreatorFlow 创流 — 扩展设置
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                配置作品数据源（本地桌面端 / 外部 Web API）与 5 大平台 DOM 选择器热修复覆盖
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {savedNotice && (
              <span className="rounded-lg bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                {savedNotice}
              </span>
            )}
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-indigo-500 disabled:opacity-50"
            >
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              <span>保存全部设置</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto mt-6 max-w-4xl space-y-6 px-6">
        {/* Section 1: Data Source */}
        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Database className="h-4 w-4 text-indigo-500" />
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                1. 作品数据源模式
              </h2>
            </div>

            <button
              type="button"
              onClick={handleTestConnection}
              disabled={testing}
              className="flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-1.5 text-xs font-semibold text-slate-700 transition hover:border-indigo-400 hover:text-indigo-600 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              {testing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Wifi className="h-3.5 w-3.5" />
              )}
              <span>测试连接</span>
            </button>
          </div>

          {/* Mode selector */}
          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => setSettings((s) => ({ ...s, mode: "local" }))}
              className={`flex items-start gap-3 rounded-xl border p-4 text-left transition ${
                settings.mode === "local"
                  ? "border-indigo-500 bg-indigo-50/60 ring-2 ring-indigo-500/20 dark:border-indigo-400 dark:bg-indigo-500/10"
                  : "border-slate-200 hover:border-slate-300 dark:border-slate-800 dark:hover:border-slate-700"
              }`}
            >
              <Laptop className="mt-0.5 h-5 w-5 shrink-0 text-indigo-500" />
              <div>
                <div className="text-xs font-bold text-slate-900 dark:text-white">
                  本地 CreatorFlow 桌面端（推荐）
                </div>
                <p className="mt-1 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                  直连本机 Rust/SQLite 服务（默认 127.0.0.1:28650），支持双封面零拷贝中转、{revealVideoLabel()}与发布日志回写。
                </p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setSettings((s) => ({ ...s, mode: "external" }))}
              className={`flex items-start gap-3 rounded-xl border p-4 text-left transition ${
                settings.mode === "external"
                  ? "border-indigo-500 bg-indigo-50/60 ring-2 ring-indigo-500/20 dark:border-indigo-400 dark:bg-indigo-500/10"
                  : "border-slate-200 hover:border-slate-300 dark:border-slate-800 dark:hover:border-slate-700"
              }`}
            >
              <Globe className="mt-0.5 h-5 w-5 shrink-0 text-violet-500" />
              <div>
                <div className="text-xs font-bold text-slate-900 dark:text-white">
                  自定义外部 Web API
                </div>
                <p className="mt-1 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                  无需桌面端，直接接入团队 CMS / Notion / 飞书多维表格中转服务或任意 REST API，支持字段路径映射。
                </p>
              </div>
            </button>
          </div>

          {/* Connection test banner */}
          {testResult && (
            <div
              className={`mt-4 flex items-start gap-2.5 rounded-xl border p-3 text-xs ${
                testResult.ok
                  ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800/60 dark:bg-emerald-950/50 dark:text-emerald-200"
                  : "border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-800/60 dark:bg-rose-950/50 dark:text-rose-200"
              }`}
            >
              {testResult.ok ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" />
              ) : (
                <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-500" />
              )}
              <div>
                {testResult.ok ? (
                  testResult.mode === "local" ? (
                    <div>
                      <strong>连接成功！</strong> CreatorFlow v{testResult.health?.version}（延迟{" "}
                      {testResult.latencyMs}ms）· 共 {testResult.health?.worksCount ?? 0} 条作品 ·
                      FFmpeg: {testResult.health?.ffmpegAvailable ? "可用" : "未检测到"}
                    </div>
                  ) : (
                    <div>
                      <strong>外部 API 连接成功！</strong>（延迟 {testResult.latencyMs}ms）· 解析到{" "}
                      {testResult.externalCount ?? 0} 条作品
                      {testResult.externalSampleTitle
                        ? ` · 示例：「${testResult.externalSampleTitle}」`
                        : ""}
                    </div>
                  )
                ) : (
                  <div>
                    <strong>连接失败：</strong> {testResult.error}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Local Mode Fields */}
          {settings.mode === "local" ? (
            <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
                  本地 API 地址
                </label>
                <input
                  type="url"
                  value={settings.localApiUrl}
                  onChange={(e) =>
                    setSettings((s) => ({ ...s, localApiUrl: e.target.value }))
                  }
                  placeholder="http://127.0.0.1:28650"
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs focus:border-indigo-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:focus:bg-slate-900"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Bearer API Key（可选，桌面端未设置时留空）
                </label>
                <input
                  type="password"
                  value={settings.localApiKey}
                  onChange={(e) =>
                    setSettings((s) => ({ ...s, localApiKey: e.target.value }))
                  }
                  placeholder="留空表示免密访问本机 API"
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs focus:border-indigo-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:focus:bg-slate-900"
                />
              </div>

              {/* Multi-Account Binding & Background Queue Runner */}
              <div className="sm:col-span-2 rounded-xl border border-indigo-200/70 bg-indigo-50/40 p-4 dark:border-indigo-500/20 dark:bg-indigo-500/5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-bold text-slate-900 dark:text-white">
                      当前 Chrome 窗口绑定的账号工作区
                    </div>
                    <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                      每个独立 Chrome Profile 绑定一个账号后，侧边栏仅展示该账号作品，桌面端发布队列也只会调度到对应的 Chrome 窗口。
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void loadLocalAccounts()}
                    disabled={loadingAccounts}
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 transition hover:border-indigo-400 hover:text-indigo-600 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                  >
                    {loadingAccounts ? "刷新中..." : "刷新账号列表"}
                  </button>
                </div>

                <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-300">
                      绑定账号
                    </label>
                    <select
                      value={settings.accountId}
                      onChange={(e) => {
                        const nextId = e.target.value;
                        const matched = localAccounts.find((a) => a.id === nextId);
                        setSettings((s) => ({
                          ...s,
                          accountId: nextId,
                          accountName: matched?.name ?? s.accountName,
                        }));
                      }}
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                    >
                      {localAccounts.length === 0 ? (
                        <option value={settings.accountId}>
                          {settings.accountName} ({settings.accountId})
                        </option>
                      ) : (
                        <>
                          {!localAccounts.some((a) => a.id === settings.accountId) && (
                            <option value={settings.accountId}>
                              {settings.accountName} ({settings.accountId})
                            </option>
                          )}
                          {localAccounts.map((acc) => (
                            <option key={acc.id} value={acc.id}>
                              {acc.name} ({acc.id})
                            </option>
                          ))}
                        </>
                      )}
                    </select>
                  </div>

                  <div className="flex items-end">
                    <label className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-900">
                      <div>
                        <div className="text-xs font-medium text-slate-800 dark:text-slate-200">
                          接收桌面端自动发布队列
                        </div>
                        <div className="text-[10px] text-slate-500 dark:text-slate-400">
                          保持轻量 WebSocket 心跳以执行本账号队列任务
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        checked={settings.enableBackgroundRunner}
                        onChange={(e) =>
                          setSettings((s) => ({
                            ...s,
                            enableBackgroundRunner: e.target.checked,
                          }))
                        }
                        className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                      />
                    </label>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            /* External Mode Fields */
            <div className="mt-5 space-y-5">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
                    外部服务 Base URL
                  </label>
                  <input
                    type="url"
                    value={settings.externalApi.baseUrl}
                    onChange={(e) =>
                      setSettings((s) => ({
                        ...s,
                        externalApi: { ...s.externalApi, baseUrl: e.target.value },
                      }))
                    }
                    placeholder="https://api.example.com"
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs focus:border-indigo-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:focus:bg-slate-900"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
                    请求方法
                  </label>
                  <select
                    value={settings.externalApi.method ?? "GET"}
                    onChange={(e) =>
                      setSettings((s) => ({
                        ...s,
                        externalApi: {
                          ...s.externalApi,
                          method: e.target.value as "GET" | "POST",
                        },
                      }))
                    }
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs focus:border-indigo-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800"
                  >
                    <option value="GET">GET</option>
                    <option value="POST">POST</option>
                  </select>
                </div>

                <div className="sm:col-span-3">
                  <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
                    作品列表 Endpoint 路径
                  </label>
                  <input
                    type="text"
                    value={settings.externalApi.listEndpoint}
                    onChange={(e) =>
                      setSettings((s) => ({
                        ...s,
                        externalApi: { ...s.externalApi, listEndpoint: e.target.value },
                      }))
                    }
                    placeholder="/v1/works"
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs focus:border-indigo-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:focus:bg-slate-900"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
                    鉴权 Header 名称
                  </label>
                  <input
                    type="text"
                    value={settings.externalApi.authHeaderName ?? "Authorization"}
                    onChange={(e) =>
                      setSettings((s) => ({
                        ...s,
                        externalApi: { ...s.externalApi, authHeaderName: e.target.value },
                      }))
                    }
                    placeholder="Authorization"
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs focus:border-indigo-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:focus:bg-slate-900"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
                    鉴权 Header 值（如 Bearer xxx）
                  </label>
                  <input
                    type="password"
                    value={settings.externalApi.authHeaderValue ?? ""}
                    onChange={(e) =>
                      setSettings((s) => ({
                        ...s,
                        externalApi: { ...s.externalApi, authHeaderValue: e.target.value },
                      }))
                    }
                    placeholder="Bearer your-secret-token"
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs focus:border-indigo-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:focus:bg-slate-900"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
                  附加自定义 Headers（JSON）
                </label>
                <textarea
                  rows={2}
                  value={extraHeadersText}
                  onChange={(e) => setExtraHeadersText(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs focus:border-indigo-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:focus:bg-slate-900"
                />
                {extraHeadersError && (
                  <p className="mt-1 text-xs text-rose-500">{extraHeadersError}</p>
                )}
              </div>

              {/* Field Mapping */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-800/40">
                <div className="mb-3 flex items-center justify-between">
                  <div>
                    <h3 className="text-xs font-bold text-slate-800 dark:text-slate-100">
                      JSON 字段映射（支持点路径，如 data.items / meta.title）
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      将您的外部接口 JSON 结构无缝映射为 CreatorFlow 作品模型
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setSettings((s) => ({
                        ...s,
                        externalApi: {
                          ...s.externalApi,
                          mapping: createDefaultExternalFieldMapping(),
                        },
                      }))
                    }
                    className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                  >
                    <RotateCcw className="h-3 w-3" />
                    恢复默认映射
                  </button>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {MAPPING_FIELDS.map((field) => (
                    <div key={field.key}>
                      <label className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-300">
                        {field.label}
                      </label>
                      <input
                        type="text"
                        value={settings.externalApi.mapping[field.key] ?? ""}
                        onChange={(e) =>
                          setSettings((s) => ({
                            ...s,
                            externalApi: {
                              ...s.externalApi,
                              mapping: {
                                ...s.externalApi.mapping,
                                [field.key]: e.target.value,
                              },
                            },
                          }))
                        }
                        placeholder={field.placeholder}
                        className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                      />
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </section>

        {/* Section 2: Custom CSS Selector Overrides */}
        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <Terminal className="h-4 w-4 text-indigo-500" />
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                  2. 各平台自定义 CSS 选择器热修复覆盖
                </h2>
              </div>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                如果某个平台前端改版导致自动填充找不到输入框，可在此填写新的 CSS 选择器（支持多行回退），无需重新打包扩展。
              </p>
            </div>

            <div className="flex items-center gap-2">
              {settings.mode === "local" && (
                <button
                  type="button"
                  onClick={handleSyncLocalSelectors}
                  disabled={syncingSelectors}
                  className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  {syncingSelectors ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Download className="h-3.5 w-3.5" />
                  )}
                  <span>从桌面端同步</span>
                </button>
              )}

              <div className="flex rounded-lg border border-slate-200 p-0.5 dark:border-slate-700">
                <button
                  type="button"
                  onClick={() => switchSelectorMode("form")}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                    selectorEditMode === "form"
                      ? "bg-indigo-600 text-white"
                      : "text-slate-600 hover:text-slate-900 dark:text-slate-400"
                  }`}
                >
                  表单模式
                </button>
                <button
                  type="button"
                  onClick={() => switchSelectorMode("json")}
                  className={`flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition ${
                    selectorEditMode === "json"
                      ? "bg-indigo-600 text-white"
                      : "text-slate-600 hover:text-slate-900 dark:text-slate-400"
                  }`}
                >
                  <Code2 className="h-3 w-3" />
                  JSON 模式
                </button>
              </div>
            </div>
          </div>

          {selectorJsonError && (
            <div className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-600 dark:bg-rose-950/50 dark:text-rose-300">
              {selectorJsonError}
            </div>
          )}

          {selectorEditMode === "form" ? (
            <div className="mt-4">
              {/* Platform tabs */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3 dark:border-slate-800">
                <div className="flex flex-wrap gap-1.5">
                  {PLATFORM_IDS.map((pid) => {
                    const rule = PLATFORM_RULES[pid];
                    const active = pid === activePlatform;
                    const overrideCount = Object.values(
                      settings.customSelectors[pid] ?? {},
                    ).filter((v) => v?.trim()).length;
                    return (
                      <button
                        key={pid}
                        type="button"
                        onClick={() => setActivePlatform(pid)}
                        className={`flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
                          active
                            ? "bg-indigo-600 text-white shadow-sm"
                            : "bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
                        }`}
                      >
                        <span
                          className="flex h-4 w-4 items-center justify-center rounded-full text-[10px] font-bold text-white"
                          style={{ backgroundColor: rule.color }}
                        >
                          {rule.badgeChar}
                        </span>
                        <span>{rule.shortName}</span>
                        {overrideCount > 0 && (
                          <span className="rounded-full bg-white/25 px-1.5 text-[10px]">
                            {overrideCount}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>

                <button
                  type="button"
                  onClick={() => resetPlatformSelectors(activePlatform)}
                  className="flex items-center gap-1 text-xs text-slate-500 hover:text-rose-600 dark:text-slate-400"
                >
                  <RotateCcw className="h-3 w-3" />
                  清空 {PLATFORM_RULES[activePlatform].shortName} 覆盖
                </button>
              </div>

              <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                {CUSTOM_SELECTOR_FIELDS.map((field) => {
                  const val = settings.customSelectors[activePlatform]?.[field.key] ?? "";
                  return (
                    <div key={field.key}>
                      <label className="mb-1 flex items-center justify-between text-xs font-medium text-slate-700 dark:text-slate-300">
                        <span>{field.label}</span>
                        <code className="font-mono text-[10px] text-slate-400">
                          {field.key}
                        </code>
                      </label>
                      <input
                        type="text"
                        value={val}
                        onChange={(e) =>
                          updateSelectorField(activePlatform, field.key, e.target.value)
                        }
                        placeholder={`默认内置策略（例：${field.placeholder}）`}
                        className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs focus:border-indigo-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:focus:bg-slate-900"
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="mt-4">
              <textarea
                rows={14}
                value={selectorJsonText}
                onChange={(e) => setSelectorJsonText(e.target.value)}
                spellCheck={false}
                className="w-full rounded-xl border border-slate-200 bg-slate-950 p-4 font-mono text-xs leading-relaxed text-emerald-300 focus:border-indigo-500 focus:outline-none dark:border-slate-700"
              />
              <p className="mt-1.5 text-[11px] text-slate-400">
                格式示例：{"{ \"bilibili\": { \"title\": \"input.my-title\" }, \"douyin\": { \"tags\": \".tag-input\" } }"}
              </p>
            </div>
          )}
        </section>

        {/* Section 3: Default Fill Options & Appearance */}
        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center gap-2">
            <Sliders className="h-4 w-4 text-indigo-500" />
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">
              3. 默认填充步骤与外观主题
            </h2>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-6 md:grid-cols-2">
            <div className="space-y-2">
              <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                默认勾选的填充项
              </div>
              {FILL_OPTION_LABELS.map(({ key, label }) => (
                <label
                  key={key}
                  className="flex cursor-pointer items-center gap-2 text-xs text-slate-600 dark:text-slate-300"
                >
                  <input
                    type="checkbox"
                    checked={Boolean(settings.fillOptions[key])}
                    onChange={(e) =>
                      setSettings((s) => ({
                        ...s,
                        fillOptions: { ...s.fillOptions, [key]: e.target.checked },
                      }))
                    }
                    className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 dark:border-slate-600 dark:bg-slate-800"
                  />
                  <span>{label}</span>
                </label>
              ))}
            </div>

            <div className="space-y-5">
              <div>
                <div className="mb-2 text-xs font-semibold text-slate-700 dark:text-slate-300">
                  正文内 #话题 标签追加位置（小红书 / 抖音 / 视频号 / 快手）
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      {
                        key: "append_newline",
                        label: "正文末尾换行追加（推荐）",
                        desc: "在正文最底部另起一行追加 #话题",
                      },
                      {
                        key: "append_inline",
                        label: "正文末尾同行追加",
                        desc: "在正文末尾空一格后追加 #话题",
                      },
                    ] as Array<{ key: TagPlacement; label: string; desc: string }>
                  ).map(({ key, label, desc }) => {
                    const active = (settings.fillOptions.tagPlacement ?? "append_newline") === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() =>
                          setSettings((s) => ({
                            ...s,
                            fillOptions: { ...s.fillOptions, tagPlacement: key },
                            tagPlacementOverridden: true,
                          }))
                        }
                        className={`rounded-xl border p-3 text-left transition ${
                          active
                            ? "border-indigo-500 bg-indigo-50 text-indigo-700 dark:border-indigo-400 dark:bg-indigo-500/15 dark:text-indigo-300"
                            : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-800 dark:text-slate-300"
                        }`}
                      >
                        <div className="text-xs font-semibold">{label}</div>
                        <div className="mt-0.5 text-[10px] opacity-80">{desc}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <div className="mb-2 text-xs font-semibold text-slate-700 dark:text-slate-300">
                  侧边栏显示策略
                </div>
                <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700 transition hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-800/70 dark:text-slate-200 dark:hover:bg-slate-800">
                  <input
                    type="checkbox"
                    checked={settings.autoHideSidePanel}
                    onChange={(e) =>
                      setSettings((s) => ({
                        ...s,
                        autoHideSidePanel: e.target.checked,
                      }))
                    }
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 dark:border-slate-600 dark:bg-slate-800"
                  />
                  <div>
                    <div className="font-semibold">
                      仅在视频创作平台显示侧边栏（其他网站自动隐藏）
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                      开启后，切到 B站 / 抖音 / 小红书 / 微信视频号 / 快手 之外的标签页时侧边栏会自动收起；切回创作页时自动恢复。
                    </div>
                  </div>
                </label>
              </div>

              <div>
                <div className="mb-2 text-xs font-semibold text-slate-700 dark:text-slate-300">
                  侧边栏与设置页主题
                </div>
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      { key: "system", label: "跟随系统", icon: Laptop },
                      { key: "light", label: "浅色", icon: Sun },
                      { key: "dark", label: "深色", icon: Moon },
                    ] as Array<{ key: ThemeMode; label: string; icon: React.FC<{ className?: string }> }>
                  ).map(({ key, label, icon: Icon }) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setSettings((s) => ({ ...s, theme: key }))}
                      className={`flex flex-col items-center gap-1.5 rounded-xl border py-3 text-xs font-medium transition ${
                        settings.theme === key
                          ? "border-indigo-500 bg-indigo-50 text-indigo-700 dark:border-indigo-400 dark:bg-indigo-500/15 dark:text-indigo-300"
                          : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-800 dark:text-slate-300"
                      }`}
                    >
                      <Icon className="h-4 w-4" />
                      <span>{label}</span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
};
