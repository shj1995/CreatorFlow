import { PLATFORM_RULES, type PlatformId } from "@creatorflow/shared";
import {
  Bug,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Loader2,
  ScanSearch,
  Save,
} from "lucide-react";
import React, { useState } from "react";
import {
  CUSTOM_SELECTOR_FIELDS,
  type DiagnosticElementInfo,
  type PageDiagnostics,
} from "../../content/core/dom-engine";
import { sendBackgroundMessage } from "../../shared/messages";
import { savePlatformCustomSelector } from "../../shared/storage";

interface DiagnosticProbeProps {
  tabId: number | null;
  platform: PlatformId;
  onSelectorSaved?: (fieldKey: string, selector: string) => void;
}

export const DiagnosticProbe: React.FC<DiagnosticProbeProps> = ({
  tabId,
  platform,
  onSelectorSaved,
}) => {
  const [open, setOpen] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [data, setData] = useState<PageDiagnostics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copiedSel, setCopiedSel] = useState<string | null>(null);
  const [bindTarget, setBindTarget] = useState<string | null>(null);
  const [selectedField, setSelectedField] = useState<string>("title");
  const [savedToast, setSavedToast] = useState<string | null>(null);

  const runScan = async () => {
    if (!tabId) {
      setError("当前没有可诊断的活动标签页");
      return;
    }
    setScanning(true);
    setError(null);
    try {
      const res = await sendBackgroundMessage({
        type: "BG_DIAGNOSE_ACTIVE_TAB",
        tabId,
      });
      if (res.ok) {
        setData(res.data);
      } else {
        setError(res.error);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setScanning(false);
    }
  };

  const handleCopy = async (selector: string) => {
    try {
      await navigator.clipboard.writeText(selector);
      setCopiedSel(selector);
      setTimeout(() => setCopiedSel(null), 1500);
    } catch {
      // ignore clipboard restrictions
    }
  };

  const handleBindSelector = async (selector: string) => {
    const updated = await savePlatformCustomSelector(platform, selectedField, selector);
    if (updated.mode === "local") {
      void sendBackgroundMessage({
        type: "BG_PUSH_LOCAL_SELECTORS",
        customSelectors: updated.customSelectors,
      }).catch(() => {
        // Best-effort sync to local desktop settings
      });
    }
    setBindTarget(null);
    const fieldInfo = CUSTOM_SELECTOR_FIELDS.find((f) => f.key === selectedField);
    setSavedToast(
      `已绑定至 ${PLATFORM_RULES[platform].shortName}「${fieldInfo?.label ?? selectedField}」`,
    );
    onSelectorSaved?.(selectedField, selector);
    setTimeout(() => setSavedToast(null), 2500);
  };

  const renderGroup = (title: string, items: DiagnosticElementInfo[]) => {
    if (items.length === 0) return null;
    return (
      <div className="space-y-1">
        <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
          {title} ({items.length})
        </div>
        {items.slice(0, 10).map((item, idx) => {
          const itemKey = `${title}-${idx}-${item.suggestedSelector}`;
          const isBinding = bindTarget === itemKey;
          return (
            <div
              key={itemKey}
              className="rounded-lg border border-slate-200/80 bg-slate-50/70 p-2 text-[11px] dark:border-slate-800 dark:bg-slate-800/50"
            >
              <div className="flex items-center justify-between gap-1.5">
                <code className="truncate font-mono text-[10px] font-medium text-indigo-600 dark:text-indigo-400">
                  {item.suggestedSelector}
                </code>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => handleCopy(item.suggestedSelector)}
                    title="复制选择器"
                    className="rounded p-1 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-slate-700 dark:hover:text-slate-200"
                  >
                    {copiedSel === item.suggestedSelector ? (
                      <Check className="h-3 w-3 text-emerald-500" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => setBindTarget(isBinding ? null : itemKey)}
                    title="保存为当前平台的自定义选择器覆盖"
                    className="rounded p-1 text-slate-400 hover:bg-indigo-100 hover:text-indigo-600 dark:hover:bg-indigo-500/20 dark:hover:text-indigo-300"
                  >
                    <Save className="h-3 w-3" />
                  </button>
                </div>
              </div>

              <div className="mt-1 flex flex-wrap gap-1 text-[10px] text-slate-500 dark:text-slate-400">
                {item.placeholder && (
                  <span className="rounded bg-white px-1 py-0.5 dark:bg-slate-900">
                    placeholder: {item.placeholder}
                  </span>
                )}
                {item.ariaLabel && (
                  <span className="rounded bg-white px-1 py-0.5 dark:bg-slate-900">
                    aria: {item.ariaLabel}
                  </span>
                )}
                {item.accept && (
                  <span className="rounded bg-white px-1 py-0.5 dark:bg-slate-900">
                    accept: {item.accept}
                  </span>
                )}
                {!item.visible && (
                  <span className="rounded bg-amber-100 px-1 py-0.5 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300">
                    hidden
                  </span>
                )}
                {item.inShadowOrIframe && (
                  <span className="rounded bg-purple-100 px-1 py-0.5 text-purple-700 dark:bg-purple-500/20 dark:text-purple-300">
                    shadow/iframe
                  </span>
                )}
              </div>

              {isBinding && (
                <div className="mt-2 flex items-center gap-1.5 border-t border-slate-200 pt-2 dark:border-slate-700">
                  <select
                    value={selectedField}
                    onChange={(e) => setSelectedField(e.target.value)}
                    className="min-w-0 flex-1 rounded-md border border-slate-300 bg-white px-1.5 py-1 text-[11px] dark:border-slate-600 dark:bg-slate-900"
                  >
                    {CUSTOM_SELECTOR_FIELDS.map((f) => (
                      <option key={f.key} value={f.key}>
                        {f.label} ({f.key})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => handleBindSelector(item.suggestedSelector)}
                    className="rounded-md bg-indigo-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-indigo-500"
                  >
                    绑定
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <section className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between px-3 py-2.5 text-left"
      >
        <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
          <Bug className="h-3.5 w-3.5 text-slate-400" />
          <span>DOM 诊断探针</span>
        </span>
        {open ? (
          <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
        )}
      </button>

      {open && (
        <div className="space-y-2.5 border-t border-slate-100 p-3 dark:border-slate-800">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              平台改版时可探测页面控件并一键绑定自定义选择器覆盖。
            </p>
            <button
              type="button"
              onClick={runScan}
              disabled={scanning || !tabId}
              className="flex shrink-0 items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1.5 text-[11px] font-medium text-white transition hover:bg-slate-700 disabled:opacity-50 dark:bg-slate-700 dark:hover:bg-slate-600"
            >
              {scanning ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <ScanSearch className="h-3 w-3" />
              )}
              <span>探测页面</span>
            </button>
          </div>

          {savedToast && (
            <div className="rounded-lg bg-emerald-50 px-2.5 py-1.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300">
              ✅ {savedToast}
            </div>
          )}

          {error && (
            <div className="rounded-lg bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-700 dark:bg-rose-500/10 dark:text-rose-300">
              {error}
            </div>
          )}

          {data && (
            <div className="space-y-2.5">
              <div className="grid grid-cols-3 gap-1.5 text-center">
                <div className="rounded-lg bg-slate-100 py-1.5 dark:bg-slate-800">
                  <div className="text-xs font-bold text-slate-800 dark:text-slate-100">
                    {data.summary.inputs + data.summary.textareas}
                  </div>
                  <div className="text-[10px] text-slate-500">输入框</div>
                </div>
                <div className="rounded-lg bg-slate-100 py-1.5 dark:bg-slate-800">
                  <div className="text-xs font-bold text-slate-800 dark:text-slate-100">
                    {data.summary.editors}
                  </div>
                  <div className="text-[10px] text-slate-500">富文本区</div>
                </div>
                <div className="rounded-lg bg-slate-100 py-1.5 dark:bg-slate-800">
                  <div className="text-xs font-bold text-slate-800 dark:text-slate-100">
                    {data.summary.fileInputs}
                  </div>
                  <div className="text-[10px] text-slate-500">文件上传</div>
                </div>
              </div>

              <div className="max-h-64 space-y-2.5 overflow-y-auto pr-0.5">
                {renderGroup("文本输入框 <input>", data.inputs)}
                {renderGroup("多行文本 <textarea>", data.textareas)}
                {renderGroup("富文本编辑器 contenteditable", data.editors)}
                {renderGroup("文件控件 input[type=file]", data.fileInputs)}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
};
