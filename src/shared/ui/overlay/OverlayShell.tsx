import { FloatingFocusManager } from "@floating-ui/react";
import {
  useEffect,
  useMemo,
  useState,
  type AnimationEvent,
  type CSSProperties,
  type HTMLAttributes,
  type ReactNode,
  type Ref,
  type RefCallback,
} from "react";
import { useOverlayBrowserAvoidance } from "./browserAvoidance";
import { prefersReducedMotion } from "../motion/prefersReducedMotion";
import { overlayLayerProps } from "./overlayLayer";
import {
  OVERLAY_TIER,
  OverlayTierContext,
  popoverZIndexForTier,
  useOverlayTier,
} from "./overlayTier";
import { OverlayPortal } from "./OverlayPortal";
import {
  createPointerAnchor,
  useOverlayPosition,
  type PointerAnchor,
  type UseOverlayPositionOptions,
} from "./useOverlayPosition";

type OverlayPosition = ReturnType<typeof useOverlayPosition>;

export interface OverlayTriggerRenderProps {
  open: boolean;
  ref: OverlayPosition["refs"]["setReference"];
  getReferenceProps: OverlayPosition["getReferenceProps"];
}

type OverlayFloatingProps = Omit<
  HTMLAttributes<HTMLDivElement>,
  "children" | "className" | "style" | "role"
> &
  Partial<Record<`data-${string}`, string | number | boolean>>;

export interface OverlayShellProps extends Omit<
  UseOverlayPositionOptions,
  "virtualAnchor" | "triggerEnabled" | "role" | "open" | "onOpenChange"
> {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
  trigger?: (props: OverlayTriggerRenderProps) => ReactNode;
  pointerAnchor?: PointerAnchor | null;
  role?: UseOverlayPositionOptions["role"];
  className?: string;
  style?: CSSProperties;
  panelRef?: Ref<HTMLDivElement>;
  portalRoot?: HTMLElement | null;
  floatingProps?: OverlayFloatingProps;
  /** 本来就盖全屏的浮层（右键菜单）：一打开就让内置浏览器让位，不按重叠判断。 */
  fullscreen?: boolean;
}

/** trigger 已被裁掉（`hideWhenDetached`）：面板保留挂载但不可见、不接收指针。 */
const HIDDEN_PANEL_STYLE: CSSProperties = { visibility: "hidden", pointerEvents: "none" };

/** 与 index.css 里收起动画的时长一致，动画播完前兜底卸载。 */
const OVERLAY_EXIT_MS = 160;

function mergeRefs<T>(...refs: Array<Ref<T> | undefined>): RefCallback<T> {
  return (value) => {
    for (const ref of refs) {
      if (typeof ref === "function") ref(value);
      else if (ref) ref.current = value;
    }
  };
}

/** 各类非模态弹层共享的无样式 shell。 */
export function OverlayShell({
  open,
  onOpenChange,
  children,
  trigger,
  pointerAnchor,
  role = "dialog",
  className,
  style,
  panelRef,
  portalRoot,
  floatingProps,
  placement,
  strategy,
  offset,
  boundaryPadding,
  matchTriggerWidth,
  positionReference,
  hideWhenDetached,
  within,
  fullscreen = false,
}: OverlayShellProps) {
  // 收起时先留在页面上播完动画，再卸载。打开中途又关上时清掉等待中的卸载。
  const [present, setPresent] = useState(open);
  useEffect(() => {
    if (open) {
      setPresent(true);
      return;
    }
    if (!present || prefersReducedMotion()) {
      setPresent(false);
      return;
    }
    const timer = window.setTimeout(() => setPresent(false), OVERLAY_EXIT_MS);
    return () => window.clearTimeout(timer);
  }, [open, present]);

  const virtualAnchor = useMemo(
    () => (pointerAnchor ? createPointerAnchor(pointerAnchor) : null),
    [pointerAnchor],
  );
  const position = useOverlayPosition({
    open,
    onOpenChange,
    placement,
    strategy,
    offset,
    boundaryPadding,
    virtualAnchor,
    positionReference,
    triggerEnabled: Boolean(trigger),
    role,
    matchTriggerWidth,
    hideWhenDetached,
    within,
  });

  // 原生子 WebView 永远画在主 WebView 之上，DOM 弹层盖不住。下拉 / 菜单 / 级联都走本壳：
  // 面板真压到浏览器时才把浏览器换成快照（右键菜单一打开就换），避免每个调用方再点名。
  // 收起动画期间面板还盖在页面上，挂起保持到面板真正消失。
  useOverlayBrowserAvoidance(open || present, {
    overlayRef: position.refs.floating,
    fullscreen,
  });

  // 弹层虽然 portal 到 body，React 合成事件仍沿组件树冒到标题栏的拖拽 / 双击处理器
  // 上。缺这个标记时点弹层内容会被当成拖窗口：Windows 上拖拽最大化窗口会立刻还原，
  // 且拖拽夺走鼠标捕获后，弹层内按钮的 click 根本不会触发。
  const panelProps: OverlayFloatingProps = { "data-window-control": "true", ...floatingProps };
  const zIndex = popoverZIndexForTier(useOverlayTier());

  const finishExit = (event: AnimationEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || open) return;
    setPresent(false);
  };

  return (
    <>
      {trigger?.({
        open,
        ref: position.refs.setReference,
        getReferenceProps: position.getReferenceProps,
      })}
      {present ? (
        <OverlayPortal root={portalRoot}>
          <FloatingFocusManager
            context={position.context}
            modal={false}
            initialFocus={-1}
            returnFocus
          >
            <div
              {...position.getFloatingProps(panelProps)}
              ref={mergeRefs(position.refs.setFloating, panelRef)}
              {...overlayLayerProps(position.layerSeq)}
              role={role}
              data-overlay-placement={position.placement}
              data-overlay-phase={open ? "in" : "out"}
              onAnimationEnd={finishExit}
              className={`sd-overlay-pop ${className ?? ""}`}
              style={{
                // 调用方用 `z-*` 类名自定层级时让位：内联样式会盖过类名，把地址栏联想这类
                // 有意压在更高层的面板拉低。
                ...(/(^|\s)z-/.test(className ?? "") ? null : { zIndex }),
                ...position.floatingStyles,
                maxHeight: "var(--overlay-available-height)",
                ...style,
                ...(position.referenceHidden ? HIDDEN_PANEL_STYLE : null),
              }}
            >
              {/* 面板里打开的弹窗要盖住面板本身（见 overlayTier）。 */}
              <OverlayTierContext.Provider value={OVERLAY_TIER.RAISED}>
                {children}
              </OverlayTierContext.Provider>
            </div>
          </FloatingFocusManager>
        </OverlayPortal>
      ) : null}
    </>
  );
}
