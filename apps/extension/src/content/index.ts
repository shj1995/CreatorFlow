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
import { fillSmallVideoUpload } from "./adapters/shared";
import { inspectPageDiagnostics, runStep } from "./core/dom-engine";

declare global {
  interface Window {
    __CREATORFLOW_CONTENT_LOADED__?: boolean;
  }
}

function decodeAsset(asset?: SerializedBinaryAsset | null): BinaryAssetPayload | null {
  if (!asset || !asset.base64) return null;
  return {
    bytes: base64ToUint8Array(asset.base64),
    fileName: asset.fileName,
    mimeType: asset.mimeType,
  };
}

if (!window.__CREATORFLOW_CONTENT_LOADED__) {
  window.__CREATORFLOW_CONTENT_LOADED__ = true;

  chrome.runtime.onMessage.addListener((message: ContentRequest, _sender, sendResponse) => {
    if (!message || typeof message.type !== "string") {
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

    if (message.type === "EXECUTE_UPLOAD_VIDEO") {
      const run = async () => {
        const ctx: FillContext = {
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

        return { ok: true, step };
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
        const adapter = getAdapterForUrl(window.location.href) ?? getAdapter(message.platform);
        if (!adapter) {
          throw new Error(`未找到平台适配器: ${message.platform}`);
        }

        const ctx: FillContext = {
          work: message.work,
          options: message.options,
          coverAsset: decodeAsset(message.coverAsset),
          fourByThreeCoverAsset: decodeAsset(message.fourByThreeCoverAsset),
          landscapeCoverAsset: decodeAsset(message.landscapeCoverAsset),
          portraitCoverAsset: decodeAsset(message.portraitCoverAsset),
          videoAsset: decodeAsset(message.videoAsset),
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

        const report = await adapter.fill(ctx);
        return { ok: true, report };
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
