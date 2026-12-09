import React, { useMemo, useRef, useState } from 'react';
import {
  HardDrive,
  FolderOpen,
  FolderSearch,
  Copy as CopyIcon,
  FolderInput,
  Link2,
  FolderTree,
  RefreshCw,
  Database,
  Video,
  Image as ImageIcon,
  Folders,
  AlertTriangle,
  Download,
  Upload,
  Check,
  CheckCircle2,
  Loader2,
  Sparkles,
} from 'lucide-react';
import {
  AppSettings,
  BackupBundle,
  MediaFolderStructure,
  MediaStorageMode,
  MigrateMediaResponse,
  createDefaultMediaLibrarySettings,
  inFileManager,
} from '@creatorflow/shared';
import { useApp } from '../../context/AppContext';
import { useToast } from '../../components/ui/Toast';
import { Switch } from '../../components/ui/Switch';
import { Modal } from '../../components/ui/Modal';
import { formatStorageBytes } from '../../lib/format';
import { buildFolderPreviewPath } from '../../lib/media';

interface MediaLibrarySectionProps {
  draft: AppSettings;
  onUpdateDraft: (updater: (prev: AppSettings) => AppSettings) => void;
  onSaveSettings: () => Promise<void>;
}

const STORAGE_MODES: Array<{
  id: MediaStorageMode;
  title: string;
  badge?: string;
  desc: string;
  detail: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    id: 'copy',
    title: '复制到媒体库',
    badge: '推荐',
    desc: 'macOS APFS 同盘毫秒级零额外空间克隆，原件安全保留',
    detail: '类似 Final Cut Pro / Eagle：移动或删除原始导出文件也不会导致作品断链',
    icon: CopyIcon,
  },
  {
    id: 'move',
    title: '移动到媒体库',
    desc: '导入后移入媒体库统一归档，不留重复原件',
    detail: '适合桌面/下载目录的成片一键收口归档，磁盘仅存一份',
    icon: FolderInput,
  },
  {
    id: 'reference',
    title: '仅引用原路径',
    desc: '不复制不移动，适合超大 NAS / 外接硬盘素材',
    detail: '仅记录绝对路径，请确保发布前目标磁盘保持挂载且文件未移动',
    icon: Link2,
  },
];

const FOLDER_STRUCTURES: Array<{
  id: MediaFolderStructure;
  title: string;
  badge?: string;
  desc: string;
}> = [
  {
    id: 'by_month_work',
    title: '按年月 + 作品子目录',
    badge: '推荐',
    desc: '按 YYYY-MM 分组，每条作品独立文件夹存放视频、封面与元数据',
  },
  {
    id: 'by_work',
    title: '按作品子目录',
    desc: '在 works/ 下为每条作品创建独立文件夹，不按月份分目录',
  },
  {
    id: 'flat',
    title: '扁平目录',
    desc: '全部媒体文件平铺存于 files/ 目录，以作品 ID 前缀区分',
  },
];

export function MediaLibrarySection({
  draft,
  onUpdateDraft,
  onSaveSettings,
}: MediaLibrarySectionProps) {
  const {
    client,
    apiOnline,
    mediaStats,
    mediaStatsLoading,
    refreshMediaStats,
    refreshAll,
    revealPath,
  } = useApp();
  const toast = useToast();

  const ml = draft.mediaLibrary ?? createDefaultMediaLibrarySettings();
  const effectiveRootDir =
    ml.rootDir.trim() ||
    draft.mediaDir.trim() ||
    mediaStats?.rootDir ||
    '~/Movies/CreatorFlow';

  const [pickingDir, setPickingDir] = useState(false);
  const [openingDir, setOpeningDir] = useState(false);
  const [migrating, setMigrating] = useState(false);
  const [confirmMigrateOpen, setConfirmMigrateOpen] = useState(false);
  const [migrateResult, setMigrateResult] =
    useState<MigrateMediaResponse | null>(null);

  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [pendingImportBundle, setPendingImportBundle] =
    useState<Partial<BackupBundle> | null>(null);
  const [pendingImportFileName, setPendingImportFileName] = useState('');
  const importFileInputRef = useRef<HTMLInputElement>(null);

  const updateMl = (
    patch: Partial<NonNullable<AppSettings['mediaLibrary']>>,
  ) => {
    onUpdateDraft((prev) => {
      const nextMl = {
        ...(prev.mediaLibrary ?? createDefaultMediaLibrarySettings()),
        ...patch,
      };
      return {
        ...prev,
        mediaDir: patch.rootDir !== undefined ? patch.rootDir : prev.mediaDir,
        mediaLibrary: nextMl,
      };
    });
  };

  const previewVideoPath = useMemo(
    () => buildFolderPreviewPath(effectiveRootDir, ml.folderStructure, 'video.mp4'),
    [effectiveRootDir, ml.folderStructure],
  );
  const previewCoverPath = useMemo(
    () =>
      buildFolderPreviewPath(
        effectiveRootDir,
        ml.folderStructure,
        'cover_landscape.jpg',
      ),
    [effectiveRootDir, ml.folderStructure],
  );
  const previewSidecarPath = useMemo(
    () =>
      buildFolderPreviewPath(
        effectiveRootDir,
        ml.folderStructure,
        'work.meta.json',
      ),
    [effectiveRootDir, ml.folderStructure],
  );

  const handlePickDirectory = async () => {
    setPickingDir(true);
    try {
      const res = await client.pickDirectory(
        ml.rootDir.trim() || mediaStats?.rootDir || undefined,
      );
      if (!res.cancelled && res.path) {
        updateMl({ rootDir: res.path });
        toast.success('已选择媒体库目录', `${res.path}（请点击保存生效）`);
      }
    } catch (err) {
      toast.error(
        '无法打开目录选择框',
        err instanceof Error ? err.message : '请确认本地 API 服务在线',
      );
    } finally {
      setPickingDir(false);
    }
  };

  const handleOpenDirectory = async () => {
    setOpeningDir(true);
    try {
      const res = await client.openDirectory(
        ml.rootDir.trim() || mediaStats?.rootDir || undefined,
      );
      toast.success(`已${inFileManager()}打开媒体库目录`, res.path);
    } catch (err) {
      toast.error(
        '无法打开目录',
        err instanceof Error ? err.message : '请确认路径权限或服务在线',
      );
    } finally {
      setOpeningDir(false);
    }
  };

  const handleConfirmMigrate = async () => {
    setMigrating(true);
    setMigrateResult(null);
    try {
      // Persist latest settings first so migration uses exact rootDir, folderStructure & sidecar rules
      await onSaveSettings();
      const targetMode: MediaStorageMode =
        ml.storageMode === 'reference' ? 'copy' : ml.storageMode;
      const res = await client.migrateMediaLibrary({
        targetDir: ml.rootDir.trim() || undefined,
        storageMode: targetMode,
      });
      setMigrateResult(res);
      setConfirmMigrateOpen(false);
      await Promise.all([refreshMediaStats(), refreshAll()]);
      if (res.errors.length > 0) {
        toast.warning(
          `整理完成（含 ${res.errors.length} 项警告）`,
          `处理 ${res.migratedWorks} 个作品 · ${res.migratedFiles} 个文件 · 跳过 ${res.skipped}`,
        );
      } else {
        toast.success(
          '现有作品已整理到托管媒体库',
          `整理 ${res.migratedWorks} 个作品 · ${res.migratedFiles} 个文件 · 跳过 ${res.skipped}`,
        );
      }
    } catch (err) {
      toast.error(
        '一键整理失败',
        err instanceof Error ? err.message : '请检查目标目录权限与磁盘空间',
      );
    } finally {
      setMigrating(false);
    }
  };

  const handleExportBackup = async () => {
    setExporting(true);
    try {
      const bundle = await client.exportBackup();
      const jsonStr = JSON.stringify(bundle, null, 2);
      const blob = new Blob([jsonStr], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const datePart = new Date().toISOString().slice(0, 10);
      const a = document.createElement('a');
      a.href = url;
      a.download = `creatorflow-backup-${datePart}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      toast.success(
        '全量 JSON 备份已导出',
        `包含 ${bundle.works.length} 个作品与 ${bundle.templates.length} 个模板`,
      );
    } catch (err) {
      toast.error(
        '导出备份失败',
        err instanceof Error ? err.message : '请确认本地服务在线',
      );
    } finally {
      setExporting(false);
    }
  };

  const handleSelectImportFile = async (file?: File | null) => {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Partial<BackupBundle>;
      if (!parsed || typeof parsed !== 'object') {
        throw new Error('备份文件不是有效的 JSON 对象');
      }
      if (
        !Array.isArray(parsed.works) &&
        !Array.isArray(parsed.templates) &&
        !parsed.settings
      ) {
        throw new Error('文件中未找到 works、templates 或 settings 字段');
      }
      setPendingImportFileName(file.name);
      setPendingImportBundle(parsed);
    } catch (err) {
      toast.error(
        '解析备份文件失败',
        err instanceof Error ? err.message : '请确认选择的是 CreatorFlow 导出的 JSON 备份文件',
      );
    }
  };

  const handleConfirmImport = async () => {
    if (!pendingImportBundle) return;
    setImporting(true);
    try {
      const res = await client.importBackup(pendingImportBundle);
      setPendingImportBundle(null);
      await refreshAll();
      toast.success(
        '备份已导入完成',
        `导入 ${res.worksImported} 个作品 · ${res.templatesImported} 个模板${res.settingsUpdated ? ' · 配置已更新' : ''}`,
      );
    } catch (err) {
      toast.error(
        '导入备份失败',
        err instanceof Error ? err.message : '请检查备份内容格式',
      );
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Managed Root Directory */}
      <section className="cf-card p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="h-9 w-9 rounded-xl bg-accent-soft text-accent flex items-center justify-center shrink-0">
              <HardDrive className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-[14.5px] font-semibold text-ink">
                默认托管媒体库目录
              </h3>
              <p className="text-[12px] text-ink-muted mt-0.5">
                统一归档视频与双比例封面，默认位于{' '}
                <code className="font-mono">~/Movies/CreatorFlow</code>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handlePickDirectory}
              disabled={pickingDir || !apiOnline}
              className="cf-btn-secondary text-[12px]"
            >
              {pickingDir ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <FolderSearch className="h-3.5 w-3.5 text-accent" />
              )}
              选择目录
            </button>
            <button
              type="button"
              onClick={handleOpenDirectory}
              disabled={openingDir || !apiOnline}
              className="cf-btn-secondary text-[12px]"
            >
              {openingDir ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <FolderOpen className="h-3.5 w-3.5" />
              )}
              {inFileManager()}打开
            </button>
          </div>
        </div>

        <div>
          <label className="cf-label">
            媒体库根目录路径 (mediaLibrary.rootDir)
          </label>
          <input
            type="text"
            value={ml.rootDir}
            onChange={(e) => updateMl({ rootDir: e.target.value })}
            placeholder={mediaStats?.rootDir || '~/Movies/CreatorFlow'}
            className="cf-input font-mono text-[12px]"
          />
          <p className="mt-1.5 text-[11.5px] text-ink-muted">
            留空将自动使用系统默认路径{' '}
            <span className="font-mono text-ink-secondary">
              {mediaStats?.rootDir || '~/Movies/CreatorFlow'}
            </span>
          </p>
        </div>
      </section>

      {/* Asset Ingestion Strategy */}
      <section className="cf-card p-5 space-y-4">
        <div>
          <h3 className="text-[14.5px] font-semibold text-ink">
            资产入库策略
          </h3>
          <p className="text-[12px] text-ink-muted mt-0.5">
            决定新建作品、拖拽导入视频或绑定封面时，本地媒体文件的处理方式
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {STORAGE_MODES.map((m) => {
            const Icon = m.icon;
            const selected = ml.storageMode === m.id;
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => updateMl({ storageMode: m.id })}
                className={`rounded-xl border p-3.5 text-left transition-all flex flex-col gap-2 ${
                  selected
                    ? 'border-accent bg-accent-soft/55 ring-2 ring-accent/20 shadow-sm'
                    : 'border-line bg-subtle/25 hover:border-line-strong hover:bg-subtle/50'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <Icon
                      className={`h-4 w-4 shrink-0 ${
                        selected ? 'text-accent' : 'text-ink-muted'
                      }`}
                    />
                    <span className="text-[13px] font-semibold text-ink truncate">
                      {m.title}
                    </span>
                    {m.badge && (
                      <span className="rounded-full bg-accent/15 text-accent px-1.5 py-0.5 text-[10px] font-semibold leading-none shrink-0">
                        {m.badge}
                      </span>
                    )}
                  </div>
                  {selected && (
                    <span className="h-4.5 w-4.5 rounded-full bg-accent text-white flex items-center justify-center p-0.5 shrink-0">
                      <Check className="h-3 w-3 stroke-[2.6]" />
                    </span>
                  )}
                </div>

                <p className="text-[12px] text-ink-secondary leading-snug">
                  {m.desc}
                </p>
                <p className="mt-auto pt-1.5 border-t border-line/80 text-[11px] text-ink-muted leading-snug">
                  {m.detail}
                </p>
              </button>
            );
          })}
        </div>
      </section>

      {/* Folder Archiving Structure + Live Path Preview */}
      <section className="cf-card p-5 space-y-4">
        <div className="flex items-start gap-3">
          <div className="h-9 w-9 rounded-xl bg-indigo-500/15 text-indigo-500 flex items-center justify-center shrink-0">
            <FolderTree className="h-5 w-5" />
          </div>
          <div>
            <h3 className="text-[14.5px] font-semibold text-ink">
              目录归档结构与实时路径预览
            </h3>
            <p className="text-[12px] text-ink-muted mt-0.5">
              自定义作品文件在媒体库中的目录组织层次，方便{inFileManager()}直接检索或整包备份
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          {FOLDER_STRUCTURES.map((fs) => {
            const selected = ml.folderStructure === fs.id;
            return (
              <button
                key={fs.id}
                type="button"
                onClick={() => updateMl({ folderStructure: fs.id })}
                className={`rounded-xl border p-3 text-left transition-all ${
                  selected
                    ? 'border-accent bg-accent-soft/55 ring-2 ring-accent/20'
                    : 'border-line bg-subtle/25 hover:border-line-strong hover:bg-subtle/50'
                }`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="text-[12.5px] font-semibold text-ink">
                    {fs.title}
                  </span>
                  {fs.badge && (
                    <span className="rounded-full bg-accent/15 text-accent px-1.5 py-0.5 text-[10px] font-semibold leading-none">
                      {fs.badge}
                    </span>
                  )}
                </div>
                <p className="mt-1 text-[11.5px] text-ink-muted leading-snug">
                  {fs.desc}
                </p>
              </button>
            );
          })}
        </div>

        {/* Dynamic Path Preview */}
        <div className="rounded-xl border border-line bg-canvas p-3.5 space-y-1.5">
          <div className="text-[11px] font-medium text-ink-muted uppercase tracking-wide">
            实时归档路径示例
          </div>
          <div className="space-y-1 font-mono text-[11.5px] text-ink-secondary break-all">
            <div className="flex items-center gap-2">
              <span className="rounded bg-accent-soft text-accent px-1.5 py-0.5 text-[10px] shrink-0">
                视频
              </span>
              <span>{previewVideoPath}</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="rounded bg-pink-500/15 text-pink-600 dark:text-pink-400 px-1.5 py-0.5 text-[10px] shrink-0">
                封面
              </span>
              <span>{previewCoverPath}</span>
            </div>
            {ml.saveMetadataSidecar && (
              <div className="flex items-center gap-2">
                <span className="rounded bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 px-1.5 py-0.5 text-[10px] shrink-0">
                  伴生
                </span>
                <span>{previewSidecarPath}</span>
              </div>
            )}
          </div>
        </div>

        {/* Media Processing & Safety Toggles */}
        <div className="space-y-2.5 pt-1">
          <div className="rounded-xl border border-line bg-subtle/35 px-4 py-3">
            <Switch
              checked={ml.autoProbeVideo}
              onChange={(autoProbeVideo) => updateMl({ autoProbeVideo })}
              label="导入视频自动 ffprobe 解析元数据"
              description="入库时自动提取时长、分辨率、帧率、编码与画幅比例，无需手动点击读取"
            />
          </div>

          <div className="rounded-xl border border-line bg-subtle/35 px-4 py-3">
            <Switch
              checked={ml.saveMetadataSidecar}
              onChange={(saveMetadataSidecar) =>
                updateMl({ saveMetadataSidecar })
              }
              label="作品目录写入 work.meta.json 伴生备份"
              description="在每个作品目录旁同步保存标题、简介、标签、章节与平台配置 JSON，脱离数据库也可完整还原"
            />
          </div>

          <div
            className={`rounded-xl border px-4 py-3 transition-colors ${
              ml.cleanupOnDelete
                ? 'border-amber-500/35 bg-amber-500/10'
                : 'border-line bg-subtle/35'
            }`}
          >
            <Switch
              checked={ml.cleanupOnDelete}
              onChange={(cleanupOnDelete) => updateMl({ cleanupOnDelete })}
              label="删除作品时同步清理托管文件"
              description="谨慎开启：删除作品记录时将同时移除媒体库内该作品的专属目录及副本"
            />
            {ml.cleanupOnDelete && (
              <div className="mt-2 pt-2 border-t border-amber-500/20 flex items-start gap-2 text-[11.5px] text-amber-700 dark:text-amber-300">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                <span>
                  安全保护：后端严格校验规范路径，仅会清理位于托管媒体库目录内的归档文件，绝不会删除库外原始剪辑素材。
                </span>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Live Storage Stats + Migration + Backup */}
      <section className="cf-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[14.5px] font-semibold text-ink">
              实时存储统计与数据维护
            </h3>
            <p className="text-[12px] text-ink-muted mt-0.5">
              实时扫描托管媒体库空间占用，支持一键整理历史作品与全量 JSON 备份还原
            </p>
          </div>
          <button
            type="button"
            onClick={() => refreshMediaStats()}
            disabled={mediaStatsLoading || !apiOnline}
            className="cf-btn-secondary py-1 px-2.5 text-[12px]"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${mediaStatsLoading ? 'animate-spin' : ''}`}
            />
            刷新统计
          </button>
        </div>

        {/* 5 Stat Tiles */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
          {[
            {
              label: '媒体库总占用',
              value: formatStorageBytes(mediaStats?.totalBytes),
              icon: HardDrive,
              tone: 'text-accent',
            },
            {
              label: '托管视频数',
              value:
                mediaStats != null ? String(mediaStats.videoCount) : '-',
              icon: Video,
              tone: 'text-indigo-500',
            },
            {
              label: '托管封面数',
              value:
                mediaStats != null ? String(mediaStats.coverCount) : '-',
              icon: ImageIcon,
              tone: 'text-pink-500',
            },
            {
              label: '作品目录数',
              value:
                mediaStats != null ? String(mediaStats.workFolderCount) : '-',
              icon: Folders,
              tone: 'text-amber-500',
            },
            {
              label: 'SQLite 数据库',
              value: formatStorageBytes(mediaStats?.dbBytes),
              icon: Database,
              tone: 'text-emerald-500',
            },
          ].map((tile) => {
            const Icon = tile.icon;
            return (
              <div
                key={tile.label}
                className="rounded-xl border border-line bg-subtle/35 p-3"
              >
                <div className="flex items-center justify-between text-[11px] text-ink-muted">
                  <span>{tile.label}</span>
                  <Icon className={`h-3.5 w-3.5 ${tile.tone}`} />
                </div>
                <div className="mt-1 text-[15px] font-semibold font-mono tabular-nums text-ink">
                  {tile.value}
                </div>
              </div>
            );
          })}
        </div>

        {mediaStats?.dbPath && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-canvas px-3 py-2 text-[11.5px]">
            <span className="text-ink-muted truncate font-mono">
              DB: {mediaStats.dbPath}
            </span>
            <button
              type="button"
              onClick={() => revealPath(mediaStats.dbPath)}
              className="text-accent hover:underline shrink-0 font-medium"
            >
              {inFileManager()}定位
            </button>
          </div>
        )}

        {/* Migration Result Banner */}
        {migrateResult && (
          <div className="cf-fade-in rounded-xl border border-emerald-500/25 bg-emerald-500/10 p-3.5 space-y-1.5 text-[12.5px]">
            <div className="flex items-center gap-2 font-semibold text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 className="h-4 w-4" />
              整理完成：处理 {migrateResult.migratedWorks} 个作品 · 归档{' '}
              {migrateResult.migratedFiles} 个文件 · 跳过 {migrateResult.skipped}{' '}
              项
            </div>
            {migrateResult.errors.length > 0 && (
              <div className="rounded-lg bg-amber-500/10 border border-amber-500/25 p-2 text-[11.5px] text-amber-700 dark:text-amber-300 space-y-0.5 font-mono">
                {migrateResult.errors.map((e, idx) => (
                  <div key={idx}>• {e}</div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Actions Bar */}
        <div className="flex flex-wrap items-center gap-2.5 pt-1 border-t border-line">
          <button
            type="button"
            onClick={() => setConfirmMigrateOpen(true)}
            disabled={migrating || !apiOnline}
            className="cf-btn-primary text-[12.5px]"
          >
            {migrating ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            一键整理现有作品到媒体库
          </button>

          <button
            type="button"
            onClick={handleExportBackup}
            disabled={exporting || !apiOnline}
            className="cf-btn-secondary text-[12.5px]"
          >
            {exporting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            导出全量 JSON 备份
          </button>

          <button
            type="button"
            onClick={() => importFileInputRef.current?.click()}
            disabled={importing || !apiOnline}
            className="cf-btn-secondary text-[12.5px]"
          >
            {importing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Upload className="h-3.5 w-3.5" />
            )}
            导入备份
          </button>

          <input
            ref={importFileInputRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={(e) => {
              handleSelectImportFile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </div>
      </section>

      {/* Confirm Migrate Modal */}
      <Modal
        open={confirmMigrateOpen}
        onClose={() => !migrating && setConfirmMigrateOpen(false)}
        title="一键整理现有作品到媒体库"
        subtitle="将所有指向外部路径且磁盘存在的视频与封面，按当前目录归档规则导入托管媒体库"
        maxWidthClass="max-w-md"
        footer={
          <>
            <button
              type="button"
              onClick={() => setConfirmMigrateOpen(false)}
              disabled={migrating}
              className="cf-btn-secondary"
            >
              取消
            </button>
            <button
              type="button"
              onClick={handleConfirmMigrate}
              disabled={migrating}
              className="cf-btn-primary"
            >
              {migrating ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  正在整理...
                </>
              ) : (
                <>
                  <Sparkles className="h-3.5 w-3.5" />
                  开始整理
                </>
              )}
            </button>
          </>
        }
      >
        <div className="space-y-2.5 text-[12.5px] text-ink-secondary">
          <p>
            目标媒体库目录：
            <span className="font-mono text-ink break-all">
              {effectiveRootDir}
            </span>
          </p>
          <p>
            执行策略：
            <span className="font-semibold text-ink">
              {ml.storageMode === 'move'
                ? '移动到媒体库（原路径文件将移入库中）'
                : '复制到媒体库（APFS 同盘零额外空间克隆，保留原件）'}
            </span>
          </p>
          <p className="text-[11.5px] text-ink-muted">
            已在媒体库内的文件以及磁盘上不存在的路径将自动跳过，不会重复拷贝。
          </p>
        </div>
      </Modal>

      {/* Confirm Backup Import Modal */}
      <Modal
        open={Boolean(pendingImportBundle)}
        onClose={() => !importing && setPendingImportBundle(null)}
        title="确认导入 JSON 备份？"
        subtitle={pendingImportFileName}
        maxWidthClass="max-w-md"
        footer={
          <>
            <button
              type="button"
              onClick={() => setPendingImportBundle(null)}
              disabled={importing}
              className="cf-btn-secondary"
            >
              取消
            </button>
            <button
              type="button"
              onClick={handleConfirmImport}
              disabled={importing}
              className="cf-btn-primary"
            >
              {importing ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  正在导入...
                </>
              ) : (
                <>
                  <Upload className="h-3.5 w-3.5" />
                  确认导入
                </>
              )}
            </button>
          </>
        }
      >
        {pendingImportBundle && (
          <div className="space-y-2.5 text-[12.5px] text-ink-secondary">
            <div className="rounded-xl border border-line bg-subtle/40 p-3 space-y-1.5">
              <div className="flex justify-between">
                <span className="text-ink-muted">备份版本</span>
                <span className="font-mono text-ink">
                  {pendingImportBundle.version ?? '未知'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-ink-muted">包含作品</span>
                <span className="font-mono font-semibold text-ink">
                  {pendingImportBundle.works?.length ?? 0} 条
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-ink-muted">包含模板</span>
                <span className="font-mono font-semibold text-ink">
                  {pendingImportBundle.templates?.length ?? 0} 个
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-ink-muted">包含设置</span>
                <span className="font-medium text-ink">
                  {pendingImportBundle.settings ? '是' : '否'}
                </span>
              </div>
            </div>
            <p className="text-[11.5px] text-ink-muted">
              导入会按作品/模板 ID 增量合并更新，不会清除备份中未包含的已有作品。
            </p>
          </div>
        )}
      </Modal>
    </div>
  );
}
