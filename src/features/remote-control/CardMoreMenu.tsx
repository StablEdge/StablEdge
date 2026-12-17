import { useState, type SyntheticEvent } from "react";
import { MoreHorizontal } from "../../shared/ui/icons";
import { DropdownShell } from "../../shared/ui/overlay/DropdownShell";
import {
  CONTEXT_MENU_DIVIDER_CLASS,
  CONTEXT_MENU_PANEL_CLASS,
  CONTEXT_MENU_MIN_WIDTH_CLASS,
  contextMenuItemClass,
} from "../../shared/ui/overlay/ContextMenuShell";

const TRIGGER_CLASS =
  "inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-chat-control text-fg-muted transition-colors hover:bg-chat-inset hover:text-fg-secondary";
const TRIGGER_ICON_SIZE = 14;
const MENU_OFFSET = 4;

export interface CardMenuItem {
  key: string;
  label: string;
  onSelect: () => void;
  /** 删除这类危险项：红字，前面自动加一条分隔线。 */
  danger?: boolean;
}

/** 卡片右上「…」：卡片本身点开详情，菜单里的点击（含经 portal 冒泡的）不能顺带打开它。 */
export function CardMoreMenu({ label, items }: { label: string; items: readonly CardMenuItem[] }) {
  const [open, setOpen] = useState(false);
  const stop = (event: SyntheticEvent) => event.stopPropagation();
  if (items.length === 0) return null;
  return (
    <span onClick={stop} onKeyDown={stop}>
      <DropdownShell
        open={open}
        onOpenChange={setOpen}
        role="menu"
        placement="bottom-end"
        offset={MENU_OFFSET}
        className={`${CONTEXT_MENU_PANEL_CLASS} ${CONTEXT_MENU_MIN_WIDTH_CLASS}`}
        trigger={({ ref, getReferenceProps }) => (
          <button
            {...getReferenceProps()}
            ref={ref}
            type="button"
            title={label}
            aria-label={label}
            aria-haspopup="menu"
            aria-expanded={open}
            className={TRIGGER_CLASS}
          >
            <MoreHorizontal size={TRIGGER_ICON_SIZE} />
          </button>
        )}
      >
        {items.map((item, index) => (
          <span key={item.key} className="contents">
            {item.danger && index > 0 && (
              <div role="separator" className={CONTEXT_MENU_DIVIDER_CLASS} />
            )}
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                item.onSelect();
              }}
              className={contextMenuItemClass({ danger: item.danger })}
            >
              {item.label}
            </button>
          </span>
        ))}
      </DropdownShell>
    </span>
  );
}
