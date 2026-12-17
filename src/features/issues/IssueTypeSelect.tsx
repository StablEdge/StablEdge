/**
 * 任务类型下拉（Q175）：新建任务与待接入详情共用。可以不选，不选为 null（界面显示「—」）。
 * 取值只有宿主 `IssueType` 的五个，经 codegen 生成，前端不另抄。
 */
import { useTranslation } from "react-i18next";
import type { IssueType } from "../../generated/commands";
import { FIELD_SELECT_CLASS } from "../../shared/ui/fieldControlStyles";
import { ISSUE_I18N_NS } from "./constants";
import {
  ISSUE_TYPE_EMPTY,
  ISSUE_TYPE_I18N_PREFIX,
  ISSUE_TYPE_LABEL_KEY,
  ISSUE_TYPE_OPTIONS,
} from "./list/columnConstants";
import { issueTypeFromValue } from "./list/rowColumns";

/** `<select>` 里「不选」那一项的值。 */
const NO_TYPE_VALUE = "";

export interface IssueTypeSelectProps {
  value: IssueType | null;
  onChange: (value: IssueType | null) => void;
  disabled?: boolean;
  className?: string;
}

export function IssueTypeSelect({ value, onChange, disabled, className }: IssueTypeSelectProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  return (
    <select
      className={className ?? FIELD_SELECT_CLASS}
      value={value ?? NO_TYPE_VALUE}
      disabled={disabled}
      aria-label={t(ISSUE_TYPE_LABEL_KEY)}
      data-testid="issue-type-select"
      onChange={(event) => onChange(issueTypeFromValue(event.target.value))}
    >
      <option value={NO_TYPE_VALUE}>{ISSUE_TYPE_EMPTY}</option>
      {ISSUE_TYPE_OPTIONS.map((option) => (
        <option key={option} value={option}>
          {t(`${ISSUE_TYPE_I18N_PREFIX}.${option}`)}
        </option>
      ))}
    </select>
  );
}
