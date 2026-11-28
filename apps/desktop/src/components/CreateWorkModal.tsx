import React, { useEffect, useState } from 'react';
import { FolderOpen, Sparkles, Video, Loader2, HardDrive } from 'lucide-react';
import { Work, createDefaultWorkPlatforms } from '@creatorflow/shared';
import { Modal } from './ui/Modal';
import { Switch } from './ui/Switch';
import { useApp } from '../context/AppContext';
import { useToast } from './ui/Toast';
import { isTauriRuntime, pickLocalMediaFile } from '../lib/runtime';
import { baseName } from '../lib/format';
import {
  getEffectiveMediaRootDir,
  getStorageModeBadgeLabel,
} from '../lib/media';

interface CreateWorkModalProps {
  open: boolean;
  initialVideoPath?: string;
  initialTitle?: string;
  onClose: () => void;
  onCreated: (work: Work) => void;
}

export function CreateWorkModal({
  open,
  initialVideoPath = '',
  initialTitle = '',
  onClose,
  onCreated,
}: CreateWorkModalProps) {
  const {
    client,
    templates,
    createWork,
    updateWork,
    health,
    settings,
    mediaStats,
  } = useApp();
  const toast = useToast();

  const storageMode = settings.mediaLibrary?.storageMode ?? 'copy';
  const effectiveMediaRoot =
    getEffectiveMediaRootDir(settings, mediaStats) || '~/Movies/CreatorFlow';
  const defaultIsOriginal =
    settings.publishingDefaults?.defaultIsOriginal ?? true;
  const defaultAutoProbe = settings.mediaLibrary?.autoProbeVideo ?? true;

  const [title, setTitle] = useState(initialTitle);
  const [shortTitle, setShortTitle] = useState('');
  const [videoPath, setVideoPath] = useState(initialVideoPath);
  const [templateId, setTemplateId] = useState('');
  const [autoProbe, setAutoProbe] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      const derivedTitle =
        initialTitle ||
        (initialVideoPath
          ? baseName(initialVideoPath).replace(/\.[^/.]+$/, '')
          : '');
      setTitle(derivedTitle);
      setShortTitle('');
      setVideoPath(initialVideoPath);
      setTemplateId('');
      setAutoProbe(
        Boolean(defaultAutoProbe && (health?.ffprobeAvailable ?? true)),
      );
    }
  }, [
    open,
    initialVideoPath,
    initialTitle,
    health?.ffprobeAvailable,
    defaultAutoProbe,
  ]);

  const handlePickVideo = async () => {
    const picked = await pickLocalMediaFile('video');
    if (picked) {
      setVideoPath(picked);
      if (!title.trim()) {
        setTitle(baseName(picked).replace(/\.[^/.]+$/, ''));
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      toast.warning('请输入作品标题');
      return;
    }

    setSubmitting(true);
    try {
      const selectedTemplate = templates.find((t) => t.id === templateId);
      const defaults = createDefaultWorkPlatforms();
      const dp = selectedTemplate?.defaultPlatforms ?? {};

      let created = await createWork({
        status: 'draft',
        common: {
          title: cleanTitle,
          shortTitle: shortTitle.trim() || cleanTitle.slice(0, 16),
          description: selectedTemplate?.descriptionFooter
            ? `\n\n${selectedTemplate.descriptionFooter}`
            : '',
          tags: selectedTemplate?.tags ? [...selectedTemplate.tags] : [],
          isOriginal: defaultIsOriginal,
          video: {
            localPath: videoPath.trim(),
            fileName: videoPath.trim() ? baseName(videoPath.trim()) : undefined,
          },
          covers: {},
          chapters: [],
        },
        platforms: {
          bilibili: {
            ...defaults.bilibili,
            copyright: defaultIsOriginal ? 'original' : 'reprint',
            ...(dp.bilibili ?? {}),
          },
          douyin: {
            ...defaults.douyin,
            isOriginal: defaultIsOriginal,
            ...(dp.douyin ?? {}),
          },
          xiaohongshu: {
            ...defaults.xiaohongshu,
            isOriginal: defaultIsOriginal,
            ...(dp.xiaohongshu ?? {}),
          },
          channels: {
            ...defaults.channels,
            isOriginal: defaultIsOriginal,
            ...(dp.channels ?? {}),
          },
          kuaishou: {
            ...defaults.kuaishou,
            isOriginal: defaultIsOriginal,
            ...(dp.kuaishou ?? {}),
          },
        },
      });

      // Optionally probe video metadata right away (use backend-returned managed path if auto-imported!)
      const effectiveVideoPath =
        created.common.video.localPath?.trim() || videoPath.trim();
      if (autoProbe && effectiveVideoPath && !created.common.video.durationSecs) {
        try {
          const probe = await client.probeVideo(effectiveVideoPath);
          created = await updateWork(created.id, {
            common: {
              ...created.common,
              video: {
                ...created.common.video,
                localPath: effectiveVideoPath,
                fileName:
                  created.common.video.fileName || baseName(effectiveVideoPath),
                durationSecs: probe.durationSecs,
                width: probe.width,
                height: probe.height,
                fps: probe.fps,
                sizeBytes: probe.sizeBytes,
                codec: probe.codec,
                aspectRatio: probe.aspectRatio,
              },
            },
          });
        } catch {
          // Non-fatal: user can still probe inside WorkEditor
        }
      }

      toast.success('作品已创建', `「${created.common.title}」已加入作品库`);
      onCreated(created);
      onClose();
    } catch (err) {
      toast.error(
        '创建作品失败',
        err instanceof Error ? err.message : '请检查本地 API 服务状态',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="新建视频作品"
      subtitle="录入核心资料与本地视频路径，进入工作台完成 5 大平台合规校验与一键填充"
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            className="cf-btn-secondary"
            disabled={submitting}
          >
            取消
          </button>
          <button
            type="submit"
            form="create-work-form"
            className="cf-btn-primary"
            disabled={submitting}
          >
            {submitting ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                正在创建...
              </>
            ) : (
              <>
                <Sparkles className="h-3.5 w-3.5" />
                创建并打开编辑
              </>
            )}
          </button>
        </>
      }
    >
      <form id="create-work-form" onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label className="cf-label">
            作品标题 <span className="text-red-500">*</span>
          </label>
          <input
            type="text"
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="例如：用 Tauri + Rust 打造超低内存多平台视频发布神器"
            className="cf-input"
          />
        </div>

        <div>
          <label className="cf-label">短标题（可选，用于小红书 ≤20 字 & 视频号 6-16 字）</label>
          <input
            type="text"
            value={shortTitle}
            onChange={(e) => setShortTitle(e.target.value)}
            placeholder="留空则默认取主标题前 16 字"
            className="cf-input"
          />
        </div>

        <div>
          <label className="cf-label">本地视频文件路径（可选）</label>
          <div className="flex gap-2">
            <div className="relative flex-1">
              <Video className="h-3.5 w-3.5 text-ink-muted absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={videoPath}
                onChange={(e) => setVideoPath(e.target.value)}
                placeholder="/Users/you/Movies/final_4k.mp4"
                className="cf-input pl-8 font-mono text-[12px]"
              />
            </div>
            {isTauriRuntime() && (
              <button
                type="button"
                onClick={handlePickVideo}
                className="cf-btn-secondary shrink-0"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                选择文件
              </button>
            )}
          </div>
          <div className="mt-2 rounded-lg border border-line bg-subtle/40 px-3 py-2 flex items-center justify-between gap-2 text-[11.5px]">
            <span className="inline-flex items-center gap-1.5 text-ink-secondary min-w-0">
              <HardDrive className="h-3.5 w-3.5 text-accent shrink-0" />
              <span className="truncate">
                入库策略：
                <span className="font-medium text-ink">
                  {getStorageModeBadgeLabel(storageMode)}
                </span>
              </span>
            </span>
            <span
              className="font-mono text-[10.5px] text-ink-muted truncate max-w-[190px]"
              title={effectiveMediaRoot}
            >
              {effectiveMediaRoot}
            </span>
          </div>
          {videoPath.trim() && (
            <div className="mt-2 rounded-lg border border-line bg-subtle/40 px-3 py-2">
              <Switch
                checked={autoProbe}
                onChange={setAutoProbe}
                label="创建时自动读取视频元信息 (ffprobe)"
                description="自动解析时长、分辨率、帧率、编码与文件大小"
              />
            </div>
          )}
        </div>

        <div>
          <label className="cf-label">套用模板预设（可选）</label>
          <select
            value={templateId}
            onChange={(e) => setTemplateId(e.target.value)}
            className="cf-select w-full"
          >
            <option value="">不使用模板（空白默认配置）</option>
            {templates.map((tpl) => (
              <option key={tpl.id} value={tpl.id}>
                {tpl.name}
                {tpl.tags.length > 0 ? ` (${tpl.tags.length} 个标签)` : ''}
              </option>
            ))}
          </select>
        </div>
      </form>
    </Modal>
  );
}
