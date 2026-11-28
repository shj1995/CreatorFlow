import React, { useEffect, useMemo, useState } from 'react';
import {
  Server,
  Globe2,
  BookOpen,
  HeartPulse,
  Copy,
  Check,
  Save,
  Eye,
  EyeOff,
  RefreshCw,
  KeyRound,
  Plus,
  Trash2,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  Terminal,
  Code2,
} from 'lucide-react';
import {
  AppSettings,
  ExternalFieldMapping,
  SyncExternalResponse,
  createDefaultExternalFieldMapping,
} from '@creatorflow/shared';
import { useApp } from '../../context/AppContext';
import { useToast } from '../../components/ui/Toast';
import { Switch } from '../../components/ui/Switch';
import { copyToClipboard } from '../../lib/runtime';
import { formatUptime } from '../../lib/format';

export type ApiSubTab = 'server' | 'external' | 'docs';

export interface HeaderRow {
  key: string;
  value: string;
}

interface ParsedEndpoint {
  method: string;
  path: string;
  summary: string;
  description?: string;
  tag?: string;
}

const MAPPING_FIELDS: Array<{
  key: keyof ExternalFieldMapping;
  label: string;
  placeholder: string;
}> = [
  {
    key: 'listPath',
    label: '数据列表路径 (listPath)',
    placeholder: 'data.items (顶层数组则留空)',
  },
  { key: 'idField', label: '外部唯一 ID (idField)', placeholder: 'id' },
  { key: 'titleField', label: '主标题 (titleField) *', placeholder: 'title' },
  {
    key: 'shortTitleField',
    label: '短标题 (shortTitleField)',
    placeholder: 'shortTitle',
  },
  {
    key: 'descriptionField',
    label: '简介正文 (descriptionField)',
    placeholder: 'description',
  },
  {
    key: 'tagsField',
    label: '标签数组/字符串 (tagsField)',
    placeholder: 'tags',
  },
  {
    key: 'isOriginalField',
    label: '原创标识 (isOriginalField)',
    placeholder: 'isOriginal',
  },
  {
    key: 'videoPathField',
    label: '视频路径 (videoPathField)',
    placeholder: 'video.localPath 或 videoPath',
  },
  {
    key: 'coverFourByThreeField',
    label: '4:3 封面 (coverFourByThreeField)',
    placeholder: 'covers.fourByThree',
  },
  {
    key: 'coverLandscapeField',
    label: '16:9 封面 (coverLandscapeField)',
    placeholder: 'covers.landscape',
  },
  {
    key: 'coverPortraitField',
    label: '3:4 封面 (coverPortraitField)',
    placeholder: 'covers.portrait',
  },
  {
    key: 'chaptersField',
    label: '章节数据 (chaptersField)',
    placeholder: 'chapters',
  },
  {
    key: 'scheduledAtField',
    label: '定时发布 (scheduledAtField)',
    placeholder: 'scheduledAt',
  },
  {
    key: 'locationField',
    label: '地理位置 (locationField)',
    placeholder: 'location',
  },
  { key: 'notesField', label: '内部备注 (notesField)', placeholder: 'notes' },
  {
    key: 'bilibiliCategoryField',
    label: 'B站分区 (bilibiliCategoryField)',
    placeholder: 'bilibili.category',
  },
  {
    key: 'bilibiliDynamicField',
    label: 'B站动态 (bilibiliDynamicField)',
    placeholder: 'bilibili.dynamic',
  },
  {
    key: 'channelsOriginalCategoryField',
    label: '视频号原创分类',
    placeholder: 'channels.originalCategory',
  },
  {
    key: 'collectionField',
    label: '默认合集 (collectionField)',
    placeholder: 'collection',
  },
];

interface ApiAndExternalSectionProps {
  draft: AppSettings;
  onUpdateDraft: (updater: (prev: AppSettings) => AppSettings) => void;
  extraHeaders: HeaderRow[];
  onChangeExtraHeaders: React.Dispatch<React.SetStateAction<HeaderRow[]>>;
  onSaveSettings: () => Promise<void>;
  buildSettingsPayload: () => AppSettings;
  saving: boolean;
  initialSubTab?: ApiSubTab;
}

export function ApiAndExternalSection({
  draft,
  onUpdateDraft,
  extraHeaders,
  onChangeExtraHeaders,
  onSaveSettings,
  buildSettingsPayload,
  saving,
  initialSubTab = 'server',
}: ApiAndExternalSectionProps) {
  const {
    client,
    connection,
    updateConnection,
    apiOnline,
    wsConnected,
    health,
    healthLatencyMs,
    refreshHealth,
    refreshAll,
    saveSettings,
    syncExternal,
  } = useApp();
  const toast = useToast();

  const [subTab, setSubTab] = useState<ApiSubTab>(initialSubTab);

  // Sync subTab if parent asks specifically for e.g. 'docs'
  useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab]);

  // Local client connection state
  const [connUrl, setConnUrl] = useState(connection.baseUrl);
  const [connKey, setConnKey] = useState(connection.apiKey);
  const [showApiKey, setShowApiKey] = useState(false);
  const [showExtAuth, setShowExtAuth] = useState(false);
  const [checkingHealth, setCheckingHealth] = useState(false);
  const [copiedExtJson, setCopiedExtJson] = useState(false);

  // External sync state
  const [syncing, setSyncing] = useState(false);
  const [syncResult, setSyncResult] = useState<SyncExternalResponse | null>(
    null,
  );
  const [syncError, setSyncError] = useState<string | null>(null);

  // OpenAPI Docs state
  const [openApiJson, setOpenApiJson] = useState<Record<string, unknown> | null>(
    null,
  );
  const [docsLoading, setDocsLoading] = useState(false);
  const [docsError, setDocsError] = useState<string | null>(null);
  const [showRawOpenApi, setShowRawOpenApi] = useState(false);
  const [copiedCurlKey, setCopiedCurlKey] = useState<string | null>(null);

  useEffect(() => {
    setConnUrl(connection.baseUrl);
    setConnKey(connection.apiKey);
  }, [connection]);

  const loadDocs = async () => {
    setDocsLoading(true);
    setDocsError(null);
    try {
      const spec = await client.getOpenApiDocs();
      setOpenApiJson(spec);
    } catch (err) {
      setDocsError(
        err instanceof Error ? err.message : '无法加载 /api/v1/docs',
      );
    } finally {
      setDocsLoading(false);
    }
  };

  useEffect(() => {
    if (subTab === 'docs' && !openApiJson && !docsLoading) {
      loadDocs();
    }
  }, [subTab]);

  const handleReconnectClient = async () => {
    await updateConnection({ baseUrl: connUrl, apiKey: connKey });
    toast.info('已更新连接地址，正在重新连接...');
    window.setTimeout(() => {
      refreshAll();
    }, 120);
  };

  const handleHealthCheck = async () => {
    setCheckingHealth(true);
    const h = await refreshHealth();
    setCheckingHealth(false);
    if (h) {
      toast.success(
        '本地服务运行正常',
        `v${h.version} · ${h.worksCount} 作品 · WS ${h.wsClients} 连接`,
      );
    } else {
      toast.error(
        '无法连接到本地 API 服务',
        `请确认 ${connection.baseUrl} 正在运行`,
      );
    }
  };

  const handleGenerateApiKey = () => {
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    const key =
      'cf_' +
      Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    onUpdateDraft((prev) => ({ ...prev, apiKey: key }));
    setShowApiKey(true);
  };

  const extensionConfigJson = useMemo(() => {
    return JSON.stringify(
      {
        mode: 'local',
        localApiUrl: connection.baseUrl,
        localApiKey: draft.apiKey || connection.apiKey || '',
      },
      null,
      2,
    );
  }, [connection.baseUrl, connection.apiKey, draft.apiKey]);

  const handleCopyExtConfig = async () => {
    const ok = await copyToClipboard(extensionConfigJson);
    if (ok) {
      setCopiedExtJson(true);
      toast.success('已复制 Chrome 插件配置 JSON');
      window.setTimeout(() => setCopiedExtJson(false), 1800);
    }
  };

  const handleSyncExternalNow = async () => {
    setSyncing(true);
    setSyncError(null);
    setSyncResult(null);
    try {
      const payload = buildSettingsPayload();
      await saveSettings({ externalApi: payload.externalApi });
      const res = await syncExternal();
      setSyncResult(res);
      if (res.errors.length > 0) {
        toast.warning(
          `同步完成（含 ${res.errors.length} 项警告）`,
          `共处理 ${res.synced} 条：新增 ${res.created} · 更新 ${res.updated}`,
        );
      } else {
        toast.success(
          '外部作品 API 同步成功',
          `共处理 ${res.synced} 条：新增 ${res.created} · 更新 ${res.updated}`,
        );
      }
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : '同步失败，请检查外部 API 地址与鉴权头';
      setSyncError(msg);
      toast.error('外部 API 同步失败', msg);
    } finally {
      setSyncing(false);
    }
  };

  const parsedEndpoints = useMemo<ParsedEndpoint[]>(() => {
    const paths = openApiJson?.paths as
      | Record<string, Record<string, Record<string, unknown>>>
      | undefined;
    if (!paths || typeof paths !== 'object') return [];
    const list: ParsedEndpoint[] = [];
    for (const [routePath, methods] of Object.entries(paths)) {
      if (!methods || typeof methods !== 'object') continue;
      for (const [method, spec] of Object.entries(methods)) {
        if (
          !['get', 'post', 'patch', 'put', 'delete'].includes(
            method.toLowerCase(),
          )
        ) {
          continue;
        }
        const tags = Array.isArray(spec?.tags) ? spec.tags : [];
        list.push({
          method: method.toUpperCase(),
          path: routePath,
          summary: String(spec?.summary ?? routePath),
          description:
            typeof spec?.description === 'string' ? spec.description : undefined,
          tag: typeof tags[0] === 'string' ? tags[0] : undefined,
        });
      }
    }
    return list;
  }, [openApiJson]);

  const buildCurlExample = (ep: ParsedEndpoint) => {
    const url = `${connection.baseUrl}${ep.path.replace(/\{([^}]+)\}/g, ':$1')}`;
    const authPart = connection.apiKey
      ? ` -H "Authorization: Bearer ${connection.apiKey}"`
      : '';
    if (ep.method === 'GET') {
      return `curl -s "${url}"${authPart}`;
    }
    return `curl -s -X ${ep.method} "${url}"${authPart} -H "Content-Type: application/json" -d '{}'`;
  };

  const methodBadgeClass = (method: string) => {
    switch (method) {
      case 'GET':
        return 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/25';
      case 'POST':
        return 'bg-blue-500/15 text-blue-600 dark:text-blue-400 border-blue-500/25';
      case 'PATCH':
      case 'PUT':
        return 'bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/25';
      case 'DELETE':
        return 'bg-red-500/15 text-red-600 dark:text-red-400 border-red-500/25';
      default:
        return 'bg-subtle text-ink-secondary border-line';
    }
  };

  return (
    <div className="space-y-5">
      {/* Sub-tab bar */}
      <div className="inline-flex items-center rounded-xl border border-line bg-surface p-1">
        {(
          [
            { id: 'server', label: '本地 API 与插件', icon: Server },
            { id: 'external', label: '外部作品 API 同步', icon: Globe2 },
            { id: 'docs', label: 'OpenAPI 3.0 接口文档', icon: BookOpen },
          ] as const
        ).map((t) => {
          const Icon = t.icon;
          const active = subTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px] font-medium transition-colors ${
                active
                  ? 'bg-subtle text-ink shadow-sm ring-1 ring-inset ring-line'
                  : 'text-ink-secondary hover:text-ink'
              }`}
            >
              <Icon
                className={`h-3.5 w-3.5 ${
                  active ? 'text-accent' : 'text-ink-muted'
                }`}
              />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* SUB-TAB 1: LOCAL API & EXTENSION */}
      {subTab === 'server' && (
        <>
          <section className="cf-card p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div
                  className={`h-9 w-9 rounded-xl flex items-center justify-center ${
                    apiOnline
                      ? 'bg-emerald-500/15 text-emerald-500'
                      : 'bg-red-500/15 text-red-500'
                  }`}
                >
                  <HeartPulse className="h-5 w-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="text-[14.5px] font-semibold text-ink">
                      本地服务健康状态
                    </h3>
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                        apiOnline
                          ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                          : 'border-red-500/25 bg-red-500/10 text-red-500'
                      }`}
                    >
                      {apiOnline ? '运行中 (Online)' : '未连接 (Offline)'}
                    </span>
                  </div>
                  <p className="text-[12px] text-ink-muted font-mono">
                    {connection.baseUrl} · WebSocket{' '}
                    {wsConnected ? '已实时连接' : '重连中'}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={handleHealthCheck}
                disabled={checkingHealth}
                className="cf-btn-secondary"
              >
                {checkingHealth ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <HeartPulse className="h-3.5 w-3.5 text-emerald-500" />
                )}
                连接测试
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
              {[
                {
                  label: '响应延迟',
                  value:
                    healthLatencyMs != null ? `${healthLatencyMs} ms` : '-',
                },
                { label: '服务版本', value: health?.version ?? '-' },
                {
                  label: '运行时长',
                  value: formatUptime(health?.uptimeSecs),
                },
                {
                  label: '作品总数',
                  value: health ? String(health.worksCount) : '-',
                },
                {
                  label: 'WS 客户端',
                  value: health ? String(health.wsClients) : '-',
                },
                {
                  label: '音视频引擎',
                  value: health
                    ? health.ffmpegAvailable && health.ffprobeAvailable
                      ? 'ffmpeg ✓'
                      : health.ffprobeAvailable
                        ? '仅 ffprobe'
                        : '未检测到'
                    : '-',
                },
              ].map((item) => (
                <div
                  key={item.label}
                  className="rounded-xl border border-line bg-subtle/40 p-2.5"
                >
                  <div className="text-[11px] text-ink-muted">{item.label}</div>
                  <div className="mt-0.5 text-[13px] font-semibold font-mono tabular-nums text-ink">
                    {item.value}
                  </div>
                </div>
              ))}
            </div>
          </section>

          <section className="cf-card p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-[14.5px] font-semibold text-ink">
                  本地 API 服务参数
                </h3>
                <p className="text-[12px] text-ink-muted">
                  配置后端监听端口与 Bearer API Key 鉴权（端口更改将在下次重启服务后生效）
                </p>
              </div>
              <button
                type="button"
                onClick={onSaveSettings}
                disabled={saving || !apiOnline}
                className="cf-btn-primary"
              >
                {saving ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                保存服务端配置
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="cf-label">本地监听端口 (apiPort)</label>
                <input
                  type="number"
                  min={1024}
                  max={65535}
                  value={draft.apiPort}
                  onChange={(e) =>
                    onUpdateDraft((prev) => ({
                      ...prev,
                      apiPort: Number(e.target.value) || 28650,
                    }))
                  }
                  className="cf-input font-mono"
                />
              </div>

              <div>
                <label className="cf-label">
                  Bearer API Key（留空免鉴权，同时保护 REST 与 /mcp）
                </label>
                <div className="flex gap-1.5">
                  <div className="relative flex-1">
                    <input
                      type={showApiKey ? 'text' : 'password'}
                      value={draft.apiKey}
                      onChange={(e) =>
                        onUpdateDraft((prev) => ({
                          ...prev,
                          apiKey: e.target.value,
                        }))
                      }
                      placeholder="留空免鉴权，或点击右侧生成随机 Key"
                      className="cf-input pr-8 font-mono text-[12px]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowApiKey((v) => !v)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-ink-muted hover:text-ink"
                    >
                      {showApiKey ? (
                        <EyeOff className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={handleGenerateApiKey}
                    className="cf-btn-secondary shrink-0 px-2.5"
                    title="随机生成高强度 API Key"
                  >
                    <KeyRound className="h-3.5 w-3.5" />
                    生成
                  </button>
                </div>
              </div>
            </div>
          </section>

          {/* Chrome Extension Quick Config JSON */}
          <section className="cf-card p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-[14.5px] font-semibold text-ink">
                  Chrome 扩展一键连接配置
                </h3>
                <p className="text-[12px] text-ink-muted">
                  复制以下 JSON 粘贴到 Chrome 扩展设置页，立即建立实时作品同步与一键填充通道
                </p>
              </div>
              <button
                type="button"
                onClick={handleCopyExtConfig}
                className="cf-btn-primary text-[12.5px]"
              >
                {copiedExtJson ? (
                  <>
                    <Check className="h-3.5 w-3.5" />
                    已复制 JSON
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    复制插件配置 JSON
                  </>
                )}
              </button>
            </div>
            <pre className="rounded-xl border border-line bg-canvas p-3 text-[12px] font-mono text-ink-secondary overflow-x-auto">
              {extensionConfigJson}
            </pre>
          </section>

          {/* Client Target Connection Override */}
          <section className="cf-card p-5 space-y-3">
            <div>
              <h3 className="text-[14px] font-semibold text-ink">
                当前界面连接目标（浏览器开发 / 自定义端口）
              </h3>
              <p className="text-[12px] text-ink-muted">
                修改当前桌面端前端所连接的本地 API 地址或 Bearer Token
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
              <div className="sm:col-span-6">
                <label className="cf-label">API Base URL</label>
                <input
                  type="text"
                  value={connUrl}
                  onChange={(e) => setConnUrl(e.target.value)}
                  placeholder="http://127.0.0.1:28650"
                  className="cf-input font-mono text-[12px]"
                />
              </div>
              <div className="sm:col-span-4">
                <label className="cf-label">Client API Key</label>
                <input
                  type="password"
                  value={connKey}
                  onChange={(e) => setConnKey(e.target.value)}
                  placeholder="若服务端设置了 Key"
                  className="cf-input font-mono text-[12px]"
                />
              </div>
              <div className="sm:col-span-2">
                <button
                  type="button"
                  onClick={handleReconnectClient}
                  className="cf-btn-secondary w-full"
                >
                  应用连接
                </button>
              </div>
            </div>
          </section>
        </>
      )}

      {/* SUB-TAB 2: EXTERNAL API INTEGRATION */}
      {subTab === 'external' && (
        <section className="cf-card p-5 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-[15px] font-semibold text-ink">
                外部作品 API 集成（External API Sync）
              </h3>
              <p className="text-[12px] text-ink-muted mt-0.5">
                对接 Notion / 飞书多维表格中转服务、CMS 或自研剪辑流水线 Web API，按 dot-path 映射自动拉取并增量更新作品库
              </p>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onSaveSettings}
                disabled={saving || !apiOnline}
                className="cf-btn-secondary"
              >
                {saving ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                保存配置
              </button>
              <button
                type="button"
                onClick={handleSyncExternalNow}
                disabled={syncing || !apiOnline}
                className="cf-btn-primary"
              >
                {syncing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                立即同步
              </button>
            </div>
          </div>

          {syncResult && (
            <div className="cf-fade-in rounded-xl border border-emerald-500/25 bg-emerald-500/10 p-3.5 space-y-2">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-emerald-700 dark:text-emerald-300">
                <CheckCircle2 className="h-4 w-4" />
                同步完成：共处理 {syncResult.synced} 条（新增{' '}
                {syncResult.created} 条 · 更新 {syncResult.updated} 条）
              </div>
              {syncResult.errors.length > 0 && (
                <div className="rounded-lg bg-amber-500/10 border border-amber-500/25 p-2.5 text-[12px] text-amber-700 dark:text-amber-300 space-y-1">
                  <div className="font-medium">
                    部分条目存在异常 ({syncResult.errors.length})：
                  </div>
                  {syncResult.errors.map((errMsg, idx) => (
                    <div key={idx} className="font-mono text-[11.5px]">
                      • {errMsg}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {syncError && (
            <div className="cf-fade-in rounded-xl border border-red-500/25 bg-red-500/10 p-3 text-[12.5px] text-red-600 dark:text-red-400 flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{syncError}</span>
            </div>
          )}

          <div className="rounded-xl border border-line bg-subtle/35 px-3.5 py-2.5">
            <Switch
              checked={draft.externalApi.enabled}
              onChange={(enabled) =>
                onUpdateDraft((prev) => ({
                  ...prev,
                  externalApi: { ...prev.externalApi, enabled },
                }))
              }
              label="启用外部作品 API 同步"
              description="开启后可通过上方按钮随时手动拉取或按间隔自动同步外部作品"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
            <div className="sm:col-span-2">
              <label className="cf-label">请求方法</label>
              <select
                value={draft.externalApi.method ?? 'GET'}
                onChange={(e) =>
                  onUpdateDraft((prev) => ({
                    ...prev,
                    externalApi: {
                      ...prev.externalApi,
                      method: e.target.value as 'GET' | 'POST',
                    },
                  }))
                }
                className="cf-select w-full font-mono"
              >
                <option value="GET">GET</option>
                <option value="POST">POST</option>
              </select>
            </div>

            <div className="sm:col-span-6">
              <label className="cf-label">外部服务 Base URL</label>
              <input
                type="url"
                value={draft.externalApi.baseUrl}
                onChange={(e) =>
                  onUpdateDraft((prev) => ({
                    ...prev,
                    externalApi: {
                      ...prev.externalApi,
                      baseUrl: e.target.value,
                    },
                  }))
                }
                placeholder="https://api.your-studio.com"
                className="cf-input font-mono text-[12px]"
              />
            </div>

            <div className="sm:col-span-4">
              <label className="cf-label">列表接口路径 (listEndpoint)</label>
              <input
                type="text"
                value={draft.externalApi.listEndpoint}
                onChange={(e) =>
                  onUpdateDraft((prev) => ({
                    ...prev,
                    externalApi: {
                      ...prev.externalApi,
                      listEndpoint: e.target.value,
                    },
                  }))
                }
                placeholder="/v1/works"
                className="cf-input font-mono text-[12px]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
            <div className="sm:col-span-3">
              <label className="cf-label">鉴权 Header 名称</label>
              <input
                type="text"
                value={draft.externalApi.authHeaderName ?? 'Authorization'}
                onChange={(e) =>
                  onUpdateDraft((prev) => ({
                    ...prev,
                    externalApi: {
                      ...prev.externalApi,
                      authHeaderName: e.target.value,
                    },
                  }))
                }
                placeholder="Authorization"
                className="cf-input font-mono text-[12px]"
              />
            </div>

            <div className="sm:col-span-6">
              <label className="cf-label">鉴权 Header 值</label>
              <div className="relative">
                <input
                  type={showExtAuth ? 'text' : 'password'}
                  value={draft.externalApi.authHeaderValue ?? ''}
                  onChange={(e) =>
                    onUpdateDraft((prev) => ({
                      ...prev,
                      externalApi: {
                        ...prev.externalApi,
                        authHeaderValue: e.target.value,
                      },
                    }))
                  }
                  placeholder="Bearer your_token_here"
                  className="cf-input pr-8 font-mono text-[12px]"
                />
                <button
                  type="button"
                  onClick={() => setShowExtAuth((v) => !v)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-ink-muted hover:text-ink"
                >
                  {showExtAuth ? (
                    <EyeOff className="h-3.5 w-3.5" />
                  ) : (
                    <Eye className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
            </div>

            <div className="sm:col-span-3">
              <label className="cf-label">自动同步间隔（分钟，0关闭）</label>
              <input
                type="number"
                min={0}
                max={1440}
                value={draft.externalApi.autoSyncIntervalMins ?? 0}
                onChange={(e) =>
                  onUpdateDraft((prev) => ({
                    ...prev,
                    externalApi: {
                      ...prev.externalApi,
                      autoSyncIntervalMins: Math.max(
                        0,
                        Number(e.target.value) || 0,
                      ),
                    },
                  }))
                }
                className="cf-input font-mono"
              />
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="cf-label mb-0">附加自定义 Headers</label>
              <button
                type="button"
                onClick={() =>
                  onChangeExtraHeaders((prev) => [
                    ...prev,
                    { key: '', value: '' },
                  ])
                }
                className="cf-btn-ghost py-0.5 px-2 text-[11.5px]"
              >
                <Plus className="h-3 w-3" />
                添加 Header
              </button>
            </div>
            {extraHeaders.length > 0 && (
              <div className="space-y-1.5">
                {extraHeaders.map((row, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <input
                      type="text"
                      value={row.key}
                      onChange={(e) =>
                        onChangeExtraHeaders((prev) =>
                          prev.map((r, i) =>
                            i === idx ? { ...r, key: e.target.value } : r,
                          ),
                        )
                      }
                      placeholder="X-Workspace-Id"
                      className="cf-input w-48 font-mono text-[12px]"
                    />
                    <input
                      type="text"
                      value={row.value}
                      onChange={(e) =>
                        onChangeExtraHeaders((prev) =>
                          prev.map((r, i) =>
                            i === idx ? { ...r, value: e.target.value } : r,
                          ),
                        )
                      }
                      placeholder="Header 值"
                      className="cf-input flex-1 font-mono text-[12px]"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        onChangeExtraHeaders((prev) =>
                          prev.filter((_, i) => i !== idx),
                        )
                      }
                      className="rounded-md p-1.5 text-ink-muted hover:text-red-500 hover:bg-red-500/10"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="pt-3 border-t border-line space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h4 className="text-[13.5px] font-semibold text-ink">
                  JSON 字段映射（支持 dot-path 点号嵌套路径）
                </h4>
                <p className="text-[11.5px] text-ink-muted">
                  例如响应为{' '}
                  <code className="font-mono">{`{ "data": { "list": [...] } }`}</code>
                  ，则 listPath 填 <code className="font-mono">data.list</code>
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  onUpdateDraft((prev) => ({
                    ...prev,
                    externalApi: {
                      ...prev.externalApi,
                      mapping: createDefaultExternalFieldMapping(),
                    },
                  }))
                }
                className="cf-btn-ghost text-[11.5px]"
              >
                恢复默认映射
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {MAPPING_FIELDS.map((field) => (
                <div key={field.key}>
                  <label className="cf-label">{field.label}</label>
                  <input
                    type="text"
                    value={draft.externalApi.mapping?.[field.key] ?? ''}
                    onChange={(e) =>
                      onUpdateDraft((prev) => ({
                        ...prev,
                        externalApi: {
                          ...prev.externalApi,
                          mapping: {
                            ...prev.externalApi.mapping,
                            [field.key]: e.target.value,
                          },
                        },
                      }))
                    }
                    placeholder={field.placeholder}
                    className="cf-input font-mono text-[12px]"
                  />
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* SUB-TAB 3: INTERACTIVE OPENAPI DOCS */}
      {subTab === 'docs' && (
        <section className="cf-card p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-[15px] font-semibold text-ink">
                本地 OpenAPI 3.0 端点参考
              </h3>
              <p className="text-[12px] text-ink-muted font-mono">
                GET {connection.baseUrl}/api/v1/docs
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowRawOpenApi((v) => !v)}
                className="cf-btn-secondary text-[12px]"
              >
                <Code2 className="h-3.5 w-3.5" />
                {showRawOpenApi ? '查看接口列表' : '查看原始 OpenAPI JSON'}
              </button>
              <button
                type="button"
                onClick={loadDocs}
                disabled={docsLoading}
                className="cf-btn-secondary text-[12px]"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${docsLoading ? 'animate-spin' : ''}`}
                />
                刷新文档
              </button>
            </div>
          </div>

          {docsError && (
            <div className="rounded-xl border border-red-500/25 bg-red-500/10 p-3 text-[12.5px] text-red-500">
              {docsError}
            </div>
          )}

          {docsLoading && !openApiJson ? (
            <div className="py-12 flex items-center justify-center gap-2 text-[13px] text-ink-muted">
              <Loader2 className="h-4 w-4 animate-spin" />
              正在从本地服务拉取 OpenAPI 规范...
            </div>
          ) : showRawOpenApi ? (
            <pre className="rounded-xl border border-line bg-canvas p-3.5 text-[11.5px] font-mono text-ink-secondary overflow-auto max-h-[540px]">
              {openApiJson ? JSON.stringify(openApiJson, null, 2) : '{}'}
            </pre>
          ) : parsedEndpoints.length === 0 ? (
            <div className="py-10 text-center text-[13px] text-ink-muted">
              暂无可用端点数据，请确认本地 API 服务在线后点击刷新。
            </div>
          ) : (
            <div className="space-y-2">
              {parsedEndpoints.map((ep) => {
                const epKey = `${ep.method}-${ep.path}`;
                const curl = buildCurlExample(ep);
                const copied = copiedCurlKey === epKey;
                return (
                  <div
                    key={epKey}
                    className="rounded-xl border border-line bg-subtle/30 p-3 space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`rounded-md border px-2 py-0.5 text-[10.5px] font-mono font-bold ${methodBadgeClass(ep.method)}`}
                        >
                          {ep.method}
                        </span>
                        <code className="text-[12.5px] font-mono font-semibold text-ink truncate">
                          {ep.path}
                        </code>
                        {ep.tag && (
                          <span className="rounded bg-surface border border-line px-1.5 py-0.5 text-[10.5px] text-ink-muted">
                            {ep.tag}
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          const ok = await copyToClipboard(curl);
                          if (ok) {
                            setCopiedCurlKey(epKey);
                            toast.success('已复制 curl 命令');
                            window.setTimeout(
                              () => setCopiedCurlKey(null),
                              1600,
                            );
                          }
                        }}
                        className="cf-btn-ghost py-0.5 px-2 text-[11.5px]"
                      >
                        {copied ? (
                          <>
                            <Check className="h-3 w-3 text-emerald-500" />
                            已复制
                          </>
                        ) : (
                          <>
                            <Terminal className="h-3 w-3" />
                            复制 curl
                          </>
                        )}
                      </button>
                    </div>
                    <p className="text-[12px] text-ink-secondary">
                      {ep.summary}
                      {ep.description ? ` — ${ep.description}` : ''}
                    </p>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
