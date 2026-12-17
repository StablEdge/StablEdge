import { useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { getLocale } from "../../../i18n";
import { DropdownShell } from "../../../shared/ui/overlay";
import { ISSUE_I18N_NS } from "../constants";
import {
  CHIP_CLASS,
  CHIP_KEY_CLASS,
  CHIP_POPOVER_OFFSET,
  CHIP_VALUE_CLASS,
  DUE_PANEL_CLASS,
  DUE_QUICK_DAYS,
  PICKER_KEYS,
  PICKER_OPTION_CLASS,
  PICKER_OPTION_HINT_CLASS,
  PICKER_SEARCH_CLASS,
  type DueQuickKey,
} from "./constants";
import { formatDueAbsolute, formatDueFull } from "./dueFormat";
import { dateInputValue, dueAtFromDateInput, dueAtInDays } from "./dueOptions";

export interface DueDatePopoverProps {
  value: number | null;
  onChange: (dueAt: number | null) => void;
  /** 当前时间，测试可固定；默认取打开时的时间。 */
  now?: number;
}

const QUICK_KEYS = Object.keys(DUE_QUICK_DAYS) as DueQuickKey[];
const QUICK_BUTTON_CLASS = `${PICKER_OPTION_CLASS} w-full text-left hover:bg-surface-hover hover:text-fg`;

/**
 * 截止 chip：快捷项（今天 / 明天 / 一周后）+ 原生日期框 + 清除。shared/ui 还没有日期组件，
 * 这里只做任务表单要的最小形态；Esc 只关面板，不连带关外层弹窗。
 */
export function DueDatePopover({ value, onChange, now }: DueDatePopoverProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const [open, setOpen] = useState(false);
  const current = now ?? Date.now();
  const label = t("issues.due.label");
  const locale = getLocale();
  const valueText = formatDueFull(value, current, locale, t);

  const choose = (dueAt: number | null) => {
    onChange(dueAt);
    setOpen(false);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== PICKER_KEYS.close) return;
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
  };

  return (
    <DropdownShell
      open={open}
      onOpenChange={setOpen}
      role="dialog"
      offset={CHIP_POPOVER_OFFSET}
      className={DUE_PANEL_CLASS}
      floatingProps={{ onKeyDown, "aria-label": label }}
      trigger={({ ref, getReferenceProps }) => (
        <button
          {...getReferenceProps({ onKeyDown: (event: KeyboardEvent) => open && onKeyDown(event) })}
          ref={ref}
          type="button"
          aria-expanded={open}
          aria-label={`${label} ${valueText}`}
          data-testid="due-chip"
          className={CHIP_CLASS}
        >
          <span className={CHIP_KEY_CLASS}>{label}</span>
          <span className={CHIP_VALUE_CLASS}>{valueText}</span>
        </button>
      )}
    >
      {QUICK_KEYS.map((key) => {
        const dueAt = dueAtInDays(DUE_QUICK_DAYS[key], current);
        return (
          <button
            key={key}
            type="button"
            className={QUICK_BUTTON_CLASS}
            onClick={() => choose(dueAt)}
          >
            {t(`issues.due.quick.${key}`)}
            <small className={PICKER_OPTION_HINT_CLASS}>
              {formatDueAbsolute(dueAt, current, locale)}
            </small>
          </button>
        );
      })}
      <input
        type="date"
        className={`${PICKER_SEARCH_CLASS} mt-1`}
        aria-label={t("issues.due.pickDate")}
        value={dateInputValue(value)}
        onChange={(event) => {
          const next = dueAtFromDateInput(event.target.value);
          if (next !== null) choose(next);
        }}
      />
      {value !== null && (
        <button type="button" className={QUICK_BUTTON_CLASS} onClick={() => choose(null)}>
          {t("issues.due.clear")}
        </button>
      )}
    </DropdownShell>
  );
}
