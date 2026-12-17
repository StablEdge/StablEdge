/**
 * 派任务卡：本机待办已删除（Q261 墓碑，宿主 `lookup` 回 `deleted`）时的提示与「去恢复」（Q242×Q261）。
 * 只有宿主说能恢复（`restorable`，只看来源与角色）时才给按钮：接收方在途的派任务不能删，
 * 但已删的照样能恢复（恢复不会让派发人看不到）。恢复走 `useIssuesStore.restore`，成功后由调用方重查映射。
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ActionButton } from "../../../shared/ui/ActionButton";
import { ACTION_BUTTON_VARIANT } from "../../../shared/ui/actionButtonConstants";
import { ISSUE_I18N_NS } from "../constants";
import { useIssuesStore } from "../issuesStore";
import { ASSIGNEE_TEST_ID, RESTORE_KEY } from "./taskActionConstants";
import { taskActionErrorText, type TaskActionErrorText } from "./taskActionError";
import { TaskActionError } from "./TaskStatusParts";

export interface DeletedTaskRestoreProps {
  issueId: string;
  restorable: boolean;
  /** 恢复成功后调用（重查映射、重拉详情）。 */
  onRestored?: () => void;
}

export function DeletedTaskRestore({ issueId, restorable, onRestored }: DeletedTaskRestoreProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TaskActionErrorText | null>(null);

  const restore = async () => {
    setBusy(true);
    setError(null);
    try {
      await useIssuesStore.getState().restore(issueId);
      onRestored?.();
    } catch (e) {
      setError(taskActionErrorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <span data-testid={ASSIGNEE_TEST_ID.deletedHint} className="text-caption text-fg-muted">
        {t(RESTORE_KEY.deletedHint)}
      </span>
      {restorable && (
        <ActionButton
          variant={ACTION_BUTTON_VARIANT.PRIMARY}
          disabled={busy}
          onClick={() => void restore()}
        >
          {t(RESTORE_KEY.restore)}
        </ActionButton>
      )}
      <TaskActionError error={error} />
    </>
  );
}
