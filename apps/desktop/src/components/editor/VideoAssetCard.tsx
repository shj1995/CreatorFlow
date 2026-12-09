import React, { useState } from 'react';
import {
  Video,
  FolderOpen,
  ScanSearch,
  Camera,
  ExternalLink,
  Loader2,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  HardDrive,
  Archive,
  FolderInput,
} from 'lucide-react';
import {
  CoverOrientation,
  VideoMeta,
  Work,
  formatSecsToTimestamp,
  inFileManager,
  parseTimestampToSecs,
} from '@creatorflow/shared';
import { useApp } from '../../context/AppContext';
import { useToast } from '../ui/Toast';
import { isTauriRuntime, pickLocalMediaFile } from '../../lib/runtime';
import { baseName, formatBytes, formatDuration } from '../../lib/format';
import {
  getEffectiveMediaRootDir,
  getStorageModeShortLabel,
  isManagedMediaPath,
} from '../../lib/media';

interface VideoAssetCardProps {
  workId: string;
  video: VideoMeta;
  onChangeVideo: (next: VideoMeta) => void;
  onFrameExtracted: (orientation: CoverOrientation, coverPath: string) => void;
  onWorkUpdated?: (updatedWork: Work) => void;
}

export function VideoAssetCard({
  workId,
  video,
  onChangeVideo,
  onFrameExtracted,
  onWorkUpdated,
}: VideoAssetCardProps) {
  const {
    client,
    health,
    settings,
    mediaStats,
    revealPath,
    upsertWorkLocal,
    refreshMediaStats,
  } = useApp();
  const toast = useToast();

  const [probing, setProbing] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [showExtract, setShowExtract] = useState(false);
  const [timestampSecs, setTimestampSecs] = useState<number>(3);
  const [timestampInput, setTimestampInput] = useState('00:03');
  const [orientation, setOrientation] = useState<CoverOrientation>('landscape');
  const [extracting, setExtracting] = useState(false);

  const storageMode = settings.mediaLibrary?.storageMode ?? 'copy';
  const effectiveMediaRoot = getEffectiveMediaRootDir(settings, mediaStats);
  const hasVideoPath = Boolean(video.localPath.trim());
  const isManaged =
    hasVideoPath && isManagedMediaPath(video.localPath, effectiveMediaRoot);

  const maxDuration = Math.max(1, Math.floor(video.durationSecs ?? 120));

  const handleArchiveVideo = async () => {
    const path = video.localPath.trim();
    if (!path) return;
    setArchiving(true);
    try {
      const targetMode = storageMode === 'reference' ? 'copy' : storageMode;
      const updated = await client.uploadAssetFromPath(
        workId,
        'video',
        path,
        { storageMode: targetMode },
      );
      upsertWorkLocal(updated);
      if (onWorkUpdated) {
        onWorkUpdated(updated);
      } else {
        onChangeVideo(updated.common.video);
      }
      refreshMediaStats();
      toast.success(
        '视频已归档到托管媒体库',
        updated.common.video.localPath,
      );
    } catch (err) {
      toast.error(
        '归档视频失败',
        err instanceof Error ? err.message : '请确认文件存在且本地 API 在线',
      );
    } finally {
      setArchiving(false);
    }
  };

  const handlePickFile = async () => {
    const picked = await pickLocalMediaFile('video');
    if (picked) {
      onChangeVideo({
        ...video,
        localPath: picked,
        fileName: baseName(picked),
      });
    }
  };

  const handleProbe = async () => {
    const path = video.localPath.trim();
    if (!path) {
      toast.warning('请先填写本地视频路径');
      return;
    }
    setProbing(true);
    try {
      const info = await client.probeVideo(path);
      onChangeVideo({
        ...video,
        localPath: path,
        fileName: video.fileName || baseName(path),
        durationSecs: info.durationSecs,
        width: info.width,
        height: info.height,
        fps: info.fps,
        sizeBytes: info.sizeBytes,
        codec: info.codec,
        aspectRatio: info.aspectRatio,
      });
      // Default extract timestamp to ~10% of duration
      const smartSec = Math.min(
        Math.max(1, Math.floor(info.durationSecs * 0.1)),
        Math.max(1, Math.floor(info.durationSecs - 1)),
      );
      setTimestampSecs(smartSec);
      setTimestampInput(formatSecsToTimestamp(smartSec));
      toast.success(
        '视频元信息已读取',
        `${info.width}×${info.height} · ${formatDuration(info.durationSecs)} · ${formatBytes(info.sizeBytes)}`,
      );
    } catch (err) {
      toast.error(
        '读取视频信息失败',
        err instanceof Error ? err.message : '请确认文件存在且已安装 ffprobe',
      );
    } finally {
      setProbing(false);
    }
  };

  const handleExtractFrame = async () => {
    const path = video.localPath.trim();
    if (!path) {
      toast.warning('请先填写本地视频路径');
      return;
    }
    setExtracting(true);
    try {
      const res = await client.extractFrame({
        videoPath: path,
        timestampSecs,
        orientation,
      });
      // Also bind asset path to the work on the backend so AssetImage immediately streams it
      const kind =
        orientation === 'four_by_three'
          ? 'cover_4x3'
          : orientation === 'landscape'
            ? 'cover_landscape'
            : 'cover_portrait';
      let boundPath = res.coverPath;
      try {
        const bound = await client.bindAssetPath(workId, kind, res.coverPath);
        boundPath = bound.localPath;
      } catch {
        // Keep extracted cover path even if bind endpoint rejects
      }
      onFrameExtracted(orientation, boundPath);
      const orientLabel =
        orientation === 'four_by_three'
          ? '4:3 横版'
          : orientation === 'landscape'
            ? '16:9 宽屏'
            : '3:4 竖版';
      toast.success(
        `已截取${orientLabel}封面`,
        `${res.width}×${res.height} · 时间点 ${formatSecsToTimestamp(timestampSecs)}`,
      );
    } catch (err) {
      toast.error(
        '截取视频封面失败',
        err instanceof Error ? err.message : '请确认 ffmpeg 可用且视频路径有效',
      );
    } finally {
      setExtracting(false);
    }
  };

  const handleSliderChange = (secs: number) => {
    setTimestampSecs(secs);
    setTimestampInput(formatSecsToTimestamp(secs));
  };

  const handleTimeTextBlur = () => {
    const parsed = parseTimestampToSecs(timestampInput);
    if (parsed !== null) {
      setTimestampSecs(parsed);
      setTimestampInput(formatSecsToTimestamp(parsed));
    } else {
      const num = Number(timestampInput);
      if (Number.isFinite(num) && num >= 0) {
        setTimestampSecs(num);
        setTimestampInput(formatSecsToTimestamp(num));
      } else {
        setTimestampInput(formatSecsToTimestamp(timestampSecs));
      }
    }
  };

  const hasMeta =
    video.durationSecs != null ||
    video.width != null ||
    video.sizeBytes != null;

  return (
    <section className="cf-card p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="h-7 w-7 rounded-lg bg-accent-soft text-accent flex items-center justify-center">
            <Video className="h-4 w-4" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-1.5">
              <h3 className="text-[13.5px] font-semibold text-ink">视频资产</h3>
              <span className="rounded-md border border-line bg-subtle px-1.5 py-0.5 text-[10.5px] text-ink-muted">
                入库策略：{getStorageModeShortLabel(storageMode)}
              </span>
            </div>
            <p className="text-[11.5px] text-ink-muted">
              支持本地零拷贝 Range 流式读取，大体积 4K 视频低内存秒级处理
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {hasVideoPath &&
            (isManaged ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 border border-emerald-500/25 px-2 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                <HardDrive className="h-3 w-3" />
                已托管
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/10 border border-amber-500/25 px-2 py-0.5 text-[11px] font-medium text-amber-600 dark:text-amber-400">
                <FolderInput className="h-3 w-3" />
                外部路径
              </span>
            ))}
          {hasMeta && (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="h-3 w-3" />
              已解析元数据
            </span>
          )}
        </div>
      </div>

      {/* Path Input + Actions */}
      <div className="space-y-2">
        <div className="flex gap-2">
          <input
            type="text"
            value={video.localPath}
            onChange={(e) =>
              onChangeVideo({
                ...video,
                localPath: e.target.value,
                fileName: e.target.value ? baseName(e.target.value) : undefined,
              })
            }
            placeholder="/Users/yourname/Movies/export_4k.mp4"
            className="cf-input font-mono text-[12px]"
          />
          {isTauriRuntime() && (
            <button
              type="button"
              onClick={handlePickFile}
              className="cf-btn-secondary shrink-0"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              浏览
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleProbe}
            disabled={probing || !video.localPath.trim()}
            className="cf-btn-secondary text-[12px] py-1"
            title={
              health?.ffprobeAvailable === false
                ? '后端未检测到 ffprobe'
                : '使用 ffprobe 解析时长、分辨率、帧率与码率'
            }
          >
            {probing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <ScanSearch className="h-3.5 w-3.5 text-accent" />
            )}
            读取视频信息 (ffprobe)
          </button>

          <button
            type="button"
            onClick={() => revealPath(video.localPath)}
            disabled={!video.localPath.trim()}
            className="cf-btn-secondary text-[12px] py-1"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            {inFileManager()}显示
          </button>

          {hasVideoPath && !isManaged && (
            <button
              type="button"
              onClick={handleArchiveVideo}
              disabled={archiving}
              className="cf-btn-secondary text-[12px] py-1 border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300 hover:bg-amber-500/20"
              title="将该外部视频文件归档导入 CreatorFlow 托管媒体库"
            >
              {archiving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Archive className="h-3.5 w-3.5" />
              )}
              归档到媒体库
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowExtract((v) => !v)}
            disabled={!video.localPath.trim()}
            className={`cf-btn-secondary text-[12px] py-1 ${
              showExtract ? 'border-accent/40 bg-accent-soft text-accent' : ''
            }`}
          >
            <Camera className="h-3.5 w-3.5" />
            按时间点截取封面 (ffmpeg)
            {showExtract ? (
              <ChevronUp className="h-3 w-3" />
            ) : (
              <ChevronDown className="h-3 w-3" />
            )}
          </button>
        </div>
      </div>

      {/* Probed Telemetry Strip */}
      {hasMeta && (
        <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 rounded-xl border border-line bg-subtle/40 p-2.5">
          {[
            { label: '时长', value: formatDuration(video.durationSecs) },
            {
              label: '分辨率',
              value:
                video.width && video.height
                  ? `${video.width}×${video.height}`
                  : '-',
            },
            {
              label: '帧率',
              value: video.fps ? `${Math.round(video.fps * 10) / 10} fps` : '-',
            },
            { label: '编码', value: video.codec ? video.codec.toUpperCase() : '-' },
            { label: '大小', value: formatBytes(video.sizeBytes) },
            { label: '画幅比例', value: video.aspectRatio || '-' },
          ].map((stat) => (
            <div key={stat.label} className="min-w-0">
              <div className="text-[10.5px] text-ink-muted">{stat.label}</div>
              <div className="text-[12px] font-semibold font-mono tabular-nums text-ink truncate">
                {stat.value}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Collapsible ffmpeg Frame Extractor */}
      {showExtract && (
        <div className="cf-fade-in rounded-xl border border-accent/25 bg-accent/10 p-3 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[12px] font-semibold text-ink">
              ffmpeg 快捷抽帧生成封面
            </span>
            <span className="text-[11px] text-ink-muted">
              自动居中裁切并直接绑定到作品封面槽位
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
            <div>
              <label className="cf-label">
                截取时间点（当前 {formatSecsToTimestamp(timestampSecs)}）
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={timestampInput}
                  onChange={(e) => setTimestampInput(e.target.value)}
                  onBlur={handleTimeTextBlur}
                  placeholder="00:05"
                  className="cf-input w-24 font-mono text-center tabular-nums"
                />
                <input
                  type="range"
                  min={0}
                  max={maxDuration}
                  step={1}
                  value={Math.min(timestampSecs, maxDuration)}
                  onChange={(e) => handleSliderChange(Number(e.target.value))}
                  className="flex-1 accent-accent"
                />
              </div>
            </div>

            <div>
              <label className="cf-label">输出比例 & 绑定槽位</label>
              <div className="flex items-center gap-2">
                <div className="grid grid-cols-3 rounded-lg border border-line bg-canvas p-0.5 flex-1">
                  <button
                    type="button"
                    onClick={() => setOrientation('four_by_three')}
                    className={`rounded-md px-2 py-1 text-[12px] font-medium transition-colors ${
                      orientation === 'four_by_three'
                        ? 'bg-accent text-white shadow-sm'
                        : 'text-ink-secondary hover:text-ink'
                    }`}
                  >
                    4:3
                  </button>
                  <button
                    type="button"
                    onClick={() => setOrientation('landscape')}
                    className={`rounded-md px-2 py-1 text-[12px] font-medium transition-colors ${
                      orientation === 'landscape'
                        ? 'bg-accent text-white shadow-sm'
                        : 'text-ink-secondary hover:text-ink'
                    }`}
                  >
                    16:9
                  </button>
                  <button
                    type="button"
                    onClick={() => setOrientation('portrait')}
                    className={`rounded-md px-2 py-1 text-[12px] font-medium transition-colors ${
                      orientation === 'portrait'
                        ? 'bg-accent text-white shadow-sm'
                        : 'text-ink-secondary hover:text-ink'
                    }`}
                  >
                    3:4
                  </button>
                </div>
                <button
                  type="button"
                  onClick={handleExtractFrame}
                  disabled={extracting}
                  className="cf-btn-primary shrink-0 text-[12px] py-1.5"
                >
                  {extracting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Camera className="h-3.5 w-3.5" />
                  )}
                  截取并绑定
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
