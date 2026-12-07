import type { FillReport, FillStepResult } from "@creatorflow/shared";
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  SkipForward,
  XCircle,
} from "lucide-react";
import React from "react";

interface StepLogPanelProps {
  running: boolean;
  runningLabel?: string;
  uploadProgress?: number | null;
  steps: FillStepResult[];
  report: FillReport | null;
  warnings: string[];
}

export const StepLogPanel: React.FC<StepLogPanelProps> = ({
  running,
  runningLabel,
  uploadProgress,
  steps,
  report,
  warnings,
}) => {
  if (!running && steps.length === 0 && warnings.length === 0) {
    return null;
  }

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100">
          {running && <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-indigo-500" />}
          <span className="truncate">{running ? (runningLabel ?? "正在执行智能填充...") : "执行日志"}</span>
        </div>
        {running && typeof uploadProgress === "number" && (
          <span className="shrink-0 font-mono text-[11px] font-semibold text-indigo-600 dark:text-indigo-400">
            {Math.round(uploadProgress)}%
          </span>
        )}
        {report && !running && (
          <div className="flex items-center gap-2 text-[11px] font-medium">
            <span className="text-emerald-600 dark:text-emerald-400">
              ✅ {report.successCount}
            </span>
            {report.warningCount > 0 && (
              <span className="text-amber-600 dark:text-amber-400">
                ⚠️ {report.warningCount}
              </span>
            )}
            {report.errorCount > 0 && (
              <span className="text-rose-600 dark:text-rose-400">
                ❌ {report.errorCount}
              </span>
            )}
          </div>
        )}
      </div>

      {warnings.length > 0 && (
        <div className="mb-2 space-y-1">
          {warnings.map((w, idx) => (
            <div
              key={idx}
              className="rounded-lg bg-amber-50 px-2 py-1.5 text-[11px] text-amber-800 dark:bg-amber-500/10 dark:text-amber-300"
            >
              ⚠️ {w}
            </div>
          ))}
        </div>
      )}

      <div className="max-h-60 space-y-1.5 overflow-y-auto pr-0.5">
        {steps.map((step, idx) => {
          const Icon =
            step.status === "success"
              ? CheckCircle2
              : step.status === "warning"
                ? AlertTriangle
                : step.status === "error"
                  ? XCircle
                  : SkipForward;

          const iconColor =
            step.status === "success"
              ? "text-emerald-500"
              : step.status === "warning"
                ? "text-amber-500"
                : step.status === "error"
                  ? "text-rose-500"
                  : "text-slate-400";

          return (
            <div
              key={`${step.step}-${idx}`}
              className="rounded-lg border border-slate-100 bg-slate-50/80 px-2.5 py-1.5 dark:border-slate-800/80 dark:bg-slate-800/40"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 items-start gap-1.5">
                  <Icon className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${iconColor}`} />
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-800 dark:text-slate-100">
                      {step.label}
                    </div>
                    <div className="mt-0.5 break-words text-[11px] text-slate-500 dark:text-slate-400">
                      {step.message}
                    </div>
                  </div>
                </div>
                <span className="shrink-0 font-mono text-[10px] text-slate-400">
                  {step.durationMs}ms
                </span>
              </div>
              {step.selectorUsed && (
                <div className="mt-1 truncate rounded bg-slate-200/60 px-1.5 py-0.5 font-mono text-[10px] text-slate-600 dark:bg-slate-900 dark:text-slate-400">
                  {step.selectorUsed}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
};
