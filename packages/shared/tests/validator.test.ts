import { describe, expect, it } from "vitest";
import {
  Work,
  createDefaultPublishStates,
  createDefaultWorkCommon,
  createDefaultWorkPlatforms,
  validateWorkAllPlatforms,
  validateWorkForPlatform,
} from "../src/index.js";

function makeValidWork(): Work {
  const now = "2026-11-28T00:00:00.000Z";
  return {
    id: "w-valid",
    status: "ready",
    common: createDefaultWorkCommon({
      title: "本地低内存多平台发布工具体验评测",
      shortTitle: "低内存多平台发布工具",
      description: "详细展示一次编辑同步五个视频平台的工作流。",
      tags: ["效率工具", "自媒体", "开发分享"],
      isOriginal: true,
      video: { localPath: "/Users/demo/video.mp4", durationSecs: 300 },
      covers: {
        landscapePath: "/Users/demo/16x9.jpg",
        portraitPath: "/Users/demo/3x4.jpg",
      },
      chapters: [
        { time: "00:00", title: "开场" },
        { time: "01:30", title: "实测" },
      ],
      scheduledAt: "2026-11-29T10:00:00.000Z",
    }),
    platforms: createDefaultWorkPlatforms(),
    publishStates: createDefaultPublishStates(),
    createdAt: now,
    updatedAt: now,
  };
}

describe("validator", () => {
  const fixedNow = new Date("2026-11-28T08:00:00.000Z");

  it("passes all 5 platforms for a fully compliant work", () => {
    const work = makeValidWork();
    const all = validateWorkAllPlatforms(work, fixedNow);
    for (const result of Object.values(all)) {
      expect(result.valid).toBe(true);
      expect(result.errors).toHaveLength(0);
    }
  });

  it("catches Xiaohongshu >20 char title and Channels 6-16 char shortTitle bounds", () => {
    const work = makeValidWork();
    work.common.shortTitle = "这是一个明显超过二十个字的小红书超长短标题测试用例啊";
    const xhs = validateWorkForPlatform(work, "xiaohongshu", fixedNow);
    expect(xhs.valid).toBe(false);
    expect(xhs.errors.some((e) => e.code === "XHS_TITLE_TOO_LONG")).toBe(true);

    work.platforms.channels.shortTitleOverride = "太短了";
    const chShort = validateWorkForPlatform(work, "channels", fixedNow);
    expect(chShort.valid).toBe(false);
    expect(chShort.errors.some((e) => e.code === "CHANNELS_SHORT_TITLE_TOO_SHORT")).toBe(true);

    work.platforms.channels.shortTitleOverride = "这个微信视频号短标题超过了十六个字的限制";
    const chLong = validateWorkForPlatform(work, "channels", fixedNow);
    expect(chLong.valid).toBe(false);
    expect(chLong.errors.some((e) => e.code === "CHANNELS_SHORT_TITLE_TOO_LONG")).toBe(true);
  });

  it("catches Bilibili reprint without source, Kuaishou empty description, and chapter errors", () => {
    const work = makeValidWork();
    work.platforms.bilibili.copyright = "reprint";
    work.platforms.bilibili.reprintSource = "";
    work.common.chapters = [
      { time: "02:00", title: "第二章" },
      { time: "01:00", title: "倒序章节" },
      { time: "06:00", title: "超长章节" },
      { time: "bad", title: "" },
    ];
    const bili = validateWorkForPlatform(work, "bilibili", fixedNow);
    expect(bili.valid).toBe(false);
    expect(bili.errors.map((e) => e.code)).toEqual(
      expect.arrayContaining([
        "BILIBILI_REPRINT_SOURCE_REQUIRED",
        "CHAPTER_ORDER_INVALID",
        "CHAPTER_EXCEEDS_DURATION",
        "CHAPTER_INVALID_TIME",
        "CHAPTER_TITLE_EMPTY",
      ]),
    );

    work.common.description = "";
    const ks = validateWorkForPlatform(work, "kuaishou", fixedNow);
    expect(ks.valid).toBe(false);
    expect(ks.errors.some((e) => e.code === "DESCRIPTION_EMPTY")).toBe(true);
  });

  it("accepts a single Bilibili partition and warns only when none is chosen", () => {
    const work = makeValidWork();
    const codes = () => validateWorkForPlatform(work, "bilibili", fixedNow).warnings.map((w) => w.code);
    work.platforms.bilibili.category = ["知识"];
    expect(codes()).not.toContain("BILIBILI_CATEGORY_INCOMPLETE");
    work.platforms.bilibili.category = [" "];
    expect(codes()).toContain("BILIBILI_CATEGORY_INCOMPLETE");
    work.platforms.bilibili.category = [];
    expect(codes()).toContain("BILIBILI_CATEGORY_INCOMPLETE");
  });

  it("catches past schedule time and warns on lead time too soon / too far", () => {
    const work = makeValidWork();
    work.common.scheduledAt = "2026-11-28T07:00:00.000Z";
    const pastRes = validateWorkForPlatform(work, "bilibili", fixedNow);
    expect(pastRes.valid).toBe(false);
    expect(pastRes.errors.some((e) => e.code === "SCHEDULE_IN_PAST")).toBe(true);

    // 30 minutes ahead -> violates Bilibili's 120-minute lead time
    work.common.scheduledAt = "2026-11-28T08:30:00.000Z";
    const soonRes = validateWorkForPlatform(work, "bilibili", fixedNow);
    expect(soonRes.valid).toBe(true);
    expect(soonRes.warnings.some((w) => w.code === "SCHEDULE_TOO_SOON")).toBe(true);

    // 40 days ahead -> exceeds 15-day max
    work.common.scheduledAt = "2027-01-10T08:00:00.000Z";
    const farRes = validateWorkForPlatform(work, "bilibili", fixedNow);
    expect(farRes.warnings.some((w) => w.code === "SCHEDULE_TOO_FAR")).toBe(true);
  });

  it("validates Xiaohongshu chapters natively when enabled and skips errors when disabled", () => {
    const work = makeValidWork();
    const validXhs = validateWorkForPlatform(work, "xiaohongshu", fixedNow);
    expect(validXhs.valid).toBe(true);
    expect(validXhs.infos.some((i) => i.code === "CHAPTERS_NOT_NATIVE")).toBe(false);

    // Invalid chapters caught for Xiaohongshu when enableChapters !== false
    work.common.chapters = [
      { time: "02:00", title: "第二章" },
      { time: "01:00", title: "倒序" },
      { time: "08:00", title: "超时长" },
      { time: "oops", title: "" },
    ];
    const invalidXhs = validateWorkForPlatform(work, "xiaohongshu", fixedNow);
    expect(invalidXhs.valid).toBe(false);
    expect(invalidXhs.errors.map((e) => e.code)).toEqual(
      expect.arrayContaining([
        "CHAPTER_ORDER_INVALID",
        "CHAPTER_EXCEEDS_DURATION",
        "CHAPTER_INVALID_TIME",
        "CHAPTER_TITLE_EMPTY",
      ]),
    );

    // Over 30 chapters triggers warning
    work.common.video.durationSecs = 3600;
    work.common.chapters = Array.from({ length: 31 }, (_, i) => ({
      time: `${String(i).padStart(2, "0")}:00`,
      title: `章节 ${i + 1}`,
    }));
    const overLimitXhs = validateWorkForPlatform(work, "xiaohongshu", fixedNow);
    expect(overLimitXhs.valid).toBe(true);
    expect(overLimitXhs.warnings.some((w) => w.code === "CHAPTERS_OVER_LIMIT")).toBe(true);

    // Disabled Xiaohongshu chapters skips chapter validation errors
    work.common.chapters = [{ time: "bad", title: "" }];
    work.platforms.xiaohongshu.enableChapters = false;
    const disabledXhs = validateWorkForPlatform(work, "xiaohongshu", fixedNow);
    expect(disabledXhs.valid).toBe(true);
    expect(disabledXhs.errors).toHaveLength(0);
    expect(disabledXhs.infos.some((i) => i.code === "CHAPTERS_DISABLED")).toBe(true);
  });

  it("enforces Kuaishou max 4 tags limit in validation warnings", () => {
    const work = makeValidWork();
    work.common.tags = ["标签1", "标签2", "标签3", "标签4"];
    const fourTags = validateWorkForPlatform(work, "kuaishou", fixedNow);
    expect(fourTags.warnings.some((w) => w.code === "TAGS_OVER_LIMIT")).toBe(false);

    work.common.tags = ["标签1", "标签2", "标签3", "标签4", "标签5"];
    const fiveTags = validateWorkForPlatform(work, "kuaishou", fixedNow);
    expect(fiveTags.warnings.some((w) => w.code === "TAGS_OVER_LIMIT")).toBe(true);
    expect(
      fiveTags.warnings.find((w) => w.code === "TAGS_OVER_LIMIT")?.message,
    ).toContain("最多支持 4 个标签");
  });
});
