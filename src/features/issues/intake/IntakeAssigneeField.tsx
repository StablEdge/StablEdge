/**
 * 接入时的负责人（与验收人）。Agent 来源可改 Agent 建议的负责人与验收人；宿主允许的外部来源只给
 * 「我的 Agent / 我自己」两组、验收人固定是本人，交给 Agent 时档位封顶并可放开执行（Q175-D5）。
 * 接入的入参带不了新对话的工作区和模型，所以面板里的「新对话」不给这两项。
 */
import { useTranslation } from "react-i18next";
import { AssigneePanel } from "../assignee/AssigneePanel";
import type { PickerGroupKey } from "../assignee/constants";
import { ReviewerPopover } from "../assignee/ReviewerPopover";
import type { AssigneeValue } from "../assigneeValue";
import { ISSUE_I18N_NS } from "../constants";
import { HANDOFF_CAP_HINT_KEY, HANDOFF_HINT_KEY } from "./constants";
import { IntakeAllowExecField } from "./ExecCapControls";

const HANDOFF_GROUPS: readonly PickerGroupKey[] = ["agent", "self"];
const AGENT_ASSIGNEE_HINT_KEY = "issues.intake.agentAssigneeHint";

export interface IntakeAssigneeFieldProps {
  picked: AssigneeValue;
  onChange: (next: AssigneeValue) => void;
  /** Agent 来源（带建议的负责人 / 验收人）；否则是可交给 Agent 的外部来源。 */
  fromAgent: boolean;
  /** 外部来源交给了 Agent：显示档位封顶说明与放开执行的开关。 */
  handoffToAgent: boolean;
  allowExec: boolean;
  onAllowExecChange: (next: boolean) => void;
}

export function IntakeAssigneeField({
  picked,
  onChange,
  fromAgent,
  handoffToAgent,
  allowExec,
  onAllowExecChange,
}: IntakeAssigneeFieldProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  return (
    <div className="space-y-2" data-testid="intake-assignee">
      <p className="text-micro text-fg-subtle">
        {t(fromAgent ? AGENT_ASSIGNEE_HINT_KEY : HANDOFF_HINT_KEY)}
      </p>
      <div className="flex flex-wrap items-center gap-1.5">
        <AssigneePanel
          value={picked}
          onConfirm={onChange}
          groups={fromAgent ? undefined : HANDOFF_GROUPS}
          newThreadOptions={false}
        />
        {fromAgent && <ReviewerPopover value={picked} onChange={onChange} />}
      </div>
      {handoffToAgent && (
        <p className="text-micro text-warning" data-testid="intake-handoff-cap">
          {t(HANDOFF_CAP_HINT_KEY)}
        </p>
      )}
      {handoffToAgent && <IntakeAllowExecField checked={allowExec} onChange={onAllowExecChange} />}
    </div>
  );
}
