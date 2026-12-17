/**
 * 任务运行记录模态窗：避免在列表页内联展开破坏卡片网格布局。
 */
import { useTranslation } from "react-i18next";
import { ModalShell } from "../../../shared/ui/ModalShell";
import type { TaskRunIndexEntry, TaskRunRecord } from "../types";
import { TaskRunList } from "./TaskRunList";

export function TaskRunsModal({
  taskName,
  runs,
  detail,
  onOpenDetail,
  onCloseDetail,
  onClose,
}: {
  taskName: string;
  runs: TaskRunIndexEntry[];
  detail: TaskRunRecord | null;
  onOpenDetail: (runId: string) => void;
  onCloseDetail: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation("tasks");

  return (
    <ModalShell
      title={`${t("runs.title")} · ${taskName}`}
      onClose={onClose}
      maxWidthClass="max-w-2xl"
    >
      <div className="-mx-2 max-h-[min(70vh,560px)] overflow-y-auto rounded-xl border border-line bg-surface">
        <TaskRunList
          runs={runs}
          detail={detail}
          onOpenDetail={onOpenDetail}
          onCloseDetail={onCloseDetail}
        />
      </div>
    </ModalShell>
  );
}
