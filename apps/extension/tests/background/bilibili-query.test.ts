import { afterEach, describe, expect, it, vi } from "vitest";
import { classifyBilibiliReply, queryBilibili } from "../../src/background/bilibili-query";

const search = "bilibili_search_topics";
const tags = "bilibili_recommend_tags";
const run = (tool: string, args: unknown) => queryBilibili(tool, args, new AbortController().signal);
function respond(body: unknown, status = 200) {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
    new Response(typeof body === "string" ? body : JSON.stringify(body), { status }),
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Bilibili browser queries", () => {
  it("only sends the browser-managed GET and returns topic fields used by MCP", async () => {
    const fetch = respond({ code: 0, extra: "private", data: { result: {
      topics: [{ id: 45, name: "观察", mission_id: 9, secret: "private", activity_sign: { token: "private" } }],
      page_info: { offset: 6, has_more: true, key: "private" }, tips: "提示",
    } } });
    const result = await run(search, { keyword: " 观察 & #1 " });
    expect(classifyBilibiliReply(result)).toBe("ready");
    const [url, init] = fetch.mock.calls[0];
    expect(String(url)).toMatch(/^https:\/\/member\.bilibili\.com\/x\/vupre\/web\/topic\/search\?/);
    expect(Object.fromEntries(new URL(String(url)).searchParams)).toEqual({
      keywords: "观察 & #1", page_size: "10", offset: "0", t: expect.stringMatching(/^\d{13}$/),
    });
    expect(init).toMatchObject({ credentials: "include", cache: "no-store", redirect: "manual" });
    expect(init?.headers).toEqual({ Accept: "application/json" });
    expect(JSON.parse(JSON.stringify(result))).toEqual({ httpStatus: 200, data: { code: 0, data: { result: {
      topics: [{ id: 45, name: "观察", mission_id: 9 }], page_info: { offset: 6, has_more: true }, tips: "提示",
    } } } });
  });

  it("supports a description alone and keeps the raw tag order for MCP", async () => {
    const fetch = respond({ code: 0, data: [{ tag: " 录像 ", id: 1 }, { tag: "鸟类" }] });
    const result = await run(tags, { title: " ", description: " 观察+图像 ", subtypeId: 122 });
    expect(result).toEqual({ httpStatus: 200, data: { code: 0, data: [{ tag: "录像" }, { tag: "鸟类" }] } });
    const url = new URL(String(fetch.mock.calls[0][0]));
    expect(url.pathname).toBe("/x/vupre/web/tag/recommend");
    expect(Object.fromEntries(url.searchParams)).toEqual({ description: "观察+图像", subtype_id: "122", t: expect.any(String) });
  });

  it("rejects unexpected fields, tools and invalid parameters before making any request", async () => {
    const fetch = respond({});
    for (const [tool, args] of [
      ["other", {}], [search, null], [search, []], [search, { keyword: " " }],
      [search, { keyword: "a", offset: -1 }], [search, { keyword: "a", pageSize: 51 }],
      [search, { keyword: "a", accountId: "other" }], [search, { keyword: "a", headers: {} }],
      [tags, { title: "a", url: "other" }], [tags, { title: "a", subtypeId: 0 }],
      [tags, { title: "a", description: null }], [tags, { title: "a".repeat(81) }],
      [tags, { title: "", description: " " }],
    ] as const) {
      expect(await run(tool, args)).toEqual({ error: "invalidArguments" });
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    [200, -101, "login"], [200, -352, "blocked"], [412, -412, "blocked"], [429, -509, "blocked"],
  ] as const)("preserves HTTP %i and site code %i without retries or private data", async (status, code, state) => {
    const fetch = respond({ code, msg: "受限", request_id: "x", data: { secret: true } }, status);
    const result = await run(tags, { title: "鸟类" });
    expect(result).toEqual({ httpStatus: status, data: { code, message: "受限", request_id: "x" } });
    expect(classifyBilibiliReply(result)).toBe(state);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("rejects malformed successes, huge responses and unsafe error fields", async () => {
    const oversized = JSON.stringify({ code: 0, data: [], extra: " ".repeat(2 * 1024 * 1024) });
    for (const body of [{ code: 0, data: {} }, "<html>private</html>", oversized]) {
      respond(body);
      expect(await run(tags, { title: "a" })).toEqual({ error: "response" });
    }
    respond("<html>private</html>", 412);
    expect(await run(search, { keyword: "a" })).toEqual({ httpStatus: 412, data: { code: null } });
    respond({ code: -352, message: "Authorization: private", request_id: "<div>private</div>", msg: "token=private" });
    expect(JSON.stringify(await run(tags, { title: "a" }))).not.toContain("private");
  });

  it("cancels in-flight work and times out stalled requests", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", (_: unknown, init: RequestInit) => new Promise((_, reject) => {
      init.signal?.addEventListener("abort", () => reject(new Error("private")));
    }));
    const controller = new AbortController();
    const first = queryBilibili(tags, { title: "a" }, controller.signal);
    controller.abort();
    expect(await first).toEqual({ error: "cancelled" });
    const second = run(tags, { title: "b" });
    await vi.advanceTimersByTimeAsync(12_000);
    expect(await second).toEqual({ error: "timeout" });
    expect(vi.getTimerCount()).toBe(0);
  });
});
