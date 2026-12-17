/**
 * 选区浮条的摆放（对话区、Markdown 预览与 Office 编辑器共用）：默认在选区下方，下方放不下时
 * 翻到上方，上下都放不下时夹在窗口里（上下各留 SELECTION_BAR_EDGE_MARGIN）；水平居中对齐选区，
 * 给了浮条实际宽度和容器时，再把浮条整条夹在容器（与窗口的交集）里，选区贴着左右边时
 * 浮条整条往里移、不出界。宽度要量按内容撑开的实际宽度（浮条自带 w-max），否则靠近右边时
 * fixed 元素会被「视口宽 − left」压窄、按钮文字折行，量到的也是被压窄后的宽度。
 */
import type { SelectionRect } from "./selectionToolbarTypes";

/** 浮条与选区的间距，以及下方放不下时翻到上方要预留的高度。 */
export const SELECTION_BAR_GAP = 6;
export const SELECTION_BAR_HEIGHT = 44;
/** 夹边时浮条与容器左右边、窗口上下边留的空。 */
export const SELECTION_BAR_EDGE_MARGIN = 8;

const SCROLLABLE_OVERFLOW = new Set(["auto", "scroll"]);

export interface SelectionBarPlacement {
  top: number;
  /** 浮条水平中心（浮条自带 -translate-x-1/2）。 */
  left: number;
  /** 翻到了选区上方：更高的面板（写备注）要改从这条线往上长。 */
  above: boolean;
}

/** 浮条可以占的水平范围（视口坐标）。 */
export interface SelectionBarBounds {
  left: number;
  right: number;
}

/** 夹边要用的：浮条实际宽度（没量到时为 0，不夹）、可占范围，以及可选的实际高度。 */
export interface SelectionBarFit {
  width: number;
  bounds: SelectionBarBounds;
  /** 浮条实际高度；不给或为 0 时按 SELECTION_BAR_HEIGHT 算。 */
  height?: number;
}

/** 容器与窗口的水平交集；没有容器或交集为空时用整个窗口。 */
export function selectionBarBounds(container: Element | null): SelectionBarBounds {
  const viewport = { left: 0, right: window.innerWidth };
  if (!container) return viewport;
  const rect = container.getBoundingClientRect();
  const left = Math.max(rect.left, viewport.left);
  const right = Math.min(rect.right, viewport.right);
  return right > left ? { left, right } : viewport;
}

/** 最近的会滚动的祖先（含自己）；都不滚动时返回 null（按窗口夹）。 */
export function scrollContainerOf(element: Element | null): Element | null {
  for (let node = element; node; node = node.parentElement) {
    const style = window.getComputedStyle(node);
    if (SCROLLABLE_OVERFLOW.has(style.overflowY) || SCROLLABLE_OVERFLOW.has(style.overflowX)) {
      return node;
    }
  }
  return null;
}

/**
 * 把浮条中心夹进范围，让宽 `width` 的浮条整条落在里面（两边各留 SELECTION_BAR_EDGE_MARGIN）；
 * 范围比浮条还窄时放在范围正中。宽度没量到（≤0）时原样返回。
 */
export function clampSelectionBarCenter(
  center: number,
  width: number,
  bounds: SelectionBarBounds,
): number {
  if (width <= 0) return center;
  const half = width / 2;
  const min = bounds.left + SELECTION_BAR_EDGE_MARGIN + half;
  const max = bounds.right - SELECTION_BAR_EDGE_MARGIN - half;
  if (min > max) return (bounds.left + bounds.right) / 2;
  return Math.min(max, Math.max(min, center));
}

export function placeSelectionBar(
  rect: SelectionRect,
  fit?: SelectionBarFit,
): SelectionBarPlacement {
  const height = fit?.height && fit.height > 0 ? fit.height : SELECTION_BAR_HEIGHT;
  const minTop = SELECTION_BAR_EDGE_MARGIN;
  const maxTop = Math.max(minTop, window.innerHeight - SELECTION_BAR_EDGE_MARGIN - height);
  const below = rect.bottom + SELECTION_BAR_GAP;
  const overTop = rect.top - SELECTION_BAR_GAP - height;
  // 下方放不下就翻上去；上方也放不下时去空间大的一侧，再夹进窗口。
  const above =
    below > maxTop && (overTop >= minTop || rect.top > window.innerHeight - rect.bottom);
  const top = Math.min(maxTop, Math.max(minTop, above ? overTop : below));
  const center = rect.left + (rect.right - rect.left) / 2;
  const left = fit ? clampSelectionBarCenter(center, fit.width, fit.bounds) : center;
  return { top, left, above };
}
