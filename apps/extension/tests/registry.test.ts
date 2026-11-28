import { describe, expect, it } from "vitest";
import { PLATFORM_IDS } from "@creatorflow/shared";
import {
  getAdapter,
  getAdapterForUrl,
  getAllAdapters,
} from "../src/content/adapters/registry";

describe("adapter registry", () => {
  it("registers all 5 Chinese video platforms in canonical order", () => {
    const all = getAllAdapters();
    expect(all.map((a) => a.id)).toEqual([...PLATFORM_IDS]);
    for (const id of PLATFORM_IDS) {
      expect(getAdapter(id).id).toBe(id);
      expect(getAdapter(id).name.length).toBeGreaterThan(0);
    }
  });

  it("matches all 5 platform creator studio upload URLs accurately", () => {
    const cases: Array<[string, string | null]> = [
      ["https://member.bilibili.com/platform/upload/video/frame", "bilibili"],
      ["https://member.bilibili.com/platform/upload/video/frame?spm_id_from=333", "bilibili"],
      ["https://member.bilibili.com/platform/upload-manager/article", "bilibili"],
      ["https://creator.douyin.com/creator-micro/content/upload", "douyin"],
      ["https://creator.douyin.com/creator-micro/content/publish?enter_from=publish_page", "douyin"],
      ["https://creator.xiaohongshu.com/publish/publish?from=menu&target=video", "xiaohongshu"],
      ["https://channels.weixin.qq.com/platform/post/create", "channels"],
      ["https://channels.weixin.qq.com/platform/post/edit?id=123", "channels"],
      ["https://cp.kuaishou.com/article/publish/video", "kuaishou"],
      ["https://www.bilibili.com/video/BV1xx411c7mD", null],
      ["https://www.google.com/", null],
      ["", null],
    ];

    for (const [url, expectedId] of cases) {
      const adapter = getAdapterForUrl(url);
      expect(adapter?.id ?? null).toBe(expectedId);
    }
  });
});
