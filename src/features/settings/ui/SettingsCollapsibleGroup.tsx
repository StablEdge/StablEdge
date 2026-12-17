import { useId } from "react";
import type { ReactNode } from "react";
import { ChevronRight } from "../../../shared/ui/icons";
import { SETTINGS_CONTROL_WIDTH } from "./settingsStyles";

/**
 * 可展开的设置行：左侧标题（点击展开 / 收起），右侧摘要与控件，展开后在下方列出子行。
 * 用于「大类 → 扩展名细则」这类两级设置。放在 SettingsRows.tsx 之外：该文件已超出行数基线。
 */
export function SettingsCollapsibleGroup({
  title,
  description,
  summary,
  control,
  expanded,
  onToggle,
  toggleLabel,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  /** 控件左侧的摘要（如「3 条细则覆盖」）。 */
  summary?: ReactNode;
  control: ReactNode;
  expanded: boolean;
  onToggle: () => void;
  /** 展开按钮的可读名。 */
  toggleLabel: string;
  children: ReactNode;
}) {
  const regionId = useId();
  return (
    <div>
      <div className="flex items-center justify-between gap-4 px-4 py-3.5">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          aria-controls={regionId}
          aria-label={toggleLabel}
          className="flex min-w-0 flex-1 items-start gap-1.5 text-left"
        >
          <ChevronRight
            size={14}
            className={`mt-1 shrink-0 text-fg-muted transition-transform duration-200 ${expanded ? "rotate-90" : ""}`}
          />
          <span className="min-w-0 flex-1">
            <span className="block text-body font-medium text-fg">{title}</span>
            {description ? (
              <span className="mt-0.5 block truncate text-caption text-fg-muted">
                {description}
              </span>
            ) : null}
          </span>
        </button>
        <div className="flex shrink-0 items-center gap-3">
          {summary ? <span className="text-caption text-fg-subtle">{summary}</span> : null}
          <div className={`relative shrink-0 ${SETTINGS_CONTROL_WIDTH}`}>{control}</div>
        </div>
      </div>
      {expanded ? (
        <div
          id={regionId}
          role="region"
          className="border-t border-chat-divider bg-chat-inset py-1"
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}

/** 展开区里的一行子设置：缩进的名称 + 右侧控件。 */
export function SettingsCollapsibleItem({
  label,
  control,
}: {
  label: ReactNode;
  control: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-4 py-1.5 pl-10 pr-4">
      <span className="min-w-0 flex-1 truncate font-mono text-caption text-fg-secondary">
        {label}
      </span>
      <div className={`relative shrink-0 ${SETTINGS_CONTROL_WIDTH}`}>{control}</div>
    </div>
  );
}
