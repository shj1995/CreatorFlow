import React, { useMemo, useState } from 'react';
import {
  Bot,
  Copy,
  Check,
  Terminal,
  PlugZap,
  Loader2,
  CheckCircle2,
  XCircle,
  Search,
  Sparkles,
  Wrench,
  Radio,
  Cpu,
} from 'lucide-react';
import {
  AppSettings,
  McpTestResponse,
  createDefaultMcpSettings,
} from '@creatorflow/shared';
import { useApp } from '../../context/AppContext';
import { useToast } from '../../components/ui/Toast';
import { Switch } from '../../components/ui/Switch';
import { copyToClipboard } from '../../lib/runtime';

type McpPresetTab = 'http' | 'stdio' | 'claude-cli';

interface McpSectionProps {
  draft: AppSettings;
  onUpdateDraft: (updater: (prev: AppSettings) => AppSettings) => void;
  onSaveSettings: () => Promise<void>;
}

export function McpSection({
  draft,
  onUpdateDraft,
  onSaveSettings,
}: McpSectionProps) {
  const { client, connection, apiOnline, settings, mediaStats } = useApp();
  const toast = useToast();

  const mcp = draft.mcp ?? createDefaultMcpSettings();
  const httpUrl = mediaStats?.mcpHttpUrl || client.getMcpUrl();
  const effectiveApiKey = draft.apiKey || connection.apiKey || '';
  const stdioBinaryPath =
    mediaStats?.mcpBinaryPath || '/path/to/creatorflow-mcp';

  const [presetTab, setPresetTab] = useState<McpPresetTab>('http');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<McpTestResponse | null>(null);
  const [toolSearch, setToolSearch] = useState('');

  const updateMcp = (patch: Partial<NonNullable<AppSettings['mcp']>>) => {
    onUpdateDraft((prev) => ({
      ...prev,
      mcp: {
        ...(prev.mcp ?? createDefaultMcpSettings()),
        ...patch,
      },
    }));
  };

  const handleCopy = async (key: string, text: string, label: string) => {
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedKey(key);
      toast.success(`已复制 ${label}`);
      window.setTimeout(() => setCopiedKey(null), 1800);
    }
  };

  const configSnippets = useMemo(() => {
    const httpServerEntry: Record<string, unknown> = {
      url: httpUrl,
    };
    if (effectiveApiKey) {
      httpServerEntry.headers = {
        Authorization: `Bearer ${effectiveApiKey}`,
      };
    }
    const httpJson = JSON.stringify(
      {
        mcpServers: {
          creatorflow: httpServerEntry,
        },
      },
      null,
      2,
    );

    const stdioEnv: Record<string, string> = {
      CREATORFLOW_API_URL: connection.baseUrl,
    };
    if (effectiveApiKey) {
      stdioEnv.CREATORFLOW_API_KEY = effectiveApiKey;
    }
    const stdioJson = JSON.stringify(
      {
        mcpServers: {
          creatorflow: {
            command: stdioBinaryPath,
            args: [],
            env: stdioEnv,
          },
        },
      },
      null,
      2,
    );

    const authHeaderFlag = effectiveApiKey
      ? ` --header "Authorization: Bearer ${effectiveApiKey}"`
      : '';
    const cliSnippet = [
      '# 方式一：Streamable HTTP（推荐，实时同步桌面端 UI）',
      `claude mcp add --transport http creatorflow "${httpUrl}"${authHeaderFlag}`,
      '',
      '# 方式二：原生 Stdio 二进制（支持桌面端未打开时离线直连 SQLite）',
      `claude mcp add creatorflow -- "${stdioBinaryPath}"`,
    ].join('\n');

    return {
      http: httpJson,
      stdio: stdioJson,
      'claude-cli': cliSnippet,
    };
  }, [httpUrl, effectiveApiKey, connection.baseUrl, stdioBinaryPath]);

  const handleTestMcp = async () => {
    setTesting(true);
    try {
      // If user changed mcp.httpEnabled in draft without clicking Save yet, persist first so test reflects UI state
      if (mcp.httpEnabled !== (settings.mcp?.httpEnabled ?? true)) {
        await onSaveSettings();
      }
      const res = await client.testMcp();
      setTestResult(res);
      if (res.ok) {
        toast.success(
          'MCP 服务连接成功',
          `${res.serverName ?? 'CreatorFlow MCP'} · 发现 ${res.tools.length} 个可用工具`,
        );
      } else {
        toast.error(
          'MCP 连接测试失败',
          res.error || '请确认已启用 Streamable HTTP MCP 并保存配置',
        );
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : '无法访问 POST /mcp 端点';
      setTestResult({ ok: false, tools: [], error: msg });
      toast.error('MCP 连接测试失败', msg);
    } finally {
      setTesting(false);
    }
  };

  const filteredTools = useMemo(() => {
    const tools = testResult?.tools ?? [];
    const q = toolSearch.trim().toLowerCase();
    if (!q) return tools;
    return tools.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        (t.description ?? '').toLowerCase().includes(q),
    );
  }, [testResult, toolSearch]);

  return (
    <div className="space-y-5">
      {/* Intro Hero Card */}
      <section className="cf-card p-5 space-y-3.5">
        <div className="flex items-start gap-3">
          <div className="h-10 w-10 rounded-xl bg-gradient-to-br from-[#5558E6] via-[#7C5CFA] to-[#EC4899] text-white flex items-center justify-center shadow-sm shrink-0">
            <Bot className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-[15px] font-semibold text-ink">
                AI Agent &amp; MCP 协议集成
              </h3>
              <span className="inline-flex items-center gap-1 rounded-full bg-accent-soft text-accent px-2 py-0.5 text-[10.5px] font-semibold">
                <Sparkles className="h-3 w-3" />
                Streamable HTTP + Stdio 双传输
              </span>
            </div>
            <p className="text-[12.5px] text-ink-secondary mt-1 leading-relaxed">
              连接 Antigravity、Claude Desktop、Cursor 或 Claude Code 后，AI Agent 可通过标准 Model Context Protocol (MCP) 直接创建与编辑作品、导入本地视频与封面至托管媒体库、按时间点抽帧、运行 5 平台合规体检、套用模板以及查询/更新发布状态——所有变更都会通过 WebSocket 实时同步到当前桌面端界面。
            </p>
          </div>
        </div>
      </section>

      {/* Transport Settings & Endpoints */}
      <section className="cf-card p-5 space-y-4">
        <div className="rounded-xl border border-line bg-subtle/35 px-4 py-3">
          <Switch
            checked={mcp.httpEnabled}
            onChange={(httpEnabled) => updateMcp({ httpEnabled })}
            label="启用内嵌 Streamable HTTP MCP 服务"
            description="在本地 Rust API 上开放 POST /mcp 端点（支持 MCP 2025-03-26 / 2024-11-05，如设置了 API Key 将自动启用 Bearer 鉴权）"
          />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {/* Streamable HTTP Endpoint */}
          <div className="rounded-xl border border-line bg-subtle/25 p-3.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-ink">
                <Radio className="h-3.5 w-3.5 text-emerald-500" />
                Streamable HTTP 端点
              </span>
              <button
                type="button"
                onClick={() => handleCopy('http-url', httpUrl, 'MCP HTTP 地址')}
                className="cf-btn-ghost py-0.5 px-2 text-[11px]"
              >
                {copiedKey === 'http-url' ? (
                  <>
                    <Check className="h-3 w-3 text-emerald-500" />
                    已复制
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" />
                    复制
                  </>
                )}
              </button>
            </div>
            <code className="block rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-[11.5px] font-mono text-ink break-all">
              {httpUrl}
            </code>
          </div>

          {/* Native Stdio Binary */}
          <div className="rounded-xl border border-line bg-subtle/25 p-3.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-ink">
                <Cpu className="h-3.5 w-3.5 text-indigo-500" />
                原生 Stdio MCP 二进制路径
              </span>
              <button
                type="button"
                onClick={() =>
                  handleCopy('stdio-bin', stdioBinaryPath, 'Stdio 二进制路径')
                }
                className="cf-btn-ghost py-0.5 px-2 text-[11px]"
              >
                {copiedKey === 'stdio-bin' ? (
                  <>
                    <Check className="h-3 w-3 text-emerald-500" />
                    已复制
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" />
                    复制
                  </>
                )}
              </button>
            </div>
            <code
              className="block rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-[11.5px] font-mono text-ink break-all"
              title={stdioBinaryPath}
            >
              {mediaStats?.mcpBinaryPath
                ? mediaStats.mcpBinaryPath
                : '未自动检测到二进制（可执行 pnpm build:mcp 编译）'}
            </code>
          </div>
        </div>
      </section>

      {/* One-Click Client Config Presets */}
      <section className="cf-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[14.5px] font-semibold text-ink">
              一键复制 MCP 客户端配置
            </h3>
            <p className="text-[12px] text-ink-muted mt-0.5">
              已自动填入当前本地端口{effectiveApiKey ? '与 Bearer API Key' : ''}，复制即可接入主流 AI 客户端
            </p>
          </div>
          <button
            type="button"
            onClick={() =>
              handleCopy(
                `preset-${presetTab}`,
                configSnippets[presetTab],
                'MCP 配置',
              )
            }
            className="cf-btn-primary text-[12px]"
          >
            {copiedKey === `preset-${presetTab}` ? (
              <>
                <Check className="h-3.5 w-3.5" />
                已复制配置
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" />
                复制当前配置
              </>
            )}
          </button>
        </div>

        {/* Preset Tabs */}
        <div className="flex flex-wrap items-center gap-1 rounded-xl border border-line bg-canvas p-1">
          {(
            [
              {
                id: 'http',
                label: 'Antigravity / Cursor (Streamable HTTP 推荐)',
              },
              {
                id: 'stdio',
                label: 'Claude Desktop / Stdio (支持离线操作)',
              },
              {
                id: 'claude-cli',
                label: 'Claude Code CLI',
              },
            ] as const
          ).map((t) => {
            const active = presetTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setPresetTab(t.id)}
                className={`rounded-lg px-3 py-1.5 text-[12px] font-medium transition-colors ${
                  active
                    ? 'bg-surface text-ink shadow-sm ring-1 ring-inset ring-line'
                    : 'text-ink-secondary hover:text-ink'
                }`}
              >
                {t.label}
              </button>
            );
          })}
        </div>

        <pre className="rounded-xl border border-line bg-canvas p-3.5 text-[12px] font-mono text-ink-secondary overflow-x-auto leading-relaxed">
          {configSnippets[presetTab]}
        </pre>

        {presetTab === 'stdio' && (
          <p className="text-[11.5px] text-ink-muted flex items-center gap-1.5">
            <Terminal className="h-3.5 w-3.5 text-accent shrink-0" />
            混合直连模式：优先通过本地 HTTP 转发以实时刷新桌面 UI；当桌面端未打开时，自动无缝回退至本地 SQLite 数据库离线执行。
          </p>
        )}
      </section>

      {/* Live MCP Connection Test & Tools Browser */}
      <section className="cf-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-[14.5px] font-semibold text-ink">
              连接测试与可用工具清单
            </h3>
            <p className="text-[12px] text-ink-muted mt-0.5">
              向本地 <code className="font-mono">POST /mcp</code> 发送真实{' '}
              <code className="font-mono">initialize</code> 与{' '}
              <code className="font-mono">tools/list</code> 请求，验证协议握手并列出全部可用工具
            </p>
          </div>
          <button
            type="button"
            onClick={handleTestMcp}
            disabled={testing || !apiOnline}
            className="cf-btn-primary text-[12.5px]"
          >
            {testing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <PlugZap className="h-3.5 w-3.5" />
            )}
            测试 MCP 连接并列出全部工具
          </button>
        </div>

        {testResult && (
          <div className="cf-fade-in space-y-3.5">
            {testResult.ok ? (
              <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 p-3.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-[13px] font-semibold text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>
                    MCP 握手成功 · {testResult.serverName ?? 'creatorflow-mcp'}{' '}
                    {testResult.serverVersion ? `v${testResult.serverVersion}` : ''}
                  </span>
                </div>
                <div className="flex items-center gap-2 text-[11.5px] font-mono">
                  {testResult.protocolVersion && (
                    <span className="rounded-md bg-surface/80 border border-emerald-500/25 px-2 py-0.5 text-emerald-700 dark:text-emerald-300">
                      协议 {testResult.protocolVersion}
                    </span>
                  )}
                  <span className="rounded-md bg-emerald-500 text-white px-2 py-0.5 font-semibold">
                    {testResult.tools.length} 个工具可用
                  </span>
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-red-500/25 bg-red-500/10 p-3.5 flex items-start gap-2 text-[12.5px] text-red-600 dark:text-red-400">
                <XCircle className="h-4 w-4 shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold">MCP 连接失败</div>
                  <div className="mt-0.5 opacity-90">
                    {testResult.error || '请确认已开启 Streamable HTTP MCP 并保存配置'}
                  </div>
                </div>
              </div>
            )}

            {testResult.ok && testResult.tools.length > 0 && (
              <div className="space-y-2.5">
                <div className="relative max-w-sm">
                  <Search className="h-3.5 w-3.5 text-ink-muted absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={toolSearch}
                    onChange={(e) => setToolSearch(e.target.value)}
                    placeholder={`筛选 ${testResult.tools.length} 个 MCP 工具...`}
                    className="cf-input pl-8 py-1.5 text-[12px]"
                  />
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-2 max-h-[380px] overflow-y-auto pr-1">
                  {filteredTools.map((tool) => (
                    <div
                      key={tool.name}
                      className="rounded-xl border border-line bg-subtle/30 p-3 space-y-1"
                    >
                      <div className="flex items-center gap-1.5">
                        <Wrench className="h-3 w-3 text-accent shrink-0" />
                        <code className="text-[12px] font-mono font-semibold text-ink">
                          {tool.name}
                        </code>
                      </div>
                      {tool.description && (
                        <p className="text-[11.5px] text-ink-secondary leading-snug">
                          {tool.description}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
