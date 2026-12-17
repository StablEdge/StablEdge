/**
 * 工具栏下拉（排序 / 冻结 / 插入 / 删除 / 边框 / 更多）：按钮 + 和右键菜单同一套的菜单项。
 * 点了菜单项先关下拉，下一个宏任务再执行（同 XlsxContextMenu）。
 */
import { ChevronDown, type LucideIcon } from "../../../shared/ui/icons";
import { useState, type ReactNode } from "react";
import { EDIT_MENU_BOUNDARY_PADDING } from "../../../shared/ui/editMenu";
import { ToolbarLabel } from "../../../shared/ui/toolbar";
import {
  CONTEXT_MENU_MIN_WIDTH_CLASS,
  CONTEXT_MENU_OVERLAY_Z_CLASS,
  CONTEXT_MENU_PANEL_CLASS,
  DropdownShell,
} from "../../../shared/ui/overlay";
import { TOOLBAR_BUTTON_CLASS } from "./toolbarStyles";
import type { XlsxMenuEntry, XlsxToolAction } from "./toolTypes";
import { XlsxMenuEntries } from "./XlsxContextMenu";

export function XlsxToolbarMenu({
  icon: Icon,
  label,
  showLabel = true,
  disabled,
  entries,
  onRun,
  extra,
  testId,
}: {
  icon: LucideIcon;
  label: string;
  showLabel?: boolean;
  disabled?: boolean;
  /** 打开时再算（冻结勾选、插入行数跟着当前选区走）。 */
  entries: () => XlsxMenuEntry[];
  onRun: (action: XlsxToolAction) => void;
  /** 接在菜单项后面，收到 close 关下拉（批 4 的插入图片）。 */
  extra?: (close: () => void) => ReactNode;
  testId?: string;
}) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <DropdownShell
      open={open}
      onOpenChange={setOpen}
      offset={4}
      role="menu"
      boundaryPadding={EDIT_MENU_BOUNDARY_PADDING}
      className={`${CONTEXT_MENU_PANEL_CLASS} ${CONTEXT_MENU_OVERLAY_Z_CLASS} ${CONTEXT_MENU_MIN_WIDTH_CLASS}`}
      floatingProps={testId ? { "data-testid": `${testId}-menu` } : undefined}
      trigger={({ ref, getReferenceProps }) => (
        <button
          ref={ref}
          type="button"
          title={label}
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={open}
          disabled={disabled}
          data-testid={testId}
          onMouseDown={(event) => event.preventDefault()}
          className={TOOLBAR_BUTTON_CLASS}
          {...getReferenceProps()}
        >
          <Icon size={14} />
          {showLabel ? <ToolbarLabel>{label}</ToolbarLabel> : null}
          <ChevronDown size={11} className="text-fg-subtle" />
        </button>
      )}
    >
      {open ? (
        <XlsxMenuEntries
          entries={entries()}
          onRun={(action) => {
            close();
            window.setTimeout(() => onRun(action));
          }}
          extra={extra?.(close)}
        />
      ) : null}
    </DropdownShell>
  );
}
