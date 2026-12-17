/**
 * 派出方对派任务做一步（通过 / 打回 / 取消 / 催一下 / 收回，Q272③b、Q274）：打回先校验原因，
 * 取消原因选填（空着不发 `text`）；再调 `issue_colleague_task_action`。失败按错误码给人话
 * （`taskActionErrorText`，与接收方同一套），本机什么都不改（宿主保证）。
 */
import { useCallback, useState } from "react";
import { requireAccountScopeToken } from "../../../platform/accountScope";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import type { IssueColleagueActionResultLocal } from "../../../platform/issueCommands";
import {
  ASSIGNER_KEY,
  ASSIGNER_REQUIRED_TEXT,
  ASSIGNER_TEXT_ACTIONS,
  type AssignerAction,
} from "./assignerConstants";
import { taskActionErrorText, type TaskActionErrorText } from "./taskActionError";

const NO_DETAIL = "";

/** 要发给宿主的文字：只有带文字的动作才发，空串按不填（null）。 */
export function assignerText(action: AssignerAction, text: string | undefined): string | null {
  if (!ASSIGNER_TEXT_ACTIONS.includes(action)) return null;
  const trimmed = (text ?? "").trim();
  return trimmed.length > 0 ? trimmed : null;
}

export interface AssignerTaskAction {
  busy: boolean;
  error: TaskActionErrorText | null;
  clearError: () => void;
  run: (action: AssignerAction, text?: string) => Promise<IssueColleagueActionResultLocal | null>;
}

export function useAssignerTaskAction(
  shareUuid: string,
  onDone?: (action: AssignerAction, result: IssueColleagueActionResultLocal) => void,
): AssignerTaskAction {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TaskActionErrorText | null>(null);

  const run = useCallback(
    async (action: AssignerAction, text?: string) => {
      const sent = assignerText(action, text);
      if (ASSIGNER_REQUIRED_TEXT.includes(action) && sent === null) {
        setError({ key: ASSIGNER_KEY.requiredReturn, detail: NO_DETAIL });
        return null;
      }
      setBusy(true);
      setError(null);
      try {
        const result = await invokeCmd(CMD.ISSUE_COLLEAGUE_TASK_ACTION, {
          input: { shareUuid, action, text: sent },
          scopeToken: requireAccountScopeToken(),
        });
        onDone?.(action, result);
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
