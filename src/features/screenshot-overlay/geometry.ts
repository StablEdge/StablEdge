/**
 * 框选窗口的几何纯函数：坐标换算、选区归一化、手柄命中与缩放、工具条与尺寸标签摆放。
 * 选区一律是本屏物理像素整数；摆放函数吃的是 CSS 像素（由调用方先换算）。
 */

export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface Rect extends Point, Size {}

export const HANDLE_IDS = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;
export type HandleId = (typeof HANDLE_IDS)[number];

/** 手柄对应的鼠标指针样式。 */
export const HANDLE_CURSOR: Readonly<Record<HandleId, string>> = {
  nw: "nwse-resize",
  se: "nwse-resize",
  ne: "nesw-resize",
  sw: "nesw-resize",
  n: "ns-resize",
  s: "ns-resize",
  e: "ew-resize",
  w: "ew-resize",
};

/** 命中检测时角上的手柄优先：选区很小时边中点会和角挤在一起。 */
const HANDLE_HIT_ORDER: readonly HandleId[] = ["nw", "ne", "se", "sw", "n", "e", "s", "w"];

export function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(Math.max(value, min), max);
}

/** 把点夹进本屏范围并取整。 */
export function clampPoint(point: Point, bounds: Size): Point {
  return {
    x: clamp(Math.round(point.x), 0, bounds.width),
    y: clamp(Math.round(point.y), 0, bounds.height),
  };
}

/** 指针的 CSS 坐标 × 缩放 → 本屏物理像素整数（夹在屏内）。 */
export function toPhysicalPoint(
  clientX: number,
  clientY: number,
  scale: number,
  bounds: Size,
): Point {
  return clampPoint({ x: clientX * scale, y: clientY * scale }, bounds);
}

/** 两个对角点 → 左上角 + 非负宽高。 */
export function normalizeRect(a: Point, b: Point): Rect {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(b.x - a.x),
    height: Math.abs(b.y - a.y),
  };
}

export function isEmptyRect(rect: Rect): boolean {
  return rect.width <= 0 || rect.height <= 0;
}

export function pointInRect(rect: Rect, point: Point): boolean {
  return (
    point.x >= rect.x &&
    point.x <= rect.x + rect.width &&
    point.y >= rect.y &&
    point.y <= rect.y + rect.height
  );
}

export function distance(a: Point, b: Point): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/** 8 个手柄的中心点。 */
export function handlePositions(rect: Rect): Record<HandleId, Point> {
  const left = rect.x;
  const top = rect.y;
  const right = rect.x + rect.width;
  const bottom = rect.y + rect.height;
  const midX = rect.x + rect.width / 2;
  const midY = rect.y + rect.height / 2;
  return {
    nw: { x: left, y: top },
    n: { x: midX, y: top },
    ne: { x: right, y: top },
    e: { x: right, y: midY },
    se: { x: right, y: bottom },
    s: { x: midX, y: bottom },
    sw: { x: left, y: bottom },
    w: { x: left, y: midY },
  };
}

/** 点落在哪个手柄上（各轴距离都不超过 `tolerance`）；都不在时返回 null。 */
export function hitHandle(rect: Rect, point: Point, tolerance: number): HandleId | null {
  const positions = handlePositions(rect);
  for (const id of HANDLE_HIT_ORDER) {
    const center = positions[id];
    if (Math.abs(point.x - center.x) <= tolerance && Math.abs(point.y - center.y) <= tolerance) {
      return id;
    }
  }
  return null;
}

/** 拖手柄：动被拖的那条（或两条）边，拖过对边时自动翻转，结果夹在屏内。 */
export function resizeRect(rect: Rect, handle: HandleId, point: Point, bounds: Size): Rect {
  const target = clampPoint(point, bounds);
  let left = rect.x;
  let top = rect.y;
  let right = rect.x + rect.width;
  let bottom = rect.y + rect.height;
  if (handle.includes("w")) left = target.x;
  if (handle.includes("e")) right = target.x;
  if (handle.includes("n")) top = target.y;
  if (handle.includes("s")) bottom = target.y;
  return normalizeRect({ x: left, y: top }, { x: right, y: bottom });
}

/** 整体平移选区，不出屏。 */
export function moveRect(rect: Rect, dx: number, dy: number, bounds: Size): Rect {
  return {
    x: clamp(Math.round(rect.x + dx), 0, bounds.width - rect.width),
    y: clamp(Math.round(rect.y + dy), 0, bounds.height - rect.height),
    width: rect.width,
    height: rect.height,
  };
}

/** 物理像素矩形 → CSS 像素矩形。 */
export function rectToCss(rect: Rect, scale: number): Rect {
  return {
    x: rect.x / scale,
    y: rect.y / scale,
    width: rect.width / scale,
    height: rect.height / scale,
  };
}

export type ToolbarPlacement = "below" | "above" | "inside";

export interface ToolbarPosition extends Point {
  placement: ToolbarPlacement;
}

/**
 * 工具条（连同下面的颜色行，按一整块 `panel` 算）摆放，CSS 像素：
 * 右边与选区右边对齐、贴在选区下方外侧；下方放不下翻到上方外侧；再放不下放进选区内右下角。
 */
export function placeToolbar(
  selection: Rect,
  panel: Size,
  viewport: Size,
  gap: number,
): ToolbarPosition {
  const right = selection.x + selection.width;
  const bottom = selection.y + selection.height;
  const maxX = viewport.width - panel.width;
  const outsideX = clamp(right - panel.width, 0, maxX);
  if (bottom + gap + panel.height <= viewport.height) {
    return { x: outsideX, y: bottom + gap, placement: "below" };
  }
  if (selection.y - gap - panel.height >= 0) {
    return { x: outsideX, y: selection.y - gap - panel.height, placement: "above" };
  }
  return {
    x: clamp(right - gap - panel.width, 0, maxX),
    y: clamp(bottom - gap - panel.height, 0, viewport.height - panel.height),
    placement: "inside",
  };
}

/** 尺寸标签摆在选区左上角外侧；上方放不下时放进选区左上角内侧。CSS 像素。 */
export function placeSizeLabel(selection: Rect, label: Size, gap: number): Point {
  const above = selection.y - gap - label.height;
  return {
    x: Math.max(0, selection.x),
    y: above >= 0 ? above : selection.y + gap,
  };
}
