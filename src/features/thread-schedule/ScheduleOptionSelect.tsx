/**
 * 确认卡控件行里的紧凑下拉（去处、无人值守权限）：图标 + 当前值 + ▾，标签不占地方，
 * 写在 `aria-label` 和悬停提示里（用户 12-01：「黄色部分不能变为一行吗」）。
 * Agent 建议的档位在按钮里用 ✦ 标出，菜单里那一项写「建议」；每项可带一句短说明。
 * 不可改时只显示当前值，不弹菜单。
 */
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronDown, Sparkles } from "../../shared/ui/icons";
import { DropdownShell } from "../../shared/ui/overlay/DropdownShell";
import {
  CHAT_DROPDOWN_CHECK,
  CHAT_DROPDOWN_OPTION,
  CHAT_DROPDOWN_OPTION_HOVER,
  CHAT_DROPDOWN_OPTION_SELECTED,
  CHAT_DROPDOWN_PANEL,
} from "../../components/Chat/dropdownStyles";
import {
  SCHEDULE_SELECT_CLASS,
  SCHEDULE_SELECT_ICON_SIZE,
  SCHEDULE_SELECT_MENU_CLASS,
  SCHEDULE_SELECT_OFFSET,
  SCHEDULE_SUGGESTED_TAG_CLASS,
} from "./scheduleCardStyles";

export interface ScheduleSelectOption<T extends string> {
  value: T;
  label: string;
  description?: string;
}

export interface ScheduleOptionSelectProps<T extends string> {
  /** 控件名（「去处」「无人值守权限」）：读屏与悬停提示用。 */
  label: string;
  value: T;
  options: ScheduleSelectOption<T>[];
  icon: ReactNode;
  onChange: (value: T) => void;
  disabled?: boolean;
  /** Agent 建议的那一项；当前值就是它时按钮里标 ✦。 */
  suggested?: T;
  testId: string;
}

export function ScheduleOptionSelect<T extends string>({
  label,
  value,
  options,
  icon,
  onChange,
  disabled = false,
  suggested,
  testId,
}: ScheduleOptionSelectProps<T>) {
  const { t } = useTranslation("chat");
  const [open, setOpen] = useState(false);
  const current = options.find((option) => option.value === value);
  const currentLabel = current?.label ?? value;
  const suggestedLabel = t("thread_schedule.confirm.suggestedMark");
  const body = (
    <>
      {icon}
      <span className="min-w-0 truncate">{currentLabel}</span>
      {suggested !== undefined && suggested === value ? (
        <Sparkles
          size={SCHEDULE_SELECT_ICON_SIZE}
          className="shrink-0 text-brand"
          aria-label={suggestedLabel}
          data-testid={`${testId}-suggested`}
        />
      ) : null}
    </>
  );
  const title = t("thread_schedule.confirm.controlTitle", { label, value: currentLabel });
  if (disabled) {
    return (
      <span className={SCHEDULE_SELECT_CLASS} title={title} data-testid={testId} aria-disabled>
        {body}
      </span>
    );
  }
  return (
    <DropdownShell
      open={open}
      onOpenChange={setOpen}
      offset={SCHEDULE_SELECT_OFFSET}
      className={`${SCHEDULE_SELECT_MENU_CLASS} ${CHAT_DROPDOWN_PANEL}`}
      floatingProps={{ "aria-label": label, "data-testid": `${testId}-menu` }}
      trigger={({ ref, getReferenceProps }) => (
        <button
          {...getReferenceProps()}
          ref={ref}
          type="button"
          data-testid={testId}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-label={title}
          title={title}
          className={`${SCHEDULE_SELECT_CLASS} hover:bg-chat-hover`}
        >
          {body}
          <ChevronDown
            size={SCHEDULE_SELECT_ICON_SIZE}
            className={`shrink-0 text-fg-subtle transition-transform ${open ? "rotate-180" : ""}`}
          />
        </button>
      )}
    >
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="option"
            aria-selected={selected}
            onClick={() => {
              onChange(option.value);
              setOpen(false);
            }}
            className={`${CHAT_DROPDOWN_OPTION} items-start ${
              selected ? CHAT_DROPDOWN_OPTION_SELECTED : CHAT_DROPDOWN_OPTION_HOVER
            }`}
          >
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5 text-fg">
                <span className="truncate">{option.label}</span>
                {option.value === suggested ? (
                  <span className={SCHEDULE_SUGGESTED_TAG_CLASS}>
                    {t("thread_schedule.confirm.suggested")}
                  </span>
                ) : null}
              </span>
              {option.description ? (
                <span className="block truncate text-micro font-normal text-fg-subtle">
                  {option.description}
                </span>
              ) : null}
            </span>
            {selected ? (
              <Check size={SCHEDULE_SELECT_ICON_SIZE} className={`mt-0.5 ${CHAT_DROPDOWN_CHECK}`} />
            ) : null}
          </button>
        );
      })}
    </DropdownShell>
  );
}
