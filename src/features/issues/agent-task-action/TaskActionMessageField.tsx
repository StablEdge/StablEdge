/**
 * 「处理同事任务」确认卡上的验收留言编辑框（用户 11-19 定）：完整显示要发出的原文，本人可以改；
 * 能不能清空、发给谁按 {@link MessageRule}。Agent 给的原文超限时已先截断，这里给一句提示；
 * 输入框用 `maxLength` 卡住上限，与待办页文字框同一规则。
 */
import { useTranslation } from "react-i18next";
import { FIELD_TEXT_INPUT_CLASS } from "../../../shared/ui/fieldControlStyles";
import { TASK_ACTION_I18N, TASK_ACTION_TEST_ID } from "./taskActionCardModel";
import type { MessageRule } from "./taskActionMessage";

const MESSAGE_ROWS = 3;
const MUTED_TEXT_CLASS = "text-caption text-fg-muted";
const I18N = `${TASK_ACTION_I18N}.message`;

export interface TaskActionMessageFieldProps {
  rule: MessageRule;
  value: string;
  /** Agent 给的原文超限、已截断。 */
  clipped: boolean;
  disabled: boolean;
  onChange: (value: string) => void;
  /** 标签 / 提示文案的覆盖（处理外部审批卡的拒绝原因）；不给按 rule 取。 */
  labelKey?: string;
  hintKey?: string;
}

function hintKey(rule: MessageRule): string {
  if (!rule.toColleague) return `${I18N}.hint.thread`;
  return rule.required ? `${I18N}.hint.colleagueRequired` : `${I18N}.hint.colleagueOptional`;
}

export function TaskActionMessageField({
  rule,
  value,
  clipped,
  disabled,
  onChange,
  labelKey,
  hintKey: hintOverride,
}: TaskActionMessageFieldProps) {
  const { t } = useTranslation("chat");
  const missing = rule.required && value.trim() === "";
  return (
    <div className="flex flex-col gap-1">
      <label className={MUTED_TEXT_CLASS} htmlFor={TASK_ACTION_TEST_ID.message}>
        {t(labelKey ?? `${TASK_ACTION_I18N}.field.${rule.field}`)}
      </label>
      <textarea
        id={TASK_ACTION_TEST_ID.message}
        data-testid={TASK_ACTION_TEST_ID.message}
        className={FIELD_TEXT_INPUT_CLASS}
        rows={MESSAGE_ROWS}
        maxLength={rule.max}
        value={value}
        disabled={disabled}
        placeholder={t(`${I18N}.placeholder.${rule.field}`)}
        aria-invalid={missing}
        onChange={(event) => onChange(event.target.value)}
      />
      <div className={`flex flex-wrap items-start justify-between gap-2 ${MUTED_TEXT_CLASS}`}>
        <span>{t(hintOverride ?? hintKey(rule))}</span>
        <span>{t(`${I18N}.counter`, { count: Array.from(value).length, max: rule.max })}</span>
      </div>
      {clipped && (
        <p className="text-caption text-warning" role="status">
          {t(`${I18N}.clipped`, { max: rule.max })}
        </p>
      )}
      {missing && (
        <p className="text-caption text-danger" role="status">
          {t(`${I18N}.required`)}
        </p>
      )}
    </div>
  );
}
