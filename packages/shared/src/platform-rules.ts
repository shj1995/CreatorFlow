import { CoverOrientation, PLATFORM_IDS, PlatformId } from "./types.js";

export interface PlatformFeatureMatrix {
  supportsTitle: boolean;
  supportsShortTitle: boolean;
  supportsDescription: boolean;
  /** True for platforms with a dedicated tag chip input (e.g. B站); false when tags go inline as #hashtags */
  supportsSeparateTagInput: boolean;
  supportsHashtagsInDescription: boolean;
  supportsFourByThreeCover: boolean;
  supportsLandscapeCover: boolean;
  supportsPortraitCover: boolean;
  /** True when the platform supports binding two covers (e.g. B站 4:3+16:9, 抖音 4:3+3:4, 视频号 3:4+16:9) */
  supportsDualCover: boolean;
  supportsChapters: boolean;
  supportsOriginalFlag: boolean;
  supportsOriginalCategory: boolean;
  supportsCollection: boolean;
  supportsLocation: boolean;
  supportsSchedule: boolean;
  supportsCategory: boolean;
  supportsDynamicText: boolean;
  supportsExtLink: boolean;
  supportsVisibility: boolean;
}

export interface PlatformLimits {
  titleMin?: number;
  titleMax?: number;
  shortTitleMin?: number;
  shortTitleMax?: number;
  descriptionMax: number;
  maxTags: number;
  tagMaxLength: number;
  maxChapters?: number;
  minScheduleLeadMinutes: number;
  maxScheduleLeadDays: number;
}

export interface PlatformRule {
  id: PlatformId;
  name: string;
  shortName: string;
  badgeChar: string;
  color: string;
  uploadUrl: string;
  urlPatterns: RegExp[];
  preferredCover: CoverOrientation;
  coverAspectHint: string;
  /** Optional guidance on platform chapter support & limits */
  chaptersNote?: string;
  limits: PlatformLimits;
  features: PlatformFeatureMatrix;
  categories?: Record<string, string[]>;
  originalCategories?: string[];
}

export const BILIBILI_CATEGORIES: Record<string, string[]> = {
  科技: ["软件应用", "计算机技术", "科工机械", "极客DIY", "数码", "AI人工智能"],
  知识: [
    "科学科普",
    "社科·法律·心理",
    "人文历史",
    "财经商业",
    "校园学习",
    "职业职场",
    "设计·创意",
    "野生技能协会",
  ],
  生活: ["搞笑", "出行", "三农", "家居房产", "手工", "绘画", "日常"],
  美食: ["美食制作", "美食侦探", "美食测评", "田园美食", "美食记录"],
  游戏: ["单机游戏", "电子竞技", "手机游戏", "网络游戏", "桌游棋牌", "GMV"],
  影视: ["影视杂谈", "影视剪辑", "小剧场", "预告·资讯"],
  数码: ["手机平板", "电脑装机", "摄影摄像", "影音智能"],
  汽车: ["汽车生活", "赛车", "改装玩车", "新能源车", "房车", "摩托车", "购车攻略"],
  时尚: ["美妆护肤", "仿妆cos", "穿搭", "时尚潮流"],
  音乐: ["原创音乐", "翻唱", "演奏", "音乐教学", "乐评盘点"],
  运动: ["篮球", "足球", "健身", "竞技体育", "运动文化", "运动综合"],
  动画: ["MAD·AMV", "MMD·3D", "综合", "短片·手书", "动漫杂谈"],
  娱乐: ["综艺", "娱乐杂谈", "粉丝创作", "明星综合"],
  资讯: ["热点", "环球", "社会", "综合"],
};

export const KUAISHOU_CATEGORIES: Record<string, string[]> = {
  科技数码: ["软件教程", "数码评测", "AI工具", "电脑硬件", "手机技巧"],
  知识科普: ["财经商业", "职场技能", "人文历史", "科学实验", "教育学习"],
  生活记录: ["日常Vlog", "家居整理", "旅行攻略", "萌宠", "亲子"],
  美食: ["家常菜", "探店测评", "烘焙甜点", "地方小吃"],
  游戏: ["手游", "端游", "单机主机", "电竞赛事"],
  影视娱乐: ["影视解说", "短剧", "音乐翻唱", "搞笑段子"],
  汽车: ["新车评测", "用车养护", "自驾游"],
  时尚美妆: ["穿搭", "护肤美妆", "好物分享"],
  运动户外: ["健身减脂", "跑步骑行", "露营徒步"],
};

export const CHANNELS_ORIGINAL_CATEGORIES: string[] = [
  "科技数码",
  "知识",
  "生活",
  "美食",
  "影视娱乐",
  "音乐",
  "财经",
  "游戏",
  "情感",
  "旅行",
  "教育",
  "时尚",
  "运动健身",
  "汽车",
  "其他",
];

export const PLATFORM_RULES: Record<PlatformId, PlatformRule> = {
  bilibili: {
    id: "bilibili",
    name: "哔哩哔哩 (B站)",
    shortName: "B站",
    badgeChar: "B",
    color: "#FB7299",
    uploadUrl: "https://member.bilibili.com/platform/upload/video/frame",
    urlPatterns: [
      /^https?:\/\/member\.bilibili\.com\/platform\/upload\/video(\/|$|\?)/i,
      /^https?:\/\/member\.bilibili\.com\/platform\/upload-manager(\/|$|\?)/i,
    ],
    preferredCover: "landscape",
    coverAspectHint: "支持双封面：16:9 横版主封面 (1920×1080) + 4:3 推荐封面 (1146×860)",
    chaptersNote:
      "支持视频分段看点（2–10 个章节，单条章节名限 16 字，相邻章节间隔需 ≥ 5 秒）；视频上传完成后可配置",
    limits: {
      titleMin: 1,
      titleMax: 80,
      descriptionMax: 2000,
      maxTags: 10,
      tagMaxLength: 20,
      maxChapters: 10,
      minScheduleLeadMinutes: 120,
      maxScheduleLeadDays: 15,
    },
    features: {
      supportsTitle: true,
      supportsShortTitle: false,
      supportsDescription: true,
      supportsSeparateTagInput: true,
      supportsHashtagsInDescription: false,
      supportsFourByThreeCover: true,
      supportsLandscapeCover: true,
      supportsPortraitCover: false,
      supportsDualCover: true,
      supportsChapters: true,
      supportsOriginalFlag: true,
      supportsOriginalCategory: false,
      supportsCollection: true,
      supportsLocation: false,
      supportsSchedule: true,
      supportsCategory: true,
      supportsDynamicText: true,
      supportsExtLink: false,
      supportsVisibility: false,
    },
    categories: BILIBILI_CATEGORIES,
  },

  douyin: {
    id: "douyin",
    name: "抖音创作者服务平台",
    shortName: "抖音",
    badgeChar: "抖",
    color: "#FE2C55",
    uploadUrl: "https://creator.douyin.com/creator-micro/content/upload",
    urlPatterns: [
      /^https?:\/\/creator\.douyin\.com\/creator-micro\/content\/(upload|publish|post)(\/|$|\?)/i,
    ],
    preferredCover: "portrait",
    coverAspectHint: "支持 4:3 横封面 + 3:4 竖封面双封面同步设置",
    chaptersNote:
      "支持视频章节（最多 20 个章节，单条章节名限 12 字、章节简介限 100 字，相邻章节间隔需 ≥ 5 秒）；视频上传完成后可配置",
    limits: {
      titleMin: 1,
      titleMax: 30,
      descriptionMax: 1000,
      maxTags: 5,
      tagMaxLength: 20,
      maxChapters: 20,
      minScheduleLeadMinutes: 120,
      maxScheduleLeadDays: 14,
    },
    features: {
      supportsTitle: true,
      supportsShortTitle: false,
      supportsDescription: true,
      supportsSeparateTagInput: false,
      supportsHashtagsInDescription: true,
      supportsFourByThreeCover: true,
      supportsLandscapeCover: true,
      supportsPortraitCover: true,
      supportsDualCover: true,
      supportsChapters: true,
      supportsOriginalFlag: false, // 抖音网页发布页没有「声明原创」开关
      supportsOriginalCategory: false,
      supportsCollection: true,
      supportsLocation: true,
      supportsSchedule: true,
      supportsCategory: false,
      supportsDynamicText: false,
      supportsExtLink: false,
      supportsVisibility: true,
    },
  },

  xiaohongshu: {
    id: "xiaohongshu",
    name: "小红书创作服务平台",
    shortName: "小红书",
    badgeChar: "红",
    color: "#FF2442",
    uploadUrl: "https://creator.xiaohongshu.com/publish/publish?from=menu&target=video",
    urlPatterns: [
      /^https?:\/\/creator\.xiaohongshu\.com\/publish(\/|$|\?)/i,
    ],
    preferredCover: "portrait",
    coverAspectHint: "3:4 竖版 (推荐 1080×1440)",
    chaptersNote:
      "支持视频章节（最多 15 个章节，单条章节标题限 11 字，超出部分自动写入章节描述）；需在视频上传完成后解锁章节设置面板",
    limits: {
      titleMin: 1,
      titleMax: 20,
      shortTitleMin: 1,
      shortTitleMax: 20,
      descriptionMax: 1000,
      maxTags: 10,
      tagMaxLength: 20,
      maxChapters: 15,
      minScheduleLeadMinutes: 60,
      maxScheduleLeadDays: 14,
    },
    features: {
      supportsTitle: true,
      supportsShortTitle: true,
      supportsDescription: true,
      supportsSeparateTagInput: false,
      supportsHashtagsInDescription: true,
      supportsFourByThreeCover: true,
      supportsLandscapeCover: true,
      supportsPortraitCover: true,
      supportsDualCover: false,
      supportsChapters: true,
      supportsOriginalFlag: true,
      supportsOriginalCategory: false,
      supportsCollection: true,
      supportsLocation: true,
      supportsSchedule: true,
      supportsCategory: false,
      supportsDynamicText: false,
      supportsExtLink: false,
      supportsVisibility: true,
    },
  },

  channels: {
    id: "channels",
    name: "微信视频号助手",
    shortName: "视频号",
    badgeChar: "视",
    color: "#FA9D3B",
    uploadUrl: "https://channels.weixin.qq.com/platform/post/create",
    urlPatterns: [
      /^https?:\/\/channels\.weixin\.qq\.com\/platform\/post\/(create|edit)(\/|$|\?)/i,
    ],
    preferredCover: "portrait",
    coverAspectHint: "支持双封面：竖版 3:4 个人主页卡片 + 横版 4:3 分享卡片",
    limits: {
      shortTitleMin: 6,
      shortTitleMax: 16,
      descriptionMax: 1000,
      maxTags: 10,
      tagMaxLength: 20,
      minScheduleLeadMinutes: 60,
      maxScheduleLeadDays: 30,
    },
    features: {
      supportsTitle: false,
      supportsShortTitle: true,
      supportsDescription: true,
      supportsSeparateTagInput: false,
      supportsHashtagsInDescription: true,
      supportsFourByThreeCover: true,
      supportsLandscapeCover: true,
      supportsPortraitCover: true,
      supportsDualCover: true,
      supportsChapters: false,
      supportsOriginalFlag: true,
      supportsOriginalCategory: true,
      supportsCollection: true,
      supportsLocation: true,
      supportsSchedule: true,
      supportsCategory: false,
      supportsDynamicText: false,
      supportsExtLink: true,
      supportsVisibility: false,
    },
    originalCategories: CHANNELS_ORIGINAL_CATEGORIES,
  },

  kuaishou: {
    id: "kuaishou",
    name: "快手创作者服务平台",
    shortName: "快手",
    badgeChar: "快",
    color: "#FF5000",
    uploadUrl: "https://cp.kuaishou.com/article/publish/video",
    urlPatterns: [
      /^https?:\/\/cp\.kuaishou\.com\/article\/publish(\/|$|\?)/i,
    ],
    preferredCover: "portrait",
    coverAspectHint: "3:4 竖版 (1080×1440) 或 4:3",
    chaptersNote: "快手最多支持 10 个章节（视频需 ≥ 1 分钟，相邻章节间隔需 > 5 秒，单条标题 ≤ 12 字）",
    limits: {
      descriptionMax: 500,
      maxTags: 4,
      tagMaxLength: 20,
      maxChapters: 10,
      minScheduleLeadMinutes: 60,
      maxScheduleLeadDays: 14,
    },
    features: {
      supportsTitle: false,
      supportsShortTitle: false,
      supportsDescription: true,
      supportsSeparateTagInput: false,
      supportsHashtagsInDescription: true,
      supportsFourByThreeCover: true,
      supportsLandscapeCover: true,
      supportsPortraitCover: true,
      supportsDualCover: false,
      supportsChapters: true,
      supportsOriginalFlag: true,
      supportsOriginalCategory: false,
      supportsCollection: true,
      supportsLocation: true,
      supportsSchedule: true,
      supportsCategory: true,
      supportsDynamicText: false,
      supportsExtLink: false,
      supportsVisibility: true,
    },
    categories: KUAISHOU_CATEGORIES,
  },
};

export const PLATFORM_LIST: PlatformRule[] = PLATFORM_IDS.map((id) => PLATFORM_RULES[id]);

export function getPlatformRule(platform: PlatformId): PlatformRule {
  return PLATFORM_RULES[platform];
}

export function detectPlatformFromUrl(url: string): PlatformId | null {
  if (!url) return null;
  for (const id of PLATFORM_IDS) {
    const rule = PLATFORM_RULES[id];
    if (rule.urlPatterns.some((pattern) => pattern.test(url))) {
      return id;
    }
  }
  return null;
}
