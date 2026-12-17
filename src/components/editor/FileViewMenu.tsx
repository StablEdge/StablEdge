import { useState, type ReactNode } from "react";
import { DropdownShell } from "../../shared/ui/overlay/DropdownShell";
import {
  CHAT_DROPDOWN_OPTION,
  CHAT_DROPDOWN_OPTION_HOVER,
  CHAT_DROPDOWN_PANEL,
} from "../Chat/dropdownStyles";

/** 文件视图控件里的下拉（「默认：…」「打开方式」）。 */
export function MenuDropdown({
  testId,
  title,
  trigger,
  triggerClassName,
  children,
}: {
  testId: string;
  title: string;
  trigger: ReactNode;
  triggerClassName: string;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <DropdownShell
      open={open}
      onOpenChange={setOpen}
      role="menu"
      offset={4}
      className={`z-[220] min-w-[12rem] py-1 ${CHAT_DROPDOWN_PANEL}`}
      trigger={({ ref, getReferenceProps }) => (
        <button
          {...getReferenceProps()}
          ref={ref}
          type="button"
          data-testid={testId}
          title={title}
          aria-label={title}
          aria-haspopup="menu"
          aria-expanded={open}
          className={`${triggerClassName} ${open ? "bg-surface-hover text-fg-secondary" : ""}`}
        >
          {trigger}
        </button>
      )}
    >
      {children(() => setOpen(false))}
    </DropdownShell>
  );
}

export function MenuItem({
  testId,
  icon,
  label,
  onSelect,
}: {
  testId: string;
  icon: ReactNode;
  label: string;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      data-testid={testId}
      onClick={onSelect}
      className={`${CHAT_DROPDOWN_OPTION} ${CHAT_DROPDOWN_OPTION_HOVER}`}
    >
      <span className="flex w-4 shrink-0 justify-center">{icon}</span>
      {label}
    </button>
  );
}
