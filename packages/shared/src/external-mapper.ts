import { normalizeTags, parseChaptersText } from "./formatter.js";
import {
  Chapter,
  CoverAssets,
  CreateWorkInput,
  ExternalFieldMapping,
  PartialWorkPlatforms,
} from "./types.js";

/**
 * Traverses an object using dot-path / JSONPath-lite notation.
 * Examples:
 * - `"data.items"`
 * - `"$.data.items[0].title"`
 * - `"covers.0.url"`
 */
export function getByDotPath(source: unknown, path?: string): unknown {
  if (!path || !path.trim()) return undefined;
  const cleaned = path.trim().replace(/^\$\.?/, "");
  if (!cleaned) return source;

  const segments: string[] = [];
  const tokenRegex = /[^.[\]]+|\[(\d+|"[^"]*"|'[^']*')\]/g;
  let match: RegExpExecArray | null;
  while ((match = tokenRegex.exec(cleaned)) !== null) {
    const raw = match[1] !== undefined ? match[1] : match[0];
    const unquoted = raw.replace(/^['"]|['"]$/g, "");
    if (unquoted.length > 0) {
      segments.push(unquoted);
    }
  }

  let current: unknown = source;
  for (const segment of segments) {
    if (current === null || current === undefined) return undefined;
    if (Array.isArray(current)) {
      const idx = Number(segment);
      if (!Number.isInteger(idx) || idx < 0 || idx >= current.length) return undefined;
      current = current[idx];
    } else if (typeof current === "object") {
      current = (current as Record<string, unknown>)[segment];
    } else {
      return undefined;
    }
  }

  return current;
}

/**
 * Extracts the array of raw work items from an external Web API JSON response.
 */
export function extractExternalItems(responseBody: unknown, listPath?: string): unknown[] {
  if (listPath && listPath.trim()) {
    const extracted = getByDotPath(responseBody, listPath);
    if (Array.isArray(extracted)) return extracted;
    if (extracted && typeof extracted === "object") return [extracted];
    return [];
  }

  if (Array.isArray(responseBody)) return responseBody;
  if (!responseBody || typeof responseBody !== "object") return [];

  const candidatePaths = ["items", "data.items", "data.list", "data.records", "data", "list", "records"];
  for (const candidate of candidatePaths) {
    const val = getByDotPath(responseBody, candidate);
    if (Array.isArray(val)) return val;
  }

  return [];
}

function asString(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function asOptionalString(value: unknown): string | undefined {
  const s = asString(value);
  return s.length > 0 ? s : undefined;
}

function asBoolean(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const lower = value.trim().toLowerCase();
    if (["true", "1", "yes", "original", "原创", "自制"].includes(lower)) return true;
    if (["false", "0", "no", "reprint", "转载"].includes(lower)) return false;
  }
  return fallback;
}

function parseTagsValue(value: unknown): string[] {
  if (Array.isArray(value)) {
    const extracted = value.map((item) => {
      if (typeof item === "string") return item;
      if (item && typeof item === "object") {
        const obj = item as Record<string, unknown>;
        return asString(obj.name ?? obj.label ?? obj.tag ?? obj.title);
      }
      return "";
    });
    return normalizeTags(extracted);
  }
  if (typeof value === "string") {
    const parts = value.split(/[,，;；\n\r]+|\s+#?/);
    return normalizeTags(parts);
  }
  return [];
}

function parseChaptersValue(value: unknown): Chapter[] {
  if (Array.isArray(value)) {
    const out: Chapter[] = [];
    for (const item of value) {
      if (item && typeof item === "object") {
        const obj = item as Record<string, unknown>;
        const time = asString(obj.time ?? obj.timestamp ?? obj.start);
        const title = asString(obj.title ?? obj.label ?? obj.name);
        const description = asOptionalString(obj.description ?? obj.desc ?? obj.summary);
        if (time && title) {
          out.push(description ? { time, title, description } : { time, title });
        }
      }
    }
    return out;
  }
  if (typeof value === "string") {
    return parseChaptersText(value);
  }
  return [];
}

function parseCategoryValue(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((v) => asString(v)).filter(Boolean);
  }
  if (typeof value === "string") {
    return value
      .split(/[/,，>→|]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

/**
 * Maps a single raw JSON item from a custom external Web API into a `CreateWorkInput`.
 */
export function mapExternalItemToWorkInput(
  rawItem: unknown,
  mapping: ExternalFieldMapping,
): CreateWorkInput {
  const externalId = asOptionalString(getByDotPath(rawItem, mapping.idField));
  const title = asString(getByDotPath(rawItem, mapping.titleField));
  const shortTitle = asString(getByDotPath(rawItem, mapping.shortTitleField));
  const description = asString(getByDotPath(rawItem, mapping.descriptionField));
  const tags = parseTagsValue(getByDotPath(rawItem, mapping.tagsField));
  const isOriginal = asBoolean(getByDotPath(rawItem, mapping.isOriginalField), true);
  const videoPath = asString(getByDotPath(rawItem, mapping.videoPathField));
  const scheduledAt = asOptionalString(getByDotPath(rawItem, mapping.scheduledAtField)) ?? null;
  const location = asOptionalString(getByDotPath(rawItem, mapping.locationField));
  const notes = asOptionalString(getByDotPath(rawItem, mapping.notesField));
  const chapters = parseChaptersValue(getByDotPath(rawItem, mapping.chaptersField));

  const covers: CoverAssets = {};
  const fourByThreeVal = asOptionalString(getByDotPath(rawItem, mapping.coverFourByThreeField));
  if (fourByThreeVal) {
    if (isHttpUrl(fourByThreeVal)) covers.fourByThreeUrl = fourByThreeVal;
    else covers.fourByThreePath = fourByThreeVal;
  }
  const landscapeVal = asOptionalString(getByDotPath(rawItem, mapping.coverLandscapeField));
  if (landscapeVal) {
    if (isHttpUrl(landscapeVal)) covers.landscapeUrl = landscapeVal;
    else covers.landscapePath = landscapeVal;
  }
  const portraitVal = asOptionalString(getByDotPath(rawItem, mapping.coverPortraitField));
  if (portraitVal) {
    if (isHttpUrl(portraitVal)) covers.portraitUrl = portraitVal;
    else covers.portraitPath = portraitVal;
  }

  const platforms: PartialWorkPlatforms = {};
  const biliCategory = parseCategoryValue(getByDotPath(rawItem, mapping.bilibiliCategoryField));
  const biliDynamic = asOptionalString(getByDotPath(rawItem, mapping.bilibiliDynamicField));
  const collection = asOptionalString(getByDotPath(rawItem, mapping.collectionField));
  const channelsOriginalCat = asOptionalString(
    getByDotPath(rawItem, mapping.channelsOriginalCategoryField),
  );

  if (biliCategory.length > 0 || biliDynamic || collection || !isOriginal) {
    platforms.bilibili = {
      copyright: isOriginal ? "original" : "reprint",
      ...(biliCategory.length > 0 ? { category: biliCategory } : {}),
      ...(biliDynamic ? { dynamicText: biliDynamic } : {}),
      ...(collection ? { collection } : {}),
    };
  }
  if (collection) {
    platforms.douyin = { collection };
    platforms.xiaohongshu = { collection };
    platforms.kuaishou = { collection };
  }
  if (channelsOriginalCat || collection) {
    platforms.channels = {
      ...(channelsOriginalCat ? { originalCategory: channelsOriginalCat } : {}),
      ...(collection ? { collection } : {}),
    };
  }

  return {
    externalId: externalId ?? null,
    status: title ? "ready" : "draft",
    common: {
      title,
      shortTitle,
      description,
      tags,
      isOriginal,
      video: { localPath: videoPath },
      covers,
      chapters,
      scheduledAt,
      location,
    },
    ...(Object.keys(platforms).length > 0 ? { platforms } : {}),
    ...(notes ? { notes } : {}),
  };
}

/**
 * Extracts and maps an entire external API response payload into `CreateWorkInput[]`.
 */
export function mapExternalResponseToWorkInputs(
  responseBody: unknown,
  mapping: ExternalFieldMapping,
): CreateWorkInput[] {
  const items = extractExternalItems(responseBody, mapping.listPath);
  return items
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
    .map((item) => mapExternalItemToWorkInput(item, mapping));
}
