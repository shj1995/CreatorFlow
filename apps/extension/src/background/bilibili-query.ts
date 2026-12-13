export type BilibiliReply =
  | { httpStatus: number; data: unknown }
  | { error: "invalidArguments" | "response" | "network" | "timeout" | "cancelled" | "disabled" | "busy" };

const SEARCH = "bilibili_search_topics";
const TAGS = "bilibili_recommend_tags";
const MAX_BYTES = 2 * 1024 * 1024;

function record(x: unknown): x is Record<string, unknown> {
  return !!x && typeof x === "object" && !Array.isArray(x);
}

// Treat each socket command as untrusted. Never accept URLs, paths or headers.
function endpoint(tool: string, args: unknown): URL | null {
  if (!record(args) || (tool !== SEARCH && tool !== TAGS)) return null;
  const search = tool === SEARCH;
  const fields = search ? ["keyword", "pageSize", "offset"] : ["title", "description", "subtypeId"];
  if (Object.keys(args).some(k => !fields.includes(k))) return null;
  const text = (v: unknown, max: number) =>
    v === undefined ? "" : typeof v === "string" && v.length <= 2 * max && [...v].length <= max ? v.trim() : null;
  const valid = (v: unknown, min: number, max = 0xffffffff) =>
    typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
  const path = search ? "topic/search" : "tag/recommend";
  const url = new URL(`https://member.bilibili.com/x/vupre/web/${path}`);
  const q = url.searchParams;
  if (search) {
    const keyword = text(args.keyword, 100);
    const { pageSize = 10, offset = 0 } = args;
    if (!keyword || !valid(pageSize, 1, 50) || !valid(offset, 0)) return null;
    q.set("keywords", keyword);
    q.set("page_size", String(pageSize));
    q.set("offset", String(offset));
  } else {
    const title = text(args.title, 80);
    const description = text(args.description, 2000);
    if (title === null || description === null || (!title && !description)) return null;
    if (title) q.set("title", title);
    if (description) q.set("description", description);
    if (args.subtypeId !== undefined) {
      if (!valid(args.subtypeId, 1)) return null;
      q.set("subtype_id", String(args.subtypeId));
    }
  }
  q.set("t", String(Date.now()));
  return url;
}

function publicText(v: unknown): string | undefined {
  if (typeof v !== "string" || v.length > 1024 ||
      /sessdata|bili_jct|authorization|bearer\s|(?:cookie|token|csrf)\s*[:=]|:\/\/|<|[\r\n]/i.test(v)) return;
  return v.trim() || undefined;
}

function scalar(v: unknown) {
  return typeof v === "number" || typeof v === "boolean" ? v : publicText(v);
}

// Keep the creator-center field names for the MCP parser, never forward a raw body.
function project(tool: string, httpStatus: number, raw: unknown): BilibiliReply {
  const invalid = { error: "response" } as const;
  const obj = record(raw) ? raw : {};
  const code = Number.isSafeInteger(obj.code) ? obj.code : null;
  if (httpStatus < 200 || httpStatus >= 300 || code !== 0) {
    if (code === null && httpStatus >= 200 && httpStatus < 300) return invalid;
    return { httpStatus, data: {
      code, message: publicText(obj.message) ?? publicText(obj.msg), request_id: publicText(obj.request_id),
    } };
  }
  const { data } = obj;
  if (tool === TAGS) {
    if (!Array.isArray(data)) return invalid;
    const tags = [];
    for (const item of data) {
      const tag = record(item) && publicText(item.tag);
      if (!tag) return invalid;
      tags.push({ tag });
    }
    return { httpStatus, data: { code, data: tags } };
  }
  if (!record(data) || !record(data.result) || !Array.isArray(data.result.topics)) return invalid;
  const topics = [];
  for (const item of data.result.topics) {
    if (!record(item) || typeof item.id !== "number" || !Number.isSafeInteger(item.id) || item.id < 0) return invalid;
    const name = publicText(item.name);
    if (!name) return invalid;
    topics.push({
      id: item.id, name, description: publicText(item.description), mission_id: scalar(item.mission_id),
      activity_sign: scalar(item.activity_sign), act_protocol: scalar(item.act_protocol), state: scalar(item.state),
    });
  }
  const page = data.result.page_info;
  const page_info = record(page) ? { offset: scalar(page.offset), has_more: scalar(page.has_more) } : undefined;
  return { httpStatus, data: { code, data: { result: { topics, page_info, tips: publicText(data.result.tips) } } } };
}

export async function queryBilibili(tool: string, args: unknown, signal: AbortSignal): Promise<BilibiliReply> {
  const url = endpoint(tool, args);
  if (!url) return { error: "invalidArguments" };
  if (signal.aborted) return { error: "cancelled" };
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, 12_000);
  try {
    const response = await fetch(url, {
      credentials: "include", cache: "no-store", redirect: "manual",
      headers: { Accept: "application/json" }, signal: controller.signal,
    });
    if (!response.status || Number(response.headers.get("content-length")) > MAX_BYTES) return { error: "response" };
    const reader = response.body?.getReader();
    const decoder = new TextDecoder();
    let size = 0, text = "";
    while (reader) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) return { error: "response" };
      text += decoder.decode(value, { stream: true });
    }
    let raw: unknown;
    try { raw = JSON.parse(text + decoder.decode()); } catch { /* Preserve non-JSON HTTP error status. */ }
    return project(tool, response.status, raw);
  } catch {
    return { error: signal.aborted ? "cancelled" : controller.signal.aborted ? "timeout" : "network" };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    abort();
  }
}

export function classifyBilibiliReply(reply: BilibiliReply): "ready" | "login" | "blocked" | "error" {
  if ("error" in reply) return "error";
  const { data, httpStatus } = reply;
  const code = record(data) ? data.code : null;
  if ([403, 412, 429].includes(httpStatus) || code === -352 || code === -412 || code === -509) return "blocked";
  if (httpStatus === 401 || code === -101) return "login";
  return httpStatus >= 200 && httpStatus < 300 && code === 0 ? "ready" : "error";
}
