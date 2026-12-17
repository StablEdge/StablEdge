/**
 * 接收方对派任务做一步（接受 / 拒绝 / 交回，Q175-D9）：先在前端校验必填文字，再调
 * `issue_colleague_task_action`，由宿主发 UB `POST /shares/{id}/tasks/{request_id}/status`。
 * 失败按错误码给人话（`taskActionErrorText`，不用派出失败的 `dispatchErrorKey`），本机什么都不改（宿主保证）。
 */
import { useCallback, useState } from "react";
import { requireAccountScopeToken } from "../../../platform/accountScope";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import type { IssueColleagueActionResultLocal } from "../../../platform/issueCommands";
import { taskActionErrorText, type TaskActionErrorText } from "./taskActionError";
import { ASSIGNEE_KEY, type AssigneeAction } from "./taskActionConstants";

const NO_DETAIL = "";

/** 必填文字为空时返回提示（i18n key）；不需要文字或已填时返回 null。 */
export function missingTextKey(action: AssigneeAction, text: string | undefined): string | null {
  const key = ASSIGNEE_KEY.required[action];
  if (!key) return null;
  return (text ?? "").trim().length > 0 ? null : key;
}

export interface AssigneeTaskAction {
  busy: boolean;
  error: TaskActionErrorText | null;
  clearError: () => void;
  /** 校验不过或调用失败返回 null。 */
  run: (action: AssigneeAction, text?: string) => Promise<IssueColleagueActionResultLocal | null>;
}

export function useAssigneeTaskAction(
  shareUuid: string,
  onDone?: (result: IssueColleagueActionResultLocal) => void,
): AssigneeTaskAction {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TaskActionErrorText | null>(null);

  const run = useCallback(
    async (action: AssigneeAction, text?: string) => {
      const missing = missingTextKey(action, text);
      if (missing) {
        setError({ key: missing, detail: NO_DETAIL });
        return null;
      }
      setBusy(true);
      setError(null);
      try {
        const needsText = ASSIGNEE_KEY.required[action] !== undefined;
        const result = await invokeCmd(CMD.ISSUE_COLLEAGUE_TASK_ACTION, {
          input: { shareUuid, action, text: needsText ? (text ?? "").trim() : null },
          scopeToken: requireAccountScopeToken(),
        });
        onDone?.(result);
        return result;
      } catch (e) {
        setError(taskActionErrorText(e));
        return null;
      } finally {
        setBusy(false);
      }
    },
    [shareUuid, onDone],
  );

  return { busy, error, clearError: () => setError(null), run };
}
