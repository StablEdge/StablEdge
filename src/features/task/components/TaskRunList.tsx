/**
 * 任务运行记录列表（任务级摘要行；节点级明细拆在 `TaskRunDetail`）。
 * 展示组件只收 props（F3）；状态元数据查 `runStatusMeta`（表外状态有兜底）。
 */
import { useTranslation } from "react-i18next";
import { runStatusMeta } from "../runStatusMeta";
import type { TaskRunIndexEntry, TaskRunRecord, TaskRunStatus } from "../types";
import { TaskRunDetail } from "./TaskRunDetail";

function StatusBadge({ status }: { status: TaskRunStatus }) {
  const { t } = useTranslation("tasks");
  const meta = runStatusMeta(status);
  return <span className={`text-caption font-medium ${meta.className}`}>{t(meta.labelKey)}</span>;
}

export function TaskRunList({
  runs,
  detail,
  onOpenDetail,
  onCloseDetail,
}: {
  runs: TaskRunIndexEntry[];
  detail: TaskRunRecord | null;
  onOpenDetail: (runId: string) => void;
  onCloseDetail: () => void;
}) {
  const { t } = useTranslation("tasks");
  if (runs.length === 0) {
    return <div className="px-4 py-3 text-caption text-fg-subtle">{t("runs.empty")}</div>;
  }

  return (
    <div className="flex flex-col gap-1 px-2 py-2">
      {runs.map((run) => (
        <div key={run.runId}>
          <button
            onClick={() =>
              detail?.runId === run.runId ? onCloseDetail() : onOpenDetail(run.runId)
            }
            className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left
                       hover:bg-surface-hover transition-colors"
          >
            <StatusBadge status={run.status} />
            <span className="text-caption text-fg-muted">
              {new Date(run.startedAt).toLocaleString()}
            </span>
            {run.durationMs != null && (
              <span className="text-caption text-fg-subtle">
                {(run.durationMs / 1000).toFixed(1)}s
              </span>
            )}
            <span className="ml-auto text-caption text-fg-subtle">
              {run.trigger === "manual" ? t("trigger.manual") : t("trigger.schedule")}
            </span>
          </button>

          {detail?.runId === run.runId && <TaskRunDetail detail={detail} onClose={onCloseDetail} />}
        </div>
      ))}
    </div>
  );
}
