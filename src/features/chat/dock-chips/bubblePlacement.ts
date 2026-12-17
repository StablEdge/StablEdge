/** 停靠胶囊泡泡的水平定位（交互说明 §5）。 */
import {
  DOCK_BUBBLE_ARROW_EDGE,
  DOCK_BUBBLE_FILL,
  DOCK_BUBBLE_WIDTH,
  DOCK_BUBBLE_WIDTH_DEFAULT,
  type DockChipKind,
} from "./constants";

export interface DockBubblePlacement {
  /** 相对停靠条左边。 */
  left: number;
  width: number;
  /** 尖角中心相对泡泡左边。 */
  arrowLeft: number;
}

function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(high, value));
}

/**
 * 泡泡按胶囊中心水平居中，夹在停靠条以内；尖角指向胶囊中心，离泡泡左右边至少 16px。
 * 配成铺满的泡泡和停靠条同宽、左边对齐；停靠条宽度还没量到时先用默认宽度。
 */
export function placeBubble(
  kind: DockChipKind,
  hostWidth: number,
  chipLeft: number,
  chipWidth: number,
): DockBubblePlacement {
  const configured = DOCK_BUBBLE_WIDTH[kind] ?? DOCK_BUBBLE_WIDTH_DEFAULT;
  const fill = configured === DOCK_BUBBLE_FILL;
  const preferred = fill ? DOCK_BUBBLE_WIDTH_DEFAULT : configured;
  const width = hostWidth > 0 ? (fill ? hostWidth : Math.min(preferred, hostWidth)) : preferred;
  const center = chipLeft + chipWidth / 2;
  const left = hostWidth > 0 ? clamp(center - width / 2, 0, hostWidth - width) : 0;
  const arrowLeft = clamp(center - left, DOCK_BUBBLE_ARROW_EDGE, width - DOCK_BUBBLE_ARROW_EDGE);
  return { left, width, arrowLeft };
}
