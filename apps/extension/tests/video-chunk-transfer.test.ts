import { afterEach, describe, expect, it, vi } from "vitest";
import { createDefaultWorkCommon, createDefaultWorkPlatforms, createDefaultPublishStates, type Work } from "@creatorflow/shared";
import { injectFileObjectToInput } from "../src/content/core/dom-engine";
import { streamWorkVideoToTab, VIDEO_IPC_CHUNK_BYTES } from "../src/shared/api-gateway";
import { base64ToUint8Array } from "../src/shared/binary";
import type { ContentRequest } from "../src/shared/messages";
import { createDefaultExtensionSettings } from "../src/shared/storage";

function makeWork(localPath = "/tmp/demo-video.mp4", sizeBytes = 0): Work {
  const now = new Date().toISOString();
  return {
    id: "work-chunk-test",
    status: "ready",
    common: createDefaultWorkCommon({
      title: "Chunk Transfer Test",
      video: {
        localPath,
        fileName: "demo-video.mp4",
        sizeBytes,
      },
    }),
    platforms: createDefaultWorkPlatforms(),
    publishStates: createDefaultPublishStates(),
    createdAt: now,
    updatedAt: now,
  };
}

describe("Chunked Video IPC Transfer (bypassing Chrome 64 MiB sendMessage limit)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("streams a large (>12 MiB) ReadableStream in <=12 MiB chunks and reconstructs exact bytes", async () => {
    // 25 MiB synthetic video split across small ReadableStream reads
    const totalLen = 25 * 1024 * 1024 + 12345;
    const raw = new Uint8Array(totalLen);
    // Stamp recognizable byte pattern at boundaries
    raw[0] = 0xde;
    raw[1] = 0xad;
    raw[VIDEO_IPC_CHUNK_BYTES - 1] = 0xbe;
    raw[VIDEO_IPC_CHUNK_BYTES] = 0xef;
    raw[totalLen - 1] = 0x42;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const readStep = 5 * 1024 * 1024;
        for (let off = 0; off < raw.byteLength; off += readStep) {
          controller.enqueue(raw.subarray(off, Math.min(off + readStep, raw.byteLength)));
        }
        controller.close();
      },
    });

    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(stream, {
        status: 200,
        headers: {
          "content-type": "video/mp4",
          "content-length": String(totalLen),
        },
      }),
    );

    const sent: ContentRequest[] = [];
    const receivedChunks: Uint8Array[] = [];
    const progressCalls: Array<[number, number]> = [];

    const res = await streamWorkVideoToTab(
      createDefaultExtensionSettings(),
      makeWork("/tmp/demo-video.mp4", totalLen),
      async (msg) => {
        sent.push(msg);
        if (msg.type === "VIDEO_TRANSFER_CHUNK") {
          // Verify every IPC message stays far under Chrome's 64 MiB limit
          expect(msg.base64.length).toBeLessThan(20 * 1024 * 1024);
          receivedChunks.push(base64ToUint8Array(msg.base64));
        }
        return { ok: true } as never;
      },
      (sentBytes, total) => progressCalls.push([sentBytes, total]),
    );

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.sizeBytes).toBe(totalLen);
      expect(res.fileName).toBe("demo-video.mp4");
    }

    expect(sent[0].type).toBe("VIDEO_TRANSFER_START");
    const chunkMsgs = sent.filter((m) => m.type === "VIDEO_TRANSFER_CHUNK");
    expect(chunkMsgs.length).toBe(3); // 12 MiB + 12 MiB + 1 MiB + 12345B
    expect(progressCalls.length).toBe(3);
    expect(progressCalls[2]).toEqual([totalLen, totalLen]);

    // Verify reconstructed bytes match bit-for-bit
    const totalReceived = receivedChunks.reduce((acc, c) => acc + c.byteLength, 0);
    expect(totalReceived).toBe(totalLen);
    expect(receivedChunks[0][0]).toBe(0xde);
    expect(receivedChunks[0][1]).toBe(0xad);
    expect(receivedChunks[0][VIDEO_IPC_CHUNK_BYTES - 1]).toBe(0xbe);
    expect(receivedChunks[1][0]).toBe(0xef);
    const lastChunk = receivedChunks[receivedChunks.length - 1];
    expect(lastChunk[lastChunk.byteLength - 1]).toBe(0x42);
  });

  it("sends VIDEO_TRANSFER_ABORT when a chunk fails mid-transfer", async () => {
    const buf = new Uint8Array(1024);
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(buf, { status: 200, headers: { "content-type": "video/mp4" } }),
    );

    const sentTypes: string[] = [];
    const res = await streamWorkVideoToTab(
      createDefaultExtensionSettings(),
      makeWork("/tmp/fail.mp4", 1024),
      async (msg) => {
        sentTypes.push(msg.type);
        if (msg.type === "VIDEO_TRANSFER_CHUNK") {
          return { ok: false, error: "tab closed" } as never;
        }
        return { ok: true } as never;
      },
    );

    expect(res.ok).toBe(false);
    expect(sentTypes).toEqual([
      "VIDEO_TRANSFER_START",
      "VIDEO_TRANSFER_CHUNK",
      "VIDEO_TRANSFER_ABORT",
    ]);
  });

  it("injectFileObjectToInput assigns a multi-chunk File cleanly and fires input + change", () => {
    const input = document.createElement("input");
    input.type = "file";
    const events: string[] = [];
    input.addEventListener("input", () => events.push("input"));
    input.addEventListener("change", () => events.push("change"));

    const file = new File([new Uint8Array([1, 2, 3]), new Uint8Array([4, 5])], "big.mp4", {
      type: "video/mp4",
    });
    const ok = injectFileObjectToInput(input, file);
    expect(ok).toBe(true);
    expect(input.files?.length).toBe(1);
    expect(input.files?.[0]?.name).toBe("big.mp4");
    expect(input.files?.[0]?.size).toBe(5);
    expect(events).toEqual(["input", "change"]);
  });
});
