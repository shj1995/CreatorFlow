import React, { useMemo, useState } from 'react';
import {
  ListOrdered,
  Plus,
  Trash2,
  ArrowUp,
  ArrowDown,
  ClipboardPaste,
  AlertTriangle,
  Check,
  X,
} from 'lucide-react';
import {
  Chapter,
  countGraphemes,
  normalizeTimestamp,
  parseChaptersText,
  parseTimestampToSecs,
} from '@creatorflow/shared';

interface ChaptersEditorProps {
  chapters: Chapter[];
  videoDurationSecs?: number;
  onChange: (next: Chapter[]) => void;
}

export function ChaptersEditor({
  chapters,
  videoDurationSecs,
  onChange,
}: ChaptersEditorProps) {
  const [pasteMode, setPasteMode] = useState(false);
  const [pasteRaw, setPasteRaw] = useState('');

  const parsedPreview = useMemo(() => parseChaptersText(pasteRaw), [pasteRaw]);

  const rowIssues = useMemo(() => {
    const map = new Map<number, string>();
    let prev = -1;
    chapters.forEach((ch, idx) => {
      const secs = parseTimestampToSecs(ch.time);
      if (secs === null) {
        map.set(idx, '时间格式需为 MM:SS 或 HH:MM:SS');
        return;
      }
      if (secs <= prev) {
        map.set(idx, '需晚于上一章节');
      } else if (
        videoDurationSecs != null &&
        videoDurationSecs > 0 &&
        secs > videoDurationSecs
      ) {
        map.set(idx, '超出视频时长');
      }
      prev = secs;
    });
    return map;
  }, [chapters, videoDurationSecs]);

  const addChapter = () => {
    let nextTime = '00:00';
    if (chapters.length > 0) {
      const lastSecs = parseTimestampToSecs(chapters[chapters.length - 1].time);
      if (lastSecs !== null) {
        const nextSec = lastSecs + 60;
        const m = Math.floor(nextSec / 60);
        const s = nextSec % 60;
        nextTime = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
      }
    }
    onChange([...chapters, { time: nextTime, title: '', description: '' }]);
  };

  const updateRow = (idx: number, patch: Partial<Chapter>) => {
    onChange(chapters.map((c, i) => (i === idx ? { ...c, ...patch } : c)));
  };

  const removeRow = (idx: number) => {
    onChange(chapters.filter((_, i) => i !== idx));
  };

  const moveRow = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= chapters.length) return;
    const copy = [...chapters];
    const [item] = copy.splice(idx, 1);
    copy.splice(target, 0, item);
    onChange(copy);
  };

  const applyPasted = (mode: 'replace' | 'append') => {
    if (parsedPreview.length === 0) return;
    onChange(
      mode === 'replace' ? parsedPreview : [...chapters, ...parsedPreview],
    );
    setPasteRaw('');
    setPasteMode(false);
  };

  return (
    <section className="cf-card p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="h-7 w-7 rounded-lg bg-amber-500/15 text-amber-500 flex items-center justify-center">
            <ListOrdered className="h-4 w-4" />
          </div>
          <div>
            <h3 className="text-[13.5px] font-semibold text-ink">
              章节看点与时间轴
            </h3>
            <p className="text-[11.5px] text-ink-muted">
              支持章节名称与章节简介：B站 / 抖音 / 小红书自动填充原生视频章节（小红书名称限 11 字、简介限 100 字、最多 15 条）
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setPasteMode((v) => !v)}
            className={`cf-btn-secondary py-1 text-[12px] ${
              pasteMode ? 'border-accent/40 bg-accent-soft text-accent' : ''
            }`}
          >
            <ClipboardPaste className="h-3.5 w-3.5" />
            批量粘贴时间轴
          </button>
          <button
            type="button"
            onClick={addChapter}
            className="cf-btn-secondary py-1 text-[12px]"
          >
            <Plus className="h-3.5 w-3.5" />
            添加章节
          </button>
        </div>
      </div>

      {/* Bulk Paste Drawer */}
      {pasteMode && (
        <div className="cf-fade-in rounded-xl border border-accent/25 bg-accent/10 p-3 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-medium text-ink">
              粘贴多行时间轴（支持 <code className="font-mono">00:00 名称</code> 或 <code className="font-mono">00:00 名称 | 章节简介</code>）
            </span>
            <button
              type="button"
              onClick={() => setPasteMode(false)}
              className="rounded p-0.5 text-ink-muted hover:text-ink"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <textarea
            rows={4}
            value={pasteRaw}
            onChange={(e) => setPasteRaw(e.target.value)}
            placeholder={`00:00 开场引言 | 提出本节课核心问题与学习目标\n01:30 核心概念 | 结合生活案例讲解定义与分类\n04:45 实战例题 | 拆解常见易错点与解题步骤`}
            className="cf-textarea font-mono text-[12px]"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11.5px] text-ink-secondary">
              {parsedPreview.length > 0
                ? `已识别 ${parsedPreview.length} 个有效章节`
                : '暂未识别到有效时间戳行'}
            </span>
            <div className="flex items-center gap-1.5">
              {chapters.length > 0 && (
                <button
                  type="button"
                  disabled={parsedPreview.length === 0}
                  onClick={() => applyPasted('append')}
                  className="cf-btn-secondary py-1 text-[12px]"
                >
                  追加到末尾
                </button>
              )}
              <button
                type="button"
                disabled={parsedPreview.length === 0}
                onClick={() => applyPasted('replace')}
                className="cf-btn-primary py-1 text-[12px]"
              >
                <Check className="h-3.5 w-3.5" />
                解析并替换
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Chapters List */}
      {chapters.length === 0 ? (
        <div className="rounded-xl border border-dashed border-line py-5 text-center text-[12px] text-ink-muted">
          尚未配置章节，点击上方「添加章节」或「批量粘贴时间轴」快速录入
        </div>
      ) : (
        <div className="space-y-2">
          {chapters.map((chapter, idx) => {
            const err = rowIssues.get(idx);
            const titleLen = countGraphemes(chapter.title.trim());
            const descText = chapter.description ?? '';
            const descLen = countGraphemes(descText.trim());
            return (
              <div
                key={idx}
                className="rounded-xl border border-line/80 bg-subtle/25 p-2 space-y-1.5"
              >
                <div className="flex items-center gap-2">
                  <span className="w-5 text-right text-[11px] font-mono tabular-nums text-ink-muted shrink-0">
                    {idx + 1}.
                  </span>
                  <input
                    type="text"
                    value={chapter.time}
                    onChange={(e) => updateRow(idx, { time: e.target.value })}
                    onBlur={() => {
                      const norm = normalizeTimestamp(chapter.time);
                      if (norm) updateRow(idx, { time: norm });
                    }}
                    placeholder="00:00"
                    className={`cf-input w-20 shrink-0 font-mono text-center tabular-nums ${
                      err ? 'border-red-500/60 focus:border-red-500' : ''
                    }`}
                  />
                  <div className="relative flex-1 min-w-0">
                    <input
                      type="text"
                      value={chapter.title}
                      onChange={(e) => updateRow(idx, { title: e.target.value })}
                      placeholder="章节名称（小红书建议 ≤11 字）"
                      className="cf-input w-full pr-12"
                    />
                    <span
                      className={`pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[10.5px] font-mono tabular-nums ${
                        titleLen > 11 ? 'text-amber-500 font-semibold' : 'text-ink-muted'
                      }`}
                      title={
                        titleLen > 11
                          ? '超过小红书 11 字上限，填充小红书时会自动截断名称'
                          : '章节名称字数（小红书上限 11 字）'
                      }
                    >
                      {titleLen}/11
                    </span>
                  </div>
                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => moveRow(idx, -1)}
                      className="rounded-md p-1.5 text-ink-muted hover:text-ink hover:bg-subtle disabled:opacity-30 transition-colors"
                      title="上移"
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === chapters.length - 1}
                      onClick={() => moveRow(idx, 1)}
                      className="rounded-md p-1.5 text-ink-muted hover:text-ink hover:bg-subtle disabled:opacity-30 transition-colors"
                      title="下移"
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => removeRow(idx)}
                      className="rounded-md p-1.5 text-ink-muted hover:text-red-500 hover:bg-red-500/10 transition-colors"
                      title="删除章节"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {/* Chapter description (章节简介) */}
                <div className="flex items-center gap-2 pl-7">
                  <div className="relative flex-1 min-w-0">
                    <input
                      type="text"
                      value={descText}
                      onChange={(e) =>
                        updateRow(idx, {
                          description: e.target.value,
                        })
                      }
                      placeholder="章节简介（选填，小红书支持最多 100 字章节描述）"
                      className="cf-input w-full py-1 text-[12px] text-ink-secondary pr-14 bg-canvas/70"
                    />
                    <span
                      className={`pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[10px] font-mono tabular-nums ${
                        descLen > 100 ? 'text-red-500 font-semibold' : 'text-ink-muted'
                      }`}
                    >
                      {descLen}/100
                    </span>
                  </div>
                </div>

                {err && (
                  <p className="pl-7 flex items-center gap-1 text-[11px] text-red-500">
                    <AlertTriangle className="h-3 w-3 shrink-0" />
                    {err}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
