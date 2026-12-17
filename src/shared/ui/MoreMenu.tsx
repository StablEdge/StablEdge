import { useCallback, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ICON_SLOT, SlotIcon } from "./icons";
import { DropdownShell } from "./overlay/DropdownShell";
import {
  CONTEXT_MENU_COMPACT_WIDTH_CLASS,
  CONTEXT_MENU_PANEL_CLASS,
  contextMenuItemClass,
} from "./overlay/ContextMenuShell";
import type { UseOverlayPositionOptions } from "./overlay/useOverlayPosition";

type Placement = NonNullable<UseOverlayPositionOptions["placement"]>;

const TRIGGER_CLASS =
  "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-line-strong disabled:cursor-not-allowed disabled:opacity-50";
const TRIGGER_ICON_SIZE = 16;
const MENU_OFFSET = 4;
const DEFAULT_PLACEMENT: Placement = "bottom-end";
const ITEM_ICON_CLASS = "flex w-4 shrink-0 justify-center";
const ENABLED_ITEM_SELECTOR = '[role="menuitem"]:not([disabled])';

const KEY_ENTER = "Enter";
const KEY_SPACE = " ";
const KEY_ARROW_DOWN = "ArrowDown";
const KEY_ARROW_UP = "ArrowUp";
const KEY_HOME = "Home";
const KEY_END = "End";
const KEY_ESCAPE = "Escape";
const KEY_TAB = "Tab";
const OPEN_KEYS: ReadonlySet<string> = new Set([KEY_ENTER, KEY_SPACE, KEY_ARROW_DOWN]);

export interface MoreMenuItem {
  /** 稳定 id：作 React key 和 `data-menu-item-id`。 */
  id: string;
  label: string;
  icon?: ReactNode;
  /** 危险操作（删除等）用危险色。 */
  danger?: boolean;
  disabled?: boolean;
  /** 悬停说明（如「全部已读」的口径提示）。 */
  title?: string;
  onSelect: () => void;
}

export interface MoreMenuProps {
  /** 触发按钮的无障碍名称（文案由调用方给，本组件不带文案）。 */
  label: string;
  items: readonly MoreMenuItem[];
  /** 整个触发按钮禁用（如操作进行中）。 */
  disabled?: boolean;
  placement?: Placement;
  /** 触发按钮的 data-testid。 */
  testId?: string;
  /**
   * 外观档位：默认是右键菜单同款（带描边）；`mist` 是雾浮层里的下拉（不描边，
   * 底色 + 浮层阴影，与对话下拉 CHAT_DROPDOWN_* 同源）。
   */
  appearance?: MoreMenuAppearance;
}

export type MoreMenuAppearance = "default" | "mist";

/** 雾下拉：与 components/Chat/dropdownStyles 的 CHAT_DROPDOWN_PANEL / OPTION 同一套 token。 */
const MIST_PANEL_CLASS =
  "overflow-y-auto rounded-chat-panel bg-surface-overlay p-1 shadow-chat-pop text-caption";
const MIST_ITEM_BASE_CLASS =
  "flex w-full items-center gap-2 rounded-chat-control px-2.5 py-1.5 text-left text-caption transition-colors focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-40";
const MIST_ITEM_CLASS = `${MIST_ITEM_BASE_CLASS} text-fg-secondary hover:bg-surface-hover hover:text-fg focus-visible:bg-surface-hover`;
const MIST_DANGER_ITEM_CLASS = `${MIST_ITEM_BASE_CLASS} text-danger hover:bg-danger-soft focus-visible:bg-danger-soft`;

function itemClass(appearance: MoreMenuAppearance, danger: boolean | undefined): string {
  if (appearance === "default") return contextMenuItemClass({ danger });
  return danger ? MIST_DANGER_ITEM_CLASS : MIST_ITEM_CLASS;
}

type FocusTarget = "first" | "last";

function enabledItems(panel: HTMLElement | null): HTMLElement[] {
  return panel ? Array.from(panel.querySelectorAll<HTMLElement>(ENABLED_ITEM_SELECTOR)) : [];
}

/**
 * 通用「更多」下拉菜单：卡片 / 行尾的 … 按钮。触发按钮和菜单项的点击都不冒泡，
 * 菜单经 portal 渲染，React 事件仍会沿组件树冒到卡片上，所以外层再兜一层拦截。
 */
export function MoreMenu({
  label,
  items,
  disabled = false,
  placement = DEFAULT_PLACEMENT,
  testId,
  appearance = "default",
}: MoreMenuProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const pendingFocus = useRef<FocusTarget>("first");
  // OverlayShell 每次渲染都会重新挂 ref；只在面板新挂载时设一次初始焦点，不抢走方向键移动后的焦点。
  const focusedPanel = useRef<HTMLDivElement | null>(null);

  const focusEdge = useCallback((target: FocusTarget) => {
    const list = enabledItems(panelRef.current);
    const item = target === "first" ? list[0] : list[list.length - 1];
    item?.focus();
  }, []);

  const attachPanel = useCallback(
    (node: HTMLDivElement | null) => {
      panelRef.current = node;
      if (!node || focusedPanel.current === node) return;
      focusedPanel.current = node;
      focusEdge(pendingFocus.current);
    },
    [focusEdge],
  );

  const close = (restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  };

  const onTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!OPEN_KEYS.has(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    pendingFocus.current = "first";
    if (open) focusEdge("first");
    else setOpen(true);
  };

  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const list = enabledItems(panelRef.current);
    const active = document.activeElement;
    const current = active instanceof HTMLElement ? list.indexOf(active) : -1;
    const move = (index: number) => {
      event.preventDefault();
      list[(index + list.length) % list.length]?.focus();
    };
    if (event.key === KEY_ARROW_DOWN) move(current + 1);
    else if (event.key === KEY_ARROW_UP) move(current < 0 ? list.length - 1 : current - 1);
    else if (event.key === KEY_HOME) move(0);
    else if (event.key === KEY_END) move(list.length - 1);
    else if (event.key === KEY_ESCAPE) {
      event.preventDefault();
      close(true);
    } else if (event.key === KEY_TAB) close(false);
  };

  return (
    <span onClick={(event) => event.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <DropdownShell
        open={open}
        onOpenChange={setOpen}
        role="menu"
        placement={placement}
        offset={MENU_OFFSET}
        panelRef={attachPanel}
        className={`${appearance === "mist" ? MIST_PANEL_CLASS : CONTEXT_MENU_PANEL_CLASS} ${CONTEXT_MENU_COMPACT_WIDTH_CLASS}`}
        floatingProps={{ onKeyDown: onMenuKeyDown }}
        trigger={({ ref, getReferenceProps }) => (
          <button
            {...getReferenceProps({
              onClick: (event) => {
                event.stopPropagation();
                pendingFocus.current = "first";
              },
              onKeyDown: onTriggerKeyDown,
            })}
            ref={(node) => {
              triggerRef.current = node;
              ref(node);
            }}
            type="button"
            title={label}
            aria-label={label}
            aria-haspopup="menu"
            aria-expanded={open}
            disabled={disabled}
            data-testid={testId}
            className={TRIGGER_CLASS}
          >
            <SlotIcon slot={ICON_SLOT.MENU_MORE} size={TRIGGER_ICON_SIZE} />
          </button>
        )}
      >
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            role="menuitem"
            data-menu-item-id={item.id}
            disabled={item.disabled}
            title={item.title}
            tabIndex={-1}
            onClick={(event) => {
              event.stopPropagation();
              if (item.disabled) return;
              close(true);
              item.onSelect();
            }}
            className={itemClass(appearance, item.danger)}
          >
            {item.icon && (
              // 图标只是装饰，不进菜单项的无障碍名（名字只取 label）。
              <span className={ITEM_ICON_CLASS} aria-hidden>
                {item.icon}
              </span>
            )}
            <span className="min-w-0 flex-1 truncate">{item.label}</span>
          </button>
        ))}
      </DropdownShell>
    </span>
  );
}
