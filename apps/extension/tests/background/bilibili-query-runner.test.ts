import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountRunnerController } from "../../src/background/runner";
import { createDefaultExtensionSettings, type ExtensionSettings } from "../../src/shared/storage";

const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const result = { code: 0, data: [{ tag: "自然摄影" }] };

class MockSocket {
  readyState = 1;
  onmessage?: (event: { data: string }) => void;
  onclose?: () => void;
  sent: Array<{ type: string; payload: unknown }> = [];
  send(text: string) { this.sent.push(JSON.parse(text)); }
  close() { this.readyState = 3; this.onclose?.(); }
  query(requestId: string, accountId = "profile-a", deliver = this.onmessage) {
    const payload = { requestId, accountId, tool: "bilibili_recommend_tags", args: { title: "观鸟" } };
    deliver?.({ data: JSON.stringify({ type: "bilibili.query", payload }) });
  }
  replies() { return this.sent.filter(x => x.type === "bilibili.result").map(x => x.payload); }
}

let runner: AccountRunnerController;
afterEach(() => {
  runner.dispose();
  vi.unstubAllGlobals();
});

async function start(settings: ExtensionSettings) {
  const sockets: MockSocket[] = [];
  runner = new AccountRunnerController({
    getSettings: async () => ({ ...settings }),
    createWebSocket: () => {
      const ws = new MockSocket();
      sockets.push(ws);
      return ws as unknown as WebSocket;
    },
    inspectActiveTab: async () => ({ platform: null, url: "" }),
    syncSidePanelForTab: async () => {},
    broadcastEvent: vi.fn(),
    sendToTabWithInjection: vi.fn(),
  });
  await runner.syncWithSettings();
  await runner.sendHelloOrHeartbeat("extension.hello");
  return sockets;
}

async function setup(overrides: Partial<ExtensionSettings> = {}) {
  const settings = { ...createDefaultExtensionSettings(), accountId: "profile-a", ...overrides };
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => Response.json(result));
  vi.stubGlobal("fetch", fetch);
  const sockets = await start(settings);
  return { settings, sockets, socket: sockets[0], fetch };
}

describe("Bilibili browser query runner", () => {
  it("automatically advertises queries on connection and restart without making any test requests", async () => {
    const legacy = { ...createDefaultExtensionSettings(), accountId: "profile-a", enableBilibiliQuery: false };
    const { socket, fetch } = await setup(legacy);
    expect(socket.sent[0].payload).toMatchObject({ accountId: "profile-a", bilibiliQuery: true });
    runner.dispose();
    const [restored] = await start(legacy);
    expect(restored.sent[0].payload).toMatchObject({ accountId: "profile-a", bilibiliQuery: true });
    expect(fetch).not.toHaveBeenCalled();
    restored.query("first");
    await tick();
    expect(fetch).toHaveBeenCalledOnce();
    expect(restored.replies()).toMatchObject([{ requestId: "first", reply: { httpStatus: 200, data: result } }]);
  });

  it.each([{ enableBackgroundRunner: false }, { mode: "external" }] as const)(
    "does not connect or probe when the local queue is unavailable (%o)", async settings => {
      const { sockets, fetch } = await setup(settings);
      expect(sockets).toHaveLength(0);
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it("does not expose browser queries to a remote API", async () => {
    const { socket, fetch } = await setup({ localApiUrl: "https://example.org" });
    expect(socket.sent[0].payload).toMatchObject({ bilibiliQuery: false });
    socket.query("off");
    await tick();
    expect(fetch).not.toHaveBeenCalled();
    expect(socket.replies()).toMatchObject([{ requestId: "off", reply: { error: "disabled" } }]);
  });

  it("checks the account in both the request and fresh settings", async () => {
    const { socket, settings, fetch } = await setup();
    socket.query("empty", "");
    socket.query("other", "profile-b");
    await tick();
    settings.accountId = "profile-b";
    socket.query("changed");
    await tick();
    expect(fetch).not.toHaveBeenCalled();
    expect(socket.replies()).toEqual([]);
  });

  it("ignores stale socket events and returns results only on the current socket", async () => {
    const { socket, sockets, fetch } = await setup();
    expect(socket.sent[0].payload).toMatchObject({ bilibiliQuery: true });
    const pendingCallback = socket.onmessage;
    await runner.syncWithSettings(true);
    socket.query("stale", "profile-a", pendingCallback);
    sockets[1].query("active");
    await tick();
    expect(fetch).toHaveBeenCalledOnce();
    expect(socket.replies()).toEqual([]);
    expect(sockets[1].replies()).toEqual([{
      accountId: "profile-a", requestId: "active", reply: { httpStatus: 200, data: result },
    }]);
    expect(runner.getStatus().bilibiliQueryStatus).toBe("ready");
  });

  it.each(["disable", "switch", "disconnect"])("aborts the query and drops late results on %s", async reason => {
    const { socket, sockets, fetch, settings } = await setup();
    let finish!: (response: Response) => void;
    fetch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    socket.query("pending");
    await tick();
    if (reason === "disable") settings.enableBackgroundRunner = false;
    if (reason === "switch") settings.accountId = "profile-b";
    if (reason === "disconnect") socket.close();
    await runner.syncWithSettings();
    expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
    finish(Response.json(result));
    await tick();
    expect(sockets.flatMap(ws => ws.replies())).toEqual([]);
    expect(runner.getStatus().bilibiliQueryStatus).toBe("idle");
  });

  it("limits concurrent queries to four and ignores duplicate active IDs", async () => {
    const { socket, fetch } = await setup();
    for (const id of ["a", "a", "b", "c", "d", "e"]) socket.query(id);
    await tick();
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(socket.replies()).toHaveLength(5);
    expect(socket.replies()).toContainEqual({ requestId: "e", accountId: "profile-a", reply: { error: "busy" } });
  });
});
