export type SettingsCategory =
  | 'general'
  | 'media'
  | 'publishing'
  | 'mcp'
  | 'api'
  | 'selectors'
  | 'about';

export interface CustomSelectorFieldDef {
  key: string;
  label: string;
  placeholder: string;
  hint?: string;
}

/**
 * 17 canonical CSS selector hotfix fields matching Chrome Extension `CUSTOM_SELECTOR_FIELDS` 1:1.
 */
export const CUSTOM_SELECTOR_FIELDS: readonly CustomSelectorFieldDef[] = [
  {
    key: 'title',
    label: '标题输入框',
    placeholder: 'input[placeholder*="标题"]',
  },
  {
    key: 'shortTitle',
    label: '短标题输入框',
    placeholder: 'input[placeholder*="概括"]',
  },
  {
    key: 'description',
    label: '简介 / 正文编辑器',
    placeholder: '[contenteditable="true"], textarea',
  },
  {
    key: 'tags',
    label: '标签 / 话题输入',
    placeholder: 'input[placeholder*="标签"]',
  },
  {
    key: 'coverInput',
    label: '封面文件 <input type=file>',
    placeholder: 'input[type="file"][accept*="image"]',
  },
  {
    key: 'coverTrigger',
    label: '封面上传触发按钮',
    placeholder: 'button[class*="cover"]',
  },
  {
    key: 'original',
    label: '原创 / 自制声明控件',
    placeholder: '[class*="original"] input',
  },
  {
    key: 'chapters',
    label: '章节 / 分段看点区域',
    placeholder: '[class*="chapter"]',
  },
  {
    key: 'category',
    label: '分区 / 领域分类选择器',
    placeholder: '[class*="category"]',
  },
  {
    key: 'collection',
    label: '合集选择器',
    placeholder: '[class*="collection"]',
  },
  {
    key: 'location',
    label: '地理位置 / POI',
    placeholder: '[class*="location"]',
  },
  {
    key: 'schedule',
    label: '定时发布控件',
    placeholder: '[class*="schedule"]',
  },
  {
    key: 'visibility',
    label: '可见范围 / 权限',
    placeholder: '[class*="visibility"]',
  },
  {
    key: 'dynamic',
    label: '粉丝动态输入框 (B站)',
    placeholder: 'textarea[placeholder*="动态"]',
  },
  {
    key: 'reprintSource',
    label: '转载来源输入框 (B站)',
    placeholder: 'input[placeholder*="转载"]',
  },
  {
    key: 'extLink',
    label: '扩展链接输入框 (视频号)',
    placeholder: 'input[placeholder*="链接"]',
  },
  {
    key: 'videoInput',
    label: '视频文件 <input type=file>',
    placeholder: 'input[type="file"][accept*="video"]',
  },
] as const;
