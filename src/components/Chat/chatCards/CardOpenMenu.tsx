import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { ArrowUpRight } from "../../../shared/ui/icons";
import { DropdownShell, type PointerAnchor } from "../../../shared/ui/overlay";
import { OverlayShell } from "../../../shared/ui/overlay/OverlayShell";
import { isMediaElement } from "../../../features/media/menu/mediaTarget";
import { CHAT_DROPDOWN_PANEL } from "../dropdownStyles";

const PANEL_CLASS = `min-w-[11rem] overflow-y-auto ${CHAT_DROPDOWN_PANEL}`;
const TRIGGER_CLASS =
  "shrink-0 rounded p-0.5 text-fg-subtle transition-colors hover:bg-surface-hover hover:text-info";
const TRIGGER_ICON_SIZE = 14;
const CONTEXT_MENU_OFFSET = 2;

const stopPropagation = (e: MouseEvent) => e.stopPropagation();

/**
 * 卡片右键锚点：`enabled` 为 false 时不拦截，保留系统 / 外层右键行为。
 * 拿到的 `anchor` 交给 `CardOpenMenu.contextAnchor`，菜单收起时调 `close`。
 */
export function useCardContextMenu(enabled = true) {
  const [anchor, setAnchor] = useState<PointerAnchor | null>(null);
  const onContextMenu = (e: MouseEvent) => {
    // 卡片里的图片 / 视频让位给媒体菜单：不拦截，冒泡到对话区统一右键入口。
    if (!enabled || isMediaElement(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
    setAnchor({ x: e.clientX, y: e.clientY });
  };
  return {
    anchor,
    onContextMenu: enabled ? onContextMenu : undefined,
    close: () => setAnchor(null),
  };
}

export type CardOpenMenuProps = {
  title: string;
  testId: string;
  /** 右键位置；非空即在指针处弹出与 ↗ 同一份菜单。 */
  contextAnchor?: PointerAnchor | null;
  onContextClose?: () => void;
  /** ↗ 或右键任一入口打开时触发，用于懒加载菜单数据。 */
  onOpen?: () => void;
  triggerClassName?: string;
  children: (close: () => void) => ReactNode;
};

/**
 * 工具卡尾部 ↗ 与卡片右键共用的打开菜单：两个入口渲染同一组菜单项，
 * 保证"点箭头"和"右键"能做的事完全一致。
 */
export function CardOpenMenu({
  title,
  testId,
  contextAnchor = null,
  onContextClose,
  onOpen,
  triggerClassName = "",
  children,
}: CardOpenMenuProps) {
  const [open, setOpen] = useState(false);
  const contextOpen = contextAnchor !== null;

  useEffect(() => {
    if (contextOpen) onOpen?.();
    // onOpen 每次渲染都是新函数，只在右键打开的那一刻触发一次。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contextAnchor]);

  const closeAll = () => {
    setOpen(false);
    onContextClose?.();
  };

  return (
    <>
      <DropdownShell
        within="panel"
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) {
            onContextClose?.();
            onOpen?.();
          }
        }}
        placement="bottom-end"
        className={PANEL_CLASS}
        floatingProps={{ onClick: stopPropagation }}
        trigger={({ ref, getReferenceProps }) => (
          <button
            {...getReferenceProps({ onClick: stopPropagation })}
            ref={ref}
            type="button"
            data-testid={testId}
            title={title}
            aria-haspopup="menu"
            aria-expanded={open}
            className={`${TRIGGER_CLASS} ${triggerClassName}`}
          >
            <ArrowUpRight size={TRIGGER_ICON_SIZE} />
          </button>
        )}
      >
        {children(closeAll)}
      </DropdownShell>
      <OverlayShell
        within="panel"
        open={contextOpen}
        onOpenChange={(next) => {
          if (!next) onContextClose?.();
        }}
        pointerAnchor={contextAnchor}
        placement="bottom-start"
        offset={CONTEXT_MENU_OFFSET}
        role="menu"
        className={PANEL_CLASS}
        floatingProps={{
          onClick: stopPropagation,
          onContextMenu: (e) => {
            e.preventDefault();
            e.stopPropagation();
          },
        }}
      >
        <div data-testid={`${testId}-context`}>{children(closeAll)}</div>
      </OverlayShell>
    </>
  );
}
