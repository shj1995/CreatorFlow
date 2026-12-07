import { describe, expect, it, vi } from "vitest";
import { CreatorFlowApiClient, CreatorFlowApiError } from "../src/index.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("CreatorFlowApiClient", () => {
  it("constructs URLs, query parameters, and Bearer auth headers correctly", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      jsonResponse({ items: [], total: 0 }),
    );
    const client = new CreatorFlowApiClient({
      baseUrl: "http://127.0.0.1:28650/",
      apiKey: "secret-key-123",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(client.getBaseUrl()).toBe("http://127.0.0.1:28650");
    expect(client.getWebSocketUrl()).toBe("ws://127.0.0.1:28650/ws?token=secret-key-123");
    expect(client.getAssetUrl("w1", "cover_landscape")).toBe(
      "http://127.0.0.1:28650/api/v1/works/w1/asset/cover_landscape",
    );

    const list = await client.listWorks({ q: "Rust", status: "ready", platform: "bilibili", limit: 20 });
    expect(list.total).toBe(0);

    const [calledUrl, init] = fetchMock.mock.calls[0];
    expect(String(calledUrl)).toBe(
      "http://127.0.0.1:28650/api/v1/works?q=Rust&status=ready&platform=bilibili&limit=20",
    );
    expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer secret-key-123");
  });

  it("throws CreatorFlowApiError with status and message on HTTP errors", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ error: "Unauthorized token", code: "AUTH_FAILED" }, 401),
    );
    const client = new CreatorFlowApiClient({
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await expect(client.getSettings()).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof CreatorFlowApiError &&
        err.status === 401 &&
        err.message === "Unauthorized token" &&
        err.code === "AUTH_FAILED"
      );
    });
  });

  it("fetches binary assets and parses filename from Content-Disposition", async () => {
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
    const fetchMock = vi.fn(
      async () =>
        new Response(bytes, {
          status: 200,
          headers: {
            "Content-Type": "image/jpeg",
            "Content-Disposition": 'inline; filename="cover-16x9.jpg"',
          },
        }),
    );
    const client = new CreatorFlowApiClient({
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const asset = await client.fetchAssetBuffer("w1", "cover_landscape");
    expect(asset.mimeType).toBe("image/jpeg");
    expect(asset.fileName).toBe("cover-16x9.jpg");
    expect(Array.from(asset.bytes)).toEqual([0xff, 0xd8, 0xff, 0xe0]);
  });

  it("routes system endpoints and publish updates cleanly", async () => {
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(url)).pathname;
      if (path === "/api/v1/system/probe-video") {
        expect(init?.method).toBe("POST");
        return jsonResponse({
          durationSecs: 120,
          width: 1920,
          height: 1080,
          fps: 60,
          sizeBytes: 1024000,
          codec: "h264",
          aspectRatio: "16:9",
        });
      }
      if (path === "/api/v1/system/sync-external") {
        return jsonResponse({ synced: 3, created: 2, updated: 1, errors: [] });
      }
      return jsonResponse({ ok: true });
    });

    const client = new CreatorFlowApiClient({
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const probe = await client.probeVideo("/tmp/demo.mp4");
    expect(probe.aspectRatio).toBe("16:9");

    const sync = await client.syncExternal();
    expect(sync.synced).toBe(3);
  });

  it("supports V2 media library, directory, backup, delete cleanup, and uploadAssetFromPath endpoints", async () => {
    const sampleWork = {
      id: "w-42",
      status: "ready",
      common: {
        title: "测试作品",
        shortTitle: "测试",
        description: "简介",
        tags: [],
        isOriginal: true,
        video: { localPath: "/Users/demo/Movies/CreatorFlow/works/2026-11/w-42_测试作品/video.mp4" },
        covers: {},
        chapters: [],
      },
      platforms: {},
      publishStates: {},
      createdAt: "2026-11-28T00:00:00.000Z",
      updatedAt: "2026-11-28T00:00:00.000Z",
    };

    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const parsed = new URL(String(url));
      const path = parsed.pathname;

      if (path === "/api/v1/system/media-stats") {
        expect(init?.method).toBe("GET");
        return jsonResponse({
          rootDir: "/Users/demo/Movies/CreatorFlow",
          exists: true,
          totalBytes: 2048000,
          videoCount: 2,
          coverCount: 4,
          workFolderCount: 2,
          dbBytes: 65536,
          dbPath: "/Users/demo/Library/Application Support/CreatorFlow/creatorflow.db",
          mcpBinaryPath: "/Applications/CreatorFlow.app/Contents/MacOS/creatorflow-mcp",
          mcpHttpUrl: "http://127.0.0.1:28650/mcp",
        });
      }
      if (path === "/api/v1/system/open-dir") {
        expect(init?.method).toBe("POST");
        expect(JSON.parse(String(init?.body))).toEqual({ path: "/Users/demo/Movies/CreatorFlow" });
        return jsonResponse({ ok: true, path: "/Users/demo/Movies/CreatorFlow" });
      }
      if (path === "/api/v1/system/pick-dir") {
        expect(init?.method).toBe("POST");
        expect(JSON.parse(String(init?.body))).toEqual({ defaultPath: "/Users/demo/Movies" });
        return jsonResponse({ cancelled: false, path: "/Users/demo/Movies/CreatorFlow" });
      }
      if (path === "/api/v1/system/migrate-media") {
        expect(init?.method).toBe("POST");
        expect(JSON.parse(String(init?.body))).toEqual({
          targetDir: "/Volumes/SSD/CreatorFlow",
          storageMode: "copy",
        });
        return jsonResponse({ migratedWorks: 3, migratedFiles: 5, skipped: 1, errors: [] });
      }
      if (path === "/api/v1/system/backup" && init?.method === "GET") {
        return jsonResponse({
          version: "2.0.0",
          exportedAt: "2026-11-28T10:00:00.000Z",
          works: [sampleWork],
          templates: [],
          settings: {},
        });
      }
      if (path === "/api/v1/system/backup" && init?.method === "POST") {
        return jsonResponse({ worksImported: 1, templatesImported: 0, settingsUpdated: true });
      }
      if (path === "/api/v1/works/w-42/upload-asset/video") {
        expect(init?.method).toBe("POST");
        expect(JSON.parse(String(init?.body))).toEqual({
          localPath: "/tmp/source.mp4",
          storageMode: "copy",
        });
        return jsonResponse({
          work: sampleWork,
          storedPath: sampleWork.common.video.localPath,
          storageMode: "copy",
          clonedCow: true,
          sizeBytes: 1024,
        });
      }
      if (path === "/api/v1/works/w-legacy/upload-asset/cover_landscape") {
        return jsonResponse({
          workId: "w-legacy",
          kind: "cover_landscape",
          localPath: "/tmp/c.jpg",
          assetUrl: "/api/v1/works/w-legacy/asset/cover_landscape",
          sizeBytes: 512,
        });
      }
      if (path === "/api/v1/works/w-legacy" && init?.method === "GET") {
        return jsonResponse({ ...sampleWork, id: "w-legacy" });
      }
      if (path === "/api/v1/works/w-42" && init?.method === "DELETE") {
        expect(parsed.searchParams.get("cleanupMedia")).toBe("true");
        return jsonResponse({ deleted: true, id: "w-42" });
      }
      return jsonResponse({ ok: true });
    });

    const client = new CreatorFlowApiClient({
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const stats = await client.getMediaStats();
    expect(stats.videoCount).toBe(2);
    expect(stats.mcpHttpUrl).toBe("http://127.0.0.1:28650/mcp");

    const opened = await client.openDirectory("/Users/demo/Movies/CreatorFlow");
    expect(opened.ok).toBe(true);

    const picked = await client.pickDirectory("/Users/demo/Movies");
    expect(picked.cancelled).toBe(false);
    expect(picked.path).toBe("/Users/demo/Movies/CreatorFlow");

    const migrated = await client.migrateMediaLibrary({
      targetDir: "/Volumes/SSD/CreatorFlow",
      storageMode: "copy",
    });
    expect(migrated.migratedWorks).toBe(3);

    const backup = await client.exportBackup();
    expect(backup.works).toHaveLength(1);
    const imported = await client.importBackup(backup);
    expect(imported.worksImported).toBe(1);

    const updatedWork = await client.uploadAssetFromPath("w-42", "video", "/tmp/source.mp4", {
      storageMode: "copy",
    });
    expect(updatedWork.id).toBe("w-42");

    // Legacy upload response without embedded work falls back cleanly to getWork
    const legacyWork = await client.uploadAssetFromPath(
      "w-legacy",
      "cover_landscape",
      "/tmp/c.jpg",
    );
    expect(legacyWork.id).toBe("w-legacy");

    const del = await client.deleteWork("w-42", { cleanupMedia: true });
    expect(del.deleted).toBe(true);
  });

  it("tests Streamable HTTP MCP endpoint with initialize -> tools/list and Bearer auth", async () => {
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(String(url)).toBe("http://127.0.0.1:28650/mcp");
      expect(init?.method).toBe("POST");
      const headers = init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe("Bearer mcp-secret");
      const body = JSON.parse(String(init?.body)) as { method: string; id: number };

      if (body.method === "initialize") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              protocolVersion: "2025-03-26",
              serverInfo: { name: "creatorflow-mcp", version: "0.2.0" },
              capabilities: { tools: {} },
            },
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json",
              "Mcp-Session-Id": "sess-123",
            },
          },
        );
      }

      if (body.method === "tools/list") {
        expect(headers["Mcp-Session-Id"]).toBe("sess-123");
        return jsonResponse({
          jsonrpc: "2.0",
          id: body.id,
          result: {
            tools: [
              { name: "list_works", description: "List works" },
              { name: "create_work", description: "Create a work" },
            ],
          },
        });
      }

      return jsonResponse({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Unknown" } });
    });

    const client = new CreatorFlowApiClient({
      apiKey: "mcp-secret",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(client.getMcpUrl()).toBe("http://127.0.0.1:28650/mcp");
    const res = await client.testMcp();
    expect(res.ok).toBe(true);
    expect(res.protocolVersion).toBe("2025-03-26");
    expect(res.serverName).toBe("creatorflow-mcp");
    expect(res.serverVersion).toBe("0.2.0");
    expect(res.tools).toEqual([
      { name: "list_works", description: "List works" },
      { name: "create_work", description: "Create a work" },
    ]);

    // Graceful error return when MCP HTTP is disabled (e.g. 404/403)
    const errClient = new CreatorFlowApiClient({
      fetchImpl: (async () =>
        jsonResponse({ error: "MCP HTTP transport is disabled" }, 403)) as unknown as typeof fetch,
    });
    const errRes = await errClient.testMcp();
    expect(errRes.ok).toBe(false);
    expect(errRes.tools).toEqual([]);
    expect(errRes.error).toContain("MCP HTTP transport is disabled");
  });

  it("sends dispatchMode and staggerSeconds in enqueuePublishJobs payloads", async () => {
    const receivedBodies: unknown[] = [];
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(String(url)).toBe("http://127.0.0.1:28650/api/v1/jobs/enqueue");
      expect(init?.method).toBe("POST");
      const parsed = JSON.parse(String(init?.body)) as {
        accountId?: string;
        workIds: string[];
        platforms?: string[];
        mode?: string;
        dispatchMode?: "concurrent" | "staggered";
        staggerSeconds?: number;
      };
      receivedBodies.push(parsed);
      const dispatchMode = parsed.dispatchMode ?? (parsed.staggerSeconds ? "staggered" : "concurrent");
      const now = "2026-12-02T00:00:00Z";
      return jsonResponse({
        jobs: (parsed.platforms ?? ["bilibili"]).map((platform, idx) => ({
          id: `job-${idx + 1}`,
          accountId: parsed.accountId ?? "acc-default",
          workId: parsed.workIds[0],
          workTitle: "测试作品",
          platform,
          mode: parsed.mode ?? "review",
          dispatchMode,
          status: "queued",
          stageMessage: "已加入并发队列，等待调度…",
          staggerSeconds: dispatchMode === "staggered" ? (parsed.staggerSeconds ?? 30) : 0,
          createdAt: now,
          updatedAt: now,
        })),
        skipped: [],
      });
    });

    const client = new CreatorFlowApiClient({
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const concurrentRes = await client.enqueuePublishJobs({
      accountId: "acc-1",
      workIds: ["w-1"],
      platforms: ["bilibili", "douyin"],
      mode: "review",
      dispatchMode: "concurrent",
      staggerSeconds: 0,
    });
    expect(concurrentRes.jobs).toHaveLength(2);
    expect(concurrentRes.jobs[0].dispatchMode).toBe("concurrent");
    expect(concurrentRes.jobs[0].staggerSeconds).toBe(0);

    const staggeredRes = await client.enqueuePublishJobs({
      accountId: "acc-1",
      workIds: ["w-1"],
      platforms: ["xiaohongshu"],
      mode: "auto_publish",
      dispatchMode: "staggered",
      staggerSeconds: 60,
    });
    expect(staggeredRes.jobs[0].dispatchMode).toBe("staggered");
    expect(staggeredRes.jobs[0].staggerSeconds).toBe(60);

    expect(receivedBodies).toEqual([
      {
        accountId: "acc-1",
        workIds: ["w-1"],
        platforms: ["bilibili", "douyin"],
        mode: "review",
        dispatchMode: "concurrent",
        staggerSeconds: 0,
      },
      {
        accountId: "acc-1",
        workIds: ["w-1"],
        platforms: ["xiaohongshu"],
        mode: "auto_publish",
        dispatchMode: "staggered",
        staggerSeconds: 60,
      },
    ]);
  });
});
