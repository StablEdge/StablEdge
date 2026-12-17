import { useState } from "react";
import { Check, ChevronDown } from "../../shared/ui/icons";
import { DropdownShell } from "../../shared/ui/overlay/DropdownShell";
import {
  CHAT_DROPDOWN_OPTION,
  CHAT_DROPDOWN_OPTION_HOVER,
  CHAT_DROPDOWN_OPTION_SELECTED,
  CHAT_DROPDOWN_PANEL,
} from "../../components/Chat/dropdownStyles";

export interface FilterOption {
  key: string;
  label: string;
}

interface FilterDropdownProps {
  label: string;
  value: string;
  options: FilterOption[];
  onChange: (key: string) => void;
}

export function FilterDropdown({ label, value, options, onChange }: FilterDropdownProps) {
  const [open, setOpen] = useState(false);
  const current = options.find((option) => option.key === value) ?? options[0];

  return (
    <div>
      <DropdownShell
        open={open}
        onOpenChange={setOpen}
        offset={4}
        matchTriggerWidth
        className={`max-h-64 overflow-y-auto ${CHAT_DROPDOWN_PANEL}`}
        style={{ maxHeight: "min(16rem, var(--overlay-available-height))" }}
        trigger={({ ref, getReferenceProps }) => (
          <button
            {...getReferenceProps()}
            ref={ref}
            type="button"
            className="flex h-9 w-full items-center gap-2 rounded-md border border-line bg-surface-panel px-2.5 text-caption text-fg transition-colors hover:border-line-strong"
          >
            <span className="shrink-0 text-fg-subtle">{label}</span>
            <span className="min-w-0 flex-1 truncate text-left text-fg">{current?.label}</span>
            <ChevronDown
              size={14}
              className={`shrink-0 text-fg-muted transition-transform ${open ? "rotate-180" : ""}`}
            />
          </button>
        )}
      >
        {options.map((option) => {
          const selected = option.key === value;
          return (
            <button
              key={option.key}
              type="button"
              onClick={() => {
                onChange(option.key);
                setOpen(false);
              }}
              className={`${CHAT_DROPDOWN_OPTION} justify-between ${
                selected ? CHAT_DROPDOWN_OPTION_SELECTED : CHAT_DROPDOWN_OPTION_HOVER
              }`}
            >
              <span className="min-w-0 truncate">{option.label}</span>
              {selected ? <Check size={14} className="shrink-0" /> : null}
            </button>
          );
        })}
      </DropdownShell>
    </div>
  );
}
