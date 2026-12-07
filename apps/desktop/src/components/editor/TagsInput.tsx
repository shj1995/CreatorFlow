import React, { useState } from 'react';
import {
  Hash,
  X,
  Sparkles,
  Layers,
  Trash2,
  GripVertical,
  ArrowLeft,
  ArrowRight,
} from 'lucide-react';
import { TemplatePreset, normalizeTags } from '@creatorflow/shared';

interface TagsInputProps {
  tags: string[];
  onChange: (next: string[]) => void;
  templates?: TemplatePreset[];
  placeholder?: string;
  compact?: boolean;
}

export function TagsInput({
  tags,
  onChange,
  templates = [],
  placeholder = '输入标签后按 Enter 或逗号添加，支持批量粘贴...',
  compact = false,
}: TagsInputProps) {
  const [draft, setDraft] = useState('');
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [showTplMenu, setShowTplMenu] = useState(false);

  const addFromText = (raw: string) => {
    const pieces = raw
      .split(/[,，;\n\t]+/)
      .map((s) => s.trim().replace(/^#+/, ''))
      .filter(Boolean);
    if (pieces.length === 0) return;
    onChange(normalizeTags([...tags, ...pieces]));
  };

  const commitDraft = () => {
    if (!draft.trim()) return;
    addFromText(draft);
    setDraft('');
  };

  const removeAt = (idx: number) => {
    onChange(tags.filter((_, i) => i !== idx));
  };

  const moveTag = (from: number, to: number) => {
    if (to < 0 || to >= tags.length || from === to) return;
    const copy = [...tags];
    const [moved] = copy.splice(from, 1);
    copy.splice(to, 0, moved);
    onChange(copy);
  };

  const handleDedupe = () => {
    onChange(normalizeTags(tags));
  };

  const applyTemplateTags = (tpl: TemplatePreset) => {
    onChange(normalizeTags([...tags, ...tpl.tags]));
    setShowTplMenu(false);
  };

  return (
    <div className="space-y-2">
      {/* Toolbar */}
      {!compact && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[11.5px] text-ink-muted">
            <span className="tabular-nums font-medium text-ink-secondary">
              已添加 {tags.length} 个标签
            </span>
            <span>·</span>
            <span>B站/小红书/视频号 ≤10 · 抖音 ≤5 · 快手 ≤4</span>
          </div>
          <div className="flex items-center gap-1.5 relative">
            {templates.length > 0 && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setShowTplMenu((v) => !v)}
                  className="cf-btn-ghost px-2 py-1 text-[11.5px]"
                >
                  <Layers className="h-3 w-3 text-accent" />
                  套用模板标签组
                </button>
                {showTplMenu && (
                  <div className="absolute right-0 top-full mt-1 z-30 w-60 rounded-xl border border-line bg-surface shadow-popover p-1.5 space-y-0.5">
                    {templates.map((tpl) => (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={() => applyTemplateTags(tpl)}
                        className="w-full rounded-lg px-2.5 py-1.5 text-left hover:bg-subtle transition-colors"
                      >
                        <div className="text-[12px] font-medium text-ink truncate">
                          {tpl.name}
                        </div>
                        <div className="text-[11px] text-ink-muted truncate">
                          {tpl.tags.length > 0
                            ? tpl.tags.map((t) => `#${t}`).join(' ')
                            : '无预设标签'}
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {tags.length > 1 && (
              <button
                type="button"
                onClick={handleDedupe}
                className="cf-btn-ghost px-2 py-1 text-[11.5px]"
                title="清理前导 # 并一键去重"
              >
                <Sparkles className="h-3 w-3" />
                去重
              </button>
            )}
            {tags.length > 0 && (
              <button
                type="button"
                onClick={() => onChange([])}
                className="cf-btn-ghost px-2 py-1 text-[11.5px] text-red-500 hover:text-red-600"
              >
                <Trash2 className="h-3 w-3" />
                清空
              </button>
            )}
          </div>
        </div>
      )}

      {/* Chip Container + Input */}
      <div className="rounded-lg border border-line bg-canvas p-2 focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/20 transition-all">
        {tags.length > 0 && (
          <div className="flex flex-wrap gap-1.5 mb-2">
            {tags.map((tag, idx) => (
              <span
                key={`${tag}-${idx}`}
                draggable
                onDragStart={() => setDragIdx(idx)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => {
                  if (dragIdx !== null && dragIdx !== idx) {
                    moveTag(dragIdx, idx);
                  }
                  setDragIdx(null);
                }}
                onDragEnd={() => setDragIdx(null)}
                className={`group inline-flex items-center gap-1 rounded-md border border-line bg-surface pl-1.5 pr-1 py-0.5 text-[12px] text-ink shadow-sm transition-all cursor-grab active:cursor-grabbing ${
                  dragIdx === idx ? 'opacity-50 scale-95' : ''
                }`}
              >
                <GripVertical className="h-3 w-3 text-ink-muted opacity-50 group-hover:opacity-100" />
                <Hash className="h-2.5 w-2.5 text-accent" />
                <span>{tag}</span>
                {!compact && (
                  <span className="hidden group-hover:inline-flex items-center">
                    {idx > 0 && (
                      <button
                        type="button"
                        onClick={() => moveTag(idx, idx - 1)}
                        className="p-0.5 text-ink-muted hover:text-ink"
                        title="前移"
                      >
                        <ArrowLeft className="h-2.5 w-2.5" />
                      </button>
                    )}
                    {idx < tags.length - 1 && (
                      <button
                        type="button"
                        onClick={() => moveTag(idx, idx + 1)}
                        className="p-0.5 text-ink-muted hover:text-ink"
                        title="后移"
                      >
                        <ArrowRight className="h-2.5 w-2.5" />
                      </button>
                    )}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => removeAt(idx)}
                  className="rounded p-0.5 text-ink-muted hover:text-red-500 hover:bg-red-500/10 transition-colors"
                  aria-label={`移除标签 ${tag}`}
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
        )}

        <input
          type="text"
          value={draft}
          onChange={(e) => {
            const val = e.target.value;
            if (val.includes(',') || val.includes('，')) {
              addFromText(val);
              setDraft('');
            } else {
              setDraft(val);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commitDraft();
            } else if (e.key === 'Backspace' && !draft && tags.length > 0) {
              removeAt(tags.length - 1);
            }
          }}
          onBlur={commitDraft}
          onPaste={(e) => {
            const text = e.clipboardData.getData('text');
            if (/[,，\n#]/.test(text)) {
              e.preventDefault();
              const normalized = text.replace(/\s+#/g, ',');
              addFromText(normalized);
            }
          }}
          placeholder={placeholder}
          className="w-full bg-transparent px-1 py-0.5 text-[12.5px] text-ink placeholder:text-ink-muted focus:outline-none"
        />
      </div>
    </div>
  );
}
