import {
  createDefaultFillOptions,
  createDefaultPublishStates,
  type BinaryAssetPayload,
  type FillOptions,
  type Work,
} from "@creatorflow/shared";

export function createDummyImageAsset(fileName = "cover.png"): BinaryAssetPayload {
  // Minimal PNG header bytes
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
  return {
    bytes,
    fileName,
    mimeType: "image/png",
  };
}

export function createDummyVideoAsset(fileName = "demo.mp4"): BinaryAssetPayload {
  const bytes = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]);
  return {
    bytes,
    fileName,
    mimeType: "video/mp4",
  };
}

export function createFullFillOptions(overrides: Partial<FillOptions> = {}): FillOptions {
  return {
    ...createDefaultFillOptions(),
    ...overrides,
  };
}

export function createTestWork(overrides: Partial<Work> = {}): Work {
  const now = "2026-11-28T08:00:00.000Z";
  const base: Work = {
    id: "work-test-001",
    externalId: null,
    status: "ready",
    common: {
      title: "本地低内存多平台视频发布神器 CreatorFlow 完整实战演示",
      shortTitle: "多平台视频一键发布神器",
      description:
        "本期视频带你体验本地化多平台视频分发工具 CreatorFlow，支持 B站、抖音、小红书、视频号、快手五大平台智能填充。",
      tags: ["效率工具", "视频创作", "自媒体运营", "软件推荐", "生产力工具", "自动化"],
      isOriginal: true,
      video: {
        localPath: "/Users/creator/Videos/demo.mp4",
        fileName: "demo.mp4",
        durationSecs: 312,
        width: 1920,
        height: 1080,
        fps: 30,
        sizeBytes: 24_000_000,
        codec: "h264",
        aspectRatio: "16:9",
      },
      covers: {
        landscapePath: "/Users/creator/Videos/cover-16x9.png",
        portraitPath: "/Users/creator/Videos/cover-3x4.png",
      },
      chapters: [
        { time: "00:00", title: "痛点分析与开场" },
        { time: "01:25", title: "五大平台一键填充演示" },
        { time: "03:40", title: "外部 API 接入与总结" },
      ],
      scheduledAt: "2026-12-05T18:30:00",
      location: "上海市·静安区",
    },
    platforms: {
      bilibili: {
        copyright: "original",
        category: ["科技", "软件应用"],
        dynamicText: "新视频来啦！分享一套低内存多平台一键发布工作流，欢迎三连支持~",
        collection: "效率工具实战系列",
        allowReprint: false,
        noWatermark: true,
        openSubtitle: true,
        enableChapters: true,
        activityTag: "科技猎手计划",
      },
      douyin: {
        isOriginal: true,
        collection: "效率神器合集",
        location: "上海市·静安区",
        allowDownload: true,
        visibility: "public",
        enableChapters: true,
      },
      xiaohongshu: {
        titleOverride: "自媒体多平台一键发布效率神器",
        isOriginal: true,
        collection: "效率软件清单",
        location: "上海静安寺",
        visibility: "public",
        enableChapters: true,
      },
      channels: {
        shortTitleOverride: "多平台一键发布神器",
        isOriginal: true,
        originalCategory: "科技数码",
        collection: "效率工具分享",
        location: "上海市",
        extLink: "https://mp.weixin.qq.com/s/example-creatorflow-guide",
      },
      kuaishou: {
        isOriginal: true,
        category: ["科技数码", "软件教程"],
        collection: "实用软件教程",
        location: "上海市",
        visibility: "friends",
        allowDownload: true,
        allowDuet: false,
      },
    },
    publishStates: createDefaultPublishStates(),
    notes: "测试作品",
    createdAt: now,
    updatedAt: now,
  };

  return {
    ...base,
    ...overrides,
    common: {
      ...base.common,
      ...(overrides.common ?? {}),
    },
    platforms: {
      bilibili: { ...base.platforms.bilibili, ...(overrides.platforms?.bilibili ?? {}) },
      douyin: { ...base.platforms.douyin, ...(overrides.platforms?.douyin ?? {}) },
      xiaohongshu: { ...base.platforms.xiaohongshu, ...(overrides.platforms?.xiaohongshu ?? {}) },
      channels: { ...base.platforms.channels, ...(overrides.platforms?.channels ?? {}) },
      kuaishou: { ...base.platforms.kuaishou, ...(overrides.platforms?.kuaishou ?? {}) },
    },
    publishStates: {
      ...base.publishStates,
      ...(overrides.publishStates ?? {}),
    },
  };
}

/**
 * Simulates React 16-19 controlled input tracking:
 * React only invokes onChange when `_valueTracker.getValue() !== el.value` on `input` event.
 */
export function attachReactControlledTracker(
  el: HTMLInputElement | HTMLTextAreaElement,
): { getReactState: () => string; getEvents: () => string[] } {
  let trackedValue = el.value;
  let reactState = el.value;
  const events: string[] = [];

  (el as unknown as { _valueTracker: { getValue: () => string; setValue: (v: string) => void } })._valueTracker = {
    getValue: () => trackedValue,
    setValue: (v: string) => {
      trackedValue = String(v);
    },
  };

  for (const evtName of ["compositionstart", "compositionend", "input", "change", "blur"]) {
    el.addEventListener(evtName, () => {
      events.push(evtName);
      if (evtName === "input" && trackedValue !== el.value) {
        trackedValue = el.value;
        reactState = el.value;
      }
    });
  }

  return {
    getReactState: () => reactState,
    getEvents: () => events,
  };
}
