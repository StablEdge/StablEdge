/**
 * 启动动画的布局：标志、线条画布、视频层摆在哪里。镜头不缩放，比例尺定死为一格 16 CSS 像素，
 * 视频里燕子中心那一点对到页面上标志的中心，之后不移动、不缩放（原型的 layout / tierRect / placeField）。
 */
import {
  SPLASH_CELL_CSS_PX,
  SPLASH_MARGIN_CELLS,
  SPLASH_MARK_CELLS,
  SPLASH_MARK_TOP_RATIO,
  SPLASH_SNAP_EPSILON,
  SPLASH_SNAP_SEARCH_PX,
} from "./splashConstants";
import type { SplashVideo } from "./splashVideo";

export type SplashRect = { x: number; y: number; w: number; h: number };

export type SplashLayout = {
  dpr: number;
  /** 一格的设备像素（整数）和 CSS 像素。 */
  cellDevPx: number;
  cellCss: number;
  /** 线条画布：CSS 位置尺寸，以及设备像素边长。 */
  canvas: SplashRect;
  canvasDevPx: number;
  /** 新标志 8×8 格的 CSS 位置尺寸。 */
  mark: SplashRect;
  /** 标志中心（CSS 像素）。 */
  centerX: number;
  centerY: number;
};

function isWholeDevicePixel(css: number, dpr: number): boolean {
  const dev = css * dpr;
  return Math.abs(dev - Math.round(dev)) < SPLASH_SNAP_EPSILON;
}

/** 离目标最近、乘上缩放后也是整数个设备像素的整数 CSS 像素；小数 CSS 像素在 125% 下会多出半透明一行。 */
export function snapCss(target: number, dpr: number): number {
  const base = Math.round(target);
  for (let k = 0; k <= SPLASH_SNAP_SEARCH_PX; k++) {
    if (isWholeDevicePixel(base + k, dpr)) return base + k;
    if (isWholeDevicePixel(base - k, dpr)) return base - k;
  }
  return Math.round(target * dpr) / dpr;
}

export function computeSplashLayout(viewW: number, viewH: number, dpr: number): SplashLayout {
  const safeDpr = dpr > 0 ? dpr : 1;
  const cellDevPx = Math.max(1, Math.round(SPLASH_CELL_CSS_PX * safeDpr));
  const cellCss = cellDevPx / safeDpr;
  const spanCells = SPLASH_MARK_CELLS + 2 * SPLASH_MARGIN_CELLS;
  const spanCss = spanCells * cellCss;
  const left = snapCss((viewW - spanCss) / 2, safeDpr);
  const top = snapCss(viewH * SPLASH_MARK_TOP_RATIO - spanCss / 2, safeDpr);
  const markCss = SPLASH_MARK_CELLS * cellCss;
  const markX = left + SPLASH_MARGIN_CELLS * cellCss;
  const markY = top + SPLASH_MARGIN_CELLS * cellCss;
  return {
    dpr: safeDpr,
    cellDevPx,
    cellCss,
    canvas: { x: left, y: top, w: spanCss, h: spanCss },
    canvasDevPx: spanCells * cellDevPx,
    mark: { x: markX, y: markY, w: markCss, h: markCss },
    centerX: markX + markCss / 2,
    centerY: markY + markCss / 2,
  };
}

/** 视频摆在页面上的位置：视频里（宽的一半，高的 44% 取整）那一点对到标志中心。 */
export function fieldRect(layout: SplashLayout, video: SplashVideo): SplashRect {
  return {
    x: layout.centerX - video.width / 2,
    y: layout.centerY - Math.round(SPLASH_MARK_TOP_RATIO * video.height),
    w: video.width,
    h: video.height,
  };
}

export function coversView(rect: SplashRect, viewW: number, viewH: number): boolean {
  return rect.x <= 0 && rect.y <= 0 && rect.x + rect.w >= viewW && rect.y + rect.h >= viewH;
}
