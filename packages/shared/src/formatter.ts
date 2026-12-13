import { getPlatformRule } from "./platform-rules.js";
import { Chapter, CoverOrientation, PlatformId, TagPlacement, Work } from "./types.js";

/**
 * Splits a string into user-perceived grapheme clusters so Chinese characters
 * and multi-codepoint emojis are never corrupted when counting or truncating.
 */
function splitGraphemes(input: string): string[] {
  if (!input) return [];
  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    const segmenter = new Intl.Segmenter("zh-CN", { granularity: "grapheme" });
    return Array.from(segmenter.segment(input), (seg) => seg.segment);
  }
  return Array.from(input);
}

export function countGraphemes(input: string): number {
  return splitGraphemes(input).length;
}

export interface TruncationResult {
  value: string;
  truncated: boolean;
  originalLength: number;
}

export function truncateGraphemes(input: string, maxLength: number): TruncationResult {
  const clusters = splitGraphemes(input);
  const originalLength = clusters.length;
  if (maxLength <= 0) {
    return { value: "", truncated: originalLength > 0, originalLength };
  }
  if (originalLength <= maxLength) {
    return { value: input, truncated: false, originalLength };
  }
  return {
    value: clusters.slice(0, maxLength).join(""),
    truncated: true,
    originalLength,
  };
}

/**
 * Parses a timestamp string ("MM:SS", "M:SS", "HH:MM:SS", "H:MM:SS", supporting Chinese colon "：")
 * into total seconds, or null if invalid.
 */
export function parseTimestampToSecs(raw: string): number | null {
  if (!raw || typeof raw !== "string") return null;
  const normalized = raw.trim().replace(/：/g, ":");
  const parts = normalized.split(":");
  if (parts.length !== 2 && parts.length !== 3) return null;

  if (!parts.every((p) => /^\d+$/.test(p))) return null;

  if (parts.length === 2) {
    const minutes = Number(parts[0]);
    const seconds = Number(parts[1]);
    if (seconds >= 60) return null;
    return minutes * 60 + seconds;
  }

  const hours = Number(parts[0]);
  const minutes = Number(parts[1]);
  const seconds = Number(parts[2]);
  if (minutes >= 60 || seconds >= 60) return null;
  return hours * 3600 + minutes * 60 + seconds;
}

/**
 * Formats non-negative seconds into "MM:SS" (or "HH:MM:SS" when >= 3600s).
 */
export function formatSecsToTimestamp(totalSecs: number): string {
  const safe = Math.max(0, Math.floor(totalSecs));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  if (hours > 0) {
    return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
  }
  return `${pad(minutes)}:${pad(seconds)}`;
}

export function normalizeTimestamp(raw: string): string | null {
  const secs = parseTimestampToSecs(raw);
  if (secs === null) return null;
  return formatSecsToTimestamp(secs);
}

/**
 * Parses multiline chapter timeline text into structured `Chapter[]`.
 * Supports formats like:
 * - `00:00 开场介绍`
 * - `00:00 引言 | 提出本节课的核心问题与知识框架` (optional description separated by `|`, `｜`, or Tab)
 * - `01:30 - 核心功能`
 * - `[05:12] 实战踩坑`
 * - `1:02:15：总结`
 */
export function parseChaptersText(text: string): Chapter[] {
  if (!text || typeof text !== "string") return [];
  const lines = text.split(/\r?\n/);
  const chapters: Chapter[] = [];
  const linePattern =
    /^\s*(?:[-*•·]\s*)?[[(【]?(\d{1,2}[:：]\d{2}(?:[:：]\d{2})?)[\])】]?\s*(?:[-–—:：|]\s*)?(.+?)\s*$/;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = trimmed.match(linePattern);
    if (!match) continue;
    const normalizedTime = normalizeTimestamp(match[1]);
    const body = match[2].trim();
    if (!normalizedTime || !body) continue;

    // Optional chapter description separated by `|`, `｜`, or `\t`
    const sepMatch = body.match(/^(.+?)\s*(?:[|｜]|\t+)\s*(.+)$/);
    if (sepMatch) {
      const title = sepMatch[1].trim();
      const description = sepMatch[2].trim();
      if (!title) continue;
      chapters.push(
        description
          ? { time: normalizedTime, title, description }
          : { time: normalizedTime, title },
      );
    } else {
      chapters.push({ time: normalizedTime, title: body });
    }
  }

  return chapters;
}

export function formatChaptersText(
  chapters: Chapter[],
  opts: { includeDescription?: boolean } = {},
): string {
  return chapters
    .filter((c) => c.time.trim() || c.title.trim())
    .map((c) => {
      const base = `${c.time.trim()} ${c.title.trim()}`.trim();
      const desc = c.description?.trim();
      if (opts.includeDescription && desc) {
        return `${base} | ${desc}`;
      }
      return base;
    })
    .join("\n");
}

/**
 * Deduplicates and cleans tags (stripping leading `#`, whitespace, enforcing length & max count).
 */
export function normalizeTags(tags: string[], maxTags?: number, maxTagLength?: number): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const raw of tags) {
    if (typeof raw !== "string") continue;
    let cleaned = raw.trim().replace(/^#+/, "").trim();
    if (!cleaned) continue;
    if (maxTagLength && maxTagLength > 0) {
      cleaned = truncateGraphemes(cleaned, maxTagLength).value;
    }
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
    if (maxTags && maxTags > 0 && result.length >= maxTags) {
      break;
    }
  }

  return result;
}

export function formatHashtags(tags: string[]): string {
  if (!tags.length) return "";
  return tags.map((tag) => `#${tag.replace(/^#+/, "")}`).join(" ");
}

/**
 * Appends hashtags strictly at the END of description (never prepended),
 * without duplicating tags already present inline as `#tag`.
 */
export function buildDescriptionWithHashtags(
  description: string,
  tags: string[],
  maxLength?: number,
  tagPlacement: TagPlacement = "append_newline",
): { text: string; truncated: boolean } {
  const baseDesc = description.trim();
  const missingTags = tags.filter((tag) => {
    const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(`#${escaped}(?=[\\s#,，。!！?？]|$)`, "i");
    return !regex.test(baseDesc);
  });

  const hashtagsStr = formatHashtags(missingTags);
  let combined = baseDesc;
  if (hashtagsStr) {
    if (!baseDesc) {
      combined = hashtagsStr;
    } else if (tagPlacement === "append_inline") {
      combined = `${baseDesc} ${hashtagsStr}`;
    } else {
      combined = `${baseDesc}\n${hashtagsStr}`;
    }
  }

  if (maxLength && maxLength > 0) {
    const res = truncateGraphemes(combined, maxLength);
    return { text: res.value, truncated: res.truncated };
  }
  return { text: combined, truncated: false };
}

export interface ResolvePlatformPayloadOptions {
  tagPlacement?: TagPlacement;
}

export interface ResolvedPlatformPayload {
  platform: PlatformId;
  title: string;
  shortTitle: string;
  description: string;
  descriptionWithHashtags: string;
  tags: string[];
  hashtagsText: string;
  chapters: Chapter[];
  chaptersText: string;
  coverKind: CoverOrientation;
  coverPath?: string;
  coverUrl?: string;
  secondaryCoverKind?: CoverOrientation;
  secondaryCoverPath?: string;
  secondaryCoverUrl?: string;
  isOriginal: boolean;
  scheduledAt: string | null;
  location?: string;
  collection?: string;
  extra: Record<string, unknown>;
  adjustments: string[];
}

function hasCover(path?: string, url?: string): boolean {
  return Boolean((path && path.trim()) || (url && url.trim()));
}

/**
 * Merges `work.common` and `work.platforms[platform]` into a normalized, ready-to-fill payload.
 */
export function resolvePlatformPayload(
  work: Work,
  platform: PlatformId,
  opts?: ResolvePlatformPayloadOptions,
): ResolvedPlatformPayload {
  const rule = getPlatformRule(platform);
  const { common, platforms } = work;
  const tagPlacement: TagPlacement = opts?.tagPlacement ?? "append_newline";
  const adjustments: string[] = [];

  let rawTitle = common.title.trim();
  let rawShortTitle = (common.shortTitle || common.title).trim();
  let rawDescription = common.description.trim();
  let rawTags = common.tags;
  let isOriginal = common.isOriginal;
  let scheduledAt: string | null = common.scheduledAt ?? null;
  let location = common.location?.trim() || undefined;
  let collection: string | undefined;
  let extra: Record<string, unknown> = {};

  switch (platform) {
    case "bilibili": {
      const cfg = platforms.bilibili;
      if (cfg.titleOverride?.trim()) rawTitle = cfg.titleOverride.trim();
      if (cfg.descriptionOverride !== undefined && cfg.descriptionOverride.trim()) {
        rawDescription = cfg.descriptionOverride.trim();
      }
      if (cfg.tagsOverride && cfg.tagsOverride.length > 0) rawTags = cfg.tagsOverride;
      isOriginal = cfg.copyright ? cfg.copyright === "original" : common.isOriginal;
      if (cfg.scheduledAt !== undefined) scheduledAt = cfg.scheduledAt ?? null;
      collection = cfg.collection?.trim() || undefined;
      extra = {
        copyright: cfg.copyright ?? (common.isOriginal ? "original" : "reprint"),
        creationStatement: cfg.creationStatement ?? undefined,
        reprintSource: cfg.reprintSource?.trim() || undefined,
        category: cfg.category ?? [],
        dynamicText: cfg.dynamicText?.trim() || undefined,
        collection,
        allowReprint: cfg.allowReprint ?? false,
        allowRemix: cfg.allowRemix ?? cfg.allowReprint ?? false,
        noWatermark: cfg.noWatermark ?? false,
        openSubtitle: cfg.openSubtitle ?? false,
        enableChapters: cfg.enableChapters ?? common.chapters.length > 0,
        activityTag: cfg.activityTag?.trim() || undefined,
      };
      break;
    }

    case "douyin": {
      const cfg = platforms.douyin;
      if (cfg.titleOverride?.trim()) rawTitle = cfg.titleOverride.trim();
      if (cfg.descriptionOverride !== undefined && cfg.descriptionOverride.trim()) {
        rawDescription = cfg.descriptionOverride.trim();
      }
      if (cfg.tagsOverride && cfg.tagsOverride.length > 0) rawTags = cfg.tagsOverride;
      if (cfg.isOriginal !== undefined) isOriginal = cfg.isOriginal;
      if (cfg.scheduledAt !== undefined) scheduledAt = cfg.scheduledAt ?? null;
      if (cfg.location?.trim()) location = cfg.location.trim();
      collection = cfg.collection?.trim() || undefined;
      extra = {
        collection,
        location,
        allowDownload: cfg.allowDownload ?? true,
        visibility: cfg.visibility ?? "public",
        enableChapters: cfg.enableChapters ?? common.chapters.length > 0,
      };
      break;
    }

    case "xiaohongshu": {
      const cfg = platforms.xiaohongshu;
      const xhsTitle =
        cfg.titleOverride?.trim() || common.shortTitle.trim() || common.title.trim();
      rawTitle = xhsTitle;
      rawShortTitle = xhsTitle;
      if (cfg.descriptionOverride !== undefined && cfg.descriptionOverride.trim()) {
        rawDescription = cfg.descriptionOverride.trim();
      }
      if (cfg.tagsOverride && cfg.tagsOverride.length > 0) rawTags = cfg.tagsOverride;
      if (cfg.isOriginal !== undefined) isOriginal = cfg.isOriginal;
      if (cfg.scheduledAt !== undefined) scheduledAt = cfg.scheduledAt ?? null;
      if (cfg.location?.trim()) location = cfg.location.trim();
      collection = cfg.collection?.trim() || undefined;
      extra = {
        collection,
        location,
        visibility: cfg.visibility ?? "public",
        enableChapters: cfg.enableChapters ?? common.chapters.length > 0,
      };
      break;
    }

    case "channels": {
      const cfg = platforms.channels;
      rawShortTitle =
        cfg.shortTitleOverride?.trim() || common.shortTitle.trim() || common.title.trim();
      if (cfg.descriptionOverride !== undefined && cfg.descriptionOverride.trim()) {
        rawDescription = cfg.descriptionOverride.trim();
      }
      if (cfg.tagsOverride && cfg.tagsOverride.length > 0) rawTags = cfg.tagsOverride;
      if (cfg.isOriginal !== undefined) isOriginal = cfg.isOriginal;
      if (cfg.scheduledAt !== undefined) scheduledAt = cfg.scheduledAt ?? null;
      if (cfg.location?.trim()) location = cfg.location.trim();
      collection = cfg.collection?.trim() || undefined;
      extra = {
        originalCategory: cfg.originalCategory?.trim() || undefined,
        collection,
        location,
        extLink: cfg.extLink?.trim() || undefined,
      };
      break;
    }

    case "kuaishou": {
      const cfg = platforms.kuaishou;
      if (cfg.descriptionOverride !== undefined && cfg.descriptionOverride.trim()) {
        rawDescription = cfg.descriptionOverride.trim();
      }
      if (cfg.tagsOverride && cfg.tagsOverride.length > 0) rawTags = cfg.tagsOverride;
      if (cfg.isOriginal !== undefined) isOriginal = cfg.isOriginal;
      if (cfg.scheduledAt !== undefined) scheduledAt = cfg.scheduledAt ?? null;
      if (cfg.location?.trim()) location = cfg.location.trim();
      collection = cfg.collection?.trim() || undefined;
      extra = {
        category: cfg.category ?? [],
        collection,
        location,
        visibility: cfg.visibility ?? "public",
        allowDownload: cfg.allowDownload ?? true,
        allowDuet: cfg.allowDuet ?? true,
        enableChapters: cfg.enableChapters ?? common.chapters.length > 0,
      };
      break;
    }
  }

  // Enforce safe grapheme title / shortTitle limits
  let title = rawTitle;
  if (rule.limits.titleMax) {
    const res = truncateGraphemes(rawTitle, rule.limits.titleMax);
    title = res.value;
    if (res.truncated) {
      adjustments.push(
        `${rule.shortName}标题已从 ${res.originalLength} 字安全截断至 ${rule.limits.titleMax} 字`,
      );
    }
  }

  let shortTitle = rawShortTitle;
  if (rule.limits.shortTitleMax) {
    const res = truncateGraphemes(rawShortTitle, rule.limits.shortTitleMax);
    shortTitle = res.value;
    if (res.truncated) {
      adjustments.push(
        `${rule.shortName}短标题已从 ${res.originalLength} 字安全截断至 ${rule.limits.shortTitleMax} 字`,
      );
    }
  }

  // Tags normalization
  const rawDeduplicatedCount = normalizeTags(rawTags).length;
  const tags = normalizeTags(rawTags, rule.limits.maxTags, rule.limits.tagMaxLength);
  if (rawDeduplicatedCount > rule.limits.maxTags) {
    adjustments.push(
      `${rule.shortName}标签已从 ${rawDeduplicatedCount} 个截取为上限 ${rule.limits.maxTags} 个`,
    );
  }
  const hashtagsText = formatHashtags(tags);

  // Description & descriptionWithHashtags
  const descRes = truncateGraphemes(rawDescription, rule.limits.descriptionMax);
  const description = descRes.value;
  if (descRes.truncated) {
    adjustments.push(
      `${rule.shortName}简介已从 ${descRes.originalLength} 字截断至 ${rule.limits.descriptionMax} 字`,
    );
  }

  const combinedDescRes = buildDescriptionWithHashtags(
    description,
    tags,
    rule.limits.descriptionMax,
    tagPlacement,
  );
  const descriptionWithHashtags = combinedDescRes.text;

  // Cover resolution across 3 slots: 4:3 (four_by_three), 16:9 (landscape), 3:4 (portrait)
  // - B站: 16:9 + 4:3 (前两个都会用)
  // - 抖音: 4:3 + 3:4 (第一个和第三个都会用，缺 4:3 时可优雅回退 16:9)
  // - 视频号: 3:4 个人主页卡片 + 4:3 分享卡片 (缺 4:3 时可优雅回退 16:9)
  // - 小红书 / 快手: 3:4 优先 (回退 4:3 -> 16:9)
  const hasFourByThree = hasCover(common.covers.fourByThreePath, common.covers.fourByThreeUrl);
  const hasLandscape = hasCover(common.covers.landscapePath, common.covers.landscapeUrl);
  const hasPortrait = hasCover(common.covers.portraitPath, common.covers.portraitUrl);

  const getCoverSlot = (kind: CoverOrientation) => {
    if (kind === "four_by_three") {
      return { path: common.covers.fourByThreePath, url: common.covers.fourByThreeUrl };
    }
    if (kind === "landscape") {
      return { path: common.covers.landscapePath, url: common.covers.landscapeUrl };
    }
    return { path: common.covers.portraitPath, url: common.covers.portraitUrl };
  };

  let coverKind: CoverOrientation = rule.preferredCover;
  let coverPath: string | undefined;
  let coverUrl: string | undefined;
  let secondaryCoverKind: CoverOrientation | undefined;
  let secondaryCoverPath: string | undefined;
  let secondaryCoverUrl: string | undefined;

  if (platform === "bilibili") {
    if (hasLandscape) {
      coverKind = "landscape";
      ({ path: coverPath, url: coverUrl } = getCoverSlot("landscape"));
      if (hasFourByThree) {
        secondaryCoverKind = "four_by_three";
        ({ path: secondaryCoverPath, url: secondaryCoverUrl } = getCoverSlot("four_by_three"));
      }
    } else if (hasFourByThree) {
      coverKind = "four_by_three";
      ({ path: coverPath, url: coverUrl } = getCoverSlot("four_by_three"));
      adjustments.push(`${rule.shortName}缺少 16:9 主封面，已回退使用 4:3 封面`);
    } else if (hasPortrait) {
      coverKind = "portrait";
      ({ path: coverPath, url: coverUrl } = getCoverSlot("portrait"));
      adjustments.push(`${rule.shortName}缺少推荐横版封面，已回退使用竖版封面`);
    }
  } else if (platform === "douyin" || platform === "channels") {
    if (hasPortrait) {
      coverKind = "portrait";
      ({ path: coverPath, url: coverUrl } = getCoverSlot("portrait"));
      if (hasFourByThree) {
        secondaryCoverKind = "four_by_three";
        ({ path: secondaryCoverPath, url: secondaryCoverUrl } = getCoverSlot("four_by_three"));
      } else if (hasLandscape) {
        secondaryCoverKind = "landscape";
        ({ path: secondaryCoverPath, url: secondaryCoverUrl } = getCoverSlot("landscape"));
      }
    } else if (hasFourByThree) {
      coverKind = "four_by_three";
      ({ path: coverPath, url: coverUrl } = getCoverSlot("four_by_three"));
    } else if (hasLandscape) {
      coverKind = "landscape";
      ({ path: coverPath, url: coverUrl } = getCoverSlot("landscape"));
      adjustments.push(`${rule.shortName}缺少推荐 4:3 / 3:4 封面，已回退使用 16:9 封面`);
    }
  } else if (rule.preferredCover === "landscape") {
    if (hasLandscape) {
      coverKind = "landscape";
      ({ path: coverPath, url: coverUrl } = getCoverSlot("landscape"));
      if (hasFourByThree) {
        secondaryCoverKind = "four_by_three";
        ({ path: secondaryCoverPath, url: secondaryCoverUrl } = getCoverSlot("four_by_three"));
      } else if (hasPortrait) {
        secondaryCoverKind = "portrait";
        ({ path: secondaryCoverPath, url: secondaryCoverUrl } = getCoverSlot("portrait"));
      }
    } else if (hasFourByThree) {
      coverKind = "four_by_three";
      ({ path: coverPath, url: coverUrl } = getCoverSlot("four_by_three"));
      adjustments.push(`${rule.shortName}缺少 16:9 横版封面，已回退使用 4:3 封面`);
    } else if (hasPortrait) {
      coverKind = "portrait";
      ({ path: coverPath, url: coverUrl } = getCoverSlot("portrait"));
      adjustments.push(`${rule.shortName}缺少推荐横版封面，已回退使用竖版封面`);
    }
  } else {
    if (hasPortrait) {
      coverKind = "portrait";
      ({ path: coverPath, url: coverUrl } = getCoverSlot("portrait"));
      if (hasLandscape) {
        secondaryCoverKind = "landscape";
        ({ path: secondaryCoverPath, url: secondaryCoverUrl } = getCoverSlot("landscape"));
      } else if (hasFourByThree) {
        secondaryCoverKind = "four_by_three";
        ({ path: secondaryCoverPath, url: secondaryCoverUrl } = getCoverSlot("four_by_three"));
      }
    } else if (hasFourByThree) {
      coverKind = "four_by_three";
      ({ path: coverPath, url: coverUrl } = getCoverSlot("four_by_three"));
      adjustments.push(`${rule.shortName}缺少推荐竖版封面，已回退使用 4:3 封面`);
    } else if (hasLandscape) {
      coverKind = "landscape";
      ({ path: coverPath, url: coverUrl } = getCoverSlot("landscape"));
      adjustments.push(`${rule.shortName}缺少推荐竖版封面，已回退使用横版封面`);
    }
  }

  // Chapters (respect platform-level enableChapters toggle; default enabled unless explicitly false)
  const chaptersEnabled =
    platform === "bilibili"
      ? platforms.bilibili.enableChapters !== false
      : platform === "douyin"
        ? platforms.douyin.enableChapters !== false
        : platform === "xiaohongshu"
          ? platforms.xiaohongshu.enableChapters !== false
          : platform === "kuaishou"
            ? platforms.kuaishou.enableChapters !== false
            : true;
  const chapters = chaptersEnabled
    ? common.chapters.map((c) => {
        const desc = c.description?.trim();
        return desc
          ? {
              time: normalizeTimestamp(c.time) ?? c.time.trim(),
              title: c.title.trim(),
              description: desc,
            }
          : {
              time: normalizeTimestamp(c.time) ?? c.time.trim(),
              title: c.title.trim(),
            };
      })
    : [];
  const chaptersText = formatChaptersText(chapters);

  return {
    platform,
    title,
    shortTitle,
    description,
    descriptionWithHashtags,
    tags,
    hashtagsText,
    chapters,
    chaptersText,
    coverKind,
    coverPath,
    coverUrl,
    secondaryCoverKind,
    secondaryCoverPath,
    secondaryCoverUrl,
    isOriginal,
    scheduledAt,
    location,
    collection,
    extra,
    adjustments,
  };
}
