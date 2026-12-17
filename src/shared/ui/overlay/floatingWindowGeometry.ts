/**
 * 自由浮窗的几何计算（纯函数，可单测）：坐标一律是视口坐标（`position: fixed`）。
 *
 * 夹紧规则：
 * 1. 可用区 = 视口减去四边留白；
 * 2. 尺寸先夹在 [最小, 最大] 之间，再夹进可用区——视口比最小尺寸还小时让位于可见，
 *    保证整个窗口（尤其是标题栏和改尺寸手柄）始终在可用区里；
 * 3. 位置夹进可用区，窗口不越出任何一边。
 */

export interface FloatingWindowPoint {
  x: number;
  y: number;
}

export interface FloatingWindowSize {
  width: number;
  height: number;
}

export interface FloatingWindowInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface FloatingWindowRect {
  position: FloatingWindowPoint;
  size: FloatingWindowSize;
}

export interface FloatingWindowBounds {
  viewport: FloatingWindowSize;
  insets: FloatingWindowInsets;
  minSize: FloatingWindowSize;
  maxSize?: Partial<FloatingWindowSize>;
}

/** 当前视口尺寸（不含滚动条以外的任何东西；应用本身不滚动）。 */
export function readFloatingWindowViewport(): FloatingWindowSize {
  return { width: window.innerWidth, height: window.innerHeight };
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

/** 可用区的宽高（不会小于 0）。 */
export function floatingWindowAvailableSize({
  viewport,
  insets,
}: Pick<FloatingWindowBounds, "viewport" | "insets">): FloatingWindowSize {
  return {
    width: Math.max(0, viewport.width - insets.left - insets.right),
    height: Math.max(0, viewport.height - insets.top - insets.bottom),
  };
}

/** 尺寸夹在 [min, max] 并且不超过可用区。 */
export function clampFloatingWindowSize(
  size: FloatingWindowSize,
  bounds: FloatingWindowBounds,
): FloatingWindowSize {
  const available = floatingWindowAvailableSize(bounds);
  const clampAxis = (value: number, min: number, max: number | undefined, room: number) => {
    const upper = Math.min(max ?? Number.POSITIVE_INFINITY, room);
    const withinLimits = Math.max(min, Math.min(finiteOr(value, min), upper));
    return Math.min(withinLimits, room);
  };
  return {
    width: clampAxis(size.width, bounds.minSize.width, bounds.maxSize?.width, available.width),
    height: clampAxis(size.height, bounds.minSize.height, bounds.maxSize?.height, available.height),
  };
}

/** 位置夹进可用区（按给定尺寸）。 */
export function clampFloatingWindowPosition(
  position: FloatingWindowPoint,
  size: FloatingWindowSize,
  { viewport, insets }: Pick<FloatingWindowBounds, "viewport" | "insets">,
): FloatingWindowPoint {
  return {
    x: clampNumber(
      finiteOr(position.x, insets.left),
      insets.left,
      viewport.width - insets.right - size.width,
    ),
    y: clampNumber(
      finiteOr(position.y, insets.top),
      insets.top,
      viewport.height - insets.bottom - size.height,
    ),
  };
}

/** 整个窗口夹进可用区：先定尺寸，再按尺寸定位置。 */
export function clampFloatingWindowRect(
  rect: FloatingWindowRect,
  bounds: FloatingWindowBounds,
): FloatingWindowRect {
  const size = clampFloatingWindowSize(rect.size, bounds);
  return { size, position: clampFloatingWindowPosition(rect.position, size, bounds) };
}

/** 两个矩形是否一致（避免无变化时触发回调）。 */
export function sameFloatingWindowRect(a: FloatingWindowRect, b: FloatingWindowRect): boolean {
  return (
    a.position.x === b.position.x &&
    a.position.y === b.position.y &&
    a.size.width === b.size.width &&
    a.size.height === b.size.height
  );
}
