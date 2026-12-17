import {
  autoUpdate,
  flip,
  hide,
  offset as floatingOffset,
  shift,
  size,
  useClick,
  useDismiss,
  useFloating,
  useInteractions,
  useRole,
  type MiddlewareState,
  type OpenChangeReason,
  type Placement,
  type Strategy,
} from "@floating-ui/react";
import { useCallback, useLayoutEffect, useMemo, type CSSProperties } from "react";
import { isInsideHigherLayer, isTopOverlayLayer, useOverlayLayerSeq } from "./overlayLayer";
import { resolveOverlayPanel, type OverlayWithin } from "./panelBoundary";

export interface OverlayVirtualAnchor {
  getBoundingClientRect: () => DOMRect;
  contextElement?: Element;
}

export interface PointerAnchor {
  x: number;
  y: number;
  contextElement?: Element;
}

export function createPointerAnchor({ x, y, contextElement }: PointerAnchor): OverlayVirtualAnchor {
  return {
    contextElement,
    getBoundingClientRect: () => new DOMRect(x, y, 0, 0),
  };
}

export interface UseOverlayPositionOptions {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  placement?: Placement;
  strategy?: Strategy;
  offset?: number;
  boundaryPadding?: number;
  virtualAnchor?: OverlayVirtualAnchor | null;
  /**
   * 定位基准元素：给出时按它摆放面板，点击开合仍绑在 trigger 上
   * （如标签组里的小 ▾ 按钮，菜单要对齐整组标签而不是按钮本身）。
   */
  positionReference?: Element | null;
  triggerEnabled?: boolean;
  role?: "dialog" | "menu" | "listbox" | "tree" | "grid" | "tooltip";
  matchTriggerWidth?: boolean;
  /**
   * trigger 被滚出 / 平移出可视区（被裁剪祖先遮住）时隐藏面板，如画布节点上的浮层。
   * 只在显式开启时挂 `hide` 中间件，默认行为不变。
   */
  hideWhenDetached?: boolean;
  /**
   * `"panel"`：定位边界取锚点所属面板（`data-overlay-panel`），宽度最多等于面板宽减两侧留白，
   * 在面板内左右平移、上下翻转；找不到面板时和不传一样取视口。见 `panelBoundary`。
   */
  within?: OverlayWithin;
}

/** 锚点所属面板；虚拟锚点（指针位置）按它的 contextElement 找。 */
function panelBoundaryOf(state: MiddlewareState): HTMLElement | undefined {
  const reference = state.elements.reference;
  const anchor = reference instanceof Element ? reference : (reference.contextElement ?? null);
  return resolveOverlayPanel(anchor) ?? undefined;
}

/**
 * Floating UI 的唯一定位入口。默认启用 portal shell 所需的 flip / shift / size /
 * autoUpdate，并把可用高度写入面板的 maxHeight 与 CSS 变量。
 */
export function useOverlayPosition({
  open,
  onOpenChange,
  placement = "bottom-start",
  strategy = "fixed",
  offset = 8,
  boundaryPadding = 10,
  virtualAnchor,
  positionReference = null,
  triggerEnabled = true,
  role = "dialog",
  matchTriggerWidth = false,
  hideWhenDetached = false,
  within,
}: UseOverlayPositionOptions) {
  const middleware = useMemo(() => {
    const inPanel = within === "panel";
    // 面板模式每次定位时再找边界：锚点可能换了、面板可能被拖宽拖窄。
    const bounded = (state: MiddlewareState) => ({
      padding: boundaryPadding,
      boundary: panelBoundaryOf(state),
    });
    return [
      floatingOffset(offset),
      inPanel ? flip(bounded) : flip({ padding: boundaryPadding }),
      inPanel ? shift(bounded) : shift({ padding: boundaryPadding }),
      size((state: MiddlewareState) => ({
        ...(inPanel ? bounded(state) : { padding: boundaryPadding }),
        apply({ availableHeight, availableWidth, rects, elements }) {
          const maxHeight = Math.max(0, availableHeight);
          const maxWidth = Math.max(0, availableWidth);
          elements.floating.style.setProperty("--overlay-available-height", `${maxHeight}px`);
          elements.floating.style.setProperty("--overlay-available-width", `${maxWidth}px`);
          // shift 开着时 availableWidth 就是面板宽减两侧留白：再宽就缩，内容换行或滚动。
          if (inPanel) elements.floating.style.maxWidth = `${maxWidth}px`;
          if (matchTriggerWidth) {
            const minWidth = inPanel
              ? Math.min(rects.reference.width, maxWidth)
              : rects.reference.width;
            elements.floating.style.minWidth = `${minWidth}px`;
          }
        },
      })),
      // 按 Floating UI 约定放在最后：要在 flip / shift 定完位后再判断。
      ...(hideWhenDetached ? [hide({ strategy: "referenceHidden" })] : []),
    ];
  }, [boundaryPadding, hideWhenDetached, matchTriggerWidth, offset, within]);

  const layerSeq = useOverlayLayerSeq(open);
  // 轻关闭只交给最上层：从面板里打开、portal 到外面的确认框 / 下拉开着时，
  // 它们里面的点击、焦点和 Esc 都不关本面板。
  const handleOpenChange = useCallback(
    (next: boolean, event?: Event, reason?: OpenChangeReason) => {
      if (!next && isSuppressedDismiss(layerSeq, event, reason)) return;
      onOpenChange(next);
    },
    [layerSeq, onOpenChange],
  );

  const floating = useFloating({
    open,
    onOpenChange: handleOpenChange,
    placement,
    strategy,
    middleware,
    // 定位用 top/left，把 transform 留给面板自身的展开收起动画。
    transform: false,
    // 关闭态不应注册 scroll/resize/observer 监听；重新打开时 Floating UI
    // 会重新挂载 reference + floating，并接管 autoUpdate 返回的清理函数。
    whileElementsMounted: open ? autoUpdate : undefined,
  });

  const virtualReference = useMemo(
    () =>
      virtualAnchor
        ? {
            contextElement: virtualAnchor.contextElement,
            getBoundingClientRect: virtualAnchor.getBoundingClientRect,
          }
        : null,
    [virtualAnchor],
  );

  useLayoutEffect(() => {
    if (virtualReference) {
      floating.refs.setPositionReference(virtualReference);
    } else if (positionReference) {
      floating.refs.setPositionReference(positionReference);
    }
  }, [floating.refs, virtualReference, positionReference]);

  const click = useClick(floating.context, {
    enabled: triggerEnabled && !virtualReference,
  });
  const dismiss = useDismiss(floating.context, {
    escapeKey: true,
    outsidePress: true,
  });
  // `useRole("listbox")` 会把原生 button trigger 改写成无 name 的 combobox；
  // shell 自己已给 panel 声明 listbox，trigger 保持调用方原有原生语义。
  const interactionRole = role === "listbox" || role === "tooltip" ? "dialog" : role;
  const roleInteraction = useRole(floating.context, { role: interactionRole });
  const interactions = useInteractions([click, dismiss, roleInteraction]);

  return {
    ...floating,
    ...interactions,
    layerSeq,
    referenceHidden: hideWhenDetached && floating.middlewareData?.hide?.referenceHidden === true,
    floatingStyles: floating.floatingStyles as CSSProperties,
  };
}

const ESCAPE_REASON: OpenChangeReason = "escape-key";
const OUTSIDE_PRESS_REASON: OpenChangeReason = "outside-press";
const FOCUS_OUT_REASON: OpenChangeReason = "focus-out";

function isSuppressedDismiss(
  layerSeq: number,
  event: Event | undefined,
  reason: OpenChangeReason | undefined,
): boolean {
  if (reason === ESCAPE_REASON) return !isTopOverlayLayer(layerSeq);
  if (reason === OUTSIDE_PRESS_REASON) return isInsideHigherLayer(event?.target, layerSeq);
  if (reason === FOCUS_OUT_REASON) {
    return isInsideHigherLayer((event as FocusEvent | undefined)?.relatedTarget, layerSeq);
  }
  return false;
}
