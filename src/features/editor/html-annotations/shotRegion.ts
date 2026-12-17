/**
 * 截图区域：iframe 视口里的框 → 主窗口视口里的 CSS 像素区域，并夹在 iframe 可见范围内、
 * 预留宿主裁切的外扩（B5）。点选元素、框选区域、多选外接框都走同一个入口。
 *
 * 外层若有 CSS 缩放（transform / zoom），iframe 的外接矩形与它的布局宽度不同，按两者之比
 * 换算；DPR 由宿主按 `viewportWidth` 换算，这里只管 CSS 像素。
 */
import type { ShotRegion } from "./captureShot";
import { HOST_CROP_PADDING_CSS_PX, MIN_SHOT_EDGE_CSS_PX } from "./constants";
import { boxOf, type BoxRect } from "./geometry";

/** 主窗口里的 iframe 外接宽度 / iframe 布局宽度；拿不到布局宽度（jsdom）时为 1。 */
export function frameScale(frame: {
  getBoundingClientRect(): DOMRect;
  clientWidth: number;
}): number {
  const width = frame.getBoundingClientRect().width;
  return frame.clientWidth > 0 && width > 0 ? width / frame.clientWidth : 1;
}

/** iframe 当前滚动位置（CSS 像素）；读不到按 0。 */
export function frameScroll(iframe: HTMLIFrameElement | null): { x: number; y: number } {
  try {
    const win = iframe?.contentWindow;
    return { x: win?.scrollX ?? 0, y: win?.scrollY ?? 0 };
  } catch {
    return { x: 0, y: 0 };
  }
}

/** 多个框的外接框；列表为空返回 null。 */
export function unionBox(boxes: readonly BoxRect[]): BoxRect | null {
  if (boxes.length === 0) return null;
  const left = Math.min(...boxes.map((box) => box.left));
  const top = Math.min(...boxes.map((box) => box.top));
  const right = Math.max(...boxes.map((box) => box.left + box.width));
  const bottom = Math.max(...boxes.map((box) => box.top + box.height));
  return { left, top, width: right - left, height: bottom - top };
}

/**
 * 一个轴上的截图区间：先夹到 iframe 可见范围，再往里收宿主的外扩量，使宿主外扩后
 * 恰好是「目标 + 外扩」与 iframe 的交集。目标贴边导致收没了时，留一个最小边长贴在内侧。
 * 返回 [起点, 长度]；不可见或 iframe 太小时长度为 0。
 */
export function clampShotAxis(
  start: number,
  end: number,
  frameStart: number,
  frameEnd: number,
): [number, number] {
  const pad = HOST_CROP_PADDING_CSS_PX;
  const visibleStart = Math.max(frameStart, start);
  const visibleEnd = Math.min(frameEnd, end);
  const innerStart = frameStart + pad;
  const innerEnd = frameEnd - pad;
  if (visibleEnd <= visibleStart || innerEnd - innerStart < MIN_SHOT_EDGE_CSS_PX) {
    return [visibleStart, 0];
  }
  const lo = Math.max(visibleStart, innerStart);
  const hi = Math.min(visibleEnd, innerEnd);
  if (hi - lo >= MIN_SHOT_EDGE_CSS_PX) return [lo, hi - lo];
  const edge = Math.min(lo, innerEnd - MIN_SHOT_EDGE_CSS_PX);
  return [edge, MIN_SHOT_EDGE_CSS_PX];
}

/**
 * iframe 视口坐标里的框 → 主窗口视口里的截图区域：加上 iframe 偏移、按外层缩放换算，
 * 夹到 iframe 可见范围（滚出一半时只截看得见的部分），保证宿主外扩后不截到应用界面。
 */
export function frameBoxToViewport(box: BoxRect, iframe: HTMLIFrameElement): ShotRegion {
  const frame = iframe.getBoundingClientRect();
  const scale = frameScale(iframe);
  const [x, width] = clampShotAxis(
    frame.left + box.left * scale,
    frame.left + (box.left + box.width) * scale,
    frame.left,
    frame.right,
  );
  const [y, height] = clampShotAxis(
    frame.top + box.top * scale,
    frame.top + (box.top + box.height) * scale,
    frame.top,
    frame.bottom,
  );
  return width > 0 && height > 0 ? { x, y, width, height } : { x, y, width: 0, height: 0 };
}

/** 元素的截图区域。 */
export function viewportRegion(element: Element, iframe: HTMLIFrameElement): ShotRegion {
  return frameBoxToViewport(boxOf(element), iframe);
}
