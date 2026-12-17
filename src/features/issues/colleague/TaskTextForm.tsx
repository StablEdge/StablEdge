/**
 * 派任务动作里要带文字的那一步（拒绝原因 / 交回说明）：输入框 + 确认 + 取消。
 * 空着点确认不发请求，由 `useAssigneeTaskAction` 给「请先填写」的提示（前端先校验）。
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ActionButton } from "../../../shared/ui/ActionButton";
import { ACTION_BUTTON_VARIANT } from "../../../shared/ui/actionButtonConstants";
import { FIELD_TEXT_INPUT_CLASS } from "../../../shared/ui/fieldControlStyles";
import { ISSUE_I18N_NS } from "../constants";
import { ASSIGNEE_KEY, ASSIGNEE_TEST_ID } from "./taskActionConstants";

const TEXT_ROWS = 3;

export interface TaskTextFormProps {
  placeholder: string;
  confirmLabel: string;
  maxChars: number;
  busy: boolean;
  danger?: boolean;
  onConfirm: (text: string) => void;
  onCancel?: () => void;
}

export function TaskTextForm(props: TaskTextFormProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const [text, setText] = useState("");
  return (
    <div className="w-full space-y-2">
      <textarea
        data-testid={ASSIGNEE_TEST_ID.input}
        className={FIELD_TEXT_INPUT_CLASS}
        rows={TEXT_ROWS}
        maxLength={props.maxChars}
        value={text}
        placeholder={props.placeholder}
        disabled={props.busy}
        onChange={(event) => setText(event.target.value)}
      />
      <div className="flex flex-wrap items-center gap-1">
        <ActionButton
          variant={props.danger ? ACTION_BUTTON_VARIANT.DANGER : ACTION_BUTTON_VARIANT.PRIMARY}
          disabled={props.busy}
          onClick={() => props.onConfirm(text)}
        >
          {props.confirmLabel}
        </ActionButton>
        {props.onCancel ? (
          <ActionButton
            variant={ACTION_BUTTON_VARIANT.GHOST}
            disabled={props.busy}
            onClick={props.onCancel}
          >
            {t(ASSIGNEE_KEY.cancel)}
          </ActionButton>
        ) : null}
      </div>
    </div>
  );
}
