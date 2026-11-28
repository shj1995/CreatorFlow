import { describe, expect, it } from "vitest";
import {
  ExternalFieldMapping,
  extractExternalItems,
  getByDotPath,
  mapExternalItemToWorkInput,
  mapExternalResponseToWorkInputs,
} from "../src/index.js";

describe("external-mapper", () => {
  it("traverses nested dot paths, bracket indices, and $. prefixes safely", () => {
    const data = {
      data: {
        items: [
          { id: 101, meta: { title: "第一期", covers: [{ url: "https://cdn.example.com/a.jpg" }] } },
        ],
      },
    };
    expect(getByDotPath(data, "$.data.items[0].meta.title")).toBe("第一期");
    expect(getByDotPath(data, "data.items.0.meta.covers[0].url")).toBe(
      "https://cdn.example.com/a.jpg",
    );
    expect(getByDotPath(data, "data.missing.field")).toBeUndefined();
  });

  it("auto-extracts items from common API response envelopes", () => {
    expect(extractExternalItems([{ id: 1 }])).toHaveLength(1);
    expect(extractExternalItems({ data: { list: [{ id: 1 }, { id: 2 }] } })).toHaveLength(2);
    expect(extractExternalItems({ payload: { rows: [{ id: 1 }] } }, "payload.rows")).toHaveLength(
      1,
    );
  });

  it("maps custom external API payload into canonical CreateWorkInput", () => {
    const mapping: ExternalFieldMapping = {
      listPath: "$.result.videos",
      idField: "vid",
      titleField: "info.title",
      shortTitleField: "info.shortTitle",
      descriptionField: "info.summary",
      tagsField: "info.tags",
      isOriginalField: "info.copyrightType",
      videoPathField: "files.videoLocalPath",
      coverLandscapeField: "files.cover16x9",
      coverPortraitField: "files.cover3x4",
      chaptersField: "info.timeline",
      scheduledAtField: "schedule.publishAt",
      locationField: "info.city",
      bilibiliCategoryField: "platformHints.biliCat",
      collectionField: "platformHints.series",
    };

    const rawResponse = {
      code: 0,
      result: {
        videos: [
          {
            vid: 9001,
            info: {
              title: "外部API自动同步测试视频",
              shortTitle: "外部API同步实测",
              summary: "从飞书/Notion/自建CMS直接拉取待发布作品",
              tags: "效率工具, #AI创作，自媒体",
              copyrightType: "原创",
              timeline: "00:00 导入配置\n01:20 一键同步",
              city: "杭州",
            },
            files: {
              videoLocalPath: "/Volumes/SSD/ep9001.mp4",
              cover16x9: "https://cdn.example.com/9001-16x9.jpg",
              cover3x4: "/Volumes/SSD/9001-3x4.jpg",
            },
            schedule: {
              publishAt: "2026-12-05T12:00:00.000Z",
            },
            platformHints: {
              biliCat: "科技/软件应用",
              series: "自动化工作流",
            },
          },
        ],
      },
    };

    const works = mapExternalResponseToWorkInputs(rawResponse, mapping);
    expect(works).toHaveLength(1);
    const work = works[0];

    expect(work.externalId).toBe("9001");
    expect(work.status).toBe("ready");
    expect(work.common.title).toBe("外部API自动同步测试视频");
    expect(work.common.shortTitle).toBe("外部API同步实测");
    expect(work.common.tags).toEqual(["效率工具", "AI创作", "自媒体"]);
    expect(work.common.isOriginal).toBe(true);
    expect(work.common.video?.localPath).toBe("/Volumes/SSD/ep9001.mp4");
    expect(work.common.covers?.landscapeUrl).toBe("https://cdn.example.com/9001-16x9.jpg");
    expect(work.common.covers?.portraitPath).toBe("/Volumes/SSD/9001-3x4.jpg");
    expect(work.common.chapters).toEqual([
      { time: "00:00", title: "导入配置" },
      { time: "01:20", title: "一键同步" },
    ]);
    expect(work.platforms?.bilibili?.category).toEqual(["科技", "软件应用"]);
    expect(work.platforms?.bilibili?.collection).toBe("自动化工作流");
    expect(work.platforms?.douyin?.collection).toBe("自动化工作流");
  });

  it("supports tag object arrays and reprint flags cleanly", () => {
    const mapped = mapExternalItemToWorkInput(
      {
        title: "搬运合集",
        tags: [{ name: "科技" }, { label: "评测" }],
        isOriginal: "转载",
      },
      {
        titleField: "title",
        tagsField: "tags",
        isOriginalField: "isOriginal",
      },
    );
    expect(mapped.common.tags).toEqual(["科技", "评测"]);
    expect(mapped.common.isOriginal).toBe(false);
    expect(mapped.platforms?.bilibili?.copyright).toBe("reprint");
  });
});
