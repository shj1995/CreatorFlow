import {
  createDefaultFillOptions,
  detectPlatformFromUrl,
  type BinaryAssetPayload,
  type FillContext,
  type FillStepResult,
} from "@creatorflow/shared";
import { base64ToUint8Array } from "../shared/binary";
import type { ContentRequest, SerializedBinaryAsset } from "../shared/messages";
import { getAdapter, getAdapterForUrl } from "./adapters/registry";
import { prefillBilibiliMetadata, watchBilibiliEdits, type BilibiliFillContext } from "./adapters/bilibili";
import { fillSmallVideoUpload } from "./adapters/shared";
import {
  executeOptInPublishClick,
  inspectPlatformPageState,
} from "./core/automation-probes";
import { inspectPageDiagnostics, runStep } from "./core/dom-engine";

declare global {
  interface Window {
    __CREATORFLOW_CONTENT_LOADED__?: boolean;
  }
}

// A reload or navigation starts a new content script with a new id. The background
// compares it with the id of the page that received the upload before filling or clicking.
const documentId =
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
const PAGE_CHANGED_ERROR = "投稿页在上传后已刷新或跳转，原视频上传已中断。为避免填到其他稿件，已停止，请重新执行";

function decodeAsset(asset?: SerializedBinaryAsset | null): BinaryAssetPayload | null {
  if (!asset || !asset.base64) return null;
  return {
    bytes: base64ToUint8Array(asset.base64),
    fileName: asset.fileName,
    mimeType: asset.mimeType,
  };
}

interface PendingVideoTransfer {
  fileName: string;
  mimeType: string;
  totalBytes: number;
  chunks: Uint8Array[];
  createdAt: number;
}

const pendingVideoTransfers = new Map<string, PendingVideoTransfer>();

// One content script per document. Join only the prefill of this exact upload.
let pendingPrefill: {
  runId: string;
  workId: string;
  controller: AbortController;
  edits: ReturnType<typeof watchBilibiliEdits>;
  done: Promise<void>;
} | undefined;

function cancelPrefill() {
  pendingPrefill?.controller.abort();
  pendingPrefill = undefined;
}

function pruneStaleVideoTransfers(): void {
  const cutoff = Date.now() - 5 * 60 * 1000;
  for (const [id, session] of pendingVideoTransfers.entries()) {
    if (session.createdAt < cutoff) {
      session.chunks.length = 0;
      pendingVideoTransfers.delete(id);
    }
  }
}

function consumeTransferredVideoFile(transferId?: string): File | null {
  if (!transferId) return null;
  const session = pendingVideoTransfers.get(transferId);
  if (!session) return null;
  pendingVideoTransfers.delete(transferId);
  const parts = session.chunks.map((c) => {
    // Pass exact backing slice to File constructor without concatenating all chunks into one buffer
    return c.byteOffset === 0 && c.byteLength === c.buffer.byteLength
      ? (c.buffer as ArrayBuffer)
      : (c.buffer.slice(c.byteOffset, c.byteOffset + c.byteLength) as ArrayBuffer);
  });
  session.chunks.length = 0;
  return new File(parts, session.fileName, {
    type: session.mimeType || "video/mp4",
    lastModified: Date.now(),
  });
}

if (!window.__CREATORFLOW_CONTENT_LOADED__) {
  window.__CREATORFLOW_CONTENT_LOADED__ = true;

  chrome.runtime.onMessage.addListener((message: ContentRequest, _sender, sendResponse) => {
    if (!message || typeof message.type !== "string") {
      return false;
    }

    if (message.type === "VIDEO_TRANSFER_START") {
      pruneStaleVideoTransfers();
      pendingVideoTransfers.set(message.transferId, {
        fileName: message.fileName,
        mimeType: message.mimeType,
        totalBytes: message.totalBytes,
        chunks: [],
        createdAt: Date.now(),
      });
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === "VIDEO_TRANSFER_CHUNK") {
      const session = pendingVideoTransfers.get(message.transferId);
      if (!session) {
        sendResponse({ ok: false, error: "视频分片传输会话不存在或已过期" });
        return false;
      }
      try {
        session.chunks.push(base64ToUint8Array(message.base64));
        sendResponse({ ok: true });
      } catch (err) {
        pendingVideoTransfers.delete(message.transferId);
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return false;
    }

    if (message.type === "VIDEO_TRANSFER_ABORT") {
      const session = pendingVideoTransfers.get(message.transferId);
      if (session) {
        session.chunks.length = 0;
        pendingVideoTransfers.delete(message.transferId);
      }
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === "PING_PLATFORM") {
      const adapter = getAdapterForUrl(window.location.href);
      const platform = adapter?.id ?? detectPlatformFromUrl(window.location.href);
      sendResponse({
        platform,
        url: window.location.href,
        title: document.title,
      });
      return false;
    }

    if (message.type === "CAPTURE_CURRENT_URL") {
      sendResponse({
        ok: true,
        url: window.location.href,
        title: document.title,
      });
      return false;
    }

    if (message.type === "DIAGNOSE_PAGE") {
      try {
        const data = inspectPageDiagnostics(document);
        sendResponse({ ok: true, data });
      } catch (err) {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return false;
    }

    if (message.type === "CHECK_PAGE_STATE") {
      try {
        const state = inspectPlatformPageState(message.platform, document);
        sendResponse({ ok: true, state: { ...state, documentId } });
      } catch (err) {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return false;
    }

    if (message.type === "EXECUTE_PUBLISH_CLICK") {
      if (message.expectedDocumentId && message.expectedDocumentId !== documentId) {
        sendResponse({ ok: false, error: PAGE_CHANGED_ERROR });
        return false;
      }
      executeOptInPublishClick(message.platform, document)
        .then((result) => sendResponse({ ok: true, result }))
        .catch((err) => {
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        });
      return true;
    }

    if (message.type === "CANCEL_BILIBILI_PREFILL") {
      if (pendingPrefill?.runId === message.runId) cancelPrefill();
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === "PREFILL_BILIBILI") {
      try {
        if (pendingPrefill?.runId !== message.runId) {
          const state = inspectPlatformPageState("bilibili", document);
          if (getAdapterForUrl(window.location.href)?.id !== "bilibili" ||
              state.uploadPhase !== "uploading" || !state.uploading || !state.bilibiliMetadataReady) {
            sendResponse({ ok: false, error: "投稿表单尚不可用，等待正式填充" });
            return false;
          }
          cancelPrefill();
          const controller = new AbortController();
          const edits = watchBilibiliEdits(document, controller.signal);
          const timeout = setTimeout(() => controller.abort(), 12_000);
          const done = prefillBilibiliMetadata({
            work: message.work, options: message.options,
            customSelectors: message.customSelectors, doc: document, bilibiliEdits: edits,
          }, controller.signal)
            .catch(() => { /* The final fill will inspect every field again. */ })
            .finally(() => clearTimeout(timeout));
          pendingPrefill = { runId: message.runId, workId: message.work.id, controller, edits, done };
        }
        sendResponse({ ok: true });
      } catch (error) {
        sendResponse({ ok: false, error: String(error) });
      }
      return false;
    }

    if (message.type === "EXECUTE_UPLOAD_VIDEO") {
      cancelPrefill();
      const run = async () => {
        const videoFile = consumeTransferredVideoFile(message.videoTransferId);
        const ctx: FillContext & { videoFile?: File | null } = {
          work: message.work,
          options: {
            ...createDefaultFillOptions(),
            fillTitle: false,
            fillDescription: false,
            fillTags: false,
            uploadCover: false,
            fillOriginal: false,
            fillChapters: false,
            fillExtra: false,
            fillSchedule: false,
            uploadVideoSmallOnly: true,
          },
          videoAsset: decodeAsset(message.videoAsset),
          videoFile,
          customSelectors: message.customSelectors,
          doc: document,
        };

        const step = await runStep("video", "上传视频文件", async () => {
          const res = await fillSmallVideoUpload(message.platform, ctx);
          if (typeof res !== "string" && res.status === "success") {
            return {
              ...res,
              message: `${res.message}，请待平台上传解析完成后再点击「一键智能填充」`,
            };
          }
          return res;
        });

        return { ok: true, step, documentId };
      };

      run()
        .then((res) => sendResponse(res))
        .catch((err) => {
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        });

      return true;
    }

    if (message.type === "EXECUTE_FILL") {
      const run = async () => {
        if (message.expectedDocumentId && message.expectedDocumentId !== documentId) {
          throw new Error(PAGE_CHANGED_ERROR);
        }
        const adapter = getAdapterForUrl(window.location.href) ?? getAdapter(message.platform);
        if (!adapter) {
          throw new Error(`未找到平台适配器: ${message.platform}`);
        }

        const prefill = pendingPrefill;
        if (prefill && prefill.runId === message.runId) {
          if (adapter.id !== "bilibili" || message.platform !== "bilibili" ||
              prefill.workId !== message.work.id) {
            cancelPrefill();
            throw new Error("投稿页或作品已变化，停止填写");
          }
          await prefill.done;
          if (pendingPrefill !== prefill) throw new Error("上传期间的预填任务已取消");
          const state = inspectPlatformPageState("bilibili", document);
          if (getAdapterForUrl(window.location.href)?.id !== "bilibili" ||
              state.needsLogin || state.hasCaptcha || state.uploadError) {
            cancelPrefill();
            throw new Error(state.reason || "投稿页状态已变化，停止填写");
          }
        } else {
          cancelPrefill();
        }
        const videoFile = consumeTransferredVideoFile(message.videoTransferId);
        const ctx: BilibiliFillContext & { videoFile?: File | null } = {
          work: message.work,
          options: message.options,
          bilibiliEdits: pendingPrefill?.edits,
          coverAsset: decodeAsset(message.coverAsset),
          fourByThreeCoverAsset: decodeAsset(message.fourByThreeCoverAsset),
          landscapeCoverAsset: decodeAsset(message.landscapeCoverAsset),
          portraitCoverAsset: decodeAsset(message.portraitCoverAsset),
          videoAsset: decodeAsset(message.videoAsset),
          videoFile,
          customSelectors: message.customSelectors,
          doc: document,
          onStepProgress: (step: FillStepResult) => {
            chrome.runtime
              .sendMessage({
                type: "FILL_STEP_PROGRESS",
                runId: message.runId,
                workId: message.work.id,
                platform: adapter.id,
                step,
              })
              .catch(() => {
                // Ignore if Side Panel closed mid-fill
              });
          },
        };

        try {
          const report = await adapter.fill(ctx);
          return { ok: true, report };
        } finally {
          if (prefill && prefill === pendingPrefill) cancelPrefill();
        }
      };

      run()
        .then((res) => sendResponse(res))
        .catch((err) => {
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        });

      return true;
    }

    return false;
  });
}
