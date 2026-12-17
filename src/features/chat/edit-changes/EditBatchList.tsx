import { memo, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Layers, RotateCcw } from "../../../shared/ui/icons";
import type { EditBatch } from "../../../generated/commands";
import { ICON_BUTTON } from "./EditChangeRow";

const BATCH_ROW_CLASS =
  "group flex items-center gap-1.5 rounded-chat-control px-1 py-0.5 text-caption hover:bg-chat-inset";

/**
 * 改动汇总里的「按批次撤销」：一次应用（如把集成分支应用到工作区）写入的文件是一批，
 * 可以整批退回写入之前，而不必逐个文件撤销；与整文件撤销不同，主 Agent 在这批之前的改动留着。
 * memo：批次列表、锁定状态、回调都不变时（如输入框按键）不重渲染。
 */
export const EditBatchList = memo(function EditBatchList({
  batches,
  disabled,
  onUndo,
}: {
  batches: EditBatch[];
  disabled: boolean;
  onUndo: (batchId: string) => void;
}) {
  const { t } = useTranslation("chat");
  const undoable = useMemo(
    () => batches.filter((batch) => (batch.paths?.length ?? 0) > 0),
    [batches],
  );
  if (undoable.length === 0) return null;
  return (
    <ul data-testid="edit-batches" className="mb-1 space-y-0.5 border-b border-chat-divider pb-1">
      {undoable.map((batch) => (
        <li key={batch.id} data-testid="edit-batch-row" className={BATCH_ROW_CLASS}>
          <Layers size={12} className="shrink-0 text-fg-subtle" />
          <span className="min-w-0 flex-1 truncate text-fg" title={batch.label}>
            {batch.label}
          </span>
          <span className="shrink-0 text-micro text-fg-subtle">
            {t("changes.batchFiles", { count: batch.paths?.length ?? 0 })}
          </span>
          <button
            type="button"
            disabled={disabled}
            onClick={() => onUndo(batch.id)}
            title={t("changes.undoBatch")}
            aria-label={t("changes.undoBatch")}
            className={ICON_BUTTON}
          >
            <RotateCcw size={12} />
          </button>
        </li>
      ))}
    </ul>
  );
});
