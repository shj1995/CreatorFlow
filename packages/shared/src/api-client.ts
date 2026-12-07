import {
  Account,
  AppSettings,
  AssetKind,
  BackupBundle,
  ConnectedExtensionSession,
  CreateAccountInput,
  CreateTemplateInput,
  CreateWorkInput,
  DeleteResponse,
  DetectedChromeProfile,
  EnqueuePublishJobsInput,
  EnqueuePublishJobsResponse,
  ExtractFrameRequest,
  ExtractFrameResponse,
  FillReport,
  HealthResponse,
  ImportBackupResponse,
  LaunchAccountBrowserRequest,
  LaunchAccountBrowserResponse,
  LogsQueryParams,
  McpTestResponse,
  McpToolSummary,
  MediaLibraryStats,
  MediaStorageMode,
  MigrateMediaRequest,
  MigrateMediaResponse,
  OpenDirectoryResponse,
  PickDirectoryResponse,
  PlatformId,
  ProbeVideoResponse,
  PublishJob,
  PublishJobsQueryParams,
  RevealResponse,
  SyncExternalResponse,
  TemplatePreset,
  UpdateAccountInput,
  UpdatePublishStateInput,
  UpdateTemplateInput,
  UpdateWorkInput,
  UploadAssetResponse,
  Work,
  WorksListResponse,
  WorksQueryParams,
} from "./types.js";

export interface CreatorFlowApiClientOptions {
  baseUrl?: string;
  apiKey?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export class CreatorFlowApiError extends Error {
  public readonly status: number;
  public readonly code?: string;
  public readonly details?: unknown;

  constructor(message: string, status: number, code?: string, details?: unknown) {
    super(message);
    this.name = "CreatorFlowApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const DEFAULT_API_BASE_URL = "http://127.0.0.1:28650";

/**
 * Zero-dependency HTTP client wrapping all CreatorFlow Local API `/api/v1/*` endpoints.
 * Works identically in Tauri WebView, Chrome Extension Service Worker/Side Panel, and Node 20+.
 */
export class CreatorFlowApiClient {
  private baseUrl: string;
  private apiKey: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: CreatorFlowApiClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_API_BASE_URL).replace(/\/+$/, "");
    this.apiKey = options.apiKey?.trim() ?? "";
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.timeoutMs = options.timeoutMs ?? 30_000;
  }

  setConfig(config: { baseUrl?: string; apiKey?: string }): void {
    if (config.baseUrl !== undefined) {
      this.baseUrl = config.baseUrl.trim().replace(/\/+$/, "") || DEFAULT_API_BASE_URL;
    }
    if (config.apiKey !== undefined) {
      this.apiKey = config.apiKey.trim();
    }
  }

  getBaseUrl(): string {
    return this.baseUrl;
  }

  getApiKey(): string {
    return this.apiKey;
  }

  getWebSocketUrl(): string {
    const wsBase = this.baseUrl.replace(/^http/i, "ws");
    if (this.apiKey) {
      return `${wsBase}/ws?token=${encodeURIComponent(this.apiKey)}`;
    }
    return `${wsBase}/ws`;
  }

  getAssetUrl(workId: string, kind: AssetKind): string {
    return `${this.baseUrl}/api/v1/works/${encodeURIComponent(workId)}/asset/${encodeURIComponent(kind)}`;
  }

  getMcpUrl(): string {
    return `${this.baseUrl}/mcp`;
  }

  private buildHeaders(extra?: Record<string, string>): Record<string, string> {
    const headers: Record<string, string> = { ...(extra ?? {}) };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }
    return headers;
  }

  private async requestJson<T>(
    method: string,
    path: string,
    body?: unknown,
    query?: Record<string, string | number | boolean | undefined>,
  ): Promise<T> {
    const url = new URL(`${this.baseUrl}${path}`);
    if (query) {
      for (const [key, val] of Object.entries(query)) {
        if (val !== undefined && val !== "") {
          url.searchParams.set(key, String(val));
        }
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const hasBody = body !== undefined;
      const response = await this.fetchImpl(url.toString(), {
        method,
        headers: this.buildHeaders(hasBody ? { "Content-Type": "application/json" } : undefined),
        body: hasBody ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });

      if (!response.ok) {
        let message = `API request failed (${response.status} ${response.statusText})`;
        let code: string | undefined;
        let details: unknown;
        try {
          const errJson = (await response.json()) as Record<string, unknown>;
          if (typeof errJson.error === "string") message = errJson.error;
          else if (typeof errJson.message === "string") message = errJson.message;
          if (typeof errJson.code === "string") code = errJson.code;
          details = errJson;
        } catch {
          const text = await response.text().catch(() => "");
          if (text) message = text;
        }
        throw new CreatorFlowApiError(message, response.status, code, details);
      }

      if (response.status === 204) {
        return undefined as T;
      }

      return (await response.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  // ---- Health & Docs ----

  health(): Promise<HealthResponse> {
    return this.requestJson<HealthResponse>("GET", "/api/v1/health");
  }

  getOpenApiDocs(): Promise<Record<string, unknown>> {
    return this.requestJson<Record<string, unknown>>("GET", "/api/v1/docs");
  }

  // ---- Works ----

  listWorks(params?: WorksQueryParams): Promise<WorksListResponse> {
    return this.requestJson<WorksListResponse>("GET", "/api/v1/works", undefined, {
      accountId: params?.accountId,
      q: params?.q,
      status: params?.status,
      platform: params?.platform,
      limit: params?.limit,
      offset: params?.offset,
    });
  }

  createWork(input: CreateWorkInput): Promise<Work> {
    return this.requestJson<Work>("POST", "/api/v1/works", input);
  }

  getWork(id: string): Promise<Work> {
    return this.requestJson<Work>("GET", `/api/v1/works/${encodeURIComponent(id)}`);
  }

  updateWork(id: string, patch: UpdateWorkInput): Promise<Work> {
    return this.requestJson<Work>("PATCH", `/api/v1/works/${encodeURIComponent(id)}`, patch);
  }

  deleteWork(id: string, opts?: { cleanupMedia?: boolean }): Promise<DeleteResponse> {
    const query =
      opts?.cleanupMedia !== undefined ? { cleanupMedia: opts.cleanupMedia } : undefined;
    return this.requestJson<DeleteResponse>(
      "DELETE",
      `/api/v1/works/${encodeURIComponent(id)}`,
      undefined,
      query,
    );
  }

  duplicateWork(id: string): Promise<Work> {
    return this.requestJson<Work>("POST", `/api/v1/works/${encodeURIComponent(id)}/duplicate`);
  }

  updatePublishState(
    workId: string,
    platform: PlatformId,
    input: UpdatePublishStateInput,
  ): Promise<Work> {
    return this.requestJson<Work>(
      "PATCH",
      `/api/v1/works/${encodeURIComponent(workId)}/publish/${encodeURIComponent(platform)}`,
      input,
    );
  }

  // ---- Assets ----

  async fetchAssetBuffer(
    workId: string,
    kind: AssetKind,
  ): Promise<{ bytes: Uint8Array; mimeType: string; fileName: string }> {
    const url = this.getAssetUrl(workId, kind);
    const response = await this.fetchImpl(url, {
      method: "GET",
      headers: this.buildHeaders(),
    });
    if (!response.ok) {
      throw new CreatorFlowApiError(
        `Failed to fetch asset ${kind} (${response.status})`,
        response.status,
      );
    }
    const mimeType = response.headers.get("content-type") || "application/octet-stream";
    const disposition = response.headers.get("content-disposition") || "";
    const match = disposition.match(/filename\*?=(?:UTF-8'')?["']?([^"';]+)["']?/i);
    const defaultExt = kind === "video" ? "mp4" : "jpg";
    const fileName = match ? decodeURIComponent(match[1]) : `${workId}-${kind}.${defaultExt}`;
    const arrayBuffer = await response.arrayBuffer();
    return {
      bytes: new Uint8Array(arrayBuffer),
      mimeType,
      fileName,
    };
  }

  bindAssetPath(
    workId: string,
    kind: AssetKind,
    localPath: string,
    opts?: { storageMode?: MediaStorageMode },
  ): Promise<UploadAssetResponse> {
    const body: Record<string, unknown> = { localPath };
    if (opts?.storageMode !== undefined) {
      body.storageMode = opts.storageMode;
    }
    return this.requestJson<UploadAssetResponse>(
      "POST",
      `/api/v1/works/${encodeURIComponent(workId)}/upload-asset/${encodeURIComponent(kind)}`,
      body,
    );
  }

  async uploadAssetFromPath(
    workId: string,
    kind: AssetKind,
    localPath: string,
    opts?: { storageMode?: MediaStorageMode },
  ): Promise<Work> {
    const body: Record<string, unknown> = { localPath };
    if (opts?.storageMode !== undefined) {
      body.storageMode = opts.storageMode;
    }
    const res = await this.requestJson<Work | { work?: Work }>(
      "POST",
      `/api/v1/works/${encodeURIComponent(workId)}/upload-asset/${encodeURIComponent(kind)}`,
      body,
    );
    if (res && typeof res === "object" && "work" in res && res.work && typeof res.work === "object") {
      return res.work;
    }
    if (res && typeof res === "object" && "id" in res && "common" in res && "platforms" in res) {
      return res as Work;
    }
    return this.getWork(workId);
  }

  async uploadAssetFile(
    workId: string,
    kind: AssetKind,
    file: Blob,
    fileName?: string,
  ): Promise<UploadAssetResponse> {
    const formData = new FormData();
    formData.append("file", file, fileName ?? (kind === "video" ? "video.mp4" : "cover.jpg"));
    const url = `${this.baseUrl}/api/v1/works/${encodeURIComponent(workId)}/upload-asset/${encodeURIComponent(kind)}`;
    const response = await this.fetchImpl(url, {
      method: "POST",
      headers: this.buildHeaders(),
      body: formData,
    });
    if (!response.ok) {
      throw new CreatorFlowApiError(
        `Failed to upload asset ${kind} (${response.status})`,
        response.status,
      );
    }
    return (await response.json()) as UploadAssetResponse;
  }

  // ---- Templates ----

  listTemplates(params?: { accountId?: string }): Promise<TemplatePreset[]> {
    return this.requestJson<TemplatePreset[]>("GET", "/api/v1/templates", undefined, {
      accountId: params?.accountId,
    });
  }

  createTemplate(input: CreateTemplateInput): Promise<TemplatePreset> {
    return this.requestJson<TemplatePreset>("POST", "/api/v1/templates", input);
  }

  updateTemplate(id: string, patch: UpdateTemplateInput): Promise<TemplatePreset> {
    return this.requestJson<TemplatePreset>(
      "PATCH",
      `/api/v1/templates/${encodeURIComponent(id)}`,
      patch,
    );
  }

  deleteTemplate(id: string): Promise<DeleteResponse> {
    return this.requestJson<DeleteResponse>(
      "DELETE",
      `/api/v1/templates/${encodeURIComponent(id)}`,
    );
  }

  // ---- Accounts & Multi-Profile Browser Management ----

  listAccounts(): Promise<Account[]> {
    return this.requestJson<Account[]>("GET", "/api/v1/accounts");
  }

  getAccount(id: string): Promise<Account> {
    return this.requestJson<Account>("GET", `/api/v1/accounts/${encodeURIComponent(id)}`);
  }

  createAccount(input: CreateAccountInput): Promise<Account> {
    return this.requestJson<Account>("POST", "/api/v1/accounts", input);
  }

  updateAccount(id: string, patch: UpdateAccountInput): Promise<Account> {
    return this.requestJson<Account>("PATCH", `/api/v1/accounts/${encodeURIComponent(id)}`, patch);
  }

  deleteAccount(id: string): Promise<DeleteResponse> {
    return this.requestJson<DeleteResponse>("DELETE", `/api/v1/accounts/${encodeURIComponent(id)}`);
  }

  detectChromeProfiles(): Promise<DetectedChromeProfile[]> {
    return this.requestJson<DetectedChromeProfile[]>("GET", "/api/v1/accounts/chrome-profiles");
  }

  launchAccountBrowser(
    accountId: string,
    req?: LaunchAccountBrowserRequest,
  ): Promise<LaunchAccountBrowserResponse> {
    return this.requestJson<LaunchAccountBrowserResponse>(
      "POST",
      `/api/v1/accounts/${encodeURIComponent(accountId)}/launch`,
      req ?? {},
    );
  }

  listExtensionSessions(): Promise<ConnectedExtensionSession[]> {
    return this.requestJson<ConnectedExtensionSession[]>("GET", "/api/v1/extensions/sessions");
  }

  // ---- Multi-Platform Auto-Publish Queue ----

  listPublishJobs(params?: PublishJobsQueryParams): Promise<PublishJob[]> {
    return this.requestJson<PublishJob[]>("GET", "/api/v1/jobs", undefined, {
      accountId: params?.accountId,
      workId: params?.workId,
      status: params?.status,
      limit: params?.limit,
    });
  }

  /**
   * Enqueue works into the per-account publish queue.
   * Defaults to `dispatchMode: "concurrent"` (parallel across different platforms,
   * serialized per account+platform); pass `dispatchMode: "staggered"` with `staggerSeconds`
   * to run platforms one by one with an interval delay.
   */
  enqueuePublishJobs(input: EnqueuePublishJobsInput): Promise<EnqueuePublishJobsResponse> {
    return this.requestJson<EnqueuePublishJobsResponse>("POST", "/api/v1/jobs/enqueue", input);
  }

  cancelPublishJob(id: string): Promise<PublishJob> {
    return this.requestJson<PublishJob>("POST", `/api/v1/jobs/${encodeURIComponent(id)}/cancel`);
  }

  retryPublishJob(id: string): Promise<PublishJob> {
    return this.requestJson<PublishJob>("POST", `/api/v1/jobs/${encodeURIComponent(id)}/retry`);
  }

  resumePublishJob(id: string): Promise<PublishJob> {
    return this.requestJson<PublishJob>("POST", `/api/v1/jobs/${encodeURIComponent(id)}/resume`);
  }

  deletePublishJob(id: string): Promise<DeleteResponse> {
    return this.requestJson<DeleteResponse>("DELETE", `/api/v1/jobs/${encodeURIComponent(id)}`);
  }

  clearFinishedPublishJobs(accountId?: string): Promise<{ deleted: number }> {
    return this.requestJson<{ deleted: number }>(
      "POST",
      "/api/v1/jobs/clear-finished",
      accountId ? { accountId } : {},
    );
  }

  // ---- Logs ----

  listLogs(params?: LogsQueryParams): Promise<FillReport[]> {
    return this.requestJson<FillReport[]>("GET", "/api/v1/logs", undefined, {
      accountId: params?.accountId,
      workId: params?.workId,
      platform: params?.platform,
      limit: params?.limit,
    });
  }

  createLog(report: FillReport): Promise<FillReport> {
    return this.requestJson<FillReport>("POST", "/api/v1/logs", report);
  }

  // ---- Settings ----

  getSettings(): Promise<AppSettings> {
    return this.requestJson<AppSettings>("GET", "/api/v1/settings");
  }

  updateSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
    return this.requestJson<AppSettings>("PATCH", "/api/v1/settings", patch);
  }

  // ---- System Utilities ----

  revealInFinder(path: string): Promise<RevealResponse> {
    return this.requestJson<RevealResponse>("POST", "/api/v1/system/reveal", { path });
  }

  probeVideo(path: string): Promise<ProbeVideoResponse> {
    return this.requestJson<ProbeVideoResponse>("POST", "/api/v1/system/probe-video", { path });
  }

  extractFrame(req: ExtractFrameRequest): Promise<ExtractFrameResponse> {
    return this.requestJson<ExtractFrameResponse>("POST", "/api/v1/system/extract-frame", req);
  }

  syncExternal(): Promise<SyncExternalResponse> {
    return this.requestJson<SyncExternalResponse>("POST", "/api/v1/system/sync-external");
  }

  // ---- Managed Media Library, Backup & MCP ----

  getMediaStats(): Promise<MediaLibraryStats> {
    return this.requestJson<MediaLibraryStats>("GET", "/api/v1/system/media-stats");
  }

  openDirectory(path?: string): Promise<OpenDirectoryResponse> {
    return this.requestJson<OpenDirectoryResponse>(
      "POST",
      "/api/v1/system/open-dir",
      path !== undefined ? { path } : {},
    );
  }

  pickDirectory(defaultPath?: string): Promise<PickDirectoryResponse> {
    return this.requestJson<PickDirectoryResponse>(
      "POST",
      "/api/v1/system/pick-dir",
      defaultPath !== undefined ? { defaultPath } : {},
    );
  }

  migrateMediaLibrary(opts?: MigrateMediaRequest): Promise<MigrateMediaResponse> {
    return this.requestJson<MigrateMediaResponse>(
      "POST",
      "/api/v1/system/migrate-media",
      opts ?? {},
    );
  }

  exportBackup(): Promise<BackupBundle> {
    return this.requestJson<BackupBundle>("GET", "/api/v1/system/backup");
  }

  importBackup(bundle: Partial<BackupBundle>): Promise<ImportBackupResponse> {
    return this.requestJson<ImportBackupResponse>("POST", "/api/v1/system/backup", bundle);
  }

  private async postMcpRpc(
    payload: Record<string, unknown>,
    sessionId?: string | null,
  ): Promise<{ json: Record<string, unknown>; sessionId: string | null }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const extraHeaders: Record<string, string> = {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      };
      if (sessionId) {
        extraHeaders["Mcp-Session-Id"] = sessionId;
      }

      const response = await this.fetchImpl(this.getMcpUrl(), {
        method: "POST",
        headers: this.buildHeaders(extraHeaders),
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      const returnedSessionId = response.headers.get("mcp-session-id") ?? sessionId ?? null;
      const rawText = await response.text();

      if (!response.ok) {
        let message = `MCP HTTP request failed (${response.status} ${response.statusText})`;
        try {
          const errObj = JSON.parse(rawText) as Record<string, unknown>;
          if (typeof errObj.error === "string") {
            message = errObj.error;
          } else if (
            errObj.error &&
            typeof errObj.error === "object" &&
            typeof (errObj.error as Record<string, unknown>).message === "string"
          ) {
            message = String((errObj.error as Record<string, unknown>).message);
          } else if (typeof errObj.message === "string") {
            message = errObj.message;
          }
        } catch {
          if (rawText.trim()) message = rawText.trim();
        }
        throw new CreatorFlowApiError(message, response.status);
      }

      // Support both plain application/json and SSE ("data: {...}") Streamable HTTP responses
      const trimmed = rawText.trim();
      let parsed: Record<string, unknown>;
      if (trimmed.startsWith("data:") || trimmed.includes("\ndata:")) {
        const dataLine = trimmed
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).trim())
          .find((l) => l.startsWith("{"));
        if (!dataLine) {
          throw new Error("Empty SSE payload from MCP server");
        }
        parsed = JSON.parse(dataLine) as Record<string, unknown>;
      } else {
        parsed = JSON.parse(trimmed) as Record<string, unknown>;
      }

      return { json: parsed, sessionId: returnedSessionId };
    } finally {
      clearTimeout(timer);
    }
  }

  async testMcp(): Promise<McpTestResponse> {
    try {
      const initRes = await this.postMcpRpc({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: {
            name: "creatorflow-client",
            version: "0.2.0",
          },
        },
      });

      const initError = initRes.json.error as Record<string, unknown> | undefined;
      if (initError) {
        return {
          ok: false,
          tools: [],
          error:
            typeof initError.message === "string"
              ? initError.message
              : "MCP initialize returned an error",
        };
      }

      const initResult = (initRes.json.result ?? {}) as Record<string, unknown>;
      const protocolVersion =
        typeof initResult.protocolVersion === "string" ? initResult.protocolVersion : undefined;
      const serverInfo = (initResult.serverInfo ?? {}) as Record<string, unknown>;
      const serverName = typeof serverInfo.name === "string" ? serverInfo.name : undefined;
      const serverVersion =
        typeof serverInfo.version === "string" ? serverInfo.version : undefined;

      const listRes = await this.postMcpRpc(
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/list",
          params: {},
        },
        initRes.sessionId,
      );

      const listError = listRes.json.error as Record<string, unknown> | undefined;
      if (listError) {
        return {
          ok: false,
          protocolVersion,
          serverName,
          serverVersion,
          tools: [],
          error:
            typeof listError.message === "string"
              ? listError.message
              : "MCP tools/list returned an error",
        };
      }

      const listResult = (listRes.json.result ?? {}) as Record<string, unknown>;
      const rawTools = Array.isArray(listResult.tools) ? listResult.tools : [];
      const tools: McpToolSummary[] = rawTools
        .filter(
          (t): t is Record<string, unknown> =>
            Boolean(t && typeof t === "object" && typeof (t as Record<string, unknown>).name === "string"),
        )
        .map((t) => ({
          name: String(t.name),
          ...(typeof t.description === "string" ? { description: t.description } : {}),
        }));

      return {
        ok: true,
        protocolVersion,
        serverName,
        serverVersion,
        tools,
      };
    } catch (err) {
      return {
        ok: false,
        tools: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}
