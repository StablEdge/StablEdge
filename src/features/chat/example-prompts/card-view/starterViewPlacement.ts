/**
 * 查看浮层的位置与尺寸（纯函数）：
 * - 尺寸取卡片声明的 size，先夹到契约上下限，再夹到主窗口减去四边留白以内；
 * - 优先锚在卡片上方、水平对齐卡片中线；上方放不下时在主窗口内居中；
 * - 无论哪种都不超出主窗口，四边至少留 {@link STARTER_VIEW_EDGE_GAP_PX}。
 */
import {
  STARTER_VIEW_ANCHOR_GAP_PX,
  STARTER_VIEW_DEFAULT_HEIGHT,
  STARTER_VIEW_DEFAULT_WIDTH,
  STARTER_VIEW_EDGE_GAP_PX,
  STARTER_VIEW_MAX_HEIGHT,
  STARTER_VIEW_MAX_WIDTH,
  STARTER_VIEW_MIN_HEIGHT,
  STARTER_VIEW_MIN_WIDTH,
} from "./starterViewConstants";

export interface StarterViewSize {
  width: number;
  height: number;
}

/** 锚点矩形（取 getBoundingClientRect 的这几项）。 */
export interface StarterViewAnchorRect {
  left: number;
  top: number;
  width: number;
}

export const STARTER_VIEW_PLACEMENT_MODE = {
  ABOVE: "above",
  CENTER: "center",
} as const;

export type StarterViewPlacementMode =
  (typeof STARTER_VIEW_PLACEMENT_MODE)[keyof typeof STARTER_VIEW_PLACEMENT_MODE];

export interface StarterViewPlacement extends StarterViewSize {
  left: number;
  top: number;
  mode: StarterViewPlacementMode;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function finiteOr(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** 声明尺寸 → 实际尺寸：先夹契约上下限，再按窗口收窄（窗口太小时可以小于下限，但不出窗口）。 */
export function clampStarterViewSize(
  declared: Partial<StarterViewSize> | null | undefined,
  viewport: StarterViewSize,
): StarterViewSize {
  const width = clamp(
    finiteOr(declared?.width, STARTER_VIEW_DEFAULT_WIDTH),
    STARTER_VIEW_MIN_WIDTH,
    STARTER_VIEW_MAX_WIDTH,
  );
  const height = clamp(
    finiteOr(declared?.height, STARTER_VIEW_DEFAULT_HEIGHT),
    STARTER_VIEW_MIN_HEIGHT,
    STARTER_VIEW_MAX_HEIGHT,
  );
  const roomWidth = Math.max(0, viewport.width - STARTER_VIEW_EDGE_GAP_PX * 2);
  const roomHeight = Math.max(0, viewport.height - STARTER_VIEW_EDGE_GAP_PX * 2);
  return { width: Math.min(width, roomWidth), height: Math.min(height, roomHeight) };
}

export function placeStarterView(
  anchor: StarterViewAnchorRect,
  declared: Partial<StarterViewSize> | null | undefined,
  viewport: StarterViewSize,
): StarterViewPlacement {
  const size = clampStarterViewSize(declared, viewport);
  const maxLeft = viewport.width - STARTER_VIEW_EDGE_GAP_PX - size.width;
  const maxTop = viewport.height - STARTER_VIEW_EDGE_GAP_PX - size.height;
  const aboveTop = anchor.top - STARTER_VIEW_ANCHOR_GAP_PX - size.height;
  if (aboveTop >= STARTER_VIEW_EDGE_GAP_PX) {
    const centered = anchor.left + anchor.width / 2 - size.width / 2;
    return {
      ...size,
      left: clamp(centered, STARTER_VIEW_EDGE_GAP_PX, Math.max(STARTER_VIEW_EDGE_GAP_PX, maxLeft)),
      top: Math.min(aboveTop, Math.max(STARTER_VIEW_EDGE_GAP_PX, maxTop)),
      mode: STARTER_VIEW_PLACEMENT_MODE.ABOVE,
    };
  }
  return {
    ...size,
    left: Math.max(STARTER_VIEW_EDGE_GAP_PX, (viewport.width - size.width) / 2),
    top: Math.max(STARTER_VIEW_EDGE_GAP_PX, (viewport.height - size.height) / 2),
    mode: STARTER_VIEW_PLACEMENT_MODE.CENTER,
  };
}
