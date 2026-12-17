import type { ReactNode } from "react";
import {
  CONTEXT_MENU_COMPACT_WIDTH_CLASS,
  CONTEXT_MENU_DIVIDER_CLASS,
  CONTEXT_MENU_Z_CLASS,
  ContextMenuShell,
  contextMenuItemClass,
  type PointerAnchor,
} from "../../../../shared/ui/overlay";

export interface RowMenuItem {
  key: string;
  icon: ReactNode;
  label: string;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
  /** 置灰时的原因（悬停可见）。 */
  title?: string;
}

/** `null` 画一条分隔线。 */
export type RowMenuEntry = RowMenuItem | null;

/**
 * 设置 › 项目 / 已归档对话的行菜单：右键在指针处弹出，点 ⋯ 时贴在按钮下沿弹出，两处同一份菜单项。
 */
export function RowMenu({
  anchor,
  entries,
  onClose,
}: {
  anchor: PointerAnchor | null;
  entries: readonly RowMenuEntry[];
  onClose: () => void;
}) {
  if (!anchor) return null;
  return (
    <ContextMenuShell
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      pointerAnchor={anchor}
      className={`${CONTEXT_MENU_Z_CLASS} ${CONTEXT_MENU_COMPACT_WIDTH_CLASS}`}
    >
      {entries.map((entry, index) =>
        entry === null ? (
          <div key={`divider-${index}`} className={CONTEXT_MENU_DIVIDER_CLASS} />
        ) : (
          <button
            key={entry.key}
            type="button"
            role="menuitem"
            data-menu-item-id={entry.key}
            disabled={entry.disabled}
            title={entry.title}
            className={contextMenuItemClass({ danger: entry.danger })}
            onClick={() => {
              if (entry.disabled) return;
              onClose();
              // 等菜单卸载、焦点归还之后再执行，免得随后打开的确认框被抢走焦点。
              setTimeout(entry.onSelect, 0);
            }}
          >
            <span className="flex w-4 shrink-0 justify-center">{entry.icon}</span>
            {entry.label}
          </button>
        ),
      )}
    </ContextMenuShell>
  );
}
