import {
  computeWorkStatus,
  createDefaultPublishStates,
  createDefaultWorkCommon,
  createDefaultWorkPlatforms,
  CreatorFlowApiClient,
  mapExternalResponseToWorkInputs,
  PLATFORM_RULES,
  resolvePlatformPayload,
  type Account,
  type AppSettings,
  type AssetKind,
  type CreateWorkInput,
  type CustomSelectorsMap,
  type ExternalApiConfig,
  type FillReport,
  type PlatformId,
  type RevealResponse,
  type UpdatePublishStateInput,
  type Work,
  type WorksListResponse,
  type WorksQueryParams,
} from "@creatorflow/shared";
import { uint8ArrayToBase64 } from "./binary";
import { revealVideoLabel } from "./platform";
import type {
  ContentRequest,
  HealthCheckResult,
  SerializedBinaryAsset,
} from "./messages";
import {
  getExternalPublishStates,
  saveExternalPublishState,
  type ExtensionSettings,
} from "./storage";

export const MAX_INLINE_VIDEO_BYTES = 512 * 1024 * 1024; // 512 MiB chunked transfer cap
/** 12 MiB raw binary (~16 MiB base64) per IPC frame, safely 4x under Chrome's 64 MiB sendMessage limit */
export const VIDEO_IPC_CHUNK_BYTES = 12 * 1024 * 1024;

function createLocalClient(settings: ExtensionSettings): CreatorFlowApiClient {
  return new CreatorFlowApiClient({
    baseUrl: settings.localApiUrl,
    apiKey: settings.localApiKey,
    timeoutMs: 25_000,
  });
}

function buildExternalRequestUrl(cfg: ExternalApiConfig): string {
  const base = cfg.baseUrl.trim().replace(/\/+$/, "");
  const ep = cfg.listEndpoint.trim();
  if (!base && /^https?:\/\//i.test(ep)) return ep;
  if (!ep) return base;
  return `${base}${ep.startsWith("/") ? "" : "/"}${ep}`;
}

function buildExternalHeaders(cfg: ExternalApiConfig): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...(cfg.headers ?? {}),
  };
  const authName = cfg.authHeaderName?.trim();
  const authVal = cfg.authHeaderValue?.trim();
  if (authName && authVal) {
    headers[authName] = authVal;
  }
  return headers;
}

function hydrateExternalWork(
  input: CreateWorkInput,
  index: number,
  savedStates: Record<string, Partial<Record<PlatformId, Work["publishStates"][PlatformId]>>>,
): Work {
  const id = input.externalId?.trim() || `ext-work-${index + 1}`;
  const defaultsPlatforms = createDefaultWorkPlatforms();
  const publishStates = createDefaultPublishStates();
  const persisted = savedStates[id];
  if (persisted) {
    for (const [k, v] of Object.entries(persisted)) {
      if (v) {
        publishStates[k as PlatformId] = v;
      }
    }
  }
  const now = new Date().toISOString();
  const common = createDefaultWorkCommon(input.common);
  const platforms: Work["platforms"] = {
    bilibili: { ...defaultsPlatforms.bilibili, ...(input.platforms?.bilibili ?? {}) },
    douyin: { ...defaultsPlatforms.douyin, ...(input.platforms?.douyin ?? {}) },
    xiaohongshu: { ...defaultsPlatforms.xiaohongshu, ...(input.platforms?.xiaohongshu ?? {}) },
    channels: { ...defaultsPlatforms.channels, ...(input.platforms?.channels ?? {}) },
    kuaishou: { ...defaultsPlatforms.kuaishou, ...(input.platforms?.kuaishou ?? {}) },
  };
  const status = computeWorkStatus(publishStates, input.status ?? "ready");

  return {
    id,
    externalId: input.externalId ?? id,
    status,
    common,
    platforms,
    publishStates,
    notes: input.notes,
    createdAt: now,
    updatedAt: now,
  };
}

async function fetchExternalWorksRaw(cfg: ExternalApiConfig): Promise<Work[]> {
  const url = buildExternalRequestUrl(cfg);
  if (!url) {
    throw new Error("未配置外部 API 地址");
  }
  const resp = await fetch(url, {
    method: cfg.method ?? "GET",
    headers: buildExternalHeaders(cfg),
  });
  if (!resp.ok) {
    throw new Error(`外部 API 请求失败 (${resp.status} ${resp.statusText})`);
  }
  const json = await resp.json();
  const inputs = mapExternalResponseToWorkInputs(json, cfg.mapping);
  const savedStates = await getExternalPublishStates();
  return inputs.map((item, idx) => hydrateExternalWork(item, idx, savedStates));
}

export async function checkApiHealth(settings: ExtensionSettings): Promise<HealthCheckResult> {
  const start = performance.now();
  try {
    if (settings.mode === "local") {
      const client = createLocalClient(settings);
      const health = await client.health();
      return {
        ok: true,
        mode: "local",
        latencyMs: Math.max(1, Math.round(performance.now() - start)),
        health,
      };
    }

    const items = await fetchExternalWorksRaw(settings.externalApi);
    return {
      ok: true,
      mode: "external",
      latencyMs: Math.max(1, Math.round(performance.now() - start)),
      externalCount: items.length,
      externalSampleTitle: items[0]?.common.title,
    };
  } catch (err) {
    return {
      ok: false,
      mode: settings.mode,
      latencyMs: Math.max(1, Math.round(performance.now() - start)),
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function listWorks(
  settings: ExtensionSettings,
  params?: WorksQueryParams,
): Promise<WorksListResponse> {
  if (settings.mode === "local") {
    const client = createLocalClient(settings);
    return client.listWorks({
      ...params,
      accountId: params?.accountId ?? settings.accountId,
    });
  }

  let items = await fetchExternalWorksRaw(settings.externalApi);
  if (params?.q?.trim()) {
    const q = params.q.trim().toLowerCase();
    items = items.filter(
      (w) =>
        w.common.title.toLowerCase().includes(q) ||
        w.common.shortTitle.toLowerCase().includes(q) ||
        w.common.description.toLowerCase().includes(q) ||
        w.common.tags.some((t) => t.toLowerCase().includes(q)),
    );
  }
  if (params?.status) {
    items = items.filter((w) => w.status === params.status);
  }
  if (params?.platform) {
    const p = params.platform;
    items = items.filter((w) => w.publishStates[p]?.status !== "published");
  }
  const total = items.length;
  const offset = params?.offset ?? 0;
  const limit = params?.limit ?? total;
  return {
    items: items.slice(offset, offset + limit),
    total,
  };
}

export async function getWorkById(settings: ExtensionSettings, id: string): Promise<Work> {
  if (settings.mode === "local") {
    const client = createLocalClient(settings);
    return client.getWork(id);
  }
  const all = await fetchExternalWorksRaw(settings.externalApi);
  const found = all.find((w) => w.id === id);
  if (!found) {
    throw new Error(`未在外部 API 中找到作品: ${id}`);
  }
  return found;
}

export async function updatePublishState(
  settings: ExtensionSettings,
  workId: string,
  platform: PlatformId,
  input: UpdatePublishStateInput,
): Promise<Work> {
  if (settings.mode === "local") {
    const client = createLocalClient(settings);
    return client.updatePublishState(workId, platform, input);
  }

  const work = await getWorkById(settings, workId);
  const prev = work.publishStates[platform] ?? { status: "pending" as const };
  const nextState = {
    ...prev,
    ...(input.status !== undefined ? { status: input.status } : {}),
    ...(input.publishedUrl !== undefined ? { publishedUrl: input.publishedUrl } : {}),
    ...(input.publishedAt !== undefined ? { publishedAt: input.publishedAt } : {}),
    ...(input.lastFilledAt !== undefined ? { lastFilledAt: input.lastFilledAt } : {}),
    ...(input.lastError !== undefined ? { lastError: input.lastError } : {}),
  };
  await saveExternalPublishState(workId, platform, nextState);
  work.publishStates[platform] = nextState;
  work.status = computeWorkStatus(work.publishStates, work.status);
  return work;
}

export async function saveFillLog(
  settings: ExtensionSettings,
  report: FillReport,
): Promise<void> {
  if (settings.mode !== "local") return;
  const client = createLocalClient(settings);
  await client.createLog(report);
}

export async function revealVideoInFinder(
  settings: ExtensionSettings,
  path: string,
): Promise<RevealResponse> {
  if (settings.mode !== "local") {
    throw new Error(`「${revealVideoLabel()}」需要连接本地 CreatorFlow 桌面端`);
  }
  const client = createLocalClient(settings);
  return client.revealInFinder(path);
}

export async function fetchLocalAppSettings(
  settings: ExtensionSettings,
): Promise<AppSettings | null> {
  if (settings.mode !== "local") return null;
  const client = createLocalClient(settings);
  return client.getSettings();
}

export async function listLocalAccounts(settings: ExtensionSettings): Promise<Account[]> {
  if (settings.mode !== "local") return [];
  const client = createLocalClient(settings);
  return client.listAccounts();
}

export async function getLocalAccount(
  settings: ExtensionSettings,
  accountId: string,
): Promise<Account | null> {
  if (settings.mode !== "local") return null;
  const client = createLocalClient(settings);
  try {
    return await client.getAccount(accountId);
  } catch {
    return null;
  }
}

export async function fetchLocalCustomSelectors(
  settings: ExtensionSettings,
): Promise<CustomSelectorsMap> {
  const appSettings = await fetchLocalAppSettings(settings);
  return appSettings?.customSelectors ?? {};
}

export async function pushLocalCustomSelectors(
  settings: ExtensionSettings,
  customSelectors: CustomSelectorsMap,
): Promise<AppSettings | null> {
  if (settings.mode !== "local") return null;
  const client = createLocalClient(settings);
  return client.updateSettings({ customSelectors });
}

function guessMimeAndName(
  urlOrPath: string,
  responseContentType: string | null,
  fallbackName: string,
  fallbackMime: string,
): { fileName: string; mimeType: string } {
  const mimeType =
    responseContentType && !responseContentType.includes("octet-stream")
      ? responseContentType.split(";")[0].trim()
      : fallbackMime;
  try {
    const cleanPath = urlOrPath.split("?")[0];
    const seg = cleanPath.split(/[/\\]/).pop();
    if (seg && /\.[a-z0-9]{2,5}$/i.test(seg)) {
      return { fileName: decodeURIComponent(seg), mimeType };
    }
  } catch {
    // ignore
  }
  // Local asset URLs (`/assets/cover_portrait`) carry no extension: make the fallback name's
  // extension match the served type so a PNG cover is never uploaded as `*.jpg`.
  const extByMime: Record<string, string> = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/jpg": "jpg",
    "image/webp": "webp",
    "image/gif": "gif",
  };
  const ext = extByMime[mimeType.toLowerCase()];
  if (ext && /\.[a-z0-9]{2,5}$/i.test(fallbackName)) {
    return { fileName: fallbackName.replace(/\.[a-z0-9]{2,5}$/i, `.${ext}`), mimeType };
  }
  return { fileName: fallbackName, mimeType };
}

async function fetchHttpBinary(
  url: string,
  headers?: Record<string, string>,
  fallbackName = "asset.jpg",
  fallbackMime = "image/jpeg",
  maxBytes?: number,
): Promise<SerializedBinaryAsset> {
  const resp = await fetch(url, { method: "GET", headers });
  if (!resp.ok) {
    throw new Error(`拉取媒体资源失败 (${resp.status})`);
  }
  const contentLength = Number(resp.headers.get("content-length") || "0");
  if (maxBytes && contentLength > maxBytes) {
    throw new Error(
      `文件体积 ${(contentLength / (1024 * 1024)).toFixed(1)}MB 超过安全直传上限 ${(maxBytes / (1024 * 1024)).toFixed(0)}MB`,
    );
  }
  const buf = await resp.arrayBuffer();
  if (maxBytes && buf.byteLength > maxBytes) {
    throw new Error(
      `文件体积 ${(buf.byteLength / (1024 * 1024)).toFixed(1)}MB 超过安全直传上限 ${(maxBytes / (1024 * 1024)).toFixed(0)}MB`,
    );
  }
  const bytes = new Uint8Array(buf);
  const { fileName, mimeType } = guessMimeAndName(
    url,
    resp.headers.get("content-type"),
    fallbackName,
    fallbackMime,
  );
  return {
    base64: uint8ArrayToBase64(bytes),
    fileName,
    mimeType,
    sizeBytes: bytes.byteLength,
  };
}

async function fetchWorkAsset(
  settings: ExtensionSettings,
  work: Work,
  kind: AssetKind,
  maxBytes?: number,
): Promise<SerializedBinaryAsset | null> {
  const isVideo = kind === "video";
  const externalUrl =
    kind === "cover_4x3"
      ? work.common.covers.fourByThreeUrl?.trim()
      : kind === "cover_landscape"
        ? work.common.covers.landscapeUrl?.trim()
        : kind === "cover_portrait"
          ? work.common.covers.portraitUrl?.trim()
          : /^https?:\/\//i.test(work.common.video.localPath ?? "")
            ? work.common.video.localPath.trim()
            : undefined;

  const hasLocalPath =
    kind === "cover_4x3"
      ? Boolean(work.common.covers.fourByThreePath?.trim())
      : kind === "cover_landscape"
        ? Boolean(work.common.covers.landscapePath?.trim())
        : kind === "cover_portrait"
          ? Boolean(work.common.covers.portraitPath?.trim())
          : Boolean(work.common.video.localPath?.trim());

  // 1. Local Desktop API asset streaming proxy (CORS-free in Service Worker)
  if (settings.mode === "local" && hasLocalPath) {
    if (isVideo && work.common.video.sizeBytes && maxBytes && work.common.video.sizeBytes > maxBytes) {
      throw new Error(
        `视频体积 ${(work.common.video.sizeBytes / (1024 * 1024)).toFixed(1)}MB 超过 ${(maxBytes / (1024 * 1024)).toFixed(0)}MB 直传限制，请使用「${revealVideoLabel()}」拖入上传`,
      );
    }
    const client = createLocalClient(settings);
    const assetUrl = client.getAssetUrl(work.id, kind);
    const headers: Record<string, string> = {};
    if (settings.localApiKey.trim()) {
      headers.Authorization = `Bearer ${settings.localApiKey.trim()}`;
    }
    return fetchHttpBinary(
      assetUrl,
      headers,
      isVideo ? work.common.video.fileName || `${work.id}.mp4` : `${work.id}-${kind}.jpg`,
      isVideo ? "video/mp4" : "image/jpeg",
      maxBytes,
    );
  }

  // 2. Direct HTTP/HTTPS URL (works in both external API mode and local URL fallback)
  if (externalUrl && /^https?:\/\//i.test(externalUrl)) {
    const headers =
      settings.mode === "external" ? buildExternalHeaders(settings.externalApi) : undefined;
    return fetchHttpBinary(
      externalUrl,
      headers,
      isVideo ? `${work.id}.mp4` : `${work.id}-${kind}.jpg`,
      isVideo ? "video/mp4" : "image/jpeg",
      maxBytes,
    );
  }

  return null;
}

export interface PreparedFillAssets {
  coverAsset: SerializedBinaryAsset | null;
  fourByThreeCoverAsset: SerializedBinaryAsset | null;
  landscapeCoverAsset: SerializedBinaryAsset | null;
  portraitCoverAsset: SerializedBinaryAsset | null;
  videoAsset: SerializedBinaryAsset | null;
  warnings: string[];
}

/**
 * Fetches all binary assets needed for a platform fill run inside the Service Worker
 * so Content Scripts receive pure base64 payloads with zero Mixed Content / CORS errors.
 */
export async function prepareFillAssets(
  settings: ExtensionSettings,
  work: Work,
  platform: PlatformId,
  opts: { uploadCover: boolean; uploadVideoSmallOnly: boolean },
): Promise<PreparedFillAssets> {
  const warnings: string[] = [];
  let coverAsset: SerializedBinaryAsset | null = null;
  let fourByThreeCoverAsset: SerializedBinaryAsset | null = null;
  let landscapeCoverAsset: SerializedBinaryAsset | null = null;
  let portraitCoverAsset: SerializedBinaryAsset | null = null;
  let videoAsset: SerializedBinaryAsset | null = null;

  const resolved = resolvePlatformPayload(work, platform);
  const rule = PLATFORM_RULES[platform];

  if (opts.uploadCover) {
    const hasFourByThree = Boolean(
      work.common.covers.fourByThreePath?.trim() || work.common.covers.fourByThreeUrl?.trim(),
    );
    const hasLandscape = Boolean(
      work.common.covers.landscapePath?.trim() || work.common.covers.landscapeUrl?.trim(),
    );
    const hasPortrait = Boolean(
      work.common.covers.portraitPath?.trim() || work.common.covers.portraitUrl?.trim(),
    );

    const needFourByThree =
      hasFourByThree &&
      (resolved.coverKind === "four_by_three" ||
        resolved.secondaryCoverKind === "four_by_three" ||
        (rule.features.supportsDualCover && rule.features.supportsFourByThreeCover));
    const needLandscape =
      hasLandscape &&
      (resolved.coverKind === "landscape" ||
        resolved.secondaryCoverKind === "landscape" ||
        (rule.features.supportsDualCover && rule.features.supportsLandscapeCover));
    const needPortrait =
      hasPortrait &&
      (resolved.coverKind === "portrait" ||
        resolved.secondaryCoverKind === "portrait" ||
        (rule.features.supportsDualCover && rule.features.supportsPortraitCover));

    if (needFourByThree) {
      try {
        fourByThreeCoverAsset = await fetchWorkAsset(settings, work, "cover_4x3", 30 * 1024 * 1024);
      } catch (err) {
        warnings.push(`4:3 封面拉取失败: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if (needLandscape) {
      try {
        landscapeCoverAsset = await fetchWorkAsset(settings, work, "cover_landscape", 30 * 1024 * 1024);
      } catch (err) {
        warnings.push(`16:9 封面拉取失败: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if (needPortrait) {
      try {
        portraitCoverAsset = await fetchWorkAsset(settings, work, "cover_portrait", 30 * 1024 * 1024);
      } catch (err) {
        warnings.push(`3:4 封面拉取失败: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // Resolve primary coverAsset according to resolved.coverKind with graceful fallback
    coverAsset =
      resolved.coverKind === "four_by_three"
        ? (fourByThreeCoverAsset ?? landscapeCoverAsset ?? portraitCoverAsset)
        : resolved.coverKind === "landscape"
          ? (landscapeCoverAsset ?? fourByThreeCoverAsset ?? portraitCoverAsset)
          : (portraitCoverAsset ?? fourByThreeCoverAsset ?? landscapeCoverAsset);
  }

  if (opts.uploadVideoSmallOnly) {
    try {
      videoAsset = await fetchWorkAsset(settings, work, "video", MAX_INLINE_VIDEO_BYTES);
    } catch (err) {
      warnings.push(`小视频直传跳过: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return {
    coverAsset,
    fourByThreeCoverAsset,
    landscapeCoverAsset,
    portraitCoverAsset,
    videoAsset,
    warnings,
  };
}

export type StreamVideoToTabResult =
  | {
      ok: true;
      transferId: string;
      fileName: string;
      mimeType: string;
      sizeBytes: number;
    }
  | {
      ok: false;
      warning: string;
    };

/**
 * Streams a work's video file from Local Desktop API (or remote HTTP URL) to a tab's
 * Content Script in 12 MiB binary chunks (~16 MiB base64 per message), completely bypassing
 * Chrome MV3's 64 MiB single `tabs.sendMessage` IPC limit while keeping Service Worker RAM low.
 */
export async function streamWorkVideoToTab(
  settings: ExtensionSettings,
  work: Work,
  sendToTab: <TResp>(msg: ContentRequest) => Promise<TResp>,
  onProgress?: (sentBytes: number, totalBytes: number) => void,
): Promise<StreamVideoToTabResult> {
  const rawPath = work.common.video.localPath?.trim() ?? "";
  if (!rawPath) {
    return { ok: false, warning: "该作品未配置本地视频文件路径" };
  }

  let assetUrl = "";
  let headers: Record<string, string> | undefined;
  const isRemoteUrl = /^https?:\/\//i.test(rawPath);

  if (settings.mode === "local" && !isRemoteUrl) {
    if (work.common.video.sizeBytes && work.common.video.sizeBytes > MAX_INLINE_VIDEO_BYTES) {
      return {
        ok: false,
        warning: `视频体积 ${(work.common.video.sizeBytes / (1024 * 1024)).toFixed(1)}MB 超过 ${(MAX_INLINE_VIDEO_BYTES / (1024 * 1024)).toFixed(0)}MB 直传上限，请使用「${revealVideoLabel()}」拖入上传`,
      };
    }
    const client = createLocalClient(settings);
    assetUrl = client.getAssetUrl(work.id, "video");
    headers = {};
    if (settings.localApiKey.trim()) {
      headers.Authorization = `Bearer ${settings.localApiKey.trim()}`;
    }
  } else if (isRemoteUrl) {
    assetUrl = rawPath;
    headers = settings.mode === "external" ? buildExternalHeaders(settings.externalApi) : undefined;
  } else {
    return { ok: false, warning: "外部 API 模式不支持读取本机绝对路径视频文件" };
  }

  let resp: Response;
  try {
    resp = await fetch(assetUrl, { method: "GET", headers });
  } catch (err) {
    return {
      ok: false,
      warning: `拉取视频资源失败: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (!resp.ok) {
    return { ok: false, warning: `拉取视频资源失败 (${resp.status})` };
  }

  const headerLen = Number(resp.headers.get("content-length") || "0");
  const expectedTotal = headerLen > 0 ? headerLen : (work.common.video.sizeBytes ?? 0);
  if (expectedTotal > MAX_INLINE_VIDEO_BYTES) {
    return {
      ok: false,
      warning: `视频体积 ${(expectedTotal / (1024 * 1024)).toFixed(1)}MB 超过 ${(MAX_INLINE_VIDEO_BYTES / (1024 * 1024)).toFixed(0)}MB 直传上限，请手动拖入上传`,
    };
  }

  const { fileName, mimeType } = guessMimeAndName(
    assetUrl,
    resp.headers.get("content-type"),
    work.common.video.fileName || `${work.id}.mp4`,
    "video/mp4",
  );

  const transferId = `vtx-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

  try {
    const startRes = await sendToTab<{ ok: boolean; error?: string }>({
      type: "VIDEO_TRANSFER_START",
      transferId,
      fileName,
      mimeType,
      totalBytes: expectedTotal,
    });
    if (!startRes?.ok) {
      throw new Error(startRes?.error || "初始化视频分片传输失败");
    }

    let chunkIndex = 0;
    let totalSent = 0;

    const emitChunk = async (bytes: Uint8Array) => {
      if (bytes.byteLength === 0) return;
      totalSent += bytes.byteLength;
      if (totalSent > MAX_INLINE_VIDEO_BYTES) {
        throw new Error(
          `视频体积超过 ${(MAX_INLINE_VIDEO_BYTES / (1024 * 1024)).toFixed(0)}MB 安全直传上限`,
        );
      }
      const chunkRes = await sendToTab<{ ok: boolean; error?: string }>({
        type: "VIDEO_TRANSFER_CHUNK",
        transferId,
        index: chunkIndex++,
        base64: uint8ArrayToBase64(bytes),
      });
      if (!chunkRes?.ok) {
        throw new Error(chunkRes?.error || `视频分片 #${chunkIndex} 传输失败`);
      }
      onProgress?.(totalSent, expectedTotal || totalSent);
    };

    if (resp.body && typeof resp.body.getReader === "function") {
      const reader = resp.body.getReader();
      let pendingParts: Uint8Array[] = [];
      let pendingBytes = 0;

      const flushPending = async () => {
        if (pendingBytes === 0) return;
        let combined: Uint8Array;
        if (pendingParts.length === 1) {
          combined = pendingParts[0];
        } else {
          combined = new Uint8Array(pendingBytes);
          let offset = 0;
          for (const part of pendingParts) {
            combined.set(part, offset);
            offset += part.byteLength;
          }
        }
        pendingParts = [];
        pendingBytes = 0;

        for (let off = 0; off < combined.byteLength; off += VIDEO_IPC_CHUNK_BYTES) {
          const slice = combined.subarray(off, Math.min(off + VIDEO_IPC_CHUNK_BYTES, combined.byteLength));
          await emitChunk(slice);
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          pendingParts.push(value);
          pendingBytes += value.byteLength;
          if (pendingBytes >= VIDEO_IPC_CHUNK_BYTES) {
            await flushPending();
          }
        }
      }
      await flushPending();
    } else {
      const buf = new Uint8Array(await resp.arrayBuffer());
      for (let off = 0; off < buf.byteLength; off += VIDEO_IPC_CHUNK_BYTES) {
        const slice = buf.subarray(off, Math.min(off + VIDEO_IPC_CHUNK_BYTES, buf.byteLength));
        await emitChunk(slice);
      }
    }

    if (totalSent === 0) {
      throw new Error("读取到的视频文件为空 (0 字节)");
    }

    return {
      ok: true,
      transferId,
      fileName,
      mimeType,
      sizeBytes: totalSent,
    };
  } catch (err) {
    await sendToTab({ type: "VIDEO_TRANSFER_ABORT", transferId }).catch(() => {});
    return {
      ok: false,
      warning: `视频传输失败: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
