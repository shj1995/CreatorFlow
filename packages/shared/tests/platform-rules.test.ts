import { describe, expect, it } from "vitest";
import {
  BILIBILI_CATEGORIES,
  CHANNELS_ORIGINAL_CATEGORIES,
  DEFAULT_FILL_OPTIONS,
  KUAISHOU_CATEGORIES,
  PLATFORM_IDS,
  PLATFORM_LIST,
  PLATFORM_RULES,
  createDefaultAppSettings,
  createDefaultFillOptions,
  createDefaultMcpSettings,
  createDefaultMediaLibrarySettings,
  createDefaultPublishingDefaultsSettings,
  createDefaultWorkPlatforms,
  detectPlatformFromUrl,
  getPlatformRule,
} from "../src/index.js";

describe("platform-rules", () => {
  it("defines complete rules for all 5 Chinese video platforms", () => {
    expect(PLATFORM_IDS).toEqual(["bilibili", "douyin", "xiaohongshu", "channels", "kuaishou"]);
    expect(PLATFORM_LIST).toHaveLength(5);

    for (const id of PLATFORM_IDS) {
      const rule = getPlatformRule(id);
      expect(rule).toBe(PLATFORM_RULES[id]);
      expect(rule.uploadUrl).toMatch(/^https:\/\//);
      expect(rule.color).toMatch(/^#[0-9A-Fa-f]{6}$/);
      expect(rule.limits.descriptionMax).toBeGreaterThan(0);
      expect(rule.limits.maxTags).toBeGreaterThan(0);
      expect(rule.urlPatterns.length).toBeGreaterThan(0);
    }
  });

  it("detects each platform from its creator studio upload URL", () => {
    expect(detectPlatformFromUrl("https://member.bilibili.com/platform/upload/video/frame")).toBe(
      "bilibili",
    );
    expect(
      detectPlatformFromUrl("https://member.bilibili.com/platform/upload-manager/article"),
    ).toBe("bilibili");
    expect(
      detectPlatformFromUrl("https://creator.douyin.com/creator-micro/content/upload?enter=1"),
    ).toBe("douyin");
    expect(
      detectPlatformFromUrl("https://creator.douyin.com/creator-micro/content/publish"),
    ).toBe("douyin");
    expect(
      detectPlatformFromUrl(
        "https://creator.xiaohongshu.com/publish/publish?from=menu&target=video",
      ),
    ).toBe("xiaohongshu");
    expect(detectPlatformFromUrl("https://channels.weixin.qq.com/platform/post/create")).toBe(
      "channels",
    );
    expect(detectPlatformFromUrl("https://cp.kuaishou.com/article/publish/video")).toBe(
      "kuaishou",
    );
  });

  it("returns null for non-creator or empty URLs", () => {
    expect(detectPlatformFromUrl("")).toBeNull();
    expect(detectPlatformFromUrl("https://www.bilibili.com/video/BV1xx411c7mD")).toBeNull();
    expect(detectPlatformFromUrl("https://example.com")).toBeNull();
  });

  it("exposes accurate platform limits and category taxonomies", () => {
    expect(PLATFORM_RULES.bilibili.limits.titleMax).toBe(80);
    expect(PLATFORM_RULES.bilibili.preferredCover).toBe("landscape");
    expect(PLATFORM_RULES.douyin.limits.titleMax).toBe(30);
    expect(PLATFORM_RULES.xiaohongshu.limits.titleMax).toBe(20);
    expect(PLATFORM_RULES.xiaohongshu.features.supportsChapters).toBe(true);
    expect(PLATFORM_RULES.xiaohongshu.limits.maxChapters).toBe(15);
    expect(PLATFORM_RULES.xiaohongshu.chaptersNote).toBeTruthy();
    expect(PLATFORM_RULES.channels.limits.shortTitleMin).toBe(6);
    expect(PLATFORM_RULES.channels.limits.shortTitleMax).toBe(16);
    expect(PLATFORM_RULES.channels.features.supportsDualCover).toBe(true);
    expect(PLATFORM_RULES.kuaishou.limits.descriptionMax).toBe(500);
    expect(PLATFORM_RULES.kuaishou.limits.maxTags).toBe(4);

    expect(BILIBILI_CATEGORIES["科技"]).toContain("软件应用");
    expect(KUAISHOU_CATEGORIES["科技数码"]).toContain("软件教程");
    expect(CHANNELS_ORIGINAL_CATEGORIES).toContain("科技数码");
  });

  it("provides V2 default settings, fill options, and Xiaohongshu chapter defaults", () => {
    const platforms = createDefaultWorkPlatforms();
    expect(platforms.xiaohongshu.enableChapters).toBe(true);
    expect(platforms.bilibili.enableChapters).toBe(true);
    expect(platforms.bilibili.noWatermark).toBe(false);
    expect(platforms.douyin.enableChapters).toBe(true);

    expect(DEFAULT_FILL_OPTIONS.tagPlacement).toBe("append_newline");
    expect(createDefaultFillOptions().tagPlacement).toBe("append_newline");

    const media = createDefaultMediaLibrarySettings();
    expect(media).toEqual({
      rootDir: "",
      storageMode: "copy",
      folderStructure: "by_month_work",
      cleanupOnDelete: false,
      autoProbeVideo: true,
      saveMetadataSidecar: true,
    });

    const pub = createDefaultPublishingDefaultsSettings();
    expect(pub).toEqual({
      tagPlacement: "append_newline",
      defaultIsOriginal: true,
      autoOpenPendingInBackground: false,
      defaultDispatchMode: "concurrent",
      defaultStaggerSeconds: 30,
    });

    const mcp = createDefaultMcpSettings();
    expect(mcp).toEqual({ httpEnabled: true });

    const settings = createDefaultAppSettings();
    expect(settings.theme).toBe("system");
    expect(settings.minimizeToTrayOnClose).toBe(true);
    expect(settings.mediaLibrary).toEqual(media);
    expect(settings.publishingDefaults).toEqual(pub);
    expect(settings.mcp).toEqual(mcp);
  });
});
