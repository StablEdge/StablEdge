/**
 * 接收方本机「开始做 / 撤回开始」（Q272③a）：只改宿主映射的 `started_at`，不连 UB。
 * 本机任务还开着、UB 状态可开始（{@link isStartable}）且还没开始 →「开始做」；已开始 →「撤回开始」；其余不画。
 */
import { useTranslation } from "react-i18next";
import { ActionButton } from "../../../shared/ui/ActionButton";
import { ACTION_BUTTON_VARIANT } from "../../../shared/ui/actionButtonConstants";
import { ISSUE_I18N_NS } from "../constants";
import { isStartable, isStartedInProgress } from "./inProgress";
import { ASSIGNEE_ACTION, ASSIGNEE_KEY, ASSIGNEE_TEST_ID } from "./taskActionConstants";
import type { AssigneeTaskAction } from "./useAssigneeTaskAction";

export interface StartToggleProps {
  status: string;
  startedAt: number | null | undefined;
  /** 本机任务还开着；关掉的不出按钮。 */
  localOpen: boolean;
  action: Pick<AssigneeTaskAction, "busy" | "run">;
  /** 按钮的额外样式（详情操作区的按钮高一档）。 */
  className?: string;
}

export function StartToggle({ status, startedAt, localOpen, action, className }: StartToggleProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  if (!isStartable(status, localOpen)) return null;
  if (isStartedInProgress(status, startedAt, localOpen)) {
    return (
      <ActionButton
        data-testid={ASSIGNEE_TEST_ID.unstart}
        className={className}
        disabled={action.busy}
        onClick={() => void action.run(ASSIGNEE_ACTION.unstart)}
      >
        {t(ASSIGNEE_KEY.unstart)}
      </ActionButton>
    );
  }
  return (
    <ActionButton
      data-testid={ASSIGNEE_TEST_ID.start}
      variant={ACTION_BUTTON_VARIANT.PRIMARY}
      className={className}
      disabled={action.busy}
      onClick={() => void action.run(ASSIGNEE_ACTION.start)}
    >
      {t(ASSIGNEE_KEY.start)}
    </ActionButton>
  );
}
