/**
 * AI 搭建浮动面板避让内嵌浏览器的几何计算（纯函数，坐标一律是视口坐标）。
 *
 * 内嵌浏览器是原生子 WebView，永远画在页面之上；面板压在它上面就会被盖住。规则（UIUX 定）：
 * 1. 还没摆过：先试默认位（视口右上、标题栏下方），再在画布可见区里依次试右上、左上、右下、左下，
 *    取第一个不和浏览器相交的位置；
 * 2. 摆过（松手、浏览器面板开关、分隔条拖动、窗口缩放后）：当前位置不相交就不动，
 *    相交则吸附到最近的不相交位置（贴在某个浏览器区域的四边外侧，或画布四角）；
 * 3. 实在找不到（浏览器占满、窗口太窄）→ `fits: false`，位置不动，由调用方挂起浏览器。
 */
import type { FloatingWindowPoint, FloatingWindowSize } from "../../../shared/ui/overlay";

/** 视口坐标下的矩形。 */
export interface AvoidBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BuilderAvoidLayout {
  /** 面板可停放区：视口去掉标题栏。 */
  area: AvoidBox;
  /** 画布可见区；拿不到时为 `null`，四角候选退回可停放区。 */
  canvas: AvoidBox | null;
  /** 内嵌浏览器所在区域（只含当前真正显示的）。 */
  obstacles: AvoidBox[];
}

export interface BuilderAvoidPlacement {
  position: FloatingWindowPoint;
  /** 是否找到了不和浏览器相交的位置。 */
  fits: boolean;
}

export interface BuilderAvoidSpacing {
  /** 四角候选离区域边缘的距离。 */
  margin: number;
  /** 贴在浏览器旁边时留的间距。 */
  gap: number;
}

/** 两个矩形是否有面积重叠（只贴边不算）。 */
export function boxesOverlap(a: AvoidBox, b: AvoidBox): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/** 两个矩形的交集；不相交返回 `null`。 */
export function intersectBoxes(a: AvoidBox, b: AvoidBox): AvoidBox | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  if (right <= x || bottom <= y) return null;
  return { x, y, width: right - x, height: bottom - y };
}

function boxAt(position: FloatingWindowPoint, size: FloatingWindowSize): AvoidBox {
  return { x: position.x, y: position.y, width: size.width, height: size.height };
}

function clampAxis(value: number, start: number, room: number, extent: number): number {
  return Math.max(start, Math.min(value, start + room - extent));
}

/** 位置夹进区域（区域比面板还小时贴左上）。 */
export function clampIntoBox(
  position: FloatingWindowPoint,
  size: FloatingWindowSize,
  area: AvoidBox,
): FloatingWindowPoint {
  return {
    x: clampAxis(position.x, area.x, area.width, size.width),
    y: clampAxis(position.y, area.y, area.height, size.height),
  };
}

function isClear(position: FloatingWindowPoint, size: FloatingWindowSize, obstacles: AvoidBox[]) {
  const box = boxAt(position, size);
  return obstacles.every((obstacle) => !boxesOverlap(box, obstacle));
}

/** 区域内的四角候选，顺序固定：右上、左上、右下、左下。 */
export function cornerCandidates(
  size: FloatingWindowSize,
  region: AvoidBox,
  margin: number,
): FloatingWindowPoint[] {
  const left = region.x + margin;
  const right = region.x + region.width - size.width - margin;
  const top = region.y + margin;
  const bottom = region.y + region.height - size.height - margin;
  return [
    { x: right, y: top },
    { x: left, y: top },
    { x: right, y: bottom },
    { x: left, y: bottom },
  ];
}

function canvasRegion(layout: BuilderAvoidLayout): AvoidBox {
  return (layout.canvas && intersectBoxes(layout.canvas, layout.area)) ?? layout.area;
}

/** 首次摆放：默认位 → 画布右上 / 左上 / 右下 / 左下，取第一个不相交的。 */
export function placeBuilderInitially(
  size: FloatingWindowSize,
  preferred: FloatingWindowPoint,
  layout: BuilderAvoidLayout,
  spacing: BuilderAvoidSpacing,
): BuilderAvoidPlacement {
  const candidates = [preferred, ...cornerCandidates(size, canvasRegion(layout), spacing.margin)];
  const clamped = candidates.map((candidate) => clampIntoBox(candidate, size, layout.area));
  const free = clamped.find((candidate) => isClear(candidate, size, layout.obstacles));
  return free ? { position: free, fits: true } : { position: clamped[0], fits: false };
}

function distanceSquared(a: FloatingWindowPoint, b: FloatingWindowPoint): number {
  return (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
}

/** 贴在每个浏览器区域四边外侧的候选（另一轴保持不动）。 */
function besideCandidates(
  current: FloatingWindowPoint,
  size: FloatingWindowSize,
  obstacles: AvoidBox[],
  gap: number,
): FloatingWindowPoint[] {
  return obstacles.flatMap((obstacle) => [
    { x: obstacle.x - size.width - gap, y: current.y },
    { x: obstacle.x + obstacle.width + gap, y: current.y },
    { x: current.x, y: obstacle.y - size.height - gap },
    { x: current.x, y: obstacle.y + obstacle.height + gap },
  ]);
}

/** 已摆过的位置：不相交就不动，相交则吸附到最近的不相交位置。 */
export function snapBuilderAwayFromBrowsers(
  position: FloatingWindowPoint,
  size: FloatingWindowSize,
  layout: BuilderAvoidLayout,
  spacing: BuilderAvoidSpacing,
): BuilderAvoidPlacement {
  const current = clampIntoBox(position, size, layout.area);
  if (isClear(current, size, layout.obstacles)) return { position: current, fits: true };
  const candidates = [
    ...besideCandidates(current, size, layout.obstacles, spacing.gap),
    ...cornerCandidates(size, canvasRegion(layout), spacing.margin),
    ...cornerCandidates(size, layout.area, spacing.margin),
  ];
  let best: FloatingWindowPoint | null = null;
  for (const candidate of candidates) {
    const clamped = clampIntoBox(candidate, size, layout.area);
    if (!isClear(clamped, size, layout.obstacles)) continue;
    if (!best || distanceSquared(clamped, current) < distanceSquared(best, current)) best = clamped;
  }
  return best ? { position: best, fits: true } : { position: current, fits: false };
}

/** 统一入口：`position === null`（没摆过）走首次摆放，否则走吸附。 */
export function resolveBuilderPlacement(
  position: FloatingWindowPoint | null,
  preferred: FloatingWindowPoint,
  size: FloatingWindowSize,
  layout: BuilderAvoidLayout,
  spacing: BuilderAvoidSpacing,
): BuilderAvoidPlacement {
  return position === null
    ? placeBuilderInitially(size, preferred, layout, spacing)
    : snapBuilderAwayFromBrowsers(position, size, layout, spacing);
}

/** 两份布局读数是否一致（用于判断浏览器区域是否已稳定、是否需要重算）。 */
export function sameAvoidLayout(a: BuilderAvoidLayout | null, b: BuilderAvoidLayout): boolean {
  if (!a) return false;
  const sameBox = (x: AvoidBox | null, y: AvoidBox | null) =>
    x === y ||
    (x !== null &&
      y !== null &&
      x.x === y.x &&
      x.y === y.y &&
      x.width === y.width &&
      x.height === y.height);
  return (
    sameBox(a.area, b.area) &&
    sameBox(a.canvas, b.canvas) &&
    a.obstacles.length === b.obstacles.length &&
    a.obstacles.every((obstacle, index) => sameBox(obstacle, b.obstacles[index]))
  );
}
