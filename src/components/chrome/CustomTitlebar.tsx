import { useState, useCallback, useEffect } from "react";
import { invokeCommand } from "../../platform/invoke";
import { CMD } from "../../platform/commands";
import { isMacOS } from "../../platform/os";
import { isWindowFullscreen, onWindowResized } from "../../platform/windowChrome";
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

/**
 * macOS 原生交通灯按钮（红/黄/绿）占据窗口左上角，需在标题栏左侧预留水平
 * 空间，避免 logo / 标题等左对齐内容与系统按钮重叠。这是系统控件的固定几何尺寸，
 * 不随皮肤变化，用内联样式（不走 Tailwind 任意像素类，见 docs/皮肤常量化方案.md）。
 */
const MACOS_TRAFFIC_LIGHT_RESERVE_PX = 72;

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
   * 子内容（logo / 标题等）的水平对齐：`start`（默认，靠左）或 `end`（靠右）。
   *
   * `end` 仅在 macOS（使用系统原生交通灯按钮、标题栏右侧无自绘控制按钮）时生效：
   * 此时左上角是原生红/黄/绿按钮，把内容靠右可避免与之拥挤。其它平台（右侧有
   * 自绘最小化 / 最大化 / 关闭按钮）忽略该值、始终靠左，避免内容与控制按钮重叠。
   */
  alignChildren?: "start" | "end";
  /**
   * 自定义关闭按钮行为（主窗口的"最小化到托盘 / 直接退出"确认流程）。
   * 缺省时直接关闭当前窗口。macOS 使用系统原生交通灯关闭，该回调不生效——
   * 主窗口的关闭确认在 macOS 侧由 Rust 的窗口关闭事件拦截处理。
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
  alignChildren = "start",
  onCloseRequest,
}: CustomTitlebarProps) {
  const isTransparent = variant === "transparent";
  // macOS 下窗口控制交由系统原生交通灯按钮，隐藏自绘的最小化 / 最大化 / 关闭。
  const useNativeControls = isMacOS();
  // 内容靠右仅在 macOS 生效（右侧无自绘按钮）；靠右时无需再为交通灯预留左侧空位。
  const alignChildrenEnd = useNativeControls && alignChildren === "end";
  const [isMaximized, setIsMaximized] = useState(false);
  // macOS 原生全屏时系统会隐藏左上角交通灯，此时不应再为其预留左侧空位（否则
  // logo 旁会留一段空白）；退出全屏交通灯回归再恢复占位。仅 macOS 需要跟踪。
  const [isFullscreen, setIsFullscreen] = useState(false);

  const syncMaximized = useCallback(
    (next: boolean) => {
      setIsMaximized(next);
      onMaximizedChange?.(next);
    },
    [onMaximizedChange],
  );
  // transparent 变体没有最大化态可显示，只要缩放降载，不回查。
  useWindowResizeSync(isTransparent ? undefined : syncMaximized);

  // macOS：跟踪原生全屏态以联动交通灯占位。进入/退出全屏都会触发 resize 事件，
  // 借此重查 `isFullscreen`。非 macOS 无交通灯占位，无需订阅。
  useEffect(() => {
    if (!useNativeControls) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    const sync = () => {
      void isWindowFullscreen().then((fs) => {
        if (!disposed) setIsFullscreen(fs);
      });
    };
    sync();
    void onWindowResized(sync).then((un) => {
      if (disposed) un();
      else unlisten = un;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [useNativeControls]);

  const handleDrag = useCallback(
    async (e: React.MouseEvent) => {
      if (!draggable) return;
      const target = e.target as Element;
      if (e.button !== 0 || e.detail > 1 || target.closest("[data-window-control='true']")) return;
      e.preventDefault();
      await invokeCommand<void>(CMD.WINDOW_START_DRAGGING);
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

  const trafficLightReserve =
    useNativeControls && !alignChildrenEnd && !isFullscreen ? (
      <div
        className="shrink-0"
        style={{ width: MACOS_TRAFFIC_LIGHT_RESERVE_PX }}
        aria-hidden="true"
      />
    ) : null;

  const onDoubleClick = allowDoubleClickMaximize && !isTransparent ? handleDoubleClick : undefined;

  return (
    <div onMouseDown={handleDrag} onDoubleClick={onDoubleClick} className={barClassName}>
      {centerContent ? (
        <>
          <div className={TITLEBAR_LEFT_CELL_CLASS}>
            {trafficLightReserve}
            <TitlebarSlot region={ERROR_REGION.TITLEBAR_LEFT}>{children}</TitlebarSlot>
          </div>
          <div data-window-control="true" className={TITLEBAR_CENTER_CELL_CLASS}>
            <TitlebarSlot region={ERROR_REGION.TITLEBAR_CENTER}>{centerContent}</TitlebarSlot>
          </div>
        </>
      ) : (
        <>
          {trafficLightReserve}
          {alignChildrenEnd ? (
            <div className="flex items-center ml-auto min-w-0">
              <TitlebarSlot region={ERROR_REGION.TITLEBAR_LEFT}>{children}</TitlebarSlot>
            </div>
          ) : (
            <TitlebarSlot region={ERROR_REGION.TITLEBAR_LEFT}>{children}</TitlebarSlot>
          )}
        </>
      )}
      {useNativeControls ? (
        // macOS：窗口控制交给原生交通灯，不画最小化 / 最大化 / 关闭；但仍渲染
        // rightContent（应用级操作区，非窗口控制）。三段布局下右列必须占位，
        // 否则中间列会落到最右。
        centerContent ? (
          <div className={`${TITLEBAR_RIGHT_CELL_CLASS} pr-2`}>
            <TitlebarSlot region={ERROR_REGION.TITLEBAR_RIGHT}>{rightContent}</TitlebarSlot>
          </div>
        ) : rightContent ? (
          <div className={`flex items-center ${alignChildrenEnd ? "" : "ml-auto"}`}>
            <TitlebarSlot region={ERROR_REGION.TITLEBAR_RIGHT}>{rightContent}</TitlebarSlot>
          </div>
        ) : null
      ) : (
        <div className={centerContent ? TITLEBAR_RIGHT_CELL_CLASS : "ml-auto flex items-center"}>
          {rightContent ? (
            <>
              <div className="flex items-center">
                <TitlebarSlot region={ERROR_REGION.TITLEBAR_RIGHT}>{rightContent}</TitlebarSlot>
              </div>
              <AppDivider
                orientation="vertical"
                wrapperClassName="mx-2 flex h-7 items-center py-1"
              />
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
      )}
    </div>
  );
}
