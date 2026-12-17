/**
 * 派出方对派任务的按钮（Q272③b，详情右栏与消息卡共用）：按 UB 状态查
 * {@link ASSIGNER_ACTIONS_BY_STATUS} 出按钮。打回要填原因（前端先校验），取消可填可不填；
 * 通过、催一下直接发。催一下成功给一句「已提醒」；失败按错误码给人话（5642 单独一句）。
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ActionButton } from "../../../shared/ui/ActionButton";
import { ACTION_BUTTON_VARIANT } from "../../../shared/ui/actionButtonConstants";
import { ISSUE_I18N_NS } from "../constants";
import {
  ASSIGNER_ACTION,
  ASSIGNER_KEY,
  ASSIGNER_TEST_ID,
  ASSIGNER_TEXT_ACTIONS,
  ASSIGNER_TEXT_MAX_CHARS,
  type AssignerAction,
} from "./assignerConstants";
import { assignerActionsFor } from "./assignerRules";
import { TaskActionError } from "./TaskStatusParts";
import { TaskTextForm } from "./TaskTextForm";
import { useAssignerTaskAction } from "./useAssignerTaskAction";

export interface AssignerTaskActionsProps {
  shareUuid: string;
  /** UB `task.status`（或本机映射里最近一次已知状态）。 */
  status: string;
  /** 动作成功后刷新。 */
  onChanged?: () => void;
}

const PRIMARY_ACTIONS: readonly AssignerAction[] = [ASSIGNER_ACTION.approve];
const DANGER_ACTIONS: readonly AssignerAction[] = [ASSIGNER_ACTION.return, ASSIGNER_ACTION.cancel];

function variantOf(action: AssignerAction) {
  if (PRIMARY_ACTIONS.includes(action)) return ACTION_BUTTON_VARIANT.PRIMARY;
  return ACTION_BUTTON_VARIANT.SOFT;
}

export function AssignerTaskActions({ shareUuid, status, onChanged }: AssignerTaskActionsProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const [typing, setTyping] = useState<AssignerAction | null>(null);
  const [nudged, setNudged] = useState(false);
  const action = useAssignerTaskAction(shareUuid, (done) => {
    setTyping(null);
    setNudged(done === ASSIGNER_ACTION.nudge);
    onChanged?.();
  });
  const actions = assignerActionsFor(status);
  if (actions.length === 0) return null;

  const placeholder = typing ? ASSIGNER_KEY.placeholder[typing] : undefined;
  const confirm = typing ? ASSIGNER_KEY.confirm[typing] : undefined;
  return (
    <div
      data-testid={ASSIGNER_TEST_ID.actions}
      data-task-status={status}
      className="flex w-full flex-wrap items-center gap-1"
    >
      {typing && placeholder && confirm ? (
        <TaskTextForm
          placeholder={t(placeholder)}
          confirmLabel={t(confirm)}
          maxChars={ASSIGNER_TEXT_MAX_CHARS}
          busy={action.busy}
          danger={DANGER_ACTIONS.includes(typing)}
          onConfirm={(text) => void action.run(typing, text)}
          onCancel={() => {
            setTyping(null);
            action.clearError();
          }}
        />
      ) : (
        actions.map((name) => (
          <ActionButton
            key={name}
            data-assigner-action={name}
            variant={variantOf(name)}
            disabled={action.busy}
            onClick={() => {
              setNudged(false);
              if (ASSIGNER_TEXT_ACTIONS.includes(name)) setTyping(name);
              else void action.run(name);
            }}
          >
            {t(ASSIGNER_KEY.action[name])}
          </ActionButton>
        ))
      )}
      {nudged ? (
        <span data-testid={ASSIGNER_TEST_ID.nudged} className="text-caption text-fg-muted">
          {t(ASSIGNER_KEY.nudged)}
        </span>
      ) : null}
      <TaskActionError error={action.error} />
    </div>
  );
}
