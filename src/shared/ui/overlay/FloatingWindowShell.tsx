import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  FLOATING_WINDOW_ATTR,
  FLOATING_WINDOW_DEFAULT_DRAG_EXCLUDE_SELECTOR,
  FLOATING_WINDOW_DEFAULT_MIN_SIZE,
  FLOATING_WINDOW_DRAG_HANDLE_ATTR,
  FLOATING_WINDOW_INTERACTION,
  FLOATING_WINDOW_INTERACTION_ATTR,
  FLOATING_WINDOW_NO_INSET,
  FLOATING_WINDOW_PRIMARY_BUTTON,
  FLOATING_WINDOW_RESIZE_HANDLE_ATTR,
  FLOATING_WINDOW_RESIZE_HANDLE_CLASS,
} from "./constants";
import {
  clampFloatingWindowPosition,
  clampFloatingWindowRect,
  clampFloatingWindowSize,
  readFloatingWindowViewport,
  type FloatingWindowBounds,
  type FloatingWindowInsets,
  type FloatingWindowPoint,
  type FloatingWindowRect,
  type FloatingWindowSize,
} from "./floatingWindowGeometry";
import { useOverlayBrowserAvoidance } from "./browserAvoidance";
import { floatingWindowZIndexForTier, useOverlayTier } from "./overlayTier";
import { OverlayPortal } from "./OverlayPortal";

export interface FloatingWindowShellProps {
  /** 视口坐标（左上角）。超出当前视口时按视口夹紧后再显示，原值不改。 */
  position: FloatingWindowPoint;
  size: FloatingWindowSize;
  /** 拖动结束时提交（拖动过程中只在本地预览，不逐帧回调）。 */
  onPositionChange: (position: FloatingWindowPoint) => void;
  /** 改尺寸结束时提交。 */
  onSizeChange: (size: FloatingWindowSize) => void;
  minSize?: FloatingWindowSize;
  maxSize?: Partial<FloatingWindowSize>;
  /** 视口四边留白（如标题栏高度），窗口不进入留白区。 */
  viewportInset?: Partial<FloatingWindowInsets>;
  /** 拖拽区里不触发拖动的元素；默认是按钮、链接与输入控件。 */
  dragExcludeSelector?: string;
  /** 是否显示右下角改尺寸手柄。 */
  resizable?: boolean;
  ariaLabel?: string;
  className?: string;
  style?: CSSProperties;
  portalRoot?: HTMLElement | null;
  children: ReactNode;
}

type Interaction = {
  kind: "drag" | "resize";
  pointerX: number;
  pointerY: number;
  origin: FloatingWindowRect;
};

/** 跟随窗口 resize 的视口尺寸。 */
function useFloatingWindowViewport(): FloatingWindowSize {
  const [viewport, setViewport] = useState(readFloatingWindowViewport);
  useEffect(() => {
    const update = () =>
      setViewport((previous) => {
        const next = readFloatingWindowViewport();
        return previous.width === next.width && previous.height === next.height ? previous : next;
      });
    // 渲染与挂上监听之间视口可能已经变过。
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return viewport;
}

/**
 * 自由浮窗壳（无样式）：portal 到 body、`position: fixed`，按视口夹紧，窗口 resize 后重新夹紧。
 *
 * 与 `OverlayShell` 的区别——它是常驻窗口而不是锚定弹层：
 * - 不因点击外部 / Esc 关闭，开合完全由调用方挂载与否决定；
 * - 不接管焦点：打开时不抢焦点，卸载时也不把焦点还给谁；
 * - 不登记 `overlayLayer` 序号：常驻窗口若占着「最上层」，之前打开的弹层就收不到 Esc；
 * - 层级取 `floatingWindowZIndexForTier`，从浮窗里打开的下拉、弹窗天然盖在它上面。
 *
 * 拖动：按在带 `FLOATING_WINDOW_DRAG_HANDLE_ATTR` 的元素上（排除 `dragExcludeSelector`）。
 * 改尺寸：右下角手柄，不小于 `minSize`（视口比它还小时让位于完整可见）。
 *
 * 原生子 WebView 永远画在主 WebView 之上：常驻期间不挂起浏览器（代价太大），
 * 只在拖动 / 改尺寸期间挂起，保证拖过浏览器区域时看得见窗口，松手即恢复。
 */
export function FloatingWindowShell({
  position,
  size,
  onPositionChange,
  onSizeChange,
  minSize = FLOATING_WINDOW_DEFAULT_MIN_SIZE,
  maxSize,
  viewportInset,
  dragExcludeSelector = FLOATING_WINDOW_DEFAULT_DRAG_EXCLUDE_SELECTOR,
  resizable = true,
  ariaLabel,
  className,
  style,
  portalRoot,
  children,
}: FloatingWindowShellProps) {
  const viewport = useFloatingWindowViewport();
  const insets: FloatingWindowInsets = { ...FLOATING_WINDOW_NO_INSET, ...viewportInset };
  const bounds: FloatingWindowBounds = { viewport, insets, minSize, maxSize };
  const committed = clampFloatingWindowRect({ position, size }, bounds);
  const [draft, setDraft] = useState<{
    kind: Interaction["kind"];
    rect: FloatingWindowRect;
  } | null>(null);
  const rect = draft?.rect ?? committed;
  const zIndex = floatingWindowZIndexForTier(useOverlayTier());

  // 指针监听挂在 window 上，回调里读最新的 props，不随每次渲染重绑。
  const latest = useRef({ position, size, bounds, onPositionChange, onSizeChange });
  latest.current = { position, size, bounds, onPositionChange, onSizeChange };
  const detachRef = useRef<(() => void) | null>(null);
  useEffect(() => () => detachRef.current?.(), []);

  const begin = useCallback(
    (kind: Interaction["kind"], event: ReactPointerEvent, origin: FloatingWindowRect) => {
      event.preventDefault();
      detachRef.current?.();
      const interaction: Interaction = {
        kind,
        pointerX: event.clientX,
        pointerY: event.clientY,
        origin,
      };
      let current = origin;
      const liveBounds = (): FloatingWindowBounds => ({
        ...latest.current.bounds,
        viewport: readFloatingWindowViewport(),
      });
      const move = (next: PointerEvent) => {
        const dx = next.clientX - interaction.pointerX;
        const dy = next.clientY - interaction.pointerY;
        current = nextRect(interaction, dx, dy, liveBounds());
        setDraft({ kind, rect: current });
      };
      const finish = () => {
        detach();
        setDraft(null);
        const { position: from, size: fromSize } = latest.current;
        if (current.position.x !== from.x || current.position.y !== from.y) {
          latest.current.onPositionChange(current.position);
        }
        if (current.size.width !== fromSize.width || current.size.height !== fromSize.height) {
          latest.current.onSizeChange(current.size);
        }
      };
      const detach = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", finish);
        window.removeEventListener("pointercancel", finish);
        detachRef.current = null;
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", finish);
      window.addEventListener("pointercancel", finish);
      detachRef.current = detach;
    },
    [],
  );

  const startDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== FLOATING_WINDOW_PRIMARY_BUTTON) return;
    const target = event.target as Element;
    const handle = target.closest(`[${FLOATING_WINDOW_DRAG_HANDLE_ATTR}]`);
    if (!handle || !event.currentTarget.contains(handle)) return;
    if (target.closest(dragExcludeSelector)) return;
    begin("drag", event, rect);
  };

  const startResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== FLOATING_WINDOW_PRIMARY_BUTTON) return;
    event.stopPropagation();
    begin("resize", event, rect);
  };

  const interaction = !draft
    ? FLOATING_WINDOW_INTERACTION.IDLE
    : draft.kind === "drag"
      ? FLOATING_WINDOW_INTERACTION.DRAGGING
      : FLOATING_WINDOW_INTERACTION.RESIZING;
  useOverlayBrowserAvoidance(draft !== null);

  return (
    <OverlayPortal root={portalRoot}>
      <div
        role="dialog"
        aria-modal="false"
        aria-label={ariaLabel}
        {...{ [FLOATING_WINDOW_ATTR]: "true", [FLOATING_WINDOW_INTERACTION_ATTR]: interaction }}
        // 与 OverlayShell 相同：合成事件会沿组件树冒到标题栏的拖窗处理器，必须标成控件。
        data-window-control="true"
        onPointerDown={startDrag}
        className={className}
        style={{
          ...style,
          position: "fixed",
          left: rect.position.x,
          top: rect.position.y,
          width: rect.size.width,
          height: rect.size.height,
          zIndex,
        }}
      >
        {children}
        {resizable ? (
          <div
            aria-hidden
            {...{ [FLOATING_WINDOW_RESIZE_HANDLE_ATTR]: "true" }}
            onPointerDown={startResize}
            className={FLOATING_WINDOW_RESIZE_HANDLE_CLASS}
          />
        ) : null}
      </div>
    </OverlayPortal>
  );
}

function nextRect(
  interaction: Interaction,
  dx: number,
  dy: number,
  bounds: FloatingWindowBounds,
): FloatingWindowRect {
  const { origin } = interaction;
  if (interaction.kind === "drag") {
    const moved = { x: origin.position.x + dx, y: origin.position.y + dy };
    return { size: origin.size, position: clampFloatingWindowPosition(moved, origin.size, bounds) };
  }
  // 右下角改尺寸：左上角不动，最大只能长到可用区的右 / 下边。
  const roomBounds: FloatingWindowBounds = {
    ...bounds,
    insets: FLOATING_WINDOW_NO_INSET,
    viewport: {
      width: bounds.viewport.width - bounds.insets.right - origin.position.x,
      height: bounds.viewport.height - bounds.insets.bottom - origin.position.y,
    },
  };
  const resized = clampFloatingWindowSize(
    { width: origin.size.width + dx, height: origin.size.height + dy },
    roomBounds,
  );
  return { position: origin.position, size: resized };
}
