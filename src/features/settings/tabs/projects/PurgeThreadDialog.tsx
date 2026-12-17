import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ERROR_CODE } from "../../../../platform/errorCodes";
import { CommandError } from "../../../../platform/invoke";
import { DangerConfirmDialog } from "../../../../shared/ui/DangerConfirmDialog";
import { useSubagentChildCount } from "../../../chat/useSubagentChildCount";
import { errorText, purgeArchivedThread, runningThreadIdsOf } from "./projectsApi";

/**
 * 彻底删除一条已归档对话的二次确认：不能撤销，「取消」默认聚焦。删除范围与普通删除对话一致，
 * 项目目录里的文件不动。
 */
export function PurgeThreadDialog({
  thread,
  onClose,
  onPurged,
}: {
  thread: { id: string; title: string };
  onClose: () => void;
  onPurged?: () => void;
}) {
  const { t } = useTranslation("settings");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 彻底删除同样连带删子代理对话（Q-286-6）；0 条时用原文案。
  const subagents = useSubagentChildCount(thread.id);

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await purgeArchivedThread(thread.id);
      onClose();
      onPurged?.();
    } catch (e) {
      if (CommandError.is(e) && e.code === ERROR_CODE.THREAD_NOT_ARCHIVED) {
        // 别的窗口刚恢复了它。
        setError(t("projects.purge.notArchived"));
      } else if (runningThreadIdsOf(e) !== null) {
        setError(t("projects.purge.running"));
      } else {
        setError(t("projects.purge.failed", { error: errorText(e) }));
      }
      setBusy(false);
    }
  };

  return (
    <DangerConfirmDialog
      testId="purge-thread-dialog"
      title={t("projects.purge.title", { title: thread.title })}
      body={
        subagents > 0
          ? t("projects.purge.whatWithSubagents", { count: subagents })
          : t("projects.purge.what")
      }
      unaffected={t("projects.purge.hint")}
      confirmLabel={t("projects.purge.confirm")}
      cancelLabel={t("projects.delete.cancel")}
      busy={busy}
      error={error}
      onConfirm={() => void confirm()}
      onCancel={onClose}
    />
  );
}
