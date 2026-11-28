import React, { useRef, useState } from 'react';
import {
  Image as ImageIcon,
  Upload,
  FolderOpen,
  Link2,
  Trash2,
  Loader2,
  HardDrive,
  FolderInput,
  Archive,
} from 'lucide-react';
import { CoverAssets, CoverOrientation, Work } from '@creatorflow/shared';
import { useApp } from '../../context/AppContext';
import { useToast } from '../ui/Toast';
import { AssetImage } from '../ui/AssetImage';
import { isTauriRuntime, pickLocalMediaFile } from '../../lib/runtime';
import {
  getEffectiveMediaRootDir,
  getStorageModeShortLabel,
  isManagedMediaPath,
} from '../../lib/media';

interface CoversCardProps {
  workId: string;
  covers: CoverAssets;
  updatedAt: string;
  onChangeCovers: (next: CoverAssets) => void;
  onWorkUpdated?: (updatedWork: Work) => void;
}

type CoverAssetKind = 'cover_4x3' | 'cover_landscape' | 'cover_portrait';

function slotToKind(slot: CoverOrientation): CoverAssetKind {
  if (slot === 'four_by_three') return 'cover_4x3';
  if (slot === 'landscape') return 'cover_landscape';
  return 'cover_portrait';
}

function slotLabel(slot: CoverOrientation): string {
  if (slot === 'four_by_three') return '4:3 横版';
  if (slot === 'landscape') return '16:9 宽屏';
  return '3:4 竖版';
}

function patchCoverField(
  covers: CoverAssets,
  slot: CoverOrientation,
  patch: { path?: string; url?: string },
): CoverAssets {
  if (slot === 'four_by_three') {
    return {
      ...covers,
      ...(patch.path !== undefined ? { fourByThreePath: patch.path } : {}),
      ...(patch.url !== undefined ? { fourByThreeUrl: patch.url } : {}),
    };
  }
  if (slot === 'landscape') {
    return {
      ...covers,
      ...(patch.path !== undefined ? { landscapePath: patch.path } : {}),
      ...(patch.url !== undefined ? { landscapeUrl: patch.url } : {}),
    };
  }
  return {
    ...covers,
    ...(patch.path !== undefined ? { portraitPath: patch.path } : {}),
    ...(patch.url !== undefined ? { portraitUrl: patch.url } : {}),
  };
}

export function CoversCard({
  workId,
  covers,
  updatedAt,
  onChangeCovers,
  onWorkUpdated,
}: CoversCardProps) {
  const {
    client,
    connection,
    settings,
    mediaStats,
    upsertWorkLocal,
    refreshMediaStats,
  } = useApp();
  const toast = useToast();

  const [uploadingKind, setUploadingKind] = useState<CoverAssetKind | null>(null);
  const [archivingKind, setArchivingKind] = useState<CoverAssetKind | null>(null);
  const [cacheNonce, setCacheNonce] = useState(0);

  const storageMode = settings.mediaLibrary?.storageMode ?? 'copy';
  const effectiveMediaRoot = getEffectiveMediaRootDir(settings, mediaStats);

  const fourByThreeInputRef = useRef<HTMLInputElement>(null);
  const landscapeInputRef = useRef<HTMLInputElement>(null);
  const portraitInputRef = useRef<HTMLInputElement>(null);

  const handleArchiveCover = async (slot: CoverOrientation, localPath: string) => {
    const cleanPath = localPath.trim();
    if (!cleanPath) return;
    const kind = slotToKind(slot);
    setArchivingKind(kind);
    try {
      const targetMode = storageMode === 'reference' ? 'copy' : storageMode;
      const updated = await client.uploadAssetFromPath(
        workId,
        kind,
        cleanPath,
        { storageMode: targetMode },
      );
      upsertWorkLocal(updated);
      if (onWorkUpdated) {
        onWorkUpdated(updated);
      } else {
        onChangeCovers(updated.common.covers);
      }
      setCacheNonce((n) => n + 1);
      refreshMediaStats();
      toast.success(`${slotLabel(slot)} 封面已归档到媒体库`);
    } catch (err) {
      toast.error(
        '归档封面失败',
        err instanceof Error ? err.message : '请确认文件存在且本地 API 在线',
      );
    } finally {
      setArchivingKind(null);
    }
  };

  const handleUploadFile = async (slot: CoverOrientation, file?: File | null) => {
    if (!file) return;
    const kind = slotToKind(slot);
    setUploadingKind(kind);
    try {
      const res = await client.uploadAssetFile(workId, kind, file, file.name);
      onChangeCovers(patchCoverField(covers, slot, { path: res.localPath }));
      setCacheNonce((n) => n + 1);
      toast.success(`${slotLabel(slot)} 封面已上传`);
    } catch (err) {
      toast.error(
        '上传封面失败',
        err instanceof Error ? err.message : '请检查本地 API 服务',
      );
    } finally {
      setUploadingKind(null);
    }
  };

  const handlePickNative = async (slot: CoverOrientation) => {
    const picked = await pickLocalMediaFile('image');
    if (!picked) return;
    const kind = slotToKind(slot);
    setUploadingKind(kind);
    try {
      const res = await client.bindAssetPath(workId, kind, picked);
      onChangeCovers(patchCoverField(covers, slot, { path: res.localPath }));
      setCacheNonce((n) => n + 1);
      toast.success(`已绑定本地 ${slotLabel(slot)} 封面图`);
    } catch {
      onChangeCovers(patchCoverField(covers, slot, { path: picked }));
    } finally {
      setUploadingKind(null);
    }
  };

  // Ordered cleanly as 4:3 -> 16:9 -> 3:4:
  // - B站: 4:3 + 16:9 (前两个)
  // - 抖音: 4:3 + 3:4 (第一个和第三个)
  const slots: Array<{
    key: CoverOrientation;
    title: string;
    subtitle: string;
    aspectClass: string;
    assetKind: CoverAssetKind;
    pathVal: string;
    urlVal: string;
    inputRef: React.RefObject<HTMLInputElement>;
  }> = [
    {
      key: 'four_by_three',
      title: '横版封面 (4:3)',
      subtitle: '适用：抖音横封面 · B站 4:3 推荐封面',
      aspectClass: 'aspect-[4/3] max-h-[168px] mx-auto',
      assetKind: 'cover_4x3',
      pathVal: covers.fourByThreePath ?? '',
      urlVal: covers.fourByThreeUrl ?? '',
      inputRef: fourByThreeInputRef,
    },
    {
      key: 'landscape',
      title: '宽屏封面 (16:9)',
      subtitle: '适用：B站主封面 · 视频号横版',
      aspectClass: 'aspect-video max-h-[168px] mx-auto',
      assetKind: 'cover_landscape',
      pathVal: covers.landscapePath ?? '',
      urlVal: covers.landscapeUrl ?? '',
      inputRef: landscapeInputRef,
    },
    {
      key: 'portrait',
      title: '竖版封面 (3:4)',
      subtitle: '适用：抖音竖封面 · 小红书 · 视频号 · 快手',
      aspectClass: 'aspect-[3/4] max-h-[168px] mx-auto',
      assetKind: 'cover_portrait',
      pathVal: covers.portraitPath ?? '',
      urlVal: covers.portraitUrl ?? '',
      inputRef: portraitInputRef,
    },
  ];

  return (
    <section className="cf-card p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="h-7 w-7 rounded-lg bg-pink-500/15 text-pink-500 flex items-center justify-center">
            <ImageIcon className="h-4 w-4" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-1.5">
              <h3 className="text-[13.5px] font-semibold text-ink">
                三比例封面管理（4:3 · 16:9 · 3:4）
              </h3>
              <span className="rounded-md border border-line bg-subtle px-1.5 py-0.5 text-[10.5px] text-ink-muted">
                入库策略：{getStorageModeShortLabel(storageMode)}
              </span>
            </div>
            <p className="text-[11.5px] text-ink-muted">
              B站自动使用 4:3 + 16:9；抖音自动使用 4:3 + 3:4；小红书/快手优先 3:4；视频号自动使用 3:4 + 16:9
            </p>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3.5">
        {slots.map((slot) => {
          const isUploading = uploadingKind === slot.assetKind;
          const isArchiving = archivingKind === slot.assetKind;
          const hasLocal = Boolean(slot.pathVal.trim());
          const hasExternal = Boolean(slot.urlVal.trim());
          const isManaged =
            hasLocal && isManagedMediaPath(slot.pathVal, effectiveMediaRoot);
          const assetUrl = hasLocal
            ? client.getAssetUrl(workId, slot.assetKind)
            : null;

          return (
            <div
              key={slot.key}
              className="rounded-xl border border-line bg-subtle/30 p-3 flex flex-col gap-2.5"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[12.5px] font-semibold text-ink">
                      {slot.title}
                    </span>
                    {hasLocal &&
                      (isManaged ? (
                        <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/25 px-1.5 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                          <HardDrive className="h-2.5 w-2.5" />
                          已托管
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-500/10 border border-amber-500/25 px-1.5 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400">
                          <FolderInput className="h-2.5 w-2.5" />
                          外部路径
                        </span>
                      ))}
                  </div>
                  <div className="text-[11px] text-ink-muted">
                    {slot.subtitle}
                  </div>
                </div>
                {(hasLocal || hasExternal) && (
                  <button
                    type="button"
                    onClick={() =>
                      onChangeCovers(
                        patchCoverField(covers, slot.key, { path: '', url: '' }),
                      )
                    }
                    className="rounded-md p-1 text-ink-muted hover:text-red-500 hover:bg-red-500/10 transition-colors"
                    title="清除该封面"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              {/* Preview Box */}
              <div
                onClick={() => slot.inputRef.current?.click()}
                className={`relative w-full ${slot.aspectClass} rounded-lg border border-dashed border-line-strong bg-canvas/80 overflow-hidden flex items-center justify-center cursor-pointer group hover:border-accent transition-colors`}
              >
                <AssetImage
                  assetUrl={assetUrl}
                  externalUrl={hasExternal ? slot.urlVal : null}
                  apiKey={connection.apiKey}
                  cacheKey={`${updatedAt}-${slot.pathVal}-${cacheNonce}`}
                  alt={slot.title}
                  className="h-full w-full object-cover"
                  fallback={
                    <div className="flex flex-col items-center justify-center p-4 text-center">
                      <Upload className="h-5 w-5 text-ink-muted group-hover:text-accent transition-colors mb-1.5" />
                      <span className="text-[12px] font-medium text-ink-secondary">
                        点击上传本地图片
                      </span>
                      <span className="text-[10.5px] text-ink-muted mt-0.5">
                        JPG / PNG / WebP
                      </span>
                    </div>
                  }
                />
                {isUploading && (
                  <div className="absolute inset-0 bg-black/45 flex items-center justify-center">
                    <Loader2 className="h-5 w-5 text-white animate-spin" />
                  </div>
                )}
                <input
                  ref={slot.inputRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    handleUploadFile(slot.key, e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
              </div>

              {/* Actions + Path/URL Inputs */}
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => slot.inputRef.current?.click()}
                  disabled={isUploading || isArchiving}
                  className="cf-btn-secondary flex-1 py-1 text-[11.5px]"
                >
                  <Upload className="h-3 w-3" />
                  上传图片
                </button>
                {isTauriRuntime() && (
                  <button
                    type="button"
                    onClick={() => handlePickNative(slot.key)}
                    disabled={isUploading || isArchiving}
                    className="cf-btn-secondary py-1 text-[11.5px]"
                  >
                    <FolderOpen className="h-3 w-3" />
                    选择路径
                  </button>
                )}
                {hasLocal && !isManaged && (
                  <button
                    type="button"
                    onClick={() => handleArchiveCover(slot.key, slot.pathVal)}
                    disabled={isArchiving || isUploading}
                    className="cf-btn-secondary py-1 px-2 text-[11.5px] border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300 hover:bg-amber-500/20"
                    title="将该外部封面图归档复制到托管媒体库"
                  >
                    {isArchiving ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Archive className="h-3 w-3" />
                    )}
                    归档
                  </button>
                )}
              </div>

              <div className="space-y-1.5">
                <input
                  type="text"
                  value={slot.pathVal}
                  onChange={(e) =>
                    onChangeCovers(
                      patchCoverField(covers, slot.key, { path: e.target.value }),
                    )
                  }
                  placeholder="本地图片绝对路径..."
                  className="cf-input py-1 text-[11.5px] font-mono"
                />
                <div className="relative">
                  <Link2 className="h-3 w-3 text-ink-muted absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={slot.urlVal}
                    onChange={(e) =>
                      onChangeCovers(
                        patchCoverField(covers, slot.key, { url: e.target.value }),
                      )
                    }
                    placeholder="或绑定外部封面 URL (https://...)"
                    className="cf-input py-1 pl-7 text-[11.5px]"
                  />
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
