/**
 * 「从平台列出再选，列不出就手填」的字段：同步目标（仓库 / 空间）与飞书项目工作项类型共用。
 * 列出过且有结果时显示下拉；没列过或列出为空时显示输入框（空结果再给一句提示）。
 */
import { useTranslation } from "react-i18next";
import type { IssueSyncTargetOption } from "../../../generated/commands";
import { FIELD_TEXT_INPUT_CLASS } from "../../../shared/ui/fieldControlStyles";
import { ISSUE_I18N_NS } from "../constants";
import { ISSUE_SYNC_I18N_PREFIX as P } from "./constants";

export const ISSUE_SYNC_LINK_BUTTON_CLASS =
  "rounded-md px-2 py-1 text-body text-info transition-colors hover:bg-info-soft disabled:opacity-50";

export interface IssueSyncPickFieldProps {
  /** `data-testid` 前缀：输入框 `<prefix>`，下拉 `<prefix>-select`，列出按钮 `<prefix>-load`。 */
  testId: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** `null` 表示还没列过。 */
  choices: IssueSyncTargetOption[] | null;
  placeholder?: string;
  /** 列出按钮；不给则只有输入框。 */
  onLoad?: () => void;
  loadLabel?: string;
  /** 列出为空时的提示。 */
  emptyHint?: string;
  busy: boolean;
}

export function IssueSyncPickField({
  testId,
  label,
  value,
  onChange,
  choices,
  placeholder,
  onLoad,
  loadLabel,
  emptyHint,
  busy,
}: IssueSyncPickFieldProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const listed = choices !== null && choices.length > 0;
  return (
    <label className="block space-y-1">
      <span className="text-caption text-fg-subtle">{label}</span>
      <div className="flex gap-2">
        {listed ? (
          <select
            data-testid={`${testId}-select`}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            className={FIELD_TEXT_INPUT_CLASS}
          >
            <option value="">{t(`${P}.target.pick`)}</option>
            {choices.map((choice) => (
              <option key={choice.target} value={choice.target}>
                {choice.label}
              </option>
            ))}
          </select>
        ) : (
          <input
            data-testid={testId}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder={placeholder}
            className={FIELD_TEXT_INPUT_CLASS}
          />
        )}
        {onLoad ? (
          <button
            type="button"
            data-testid={`${testId}-load`}
            className={`${ISSUE_SYNC_LINK_BUTTON_CLASS} shrink-0`}
            disabled={busy}
            onClick={onLoad}
          >
            {loadLabel}
          </button>
        ) : null}
      </div>
      {choices !== null && choices.length === 0 && emptyHint ? (
        <span data-testid={`${testId}-empty`} className="block text-caption text-fg-subtle">
          {emptyHint}
        </span>
      ) : null}
    </label>
  );
}
