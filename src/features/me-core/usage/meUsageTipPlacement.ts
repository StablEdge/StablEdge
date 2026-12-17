/** 悬停提示的定位（视口坐标，配 `position: fixed`）。纯函数，便于单测。 */

export interface UsageTipBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface UsageTipSize {
  width: number;
  height: number;
}

/** top：在格子正上方，放不下就翻到下方；right：在锚点右边，底边对齐格子，放不下就翻到左边。 */
export type UsageTipPlacement = "top" | "right";

/** 提示离锚点的距离。 */
export const USAGE_TIP_GAP_PX = 8;
/** 提示离视口四边至少留这么多。 */
export const USAGE_TIP_EDGE_PX = 8;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

export function placeUsageTip(
  anchor: UsageTipBox,
  tip: UsageTipSize,
  placement: UsageTipPlacement,
  viewport: UsageTipSize,
): { left: number; top: number } {
  const edge = USAGE_TIP_EDGE_PX;
  const maxLeft = Math.max(edge, viewport.width - tip.width - edge);
  const maxTop = Math.max(edge, viewport.height - tip.height - edge);
  if (placement === "top") {
    const center = (anchor.left + anchor.right) / 2;
    const above = anchor.top - USAGE_TIP_GAP_PX - tip.height;
    const below = anchor.bottom + USAGE_TIP_GAP_PX;
    const top = above >= edge || below + tip.height > viewport.height - edge ? above : below;
    return { left: clamp(center - tip.width / 2, edge, maxLeft), top: clamp(top, edge, maxTop) };
  }
  const right = anchor.right + USAGE_TIP_GAP_PX;
  const left =
    right + tip.width <= viewport.width - edge ? right : anchor.left - USAGE_TIP_GAP_PX - tip.width;
  const top = anchor.bottom + USAGE_TIP_GAP_PX - tip.height;
  return { left: clamp(left, edge, maxLeft), top: clamp(top, edge, maxTop) };
}
