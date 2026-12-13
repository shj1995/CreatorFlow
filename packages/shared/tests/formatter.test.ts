import { describe, expect, it } from "vitest";
import {
  Work,
  buildDescriptionWithHashtags,
  countGraphemes,
  createDefaultPublishStates,
  createDefaultWorkCommon,
  createDefaultWorkPlatforms,
  formatChaptersText,
  formatSecsToTimestamp,
  normalizeTags,
  parseChaptersText,
  parseTimestampToSecs,
  resolvePlatformPayload,
  truncateGraphemes,
} from "../src/index.js";

function makeSampleWork(): Work {
  const now = "2026-11-28T00:00:00.000Z";
  return {
    id: "work-1",
    externalId: null,
    status: "ready",
    common: createDefaultWorkCommon({
      title: "2026年独立开发者如何用Rust打造超低内存本地视频发布工具完整实战教程分享",
      shortTitle: "Rust打造超低内存多平台发布工具",
      description: "本期视频带你从零搭建支持五平台的创作者效率工作台。",
      tags: ["#Rust", "Tauri", "效率工具", "rust", "自媒体运营", "独立开发", "视频剪辑"],
      isOriginal: true,
      video: { localPath: "/Users/demo/Videos/ep01.mp4", durationSecs: 620 },
      covers: {
        landscapePath: "/Users/demo/Covers/ep01-16x9.jpg",
        portraitPath: "/Users/demo/Covers/ep01-3x4.jpg",
      },
      chapters: [
        { time: "0:00", title: "开场与痛点分析" },
        { time: "02:30", title: "架构设计" },
        { time: "07:15", title: "一键填充演示" },
      ],
      scheduledAt: "2026-12-01T10:00:00.000Z",
      location: "上海",
    }),
    platforms: {
      ...createDefaultWorkPlatforms(),
      bilibili: {
        copyright: "original",
        category: ["科技", "软件应用"],
        dynamicText: "新视频来啦，欢迎三连！",
        collection: "独立开发工具箱",
        allowReprint: false,
        noWatermark: true,
        openSubtitle: true,
        enableChapters: true,
      },
      xiaohongshu: {
        titleOverride: "Rust自研多平台发布神器太省内存了🔥",
        isOriginal: true,
        visibility: "public",
      },
      channels: {
        shortTitleOverride: "Rust多平台发布神器",
        isOriginal: true,
        originalCategory: "科技数码",
      },
    },
    publishStates: createDefaultPublishStates(),
    createdAt: now,
    updatedAt: now,
  };
}

describe("formatter", () => {
  it("counts and truncates CJK and multi-codepoint emojis safely", () => {
    const str = "你好世界👨‍👩‍👧‍👦🔥测试";
    expect(countGraphemes(str)).toBe(8);
    const truncated = truncateGraphemes(str, 6);
    expect(truncated.truncated).toBe(true);
    expect(truncated.originalLength).toBe(8);
    expect(truncated.value).toBe("你好世界👨‍👩‍👧‍👦🔥");
  });

  it("parses and formats timestamps including Chinese colons and HH:MM:SS", () => {
    expect(parseTimestampToSecs("00:00")).toBe(0);
    expect(parseTimestampToSecs("1:45")).toBe(105);
    expect(parseTimestampToSecs("01：30")).toBe(90);
    expect(parseTimestampToSecs("1:02:05")).toBe(3725);
    expect(parseTimestampToSecs("01:60")).toBeNull();
    expect(parseTimestampToSecs("bad")).toBeNull();

    expect(formatSecsToTimestamp(0)).toBe("00:00");
    expect(formatSecsToTimestamp(105)).toBe("01:45");
    expect(formatSecsToTimestamp(3725)).toBe("01:02:05");
  });

  it("parses multiline chapter timeline text cleanly", () => {
    const raw = `
      00:00 开场介绍
      - 01:30 - 核心功能演示
      [05:12] 实战踩坑总结
      1:02:15：总结与下期预告
      无效行应该被忽略
    `;
    const chapters = parseChaptersText(raw);
    expect(chapters).toEqual([
      { time: "00:00", title: "开场介绍" },
      { time: "01:30", title: "核心功能演示" },
      { time: "05:12", title: "实战踩坑总结" },
      { time: "01:02:15", title: "总结与下期预告" },
    ]);

    expect(formatChaptersText(chapters)).toBe(
      "00:00 开场介绍\n01:30 核心功能演示\n05:12 实战踩坑总结\n01:02:15 总结与下期预告",
    );

    const withDesc = parseChaptersText(
      "00:00 引言 | 提出本节课核心问题\n02:15 数轴｜讲解原点、正方向和单位长度",
    );
    expect(withDesc).toEqual([
      { time: "00:00", title: "引言", description: "提出本节课核心问题" },
      { time: "02:15", title: "数轴", description: "讲解原点、正方向和单位长度" },
    ]);
    expect(formatChaptersText(withDesc, { includeDescription: true })).toBe(
      "00:00 引言 | 提出本节课核心问题\n02:15 数轴 | 讲解原点、正方向和单位长度",
    );
  });

  it("deduplicates tags case-insensitively and avoids duplicate inline hashtags", () => {
    expect(normalizeTags(["#Rust", " rust ", "Tauri", "", "AI"], 3)).toEqual([
      "Rust",
      "Tauri",
      "AI",
    ]);

    const { text } = buildDescriptionWithHashtags(
      "聊聊 #Rust 的开发体验",
      ["Rust", "Tauri", "效率工具"],
      100,
    );
    expect(text).toBe("聊聊 #Rust 的开发体验\n#Tauri #效率工具");
  });

  it("resolves bilibili payload with landscape cover, normalized chapters, and extra config", () => {
    const work = makeSampleWork();
    const resolved = resolvePlatformPayload(work, "bilibili");

    expect(resolved.coverKind).toBe("landscape");
    expect(resolved.coverPath).toBe("/Users/demo/Covers/ep01-16x9.jpg");
    expect(resolved.secondaryCoverKind).toBeUndefined(); // Bilibili secondary is 4:3 (not 3:4 portrait)
    expect(resolved.tags).toHaveLength(6); // deduplicated "rust"
    expect(resolved.chapters[0].time).toBe("00:00");
    expect(resolved.extra.dynamicText).toBe("新视频来啦，欢迎三连！");
    expect(resolved.extra.category).toEqual(["科技", "软件应用"]);
    expect(resolved.isOriginal).toBe(true);
  });

  it.each([undefined, null, "ai_generated", "none"] as const)(
    "passes through the optional Bilibili declaration %s independently of copyright",
    (creationStatement) => {
      const work = makeSampleWork();
      work.platforms.bilibili.creationStatement = creationStatement;
      const { extra } = resolvePlatformPayload(work, "bilibili");
      expect(extra.creationStatement).toBe(creationStatement ?? undefined);
      expect(extra.copyright).toBe(work.platforms.bilibili.copyright);
      expect(resolvePlatformPayload(work, "douyin").extra).not.toHaveProperty("creationStatement");
    },
  );

  it("truncates long title safely for douyin and caps tags at 5", () => {
    const work = makeSampleWork();
    const resolved = resolvePlatformPayload(work, "douyin");

    expect(countGraphemes(resolved.title)).toBe(30);
    expect(resolved.tags).toHaveLength(5);
    expect(resolved.coverKind).toBe("portrait");
    expect(resolved.adjustments.length).toBeGreaterThanOrEqual(2);
  });

  it("resolves xiaohongshu short title override and channels dual covers", () => {
    const work = makeSampleWork();
    const xhs = resolvePlatformPayload(work, "xiaohongshu");
    expect(xhs.title).toBe("Rust自研多平台发布神器太省内存了🔥");
    expect(countGraphemes(xhs.shortTitle)).toBeLessThanOrEqual(20);

    const channels = resolvePlatformPayload(work, "channels");
    expect(channels.shortTitle).toBe("Rust多平台发布神器");
    expect(channels.coverKind).toBe("portrait");
    expect(channels.secondaryCoverKind).toBe("landscape");
    expect(channels.extra.originalCategory).toBe("科技数码");
  });

  it("falls back gracefully when preferred cover is missing and caps kuaishou tags at 4", () => {
    const work = makeSampleWork();
    work.common.covers = { landscapePath: "/tmp/only-landscape.jpg" };
    const ks = resolvePlatformPayload(work, "kuaishou");

    expect(ks.coverKind).toBe("landscape");
    expect(ks.coverPath).toBe("/tmp/only-landscape.jpg");
    expect(ks.tags).toHaveLength(4);
    expect(ks.adjustments.some((a) => a.includes("回退"))).toBe(true);
    expect(ks.adjustments.some((a) => a.includes("上限 4 个"))).toBe(true);
  });

  it("defaults bilibili noWatermark to false when omitted and preserves explicit true", () => {
    const work = makeSampleWork();
    delete work.platforms.bilibili.noWatermark;
    const defaultBili = resolvePlatformPayload(work, "bilibili");
    expect(defaultBili.extra.noWatermark).toBe(false);

    work.platforms.bilibili.noWatermark = true;
    const explicitTrue = resolvePlatformPayload(work, "bilibili");
    expect(explicitTrue.extra.noWatermark).toBe(true);
  });

  it("keeps bilibili remix separate from no-reprint, following allowReprint only for older works", () => {
    const work = makeSampleWork();
    work.platforms.bilibili.allowReprint = false;
    delete work.platforms.bilibili.allowRemix;
    expect(resolvePlatformPayload(work, "bilibili").extra).toMatchObject({ allowReprint: false, allowRemix: false });
    work.platforms.bilibili.allowReprint = true;
    expect(resolvePlatformPayload(work, "bilibili").extra).toMatchObject({ allowReprint: true, allowRemix: true });
    work.platforms.bilibili.allowRemix = false;
    expect(resolvePlatformPayload(work, "bilibili").extra).toMatchObject({ allowReprint: true, allowRemix: false });
  });

  it("populates xiaohongshu chapters when enableChapters !== false and clears when false", () => {
    const work = makeSampleWork();
    // undefined enableChapters defaults to enabled
    const xhsDefault = resolvePlatformPayload(work, "xiaohongshu");
    expect(xhsDefault.chapters).toEqual([
      { time: "00:00", title: "开场与痛点分析" },
      { time: "02:30", title: "架构设计" },
      { time: "07:15", title: "一键填充演示" },
    ]);
    expect(xhsDefault.chaptersText).toBe("00:00 开场与痛点分析\n02:30 架构设计\n07:15 一键填充演示");
    expect(xhsDefault.extra.enableChapters).toBe(true);

    // explicitly disabled
    work.platforms.xiaohongshu.enableChapters = false;
    const xhsDisabled = resolvePlatformPayload(work, "xiaohongshu");
    expect(xhsDisabled.chapters).toEqual([]);
    expect(xhsDisabled.chaptersText).toBe("");
    expect(xhsDisabled.extra.enableChapters).toBe(false);
  });

  it("always appends hashtags at the END for both append_newline and append_inline", () => {
    const desc = "正文第一段\n正文第二段";
    const tags = ["效率工具", "自媒体"];

    const newlineRes = buildDescriptionWithHashtags(desc, tags, 500, "append_newline");
    expect(newlineRes.text).toBe("正文第一段\n正文第二段\n#效率工具 #自媒体");
    expect(newlineRes.text.startsWith(desc)).toBe(true);
    expect(newlineRes.text.endsWith("#效率工具 #自媒体")).toBe(true);
    expect(newlineRes.text.startsWith("#")).toBe(false);

    const inlineRes = buildDescriptionWithHashtags(desc, tags, 500, "append_inline");
    expect(inlineRes.text).toBe("正文第一段\n正文第二段 #效率工具 #自媒体");
    expect(inlineRes.text.startsWith(desc)).toBe(true);
    expect(inlineRes.text.endsWith("#效率工具 #自媒体")).toBe(true);
    expect(inlineRes.text.startsWith("#")).toBe(false);

    const work = makeSampleWork();
    const xhsNewline = resolvePlatformPayload(work, "xiaohongshu");
    expect(xhsNewline.descriptionWithHashtags).toBe(
      `${xhsNewline.description}\n${xhsNewline.hashtagsText}`,
    );
    expect(xhsNewline.descriptionWithHashtags.startsWith(xhsNewline.description)).toBe(true);

    const xhsInline = resolvePlatformPayload(work, "xiaohongshu", {
      tagPlacement: "append_inline",
    });
    expect(xhsInline.descriptionWithHashtags).toBe(
      `${xhsInline.description} ${xhsInline.hashtagsText}`,
    );
    expect(xhsInline.descriptionWithHashtags.startsWith(xhsInline.description)).toBe(true);
  });

  it("resolves 3-cover system (4:3, 16:9, 3:4): bilibili uses 16:9+4:3 and douyin uses 3:4+4:3", () => {
    const work = makeSampleWork();
    work.common.covers = {
      fourByThreePath: "/Users/demo/Covers/ep01-4x3.jpg",
      landscapePath: "/Users/demo/Covers/ep01-16x9.jpg",
      portraitPath: "/Users/demo/Covers/ep01-3x4.jpg",
    };

    const bili = resolvePlatformPayload(work, "bilibili");
    expect(bili.coverKind).toBe("landscape");
    expect(bili.coverPath).toBe("/Users/demo/Covers/ep01-16x9.jpg");
    expect(bili.secondaryCoverKind).toBe("four_by_three");
    expect(bili.secondaryCoverPath).toBe("/Users/demo/Covers/ep01-4x3.jpg");

    const dy = resolvePlatformPayload(work, "douyin");
    expect(dy.coverKind).toBe("portrait");
    expect(dy.coverPath).toBe("/Users/demo/Covers/ep01-3x4.jpg");
    expect(dy.secondaryCoverKind).toBe("four_by_three");
    expect(dy.secondaryCoverPath).toBe("/Users/demo/Covers/ep01-4x3.jpg");

    const ch = resolvePlatformPayload(work, "channels");
    expect(ch.coverKind).toBe("portrait");
    expect(ch.coverPath).toBe("/Users/demo/Covers/ep01-3x4.jpg");
    expect(ch.secondaryCoverKind).toBe("four_by_three");
    expect(ch.secondaryCoverPath).toBe("/Users/demo/Covers/ep01-4x3.jpg");
  });
});
