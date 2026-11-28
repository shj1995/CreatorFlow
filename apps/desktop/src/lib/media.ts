import {
  AppSettings,
  MediaFolderStructure,
  MediaLibraryStats,
  MediaStorageMode,
} from '@creatorflow/shared';

function normalizeSlashPath(p: string): string {
  return p.trim().replace(/\\/g, '/').replace(/\/+$/, '');
}

/**
 * Resolve the effective Managed Media Library root directory, preferring explicit user setting
 * and falling back to backend-reported default (e.g. `/Users/<name>/Movies/CreatorFlow`).
 */
export function getEffectiveMediaRootDir(
  settings: AppSettings,
  stats?: MediaLibraryStats | null,
): string {
  const configured =
    settings.mediaLibrary?.rootDir?.trim() || settings.mediaDir?.trim() || '';
  if (configured) return configured;
  return stats?.rootDir?.trim() || '';
}

/**
 * Determine whether a local file path resides inside the managed media library root directory.
 */
export function isManagedMediaPath(
  filePath?: string | null,
  rootDir?: string | null,
): boolean {
  const rawFile = filePath?.trim() ?? '';
  const rawRoot = rootDir?.trim() ?? '';
  if (!rawFile || !rawRoot) return false;

  const normFile = normalizeSlashPath(rawFile);
  const normRoot = normalizeSlashPath(rawRoot);
  if (!normFile || !normRoot) return false;

  // Handle `~/...` configured root when filePath is `/Users/<name>/...`
  if (normRoot.startsWith('~/')) {
    const suffix = normRoot.slice(1); // `/Movies/CreatorFlow`
    const idx = normFile.indexOf(suffix);
    if (idx > 0) {
      const after = normFile.slice(idx + suffix.length);
      return after === '' || after.startsWith('/');
    }
  }

  return normFile === normRoot || normFile.startsWith(`${normRoot}/`);
}

export function getStorageModeShortLabel(mode?: MediaStorageMode): string {
  switch (mode ?? 'copy') {
    case 'copy':
      return '复制到媒体库';
    case 'move':
      return '移动到媒体库';
    case 'reference':
      return '仅引用原路径';
  }
}

export function getStorageModeBadgeLabel(mode?: MediaStorageMode): string {
  switch (mode ?? 'copy') {
    case 'copy':
      return '复制到媒体库（推荐 · APFS 克隆）';
    case 'move':
      return '移动到媒体库（统一归档）';
    case 'reference':
      return '仅引用原路径（不复制不移动）';
  }
}

export function buildFolderPreviewPath(
  rootDir: string,
  structure: MediaFolderStructure,
  fileName = 'video.mp4',
): string {
  const base = normalizeSlashPath(rootDir || '~/Movies/CreatorFlow');
  const now = new Date();
  const ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  switch (structure) {
    case 'by_month_work':
      return `${base}/works/${ym}/a1b2c3_我的视频/${fileName}`;
    case 'by_work':
      return `${base}/works/a1b2c3_我的视频/${fileName}`;
    case 'flat':
      return `${base}/files/a1b2c3_${fileName}`;
  }
}
