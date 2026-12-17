/**
 * 运行步骤流水（按真实执行顺序）：一行一次节点执行，展开看该次执行的输入
 * 与输出。容器子图的节点带 `containerId/pass` 作用域，缩进一级展示。
 *
 * 点击行会选中画布上的同名节点；子图节点不在父画布上，所以不可点。
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { runStatusMeta } from "../../runStatusMeta";
import type { TaskRunStep } from "../../observability/runTrace";
import {
  formatDurationMs,
  STEP_STATUS_TO_RUN_STATUS,
  stringifyValue,
} from "../../observability/runTraceFormat";

function StepIo({ label, value }: { label: string; value: Record<string, unknown> }) {
  const entries = Object.entries(value);
  if (entries.length === 0) return null;
  return (
    <div className="mt-1">
      <span className="text-micro text-fg-subtle">{label}</span>
      <pre className="mt-0.5 max-h-40 overflow-auto rounded bg-surface-elevated p-2 text-micro text-fg-muted whitespace-pre-wrap break-all">
        {entries.map(([key, item]) => `${key}: ${stringifyValue(item)}`).join("\n")}
      </pre>
    </div>
  );
}

function StepRow({
  step,
  onSelectNode,
}: {
  step: TaskRunStep;
  onSelectNode?: (nodeId: string) => void;
}) {
  const { t } = useTranslation("tasks");
  const [expanded, setExpanded] = useState(false);
  const meta = runStatusMeta(STEP_STATUS_TO_RUN_STATUS[step.status]);
  const hasIo = Object.keys(step.inputs).length > 0 || Object.keys(step.outputs).length > 0;

  return (
    <div style={{ paddingLeft: step.scope === null ? 0 : 16 }}>
      <div className="flex items-center gap-2 py-1">
        <span className="w-8 shrink-0 tabular-nums text-micro text-fg-subtle">#{step.seq}</span>
        <button
          type="button"
          onClick={() => (step.scope === null ? onSelectNode?.(step.nodeId) : undefined)}
          disabled={step.scope !== null}
          className="min-w-0 flex-1 truncate text-left text-caption text-fg
                     enabled:hover:text-info disabled:cursor-default"
          title={step.nodeId}
        >
          {step.label}
          {step.scope !== null && (
            <span className="ml-1 text-micro text-fg-subtle">({step.scope})</span>
          )}
        </button>
        <span className={`shrink-0 text-caption ${meta.className}`}>{t(meta.labelKey)}</span>
        <span className="w-14 shrink-0 text-right tabular-nums text-micro text-fg-subtle">
          {formatDurationMs(step.durationMs)}
        </span>
        <button
          type="button"
          onClick={() => setExpanded(!expanded)}
          disabled={!hasIo && step.error === null}
          className="w-4 shrink-0 text-micro text-fg-subtle enabled:hover:text-fg disabled:opacity-0"
          aria-label={t("runPanel.toggleDetail")}
        >
          {expanded ? "▾" : "▸"}
        </button>
      </div>
      {expanded && (
        <div className="pb-1 pl-8">
          {step.error !== null && <p className="text-micro text-danger break-all">{step.error}</p>}
          <StepIo label={t("panel.inputs")} value={step.inputs} />
          <StepIo label={t("panel.outputs")} value={step.outputs} />
        </div>
      )}
    </div>
  );
}

export function RunStepList({
  steps,
  onSelectNode,
}: {
  steps: TaskRunStep[];
  onSelectNode?: (nodeId: string) => void;
}) {
  const { t } = useTranslation("tasks");
  if (steps.length === 0) {
    return <p className="py-2 text-caption text-fg-subtle">{t("runPanel.noSteps")}</p>;
  }
  return (
    <div className="divide-y divide-line/60">
      {steps.map((step) => (
        <StepRow key={`${step.seq}:${step.nodeId}`} step={step} onSelectNode={onSelectNode} />
      ))}
    </div>
  );
}
