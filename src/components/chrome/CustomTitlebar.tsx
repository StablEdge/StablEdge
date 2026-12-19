import { useState, useCallback } from "react";
import { invokeCommand } from "../../platform/invoke";
import { CMD } from "../../platform/commands";
import { ICON_SLOT, SlotIcon } from "../../shared/ui/icons";
import { AppDivider } from "../../shared/ui/AppDivider";
import {
  TITLEBAR_CENTER_CELL_CLASS,
  TITLEBAR_GRID_CLASS,
  TITLEBAR_HEIGHT_CLASS,
  TITLEBAR_LEFT_CELL_CLASS,
  TITLEBAR_RIGHT_CELL_CLASS,
} from "./titlebarLayout";
import { useWindowResizeSync } from "./useWindowResizeSync";
import { RegionErrorBoundary } from "../../app/shell/RegionErrorBoundary";
import { ERROR_REGION, type ErrorRegion } from "../../app/shell/regionErrorConstants";

/**
 * 标题栏里调用方塞进来的内容各自一道静默边界（前端空值审查 A2）：它们出错只会自己消失，
 * 最小化 / 最大化 / 关闭和拖动照常可用，窗口不会变成关不掉的错误页。
 */
function TitlebarSlot({ region, children }: { region: ErrorRegion; children: React.ReactNode }) {
  return (
    <RegionErrorBoundary region={region} fallback="silent">
      {children}
    </RegionErrorBoundary>
  );
}

type TitlebarVariant = "transparent" | "solid";

interface CustomTitlebarProps {
  variant?: TitlebarVariant;
  children?: React.ReactNode;
  /** 绝对居中的标题栏内容，不参与左右两侧宽度分配。 */
  centerContent?: React.ReactNode;
  /** 渲染在系统窗口按钮（最小化 / 最大化 / 关闭）左侧的操作区。 */
  rightContent?: React.ReactNode;
  draggable?: boolean;
  onMaximizedChange?: (maximized: boolean) => void;
  /** 为 false 时隐藏最大化按钮（登录等固定尺寸窗口） */
  showMaximize?: boolean;
  /** 为 false 时双击标题栏不触发最大化（仅 solid 变体有效；transparent 默认无双击最大化） */
  allowDoubleClickMaximize?: boolean;
  /**
   * 仅 solid 变体生效：去掉底部分割线与自身背景，让标题栏与外层 chrome 融为
   * 一体（继承父容器底色）。用于主窗口"无缝顶栏 + 内嵌内容卡片"布局。
   */
  seamless?: boolean;
  /**
   * 自定义关闭按钮行为（主窗口的"最小化到托盘 / 直接退出"确认流程）。
   * 缺省时直接关闭当前窗口。
   */
  onCloseRequest?: () => void;
}

export function CustomTitlebar({
  variant = "transparent",
  children,
  centerContent,
  rightContent,
  draggable = true,
  onMaximizedChange,
  showMaximize = true,
  allowDoubleClickMaximize = true,
  seamless = false,
  onCloseRequest,
}: CustomTitlebarProps) {
  const isTransparent = variant === "transparent";
  const [isMaximized, setIsMaximized] = useState(false);

  const syncMaximized = useCallback(
    (next: boolean) => {
      setIsMaximized(next);
      onMaximizedChange?.(next);
    },
    [onMaximizedChange],
  );
  // transparent 变体没有最大化态可显示，只要缩放降载，不回查。
  useWindowResizeSync(isTransparent ? undefined : syncMaximized);

  const handleDrag = useCallback(
    async (e: React.MouseEvent) => {
      if (!draggable) return;
      const target = e.target as Element;
      if (e.button !== 0 || e.detail > 1 || target.closest("[data-window-control='true']")) return;
      e.preventDefault();
      const root = window.document.documentElement;
      root.classList.add("sd-window-dragging");
      try {
        await invokeCommand<void>(CMD.WINDOW_START_DRAGGING);
      } finally {
        root.classList.remove("sd-window-dragging");
      }
    },
    [draggable],
  );

  const handleDoubleClick = useCallback(
    async (e: React.MouseEvent) => {
      const target = e.target as Element;
      if (target.closest("[data-window-control='true']")) return;
      if (isTransparent) return;
      const next = await invokeCommand<boolean>(CMD.WINDOW_TOGGLE_MAXIMIZE).catch(
        () => isMaximized,
      );
      setIsMaximized(next);
      onMaximizedChange?.(next);
    },
    [isTransparent, isMaximized, onMaximizedChange],
  );

  const toggleMaximize = useCallback(async () => {
    if (isTransparent) {
      void invokeCommand<boolean>(CMD.WINDOW_TOGGLE_MAXIMIZE);
    } else {
      const next = await invokeCommand<boolean>(CMD.WINDOW_TOGGLE_MAXIMIZE).catch(
        () => isMaximized,
      );
      setIsMaximized(next);
      onMaximizedChange?.(next);
    }
  }, [isTransparent, isMaximized, onMaximizedChange]);

  const layoutClassName = centerContent
    ? `${TITLEBAR_GRID_CLASS} items-center`
    : "flex items-center";
  const barClassName = isTransparent
    ? `sd-system-ui relative z-[200] ${TITLEBAR_HEIGHT_CLASS} shrink-0 ${layoutClassName} select-none`
    : `sd-system-ui relative z-[200] ${TITLEBAR_HEIGHT_CLASS} shrink-0 ${layoutClassName} pl-4 select-none ${
        seamless ? "" : "border-b border-line bg-surface"
      }`;

  const controlClassName = isTransparent
    ? "w-11 h-9 flex items-center justify-center text-fg-subtle hover:bg-surface-hover/70 transition-colors"
    : "w-11 h-9 flex items-center justify-center text-fg-muted hover:bg-surface-hover transition-colors";

  const closeClassName = isTransparent
    ? "w-11 h-9 flex items-center justify-center text-fg-subtle hover:bg-titlebar-close-hover hover:text-on-accent transition-colors"
    : "w-11 h-9 flex items-center justify-center text-fg-muted hover:bg-titlebar-close-hover hover:text-on-accent transition-colors";

  const onDoubleClick = allowDoubleClickMaximize && !isTransparent ? handleDoubleClick : undefined;

  return (
    <div onMouseDown={handleDrag} onDoubleClick={onDoubleClick} className={barClassName}>
      {centerContent ? (
        <>
          <div className={TITLEBAR_LEFT_CELL_CLASS}>
            <TitlebarSlot region={ERROR_REGION.TITLEBAR_LEFT}>{children}</TitlebarSlot>
          </div>
          <div data-window-control="true" className={TITLEBAR_CENTER_CELL_CLASS}>
            <TitlebarSlot region={ERROR_REGION.TITLEBAR_CENTER}>{centerContent}</TitlebarSlot>
          </div>
        </>
      ) : (
        <TitlebarSlot region={ERROR_REGION.TITLEBAR_LEFT}>{children}</TitlebarSlot>
      )}
      <div className={centerContent ? TITLEBAR_RIGHT_CELL_CLASS : "ml-auto flex items-center"}>
        {rightContent ? (
          <>
            <div className="flex items-center">
              <TitlebarSlot region={ERROR_REGION.TITLEBAR_RIGHT}>{rightContent}</TitlebarSlot>
            </div>
            <AppDivider orientation="vertical" wrapperClassName="mx-2 flex h-7 items-center py-1" />
          </>
        ) : null}
        <button
          data-window-control="true"
          onClick={() => void invokeCommand<void>(CMD.WINDOW_MINIMIZE)}
          className={controlClassName}
        >
          <SlotIcon slot={ICON_SLOT.TITLEBAR_MINIMIZE} size={14} />
        </button>
        {showMaximize ? (
          <button
            data-window-control="true"
            onClick={() => void toggleMaximize()}
            className={controlClassName}
          >
            {!isTransparent && isMaximized ? (
              <SlotIcon slot={ICON_SLOT.TITLEBAR_RESTORE} size={12} />
            ) : (
              <SlotIcon slot={ICON_SLOT.TITLEBAR_MAXIMIZE} size={12} />
            )}
          </button>
        ) : null}
        <button
          data-window-control="true"
          onClick={() => {
            if (onCloseRequest) onCloseRequest();
            else void invokeCommand<void>(CMD.WINDOW_CLOSE);
          }}
          className={closeClassName}
        >
          <SlotIcon slot={ICON_SLOT.TITLEBAR_CLOSE} size={15} />
        </button>
      </div>
    </div>
  );
}
