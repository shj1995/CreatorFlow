import {
  buildDescriptionWithHashtags,
  countGraphemes,
  normalizeTags,
  parseTimestampToSecs,
} from "./formatter.js";
import { getPlatformRule } from "./platform-rules.js";
import { PLATFORM_IDS, PlatformId, Work } from "./types.js";

export type ValidationSeverity = "error" | "warning" | "info";

export interface ValidationIssue {
  code: string;
  field: string;
  severity: ValidationSeverity;
  message: string;
}

export interface ValidationResult {
  platform: PlatformId;
  valid: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  infos: ValidationIssue[];
  issues: ValidationIssue[];
}

function pushIssue(
  buckets: { errors: ValidationIssue[]; warnings: ValidationIssue[]; infos: ValidationIssue[] },
  issue: ValidationIssue,
): void {
  if (issue.severity === "error") buckets.errors.push(issue);
  else if (issue.severity === "warning") buckets.warnings.push(issue);
  else buckets.infos.push(issue);
}

/**
 * Validates a `Work` against platform-specific publishing constraints.
 */
export function validateWorkForPlatform(
  work: Work,
  platform: PlatformId,
  now: Date = new Date(),
): ValidationResult {
  const rule = getPlatformRule(platform);
  const { common, platforms } = work;
  const buckets = {
    errors: [] as ValidationIssue[],
    warnings: [] as ValidationIssue[],
    infos: [] as ValidationIssue[],
  };

  // 1. Title & Short Title validation
  if (platform === "bilibili") {
    const title = (platforms.bilibili.titleOverride?.trim() || common.title).trim();
    const len = countGraphemes(title);
    if (len === 0) {
      pushIssue(buckets, {
        code: "TITLE_REQUIRED",
        field: "title",
        severity: "error",
        message: "B站稿件标题不能为空",
      });
    } else if (rule.limits.titleMax && len > rule.limits.titleMax) {
      pushIssue(buckets, {
        code: "TITLE_TOO_LONG",
        field: "title",
        severity: "error",
        message: `B站标题不能超过 ${rule.limits.titleMax} 字（当前 ${len} 字）`,
      });
    }
  } else if (platform === "douyin") {
    const title = (platforms.douyin.titleOverride?.trim() || common.title).trim();
    const len = countGraphemes(title);
    if (len === 0) {
      pushIssue(buckets, {
        code: "TITLE_REQUIRED",
        field: "title",
        severity: "error",
        message: "抖音作品标题不能为空",
      });
    } else if (rule.limits.titleMax && len > rule.limits.titleMax) {
      pushIssue(buckets, {
        code: "TITLE_TOO_LONG",
        field: "title",
        severity: "error",
        message: `抖音标题不能超过 ${rule.limits.titleMax} 字（当前 ${len} 字）`,
      });
    }
  } else if (platform === "xiaohongshu") {
    const title = (
      platforms.xiaohongshu.titleOverride?.trim() ||
      common.shortTitle.trim() ||
      common.title.trim()
    );
    const len = countGraphemes(title);
    if (len === 0) {
      pushIssue(buckets, {
        code: "TITLE_REQUIRED",
        field: "shortTitle",
        severity: "error",
        message: "小红书短标题不能为空",
      });
    } else if (rule.limits.titleMax && len > rule.limits.titleMax) {
      pushIssue(buckets, {
        code: "XHS_TITLE_TOO_LONG",
        field: "shortTitle",
        severity: "error",
        message: `小红书标题严格限制 ${rule.limits.titleMax} 字以内（当前 ${len} 字），请填写短标题或小红书专属标题`,
      });
    }
  } else if (platform === "channels") {
    const shortTitle = (
      platforms.channels.shortTitleOverride?.trim() ||
      common.shortTitle.trim() ||
      common.title.trim()
    );
    const len = countGraphemes(shortTitle);
    const min = rule.limits.shortTitleMin ?? 6;
    const max = rule.limits.shortTitleMax ?? 16;
    if (len === 0) {
      pushIssue(buckets, {
        code: "SHORT_TITLE_MISSING",
        field: "shortTitle",
        severity: "warning",
        message: `微信视频号建议填写 ${min}-${max} 字短标题以展示在推荐卡片`,
      });
    } else if (len < min) {
      pushIssue(buckets, {
        code: "CHANNELS_SHORT_TITLE_TOO_SHORT",
        field: "shortTitle",
        severity: "error",
        message: `微信视频号短标题至少需要 ${min} 个字（当前 ${len} 字）`,
      });
    } else if (len > max) {
      pushIssue(buckets, {
        code: "CHANNELS_SHORT_TITLE_TOO_LONG",
        field: "shortTitle",
        severity: "error",
        message: `微信视频号短标题不能超过 ${max} 个字（当前 ${len} 字）`,
      });
    }
  }

  // 2. Description validation
  const descOverride = platforms[platform].descriptionOverride;
  const description = (
    descOverride !== undefined && descOverride.trim() ? descOverride : common.description
  ).trim();
  const descLen = countGraphemes(description);

  if (descLen === 0) {
    pushIssue(buckets, {
      code: "DESCRIPTION_EMPTY",
      field: "description",
      severity: platform === "kuaishou" ? "error" : "warning",
      message:
        platform === "kuaishou"
          ? "快手无独立标题栏，作品描述不能为空"
          : `${rule.shortName}作品简介为空，建议补充内容概要`,
    });
  } else if (descLen > rule.limits.descriptionMax) {
    pushIssue(buckets, {
      code: "DESCRIPTION_TOO_LONG",
      field: "description",
      severity: "error",
      message: `${rule.shortName}简介不能超过 ${rule.limits.descriptionMax} 字（当前 ${descLen} 字）`,
    });
  }

  // 3. Tags validation
  const tagsOverride = platforms[platform].tagsOverride;
  const rawTags = tagsOverride && tagsOverride.length > 0 ? tagsOverride : common.tags;
  const uniqueTags = normalizeTags(rawTags);

  if (uniqueTags.length === 0) {
    pushIssue(buckets, {
      code: "TAGS_EMPTY",
      field: "tags",
      severity: "warning",
      message: `未设置话题标签，建议添加 3-${Math.min(5, rule.limits.maxTags)} 个精准标签`,
    });
  } else if (uniqueTags.length > rule.limits.maxTags) {
    pushIssue(buckets, {
      code: "TAGS_OVER_LIMIT",
      field: "tags",
      severity: "warning",
      message: `${rule.shortName}最多支持 ${rule.limits.maxTags} 个标签（当前 ${uniqueTags.length} 个），填充时将自动截取前 ${rule.limits.maxTags} 个`,
    });
  }

  for (const tag of uniqueTags) {
    const tLen = countGraphemes(tag);
    if (tLen > rule.limits.tagMaxLength) {
      pushIssue(buckets, {
        code: "TAG_TOO_LONG",
        field: "tags",
        severity: "warning",
        message: `标签「${tag}」超过 ${rule.limits.tagMaxLength} 字限制（当前 ${tLen} 字）`,
      });
    }
  }

  // Inline hashtag combined length check
  if (rule.features.supportsHashtagsInDescription && descLen <= rule.limits.descriptionMax) {
    const cappedTags = uniqueTags.slice(0, rule.limits.maxTags);
    const combined = buildDescriptionWithHashtags(description, cappedTags);
    const combinedLen = countGraphemes(combined.text);
    if (combinedLen > rule.limits.descriptionMax) {
      pushIssue(buckets, {
        code: "DESCRIPTION_WITH_HASHTAGS_TOO_LONG",
        field: "description",
        severity: "warning",
        message: `${rule.shortName}正文附加 #话题 后共 ${combinedLen} 字，超出 ${rule.limits.descriptionMax} 字上限`,
      });
    }
  }

  // 4. Video asset check
  if (!common.video.localPath?.trim()) {
    pushIssue(buckets, {
      code: "VIDEO_PATH_MISSING",
      field: "video",
      severity: "warning",
      message: "尚未绑定本地视频文件路径",
    });
  }

  // 5. Cover asset check (3-cover system: 4:3, 16:9, 3:4)
  const hasFourByThree = Boolean(
    common.covers.fourByThreePath?.trim() || common.covers.fourByThreeUrl?.trim(),
  );
  const hasLandscape = Boolean(
    common.covers.landscapePath?.trim() || common.covers.landscapeUrl?.trim(),
  );
  const hasPortrait = Boolean(
    common.covers.portraitPath?.trim() || common.covers.portraitUrl?.trim(),
  );

  if (!hasFourByThree && !hasLandscape && !hasPortrait) {
    pushIssue(buckets, {
      code: "COVER_MISSING",
      field: "covers",
      severity: "warning",
      message: `尚未配置封面图（${rule.shortName}推荐：${rule.coverAspectHint}）`,
    });
  } else if (platform === "bilibili" && (!hasFourByThree || !hasLandscape)) {
    pushIssue(buckets, {
      code: "BILIBILI_DUAL_COVER_HINT",
      field: "covers",
      severity: "info",
      message: !hasLandscape
        ? "B站推荐同时配置 16:9 主封面与 4:3 推荐封面，当前缺少 16:9 主封面"
        : "B站支持同时配置 16:9 主封面与 4:3 推荐封面，建议补全 4:3 封面",
    });
  } else if (platform === "douyin" && (!hasFourByThree || !hasPortrait)) {
    pushIssue(buckets, {
      code: "DOUYIN_DUAL_COVER_HINT",
      field: "covers",
      severity: "info",
      message: !hasFourByThree
        ? "抖音横封面为 4:3 比例，建议补充 4:3 封面（避免 16:9 封面两侧文字被裁切）"
        : "抖音支持同时上传 4:3 横封面与 3:4 竖封面，建议补全 3:4 竖封面",
    });
  } else if (platform === "channels" && (!hasLandscape || !hasPortrait)) {
    pushIssue(buckets, {
      code: "CHANNELS_DUAL_COVER_HINT",
      field: "covers",
      severity: "info",
      message: "微信视频号支持同时上传 3:4 竖版与 16:9 横版双封面，建议补全另一比例",
    });
  } else if (rule.preferredCover === "landscape" && !hasLandscape && (hasPortrait || hasFourByThree)) {
    pushIssue(buckets, {
      code: "COVER_PREFERRED_MISSING",
      field: "covers",
      severity: "info",
      message: `${rule.shortName}推荐 16:9 横版封面，当前将回退使用已有封面`,
    });
  } else if (rule.preferredCover === "portrait" && !hasPortrait && (hasLandscape || hasFourByThree)) {
    pushIssue(buckets, {
      code: "COVER_PREFERRED_MISSING",
      field: "covers",
      severity: "info",
      message: `${rule.shortName}推荐 3:4 竖版封面，当前仅配置横版封面，填充时将回退使用`,
    });
  }

  // 6. Platform-specific checks
  if (platform === "bilibili") {
    const cfg = platforms.bilibili;
    if (cfg.copyright === "reprint" && !cfg.reprintSource?.trim()) {
      pushIssue(buckets, {
        code: "BILIBILI_REPRINT_SOURCE_REQUIRED",
        field: "reprintSource",
        severity: "error",
        message: "B站选择「转载」类型时必须填写转载来源",
      });
    }
    if (!cfg.category || cfg.category.length < 2) {
      pushIssue(buckets, {
        code: "BILIBILI_CATEGORY_INCOMPLETE",
        field: "category",
        severity: "warning",
        message: "B站投稿需要完整的一级与二级分区（如：科技 / 软件应用）",
      });
    }
  } else if (platform === "channels") {
    const cfg = platforms.channels;
    const isOrig = cfg.isOriginal ?? common.isOriginal;
    if (isOrig && !cfg.originalCategory?.trim()) {
      pushIssue(buckets, {
        code: "CHANNELS_ORIGINAL_CATEGORY_MISSING",
        field: "originalCategory",
        severity: "warning",
        message: "微信视频号开启原创声明后建议选择原创内容类型",
      });
    }
    if (cfg.extLink?.trim() && !/^https:\/\/mp\.weixin\.qq\.com\//i.test(cfg.extLink.trim())) {
      pushIssue(buckets, {
        code: "CHANNELS_EXT_LINK_FORMAT",
        field: "extLink",
        severity: "warning",
        message: "视频号扩展链接通常仅支持微信公众号文章链接 (https://mp.weixin.qq.com/...)",
      });
    }
  }

  // 7. Chapters validation
  const chaptersEnabledForPlatform =
    platform === "bilibili"
      ? platforms.bilibili.enableChapters !== false
      : platform === "douyin"
        ? platforms.douyin.enableChapters !== false
        : platform === "xiaohongshu"
          ? platforms.xiaohongshu.enableChapters !== false
          : platform === "kuaishou"
            ? platforms.kuaishou.enableChapters !== false
            : true;

  if (common.chapters.length > 0 && chaptersEnabledForPlatform) {
    let prevSecs = -1;
    common.chapters.forEach((chapter, idx) => {
      const secs = parseTimestampToSecs(chapter.time);
      if (secs === null) {
        pushIssue(buckets, {
          code: "CHAPTER_INVALID_TIME",
          field: "chapters",
          severity: "error",
          message: `第 ${idx + 1} 个章节时间戳「${chapter.time}」格式无效（应为 MM:SS 或 HH:MM:SS）`,
        });
      } else {
        if (secs <= prevSecs) {
          pushIssue(buckets, {
            code: "CHAPTER_ORDER_INVALID",
            field: "chapters",
            severity: "error",
            message: `第 ${idx + 1} 个章节时间戳「${chapter.time}」必须严格大于上一章节`,
          });
        }
        if (
          common.video.durationSecs !== undefined &&
          common.video.durationSecs > 0 &&
          secs > common.video.durationSecs
        ) {
          pushIssue(buckets, {
            code: "CHAPTER_EXCEEDS_DURATION",
            field: "chapters",
            severity: "error",
            message: `第 ${idx + 1} 个章节时间戳「${chapter.time}」超出视频总时长`,
          });
        }
        prevSecs = secs;
      }

      if (!chapter.title.trim()) {
        pushIssue(buckets, {
          code: "CHAPTER_TITLE_EMPTY",
          field: "chapters",
          severity: "error",
          message: `第 ${idx + 1} 个章节名称不能为空`,
        });
      } else if (platform === "xiaohongshu") {
        const titleLen = countGraphemes(chapter.title.trim());
        if (titleLen > 11) {
          pushIssue(buckets, {
            code: "CHAPTER_TITLE_TOO_LONG",
            field: "chapters",
            severity: "warning",
            message: `第 ${idx + 1} 个章节名称为 ${titleLen} 字，超出小红书 11 字上限（建议精简名称并将详情写入章节简介）`,
          });
        }
        const descText = chapter.description?.trim() ?? "";
        if (descText) {
          const descLen = countGraphemes(descText);
          if (descLen > 100) {
            pushIssue(buckets, {
              code: "CHAPTER_DESCRIPTION_TOO_LONG",
              field: "chapters",
              severity: "warning",
              message: `第 ${idx + 1} 个章节简介为 ${descLen} 字，超出小红书 100 字上限`,
            });
          }
        }
      }
    });

    if (rule.limits.maxChapters && common.chapters.length > rule.limits.maxChapters) {
      pushIssue(buckets, {
        code: "CHAPTERS_OVER_LIMIT",
        field: "chapters",
        severity: "warning",
        message: `${rule.shortName}最多支持 ${rule.limits.maxChapters} 个章节（当前 ${common.chapters.length} 个）`,
      });
    }

    if (!rule.features.supportsChapters) {
      pushIssue(buckets, {
        code: "CHAPTERS_NOT_NATIVE",
        field: "chapters",
        severity: "info",
        message: `${rule.shortName}暂不支持原生分段看点，可在简介中一键附加时间轴文本`,
      });
    }
  } else if (common.chapters.length > 0 && !chaptersEnabledForPlatform) {
    pushIssue(buckets, {
      code: "CHAPTERS_DISABLED",
      field: "chapters",
      severity: "info",
      message: `${rule.shortName}已关闭视频章节填充（如需同步请在平台配置中开启）`,
    });
  }

  // 8. Schedule validation
  const platformSched = platforms[platform].scheduledAt;
  const scheduledAt = platformSched !== undefined ? platformSched : (common.scheduledAt ?? null);
  if (scheduledAt && scheduledAt.trim()) {
    const parsed = new Date(scheduledAt);
    if (Number.isNaN(parsed.getTime())) {
      pushIssue(buckets, {
        code: "SCHEDULE_INVALID_DATE",
        field: "scheduledAt",
        severity: "error",
        message: `定时发布时间「${scheduledAt}」格式无效`,
      });
    } else {
      const diffMs = parsed.getTime() - now.getTime();
      const diffMinutes = diffMs / (1000 * 60);
      const diffDays = diffMs / (1000 * 60 * 60 * 24);

      if (diffMs <= 0) {
        pushIssue(buckets, {
          code: "SCHEDULE_IN_PAST",
          field: "scheduledAt",
          severity: "error",
          message: "定时发布时间早于当前时间，请重新调整",
        });
      } else if (diffMinutes < rule.limits.minScheduleLeadMinutes) {
        pushIssue(buckets, {
          code: "SCHEDULE_TOO_SOON",
          field: "scheduledAt",
          severity: "warning",
          message: `${rule.shortName}定时发布通常需提前至少 ${rule.limits.minScheduleLeadMinutes} 分钟`,
        });
      } else if (diffDays > rule.limits.maxScheduleLeadDays) {
        pushIssue(buckets, {
          code: "SCHEDULE_TOO_FAR",
          field: "scheduledAt",
          severity: "warning",
          message: `${rule.shortName}定时发布最多支持未来 ${rule.limits.maxScheduleLeadDays} 天内`,
        });
      }
    }
  }

  return {
    platform,
    valid: buckets.errors.length === 0,
    errors: buckets.errors,
    warnings: buckets.warnings,
    infos: buckets.infos,
    issues: [...buckets.errors, ...buckets.warnings, ...buckets.infos],
  };
}

export function validateWorkAllPlatforms(
  work: Work,
  now: Date = new Date(),
): Record<PlatformId, ValidationResult> {
  const result = {} as Record<PlatformId, ValidationResult>;
  for (const id of PLATFORM_IDS) {
    result[id] = validateWorkForPlatform(work, id, now);
  }
  return result;
}
