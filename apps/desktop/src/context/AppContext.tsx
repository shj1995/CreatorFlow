import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Account,
  AppSettings,
  ConnectedExtensionSession,
  CreateAccountInput,
  CreateTemplateInput,
  CreateWorkInput,
  CreatorFlowApiClient,
  DEFAULT_ACCOUNT_ID,
  DetectedChromeProfile,
  EnqueuePublishJobsInput,
  EnqueuePublishJobsResponse,
  FillReport,
  HealthResponse,
  LaunchAccountBrowserRequest,
  LaunchAccountBrowserResponse,
  MediaLibraryStats,
  PLATFORM_RULES,
  PlatformId,
  PublishJob,
  SyncExternalResponse,
  TemplatePreset,
  UpdateAccountInput,
  UpdatePublishStateInput,
  UpdateTemplateInput,
  UpdateWorkInput,
  Work,
  WsEvent,
  createDefaultAppSettings,
  createDefaultMcpSettings,
  createDefaultMediaLibrarySettings,
  createDefaultPublishStates,
  createDefaultPublishingDefaultsSettings,
  inFileManager,
  normalizeTags,
} from '@creatorflow/shared';
import {
  ConnectionConfig,
  discoverServerConnection,
  loadStoredConnection,
  revealViaTauri,
  saveStoredConnection,
} from '../lib/runtime';
import { useToast } from '../components/ui/Toast';

export interface ExtensionPresence {
  onlineCount: number;
  lastPlatform?: PlatformId | null;
  lastUrl?: string;
  lastSeenAt?: number;
}

interface AppContextValue {
  client: CreatorFlowApiClient;
  connection: ConnectionConfig;
  updateConnection: (next: ConnectionConfig) => Promise<void>;

  apiOnline: boolean;
  wsConnected: boolean;
  health: HealthResponse | null;
  healthLatencyMs: number | null;
  extensionPresence: ExtensionPresence;
  extensionSessions: ConnectedExtensionSession[];

  accounts: Account[];
  accountsLoading: boolean;
  activeAccountId: string;
  activeAccount: Account | null;
  setActiveAccountId: (accountId: string) => void;

  publishJobs: PublishJob[];
  publishJobsLoading: boolean;

  works: Work[];
  worksTotal: number;
  worksLoading: boolean;

  templates: TemplatePreset[];
  templatesLoading: boolean;

  logs: FillReport[];
  logsLoading: boolean;

  settings: AppSettings;
  settingsLoaded: boolean;

  mediaStats: MediaLibraryStats | null;
  mediaStatsLoading: boolean;

  lastRemoteWorkUpdate: { work: Work; at: number } | null;

  refreshAll: () => Promise<void>;
  refreshHealth: () => Promise<HealthResponse | null>;
  refreshAccounts: () => Promise<Account[]>;
  refreshExtensionSessions: () => Promise<void>;
  refreshPublishJobs: () => Promise<void>;
  refreshWorks: () => Promise<void>;
  refreshTemplates: () => Promise<void>;
  refreshLogs: () => Promise<void>;
  refreshSettings: () => Promise<void>;
  refreshMediaStats: () => Promise<MediaLibraryStats | null>;

  createAccount: (input: CreateAccountInput) => Promise<Account>;
  updateAccount: (id: string, patch: UpdateAccountInput) => Promise<Account>;
  deleteAccount: (id: string) => Promise<void>;
  detectChromeProfiles: () => Promise<DetectedChromeProfile[]>;
  launchAccountBrowser: (
    accountId: string,
    req?: LaunchAccountBrowserRequest,
  ) => Promise<LaunchAccountBrowserResponse>;

  enqueuePublishJobs: (
    input: EnqueuePublishJobsInput,
  ) => Promise<EnqueuePublishJobsResponse>;
  cancelPublishJob: (id: string) => Promise<PublishJob>;
  retryPublishJob: (id: string) => Promise<PublishJob>;
  resumePublishJob: (id: string) => Promise<PublishJob>;
  deletePublishJob: (id: string) => Promise<void>;
  clearFinishedPublishJobs: (accountId?: string) => Promise<number>;

  createWork: (input: CreateWorkInput) => Promise<Work>;
  updateWork: (id: string, patch: UpdateWorkInput) => Promise<Work>;
  transferWorksAccount: (
    targetWorks: Work[],
    targetAccountId: string,
    opts?: { mode?: 'move' | 'copy'; resetPublishStates?: boolean },
  ) => Promise<Work[]>;
  upsertWorkLocal: (work: Work) => void;
  deleteWork: (id: string, opts?: { cleanupMedia?: boolean }) => Promise<void>;
  duplicateWork: (id: string) => Promise<Work>;
  updatePublishState: (
    workId: string,
    platform: PlatformId,
    input: UpdatePublishStateInput,
  ) => Promise<Work>;

  createTemplate: (input: CreateTemplateInput) => Promise<TemplatePreset>;
  updateTemplate: (
    id: string,
    patch: UpdateTemplateInput,
  ) => Promise<TemplatePreset>;
  deleteTemplate: (id: string) => Promise<void>;
  applyTemplateToWork: (work: Work, template: TemplatePreset) => Promise<Work>;

  saveSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>;
  syncExternal: () => Promise<SyncExternalResponse>;
  revealPath: (path: string) => Promise<void>;
}

const AppContext = createContext<AppContextValue | null>(null);

function normalizeAppSettings(raw: AppSettings): AppSettings {
  const defaults = createDefaultAppSettings();
  const defaultMedia = createDefaultMediaLibrarySettings();
  const defaultPub = createDefaultPublishingDefaultsSettings();
  const defaultMcp = createDefaultMcpSettings();

  const mergedRootDir =
    raw.mediaLibrary?.rootDir ?? raw.mediaDir ?? defaultMedia.rootDir;

  return {
    ...defaults,
    ...raw,
    theme: raw.theme ?? defaults.theme ?? 'system',
    minimizeToTrayOnClose:
      raw.minimizeToTrayOnClose ?? defaults.minimizeToTrayOnClose ?? true,
    mediaDir: raw.mediaDir || mergedRootDir,
    mediaLibrary: {
      ...defaultMedia,
      ...(raw.mediaLibrary ?? {}),
      rootDir: mergedRootDir,
    },
    publishingDefaults: {
      ...defaultPub,
      ...(raw.publishingDefaults ?? {}),
      defaultDispatchMode:
        raw.publishingDefaults?.defaultDispatchMode ??
        defaultPub.defaultDispatchMode ??
        'concurrent',
      defaultStaggerSeconds:
        raw.publishingDefaults?.defaultStaggerSeconds ??
        defaultPub.defaultStaggerSeconds ??
        30,
    },
    mcp: {
      ...defaultMcp,
      ...(raw.mcp ?? {}),
    },
    externalApi: {
      ...defaults.externalApi,
      ...(raw.externalApi ?? {}),
      mapping: {
        ...defaults.externalApi.mapping,
        ...(raw.externalApi?.mapping ?? {}),
      },
    },
    customSelectors: raw.customSelectors ?? {},
  };
}

const ACTIVE_ACCOUNT_STORAGE_KEY = 'creatorflow_active_account_id';

function loadStoredAccountId(): string {
  try {
    const val = window.localStorage.getItem(ACTIVE_ACCOUNT_STORAGE_KEY)?.trim();
    return val || DEFAULT_ACCOUNT_ID;
  } catch {
    return DEFAULT_ACCOUNT_ID;
  }
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const toast = useToast();
  const [connection, setConnection] = useState<ConnectionConfig>(() =>
    loadStoredConnection(),
  );

  const client = useMemo(
    () =>
      new CreatorFlowApiClient({
        baseUrl: connection.baseUrl,
        apiKey: connection.apiKey,
        timeoutMs: 30_000,
      }),
    [connection.baseUrl, connection.apiKey],
  );

  const [apiOnline, setApiOnline] = useState(false);
  const [wsConnected, setWsConnected] = useState(false);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [healthLatencyMs, setHealthLatencyMs] = useState<number | null>(null);

  const [accounts, setAccounts] = useState<Account[]>([]);
  const [accountsLoading, setAccountsLoading] = useState(false);
  const [activeAccountId, setActiveAccountIdState] = useState<string>(() =>
    loadStoredAccountId(),
  );
  const activeAccountIdRef = useRef<string>(activeAccountId);
  activeAccountIdRef.current = activeAccountId;

  const setActiveAccountId = useCallback((nextId: string) => {
    const clean = nextId.trim() || DEFAULT_ACCOUNT_ID;
    activeAccountIdRef.current = clean;
    setActiveAccountIdState(clean);
    try {
      window.localStorage.setItem(ACTIVE_ACCOUNT_STORAGE_KEY, clean);
    } catch {
      // ignore storage errors
    }
  }, []);

  const activeAccount = useMemo(
    () => accounts.find((a) => a.id === activeAccountId) ?? accounts[0] ?? null,
    [accounts, activeAccountId],
  );

  const [extensionSessions, setExtensionSessions] = useState<
    ConnectedExtensionSession[]
  >([]);
  const [publishJobs, setPublishJobs] = useState<PublishJob[]>([]);
  const [publishJobsLoading, setPublishJobsLoading] = useState(false);

  const [works, setWorks] = useState<Work[]>([]);
  const [worksTotal, setWorksTotal] = useState(0);
  const [worksLoading, setWorksLoading] = useState(false);

  const [templates, setTemplates] = useState<TemplatePreset[]>([]);
  const [templatesLoading, setTemplatesLoading] = useState(false);

  const [logs, setLogs] = useState<FillReport[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);

  const [settings, setSettings] = useState<AppSettings>(() =>
    normalizeAppSettings(createDefaultAppSettings()),
  );
  const [settingsLoaded, setSettingsLoaded] = useState(false);

  const [mediaStats, setMediaStats] = useState<MediaLibraryStats | null>(null);
  const [mediaStatsLoading, setMediaStatsLoading] = useState(false);

  const [lastRemoteWorkUpdate, setLastRemoteWorkUpdate] = useState<{
    work: Work;
    at: number;
  } | null>(null);

  // Track active extension clients seen via heartbeat (TTL 60s)
  const extHeartbeatsRef = useRef<
    Map<string, { at: number; platform?: PlatformId | null; url?: string }>
  >(new Map());
  const healthRef = useRef<HealthResponse | null>(null);
  const wsConnectedRef = useRef<boolean>(false);
  const [extensionPresence, setExtensionPresence] = useState<ExtensionPresence>({
    onlineCount: 0,
  });

  const recomputeExtensionPresence = useCallback(
    (latestHealth?: Pick<HealthResponse, 'wsClients'> | null) => {
      const now = Date.now();
      const map = extHeartbeatsRef.current;
      for (const [k, v] of map.entries()) {
        if (now - v.at > 65_000) {
          map.delete(k);
        }
      }
      const effectiveHealth = latestHealth ?? healthRef.current;
      const heartbeatCount = map.size;
      // Subtract 1 for this desktop UI's own active WS connection if wsConnected
      const rawWsClients = effectiveHealth?.wsClients ?? 0;
      const estimatedOtherClients = Math.max(
        0,
        rawWsClients - (wsConnectedRef.current ? 1 : 0),
      );
      const onlineCount = Math.max(heartbeatCount, estimatedOtherClients);

      let latestEntry: { at: number; platform?: PlatformId | null; url?: string } | undefined;
      for (const entry of map.values()) {
        if (!latestEntry || entry.at > latestEntry.at) {
          latestEntry = entry;
        }
      }

      setExtensionPresence({
        onlineCount,
        lastPlatform: latestEntry?.platform ?? null,
        lastUrl: latestEntry?.url,
        lastSeenAt: latestEntry?.at,
      });
    },
    [],
  );

  // Discover Tauri server info on initial boot
  useEffect(() => {
    let active = true;
    discoverServerConnection().then((discovered) => {
      if (!active) return;
      setConnection((prev) => {
        if (
          prev.baseUrl === discovered.baseUrl &&
          prev.apiKey === discovered.apiKey
        ) {
          return prev;
        }
        return discovered;
      });
    });
    return () => {
      active = false;
    };
  }, []);

  const refreshHealth = useCallback(async (): Promise<HealthResponse | null> => {
    const start = performance.now();
    try {
      const data = await client.health();
      const latency = Math.max(1, Math.round(performance.now() - start));
      healthRef.current = data;
      setHealth(data);
      setHealthLatencyMs(latency);
      setApiOnline(true);
      recomputeExtensionPresence(data);
      return data;
    } catch {
      setApiOnline(false);
      setHealthLatencyMs(null);
      return null;
    }
  }, [client, recomputeExtensionPresence]);

  const refreshAccounts = useCallback(async (): Promise<Account[]> => {
    setAccountsLoading(true);
    try {
      const list = await client.listAccounts();
      setAccounts(list);
      if (list.length > 0 && !list.some((a) => a.id === activeAccountIdRef.current)) {
        const fallback = list.find((a) => a.isDefault) ?? list[0];
        setActiveAccountId(fallback.id);
      }
      return list;
    } catch {
      return [];
    } finally {
      setAccountsLoading(false);
    }
  }, [client, setActiveAccountId]);

  const refreshExtensionSessions = useCallback(async () => {
    try {
      const sessions = await client.listExtensionSessions();
      setExtensionSessions(sessions);
      if (sessions.length > 0) {
        const latest = sessions[0];
        setExtensionPresence({
          onlineCount: sessions.length,
          lastPlatform: latest.platform ?? null,
          lastUrl: latest.url ?? undefined,
          lastSeenAt: Date.now(),
        });
      }
    } catch {
      // ignore if offline
    }
  }, [client]);

  const refreshPublishJobs = useCallback(async () => {
    setPublishJobsLoading(true);
    try {
      const list = await client.listPublishJobs({ limit: 200 });
      setPublishJobs(list);
    } catch {
      // ignore if offline
    } finally {
      setPublishJobsLoading(false);
    }
  }, [client]);

  const refreshWorks = useCallback(async () => {
    setWorksLoading(true);
    try {
      const res = await client.listWorks({
        accountId: activeAccountId,
        limit: 500,
        offset: 0,
      });
      setWorks(res.items);
      setWorksTotal(res.total);
    } catch {
      // handled via apiOnline status
    } finally {
      setWorksLoading(false);
    }
  }, [client, activeAccountId]);

  const refreshTemplates = useCallback(async () => {
    setTemplatesLoading(true);
    try {
      const list = await client.listTemplates({ accountId: activeAccountId });
      setTemplates(list);
    } catch {
      // handled via apiOnline status
    } finally {
      setTemplatesLoading(false);
    }
  }, [client, activeAccountId]);

  const refreshLogs = useCallback(async () => {
    setLogsLoading(true);
    try {
      const list = await client.listLogs({
        accountId: activeAccountId,
        limit: 100,
      });
      setLogs(list);
    } catch {
      // handled via apiOnline status
    } finally {
      setLogsLoading(false);
    }
  }, [client, activeAccountId]);

  const refreshSettings = useCallback(async () => {
    try {
      const s = await client.getSettings();
      setSettings(normalizeAppSettings(s));
      setSettingsLoaded(true);
    } catch {
      // ignore if offline
    }
  }, [client]);

  const refreshMediaStats = useCallback(async (): Promise<MediaLibraryStats | null> => {
    setMediaStatsLoading(true);
    try {
      const stats = await client.getMediaStats();
      setMediaStats(stats);
      return stats;
    } catch {
      return null;
    } finally {
      setMediaStatsLoading(false);
    }
  }, [client]);

  const refreshAll = useCallback(async () => {
    const h = await refreshHealth();
    if (!h) return;
    await Promise.all([
      refreshAccounts(),
      refreshExtensionSessions(),
      refreshPublishJobs(),
      refreshWorks(),
      refreshTemplates(),
      refreshLogs(),
      refreshSettings(),
      refreshMediaStats(),
    ]);
  }, [
    refreshHealth,
    refreshAccounts,
    refreshExtensionSessions,
    refreshPublishJobs,
    refreshWorks,
    refreshTemplates,
    refreshLogs,
    refreshSettings,
    refreshMediaStats,
  ]);

  // Initial load & periodic health polling
  useEffect(() => {
    refreshAll();
    const timer = window.setInterval(() => {
      refreshHealth();
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [refreshAll, refreshHealth]);

  // WebSocket live sync with automatic exponential backoff reconnect
  useEffect(() => {
    let closed = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let attempt = 0;

    const connect = () => {
      if (closed) return;
      const wsUrl = client.getWebSocketUrl();
      try {
        ws = new WebSocket(wsUrl);
      } catch {
        scheduleReconnect();
        return;
      }

      ws.onopen = () => {
        if (closed) return;
        attempt = 0;
        wsConnectedRef.current = true;
        setWsConnected(true);
        refreshHealth();
      };

      ws.onmessage = (event) => {
        if (closed || typeof event.data !== 'string') return;
        try {
          const msg = JSON.parse(event.data) as WsEvent;
          switch (msg.type) {
            case 'work.created': {
              const created = msg.payload.work;
              const workAcc = created.accountId ?? DEFAULT_ACCOUNT_ID;
              if (workAcc !== activeAccountIdRef.current) break;
              setWorks((prev) => {
                if (prev.some((w) => w.id === created.id)) {
                  return prev.map((w) => (w.id === created.id ? created : w));
                }
                return [created, ...prev];
              });
              setWorksTotal((t) => t + 1);
              break;
            }
            case 'work.updated': {
              const updated = msg.payload.work;
              const workAcc = updated.accountId ?? DEFAULT_ACCOUNT_ID;
              if (workAcc !== activeAccountIdRef.current) {
                setWorks((prev) => {
                  const existed = prev.some((w) => w.id === updated.id);
                  if (existed) {
                    setWorksTotal((t) => Math.max(0, t - 1));
                  }
                  return prev.filter((w) => w.id !== updated.id);
                });
                break;
              }
              setWorks((prev) => {
                if (prev.some((w) => w.id === updated.id)) {
                  return prev.map((w) => (w.id === updated.id ? updated : w));
                }
                setWorksTotal((t) => t + 1);
                return [updated, ...prev];
              });
              setLastRemoteWorkUpdate({ work: updated, at: Date.now() });
              break;
            }
            case 'work.deleted': {
              const deletedId = msg.payload.id;
              setWorks((prev) => prev.filter((w) => w.id !== deletedId));
              setWorksTotal((t) => Math.max(0, t - 1));
              break;
            }
            case 'account.created': {
              const created = msg.payload.account;
              setAccounts((prev) =>
                prev.some((a) => a.id === created.id)
                  ? prev.map((a) => (a.id === created.id ? created : a))
                  : [...prev, created],
              );
              break;
            }
            case 'account.updated': {
              const updated = msg.payload.account;
              setAccounts((prev) =>
                prev.map((a) => (a.id === updated.id ? updated : a)),
              );
              break;
            }
            case 'account.deleted': {
              const deletedId = msg.payload.id;
              setAccounts((prev) => {
                const remaining = prev.filter((a) => a.id !== deletedId);
                if (activeAccountIdRef.current === deletedId && remaining.length > 0) {
                  const fallback = remaining.find((a) => a.isDefault) ?? remaining[0];
                  setActiveAccountId(fallback.id);
                }
                return remaining;
              });
              break;
            }
            case 'extension.sessions': {
              const sessions = msg.payload.sessions ?? [];
              setExtensionSessions(sessions);
              const latest = sessions[0];
              setExtensionPresence({
                onlineCount: sessions.length,
                lastPlatform: latest?.platform ?? null,
                lastUrl: latest?.url ?? undefined,
                lastSeenAt: sessions.length > 0 ? Date.now() : undefined,
              });
              break;
            }
            case 'job.created': {
              const job = msg.payload.job;
              setPublishJobs((prev) =>
                prev.some((j) => j.id === job.id)
                  ? prev.map((j) => (j.id === job.id ? job : j))
                  : [job, ...prev],
              );
              break;
            }
            case 'job.updated': {
              const job = msg.payload.job;
              setPublishJobs((prev) => {
                const prevJob = prev.find((j) => j.id === job.id);
                if (prevJob?.status !== job.status) {
                  const pname = PLATFORM_RULES[job.platform]?.shortName ?? job.platform;
                  if (job.status === 'ready_to_publish') {
                    toast.success(
                      `${pname} 已完成上传与资料填写`,
                      '请前往对应账号 Chrome 窗口终审并点击发布',
                    );
                  } else if (job.status === 'published') {
                    toast.success(`${pname} 自动发布成功`, job.stageMessage ?? '');
                  } else if (job.status === 'needs_attention') {
                    toast.warning(
                      `${pname} 发布任务需要人工接管`,
                      job.attentionReason ?? job.stageMessage ?? '请前往发布队列查看',
                    );
                  } else if (job.status === 'failed') {
                    toast.error(
                      `${pname} 发布任务失败`,
                      job.errorMessage ?? job.stageMessage ?? '请查看详情',
                    );
                  }
                }
                return prev.some((j) => j.id === job.id)
                  ? prev.map((j) => (j.id === job.id ? job : j))
                  : [job, ...prev];
              });
              break;
            }
            case 'job.deleted': {
              const deletedId = msg.payload.id;
              setPublishJobs((prev) => prev.filter((j) => j.id !== deletedId));
              break;
            }
            case 'publish.updated': {
              const { workId, platform, state, workStatus } = msg.payload;
              setWorks((prev) =>
                prev.map((w) => {
                  if (w.id !== workId) return w;
                  const nextWork: Work = {
                    ...w,
                    status: workStatus,
                    publishStates: {
                      ...w.publishStates,
                      [platform]: state,
                    },
                  };
                  setLastRemoteWorkUpdate({ work: nextWork, at: Date.now() });
                  return nextWork;
                }),
              );
              break;
            }
            case 'log.created': {
              const report = msg.payload.report;
              setLogs((prev) => [
                report,
                ...prev.filter((r) => !report.id || r.id !== report.id),
              ]);
              toast.info(
                `插件已完成 ${report.platform.toUpperCase()} 自动填充`,
                `成功 ${report.successCount} · 警告 ${report.warningCount} · 失败 ${report.errorCount}`,
              );
              break;
            }
            case 'extension.heartbeat': {
              const payload = msg.payload as {
                clientId?: string;
                platform?: PlatformId | null;
                url?: string;
                wsClients?: number;
                disconnected?: boolean;
              };
              const wsClients =
                typeof payload.wsClients === 'number'
                  ? payload.wsClients
                  : undefined;

              if (wsClients !== undefined) {
                setHealth((prev) => {
                  const next = prev ? { ...prev, wsClients } : prev;
                  healthRef.current = next;
                  return next;
                });
              }

              if (payload.disconnected) {
                if (payload.clientId) {
                  extHeartbeatsRef.current.delete(payload.clientId);
                } else {
                  extHeartbeatsRef.current.delete('chrome-extension');
                }
                const otherWsClients = Math.max(
                  0,
                  (wsClients ?? healthRef.current?.wsClients ?? 0) -
                    (wsConnectedRef.current ? 1 : 0),
                );
                if (otherWsClients === 0) {
                  extHeartbeatsRef.current.clear();
                }
              } else {
                const cid = payload.clientId || 'chrome-extension';
                extHeartbeatsRef.current.set(cid, {
                  at: Date.now(),
                  platform: payload.platform,
                  url: payload.url,
                });
              }

              recomputeExtensionPresence(
                wsClients !== undefined
                  ? { wsClients }
                  : healthRef.current,
              );
              break;
            }
          }
        } catch {
          // Ignore malformed non-JSON ping frames
        }
      };

      ws.onclose = () => {
        if (closed) return;
        wsConnectedRef.current = false;
        setWsConnected(false);
        recomputeExtensionPresence(healthRef.current);
        scheduleReconnect();
      };

      ws.onerror = () => {
        ws?.close();
      };
    };

    const scheduleReconnect = () => {
      if (closed) return;
      const delay = Math.min(15_000, 1000 * Math.pow(1.7, attempt));
      attempt += 1;
      reconnectTimer = window.setTimeout(connect, delay);
    };

    connect();

    return () => {
      closed = true;
      wsConnectedRef.current = false;
      extHeartbeatsRef.current.clear();
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (ws) {
        ws.onclose = null;
        ws.close();
      }
    };
  }, [client, refreshHealth, recomputeExtensionPresence]);

  const updateConnection = useCallback(
    async (next: ConnectionConfig) => {
      const normalized: ConnectionConfig = {
        baseUrl: next.baseUrl.trim().replace(/\/+$/, '') || 'http://127.0.0.1:28650',
        apiKey: next.apiKey.trim(),
      };
      saveStoredConnection(normalized);
      setConnection(normalized);
    },
    [],
  );

  // ---- Account & Queue Mutations ----

  const createAccount = useCallback(
    async (input: CreateAccountInput): Promise<Account> => {
      const created = await client.createAccount(input);
      await refreshAccounts();
      return created;
    },
    [client, refreshAccounts],
  );

  const updateAccount = useCallback(
    async (id: string, patch: UpdateAccountInput): Promise<Account> => {
      const updated = await client.updateAccount(id, patch);
      await refreshAccounts();
      return updated;
    },
    [client, refreshAccounts],
  );

  const deleteAccount = useCallback(
    async (id: string): Promise<void> => {
      await client.deleteAccount(id);
      await refreshAccounts();
      await Promise.all([refreshWorks(), refreshTemplates(), refreshLogs(), refreshPublishJobs()]);
    },
    [client, refreshAccounts, refreshWorks, refreshTemplates, refreshLogs, refreshPublishJobs],
  );

  const detectChromeProfiles = useCallback(
    async (): Promise<DetectedChromeProfile[]> => {
      return client.detectChromeProfiles();
    },
    [client],
  );

  const launchAccountBrowser = useCallback(
    async (
      accountId: string,
      req?: LaunchAccountBrowserRequest,
    ): Promise<LaunchAccountBrowserResponse> => {
      return client.launchAccountBrowser(accountId, req);
    },
    [client],
  );

  const enqueuePublishJobs = useCallback(
    async (
      input: EnqueuePublishJobsInput,
    ): Promise<EnqueuePublishJobsResponse> => {
      const res = await client.enqueuePublishJobs({
        ...input,
        accountId: input.accountId ?? activeAccountId,
      });
      await refreshPublishJobs();
      return res;
    },
    [client, activeAccountId, refreshPublishJobs],
  );

  const cancelPublishJob = useCallback(
    async (id: string): Promise<PublishJob> => {
      const updated = await client.cancelPublishJob(id);
      setPublishJobs((prev) => prev.map((j) => (j.id === id ? updated : j)));
      return updated;
    },
    [client],
  );

  const retryPublishJob = useCallback(
    async (id: string): Promise<PublishJob> => {
      const updated = await client.retryPublishJob(id);
      setPublishJobs((prev) => prev.map((j) => (j.id === id ? updated : j)));
      return updated;
    },
    [client],
  );

  const resumePublishJob = useCallback(
    async (id: string): Promise<PublishJob> => {
      const updated = await client.resumePublishJob(id);
      setPublishJobs((prev) => prev.map((j) => (j.id === id ? updated : j)));
      return updated;
    },
    [client],
  );

  const deletePublishJob = useCallback(
    async (id: string): Promise<void> => {
      await client.deletePublishJob(id);
      setPublishJobs((prev) => prev.filter((j) => j.id !== id));
    },
    [client],
  );

  const clearFinishedPublishJobs = useCallback(
    async (accountId?: string): Promise<number> => {
      const res = await client.clearFinishedPublishJobs(accountId);
      await refreshPublishJobs();
      return res.deleted;
    },
    [client, refreshPublishJobs],
  );

  // ---- CRUD Mutations ----

  const createWork = useCallback(
    async (input: CreateWorkInput): Promise<Work> => {
      const created = await client.createWork({
        ...input,
        accountId: input.accountId ?? activeAccountId,
      });
      if ((created.accountId ?? DEFAULT_ACCOUNT_ID) === activeAccountId) {
        setWorks((prev) =>
          prev.some((w) => w.id === created.id) ? prev : [created, ...prev],
        );
        setWorksTotal((t) => t + 1);
      }
      return created;
    },
    [client, activeAccountId],
  );

  const updateWork = useCallback(
    async (id: string, patch: UpdateWorkInput): Promise<Work> => {
      const updated = await client.updateWork(id, patch);
      const updatedAcc = updated.accountId ?? DEFAULT_ACCOUNT_ID;
      if (updatedAcc !== activeAccountIdRef.current) {
        setWorks((prev) => {
          const existed = prev.some((w) => w.id === id);
          if (existed) {
            setWorksTotal((t) => Math.max(0, t - 1));
          }
          return prev.filter((w) => w.id !== id);
        });
      } else {
        setWorks((prev) =>
          prev.some((w) => w.id === id)
            ? prev.map((w) => (w.id === id ? updated : w))
            : [updated, ...prev],
        );
      }
      return updated;
    },
    [client],
  );

  const transferWorksAccount = useCallback(
    async (
      targetWorks: Work[],
      targetAccountId: string,
      opts?: { mode?: 'move' | 'copy'; resetPublishStates?: boolean },
    ): Promise<Work[]> => {
      const mode = opts?.mode ?? 'move';
      const resetPublishStates = opts?.resetPublishStates ?? false;
      const results: Work[] = [];

      for (const work of targetWorks) {
        if (mode === 'copy') {
          const created = await client.createWork({
            accountId: targetAccountId,
            status: work.common.title.trim() ? 'ready' : 'draft',
            common: work.common,
            platforms: work.platforms,
            publishStates: createDefaultPublishStates(),
            notes: work.notes,
          });
          results.push(created);
        } else {
          const patch: UpdateWorkInput = {
            accountId: targetAccountId,
            ...(resetPublishStates
              ? {
                  publishStates: createDefaultPublishStates(),
                  status: work.common.title.trim() ? 'ready' : 'draft',
                }
              : {}),
          };
          const moved = await updateWork(work.id, patch);
          results.push(moved);
        }
      }

      return results;
    },
    [client, updateWork],
  );

  const upsertWorkLocal = useCallback((work: Work) => {
    setWorks((prev) =>
      prev.some((w) => w.id === work.id)
        ? prev.map((w) => (w.id === work.id ? work : w))
        : [work, ...prev],
    );
  }, []);

  const deleteWork = useCallback(
    async (id: string, opts?: { cleanupMedia?: boolean }): Promise<void> => {
      await client.deleteWork(id, opts);
      setWorks((prev) => prev.filter((w) => w.id !== id));
      setWorksTotal((t) => Math.max(0, t - 1));
    },
    [client],
  );

  const duplicateWork = useCallback(
    async (id: string): Promise<Work> => {
      const copy = await client.duplicateWork(id);
      setWorks((prev) =>
        prev.some((w) => w.id === copy.id) ? prev : [copy, ...prev],
      );
      setWorksTotal((t) => t + 1);
      return copy;
    },
    [client],
  );

  const updatePublishState = useCallback(
    async (
      workId: string,
      platform: PlatformId,
      input: UpdatePublishStateInput,
    ): Promise<Work> => {
      const updated = await client.updatePublishState(workId, platform, input);
      setWorks((prev) => prev.map((w) => (w.id === workId ? updated : w)));
      return updated;
    },
    [client],
  );

  const createTemplate = useCallback(
    async (input: CreateTemplateInput): Promise<TemplatePreset> => {
      const created = await client.createTemplate({
        ...input,
        accountId: input.accountId ?? activeAccountId,
      });
      setTemplates((prev) => [created, ...prev]);
      return created;
    },
    [client, activeAccountId],
  );

  const updateTemplate = useCallback(
    async (
      id: string,
      patch: UpdateTemplateInput,
    ): Promise<TemplatePreset> => {
      const updated = await client.updateTemplate(id, patch);
      setTemplates((prev) => prev.map((t) => (t.id === id ? updated : t)));
      return updated;
    },
    [client],
  );

  const deleteTemplate = useCallback(
    async (id: string): Promise<void> => {
      await client.deleteTemplate(id);
      setTemplates((prev) => prev.filter((t) => t.id !== id));
    },
    [client],
  );

  const applyTemplateToWork = useCallback(
    async (work: Work, template: TemplatePreset): Promise<Work> => {
      const mergedTags = normalizeTags([...work.common.tags, ...template.tags]);
      const footer = template.descriptionFooter?.trim() || '';
      let nextDescription = work.common.description;
      if (footer && !nextDescription.includes(footer)) {
        nextDescription = nextDescription.trim()
          ? `${nextDescription.trim()}\n\n${footer}`
          : footer;
      }

      const dp = template.defaultPlatforms ?? {};
      const nextPlatforms: Work['platforms'] = {
        bilibili: { ...work.platforms.bilibili, ...(dp.bilibili ?? {}) },
        douyin: { ...work.platforms.douyin, ...(dp.douyin ?? {}) },
        xiaohongshu: {
          ...work.platforms.xiaohongshu,
          ...(dp.xiaohongshu ?? {}),
        },
        channels: { ...work.platforms.channels, ...(dp.channels ?? {}) },
        kuaishou: { ...work.platforms.kuaishou, ...(dp.kuaishou ?? {}) },
      };

      return updateWork(work.id, {
        common: {
          ...work.common,
          tags: mergedTags,
          description: nextDescription,
        },
        platforms: nextPlatforms,
      });
    },
    [updateWork],
  );

  const saveSettings = useCallback(
    async (patch: Partial<AppSettings>): Promise<AppSettings> => {
      const saved = normalizeAppSettings(await client.updateSettings(patch));
      setSettings(saved);
      setSettingsLoaded(true);
      // If user updated apiKey in backend settings, keep local client connection synced!
      if (patch.apiKey !== undefined && patch.apiKey !== connection.apiKey) {
        const nextConn = { ...connection, apiKey: patch.apiKey };
        saveStoredConnection(nextConn);
        setConnection(nextConn);
      }
      return saved;
    },
    [client, connection],
  );

  const syncExternal = useCallback(async (): Promise<SyncExternalResponse> => {
    const res = await client.syncExternal();
    await refreshWorks();
    return res;
  }, [client, refreshWorks]);

  const revealPath = useCallback(
    async (path: string) => {
      if (!path.trim()) {
        toast.warning('未设置文件路径');
        return;
      }
      try {
        await client.revealInFinder(path);
        toast.success(`已${inFileManager()}定位文件`);
      } catch (err) {
        const ok = await revealViaTauri(path);
        if (ok) {
          toast.success(`已${inFileManager()}定位文件`);
        } else {
          toast.error(
            `无法${inFileManager()}打开文件`,
            err instanceof Error ? err.message : '请确认文件存在且路径正确',
          );
        }
      }
    },
    [client, toast],
  );

  const value: AppContextValue = {
    client,
    connection,
    updateConnection,
    apiOnline,
    wsConnected,
    health,
    healthLatencyMs,
    extensionPresence,
    extensionSessions,
    accounts,
    accountsLoading,
    activeAccountId,
    activeAccount,
    setActiveAccountId,
    publishJobs,
    publishJobsLoading,
    works,
    worksTotal,
    worksLoading,
    templates,
    templatesLoading,
    logs,
    logsLoading,
    settings,
    settingsLoaded,
    mediaStats,
    mediaStatsLoading,
    lastRemoteWorkUpdate,
    refreshAll,
    refreshHealth,
    refreshAccounts,
    refreshExtensionSessions,
    refreshPublishJobs,
    refreshWorks,
    refreshTemplates,
    refreshLogs,
    refreshSettings,
    refreshMediaStats,
    createAccount,
    updateAccount,
    deleteAccount,
    detectChromeProfiles,
    launchAccountBrowser,
    enqueuePublishJobs,
    cancelPublishJob,
    retryPublishJob,
    resumePublishJob,
    deletePublishJob,
    clearFinishedPublishJobs,
    createWork,
    updateWork,
    transferWorksAccount,
    upsertWorkLocal,
    deleteWork,
    duplicateWork,
    updatePublishState,
    createTemplate,
    updateTemplate,
    deleteTemplate,
    applyTemplateToWork,
    saveSettings,
    syncExternal,
    revealPath,
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used within AppProvider');
  return ctx;
}
