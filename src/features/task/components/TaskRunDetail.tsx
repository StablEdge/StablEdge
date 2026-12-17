/**
 * 单次运行的节点级明细：按真实执行序号排列，展示耗时 / 输出预览 / 整 run 日志。
 * 旧记录没有 seq / outputsPreview / logs 时退回原来的摘要 + stdout/stderr。
 * 宿主引擎写的摘要和日志是带键文案，经 `runText` 翻译后展示。
 */
import { FileText, X } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { ExecutionLogList } from "../../flow/components/ExecutionLogList";
import type { ExecutionLogEntry } from "../../../types/workflow";
import { TASK_NODE_LABEL_KEYS } from "../constants";
import { runStatusMeta } from "../runStatusMeta";
import { translateRunLogs, translateRunText } from "../observability/runText";
import { formatDurationMs } from "../observability/runTraceFormat";
import type { TaskNodeRun, TaskRunRecord, TaskRunStatus } from "../types";

function StatusBadge({ status }: { status: TaskRunStatus }) {
  const { t } = useTranslation("tasks");
  const meta = runStatusMeta(status);
  return <span className={`text-caption font-medium ${meta.className}`}>{t(meta.labelKey)}</span>;
}

function parseRunLogs(raw: string | null | undefined): ExecutionLogEntry[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ExecutionLogEntry[]) : [];
  } catch {
    return [];
  }
}

function NodeRunBlock({ nodeRun }: { nodeRun: TaskNodeRun }) {
  const { t } = useTranslation("tasks");
  const labelKey = TASK_NODE_LABEL_KEYS[nodeRun.type];
  return (
    <div className="mb-2 last:mb-0">
      <div className="flex items-center gap-2">
        {nodeRun.seq != null && (
          <span className="w-8 shrink-0 tabular-nums text-micro text-fg-subtle">
            #{nodeRun.seq}
          </span>
        )}
        <span className="text-caption font-medium text-fg">
          {labelKey ? t(labelKey) : nodeRun.type}
        </span>
        <StatusBadge status={nodeRun.status} />
        {nodeRun.durationMs != null && (
          <span className="text-caption text-fg-subtle">
            {formatDurationMs(nodeRun.durationMs)}
          </span>
        )}
        {nodeRun.exitCode != null && (
          <span className="text-caption text-fg-subtle">
            {t("runs.exitCode", { code: nodeRun.exitCode })}
          </span>
        )}
      </div>
      {nodeRun.summary && (
        <div
          className={`mt-1 text-caption break-all ${
            nodeRun.status === "failed" ? "text-danger" : "text-fg-muted"
          }`}
        >
          {translateRunText(nodeRun.summary, t)}
        </div>
      )}
      {nodeRun.outputsPreview && (
        <pre className="mt-1 max-h-40 overflow-auto rounded bg-surface-elevated p-2 text-caption text-fg-muted whitespace-pre-wrap break-all">
          {nodeRun.outputsPreview}
        </pre>
      )}
      {(nodeRun.artifacts ?? []).length > 0 && (
        <div className="mt-1 flex flex-col gap-0.5">
          <span className="text-caption text-fg-subtle">{t("runs.artifacts")}</span>
          {nodeRun.artifacts.map((a) => (
            <span
              key={`${a.fileName}:${a.storedPath}`}
              className="inline-flex items-center gap-1 text-caption text-fg-muted break-all"
            >
              <FileText size={12} className="shrink-0" />
              {a.fileName || a.storedPath}
            </span>
          ))}
        </div>
      )}
      {nodeRun.stdout && (
        <pre className="mt-1 max-h-40 overflow-auto rounded bg-surface-elevated p-2 text-caption text-fg-muted whitespace-pre-wrap break-all">
          {nodeRun.stdout}
        </pre>
      )}
      {nodeRun.stderr && (
        <pre className="mt-1 max-h-40 overflow-auto rounded bg-surface-elevated p-2 text-caption text-danger whitespace-pre-wrap break-all">
          {nodeRun.stderr}
        </pre>
      )}
    </div>
  );
}

export function TaskRunDetail({ detail, onClose }: { detail: TaskRunRecord; onClose: () => void }) {
  const { t } = useTranslation("tasks");
  const nodeRuns = [...(detail.nodeRuns ?? [])].sort(
    (a, b) => (a.seq ?? Number.MAX_SAFE_INTEGER) - (b.seq ?? Number.MAX_SAFE_INTEGER),
  );
  const logs = translateRunLogs(parseRunLogs(detail.logs), t);
  const summary = translateRunText(detail.summary, t).trim();
  return (
    <div className="mx-3 mb-2 rounded-lg border border-line bg-surface p-3">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-caption font-medium text-fg-muted">{t("runs.detailTitle")}</span>
        <button
          onClick={onClose}
          className="p-1 rounded text-fg-subtle hover:text-fg transition-colors"
        >
          <X size={14} />
        </button>
      </div>
      {summary && (
        <div
          className={`mb-2 text-caption break-all ${
            detail.status === "failed" ? "text-danger" : "text-fg-muted"
          }`}
        >
          {summary}
        </div>
      )}
      {nodeRuns.map((nr) => (
        <NodeRunBlock key={`${nr.seq ?? "x"}:${nr.nodeId}`} nodeRun={nr} />
      ))}
      {logs.length > 0 && (
        <div className="mt-2 border-t border-line pt-2">
          <p className="mb-1 text-caption text-fg-subtle">{t("runPanel.logs")}</p>
          <div className="text-caption">
            <ExecutionLogList logs={logs} emptyLabel={t("runPanel.noLogs")} autoScroll={false} />
          </div>
        </div>
      )}
    </div>
  );
}
