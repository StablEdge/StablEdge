/**
 * Word Ctrl+滚轮缩放的纯函数（11-23 ⑦）：滚轮累计成档数、按档走比例、以指针为中心的滚动位置。
 * 累计的思路同 Excel Canvas 的 accumulateWheel（office-xlsx/polish/zoomSteps.ts），常量各管各的。
 */
import {
  DOCX_WHEEL_DELTA_MODE_LINE,
  DOCX_WHEEL_DELTA_MODE_PAGE,
  DOCX_WHEEL_LINE_PX,
  DOCX_WHEEL_PAGE_PX,
  DOCX_ZOOM_MAX,
  DOCX_ZOOM_MIN,
  DOCX_ZOOM_PRECISION,
  DOCX_ZOOM_STEP,
  DOCX_ZOOM_WHEEL_PX_PER_STEP,
} from "../constants";

export function docxWheelDeltaPx(deltaY: number, deltaMode: number): number {
  if (deltaMode === DOCX_WHEEL_DELTA_MODE_LINE) return deltaY * DOCX_WHEEL_LINE_PX;
  if (deltaMode === DOCX_WHEEL_DELTA_MODE_PAGE) return deltaY * DOCX_WHEEL_PAGE_PX;
  return deltaY;
}

/**
 * 每满 DOCX_ZOOM_WHEEL_PX_PER_STEP 像素走一档，deltaY < 0（向上滚）= 放大。返回档数（正数放大）和
 * 剩下的累计量，调用方存着下次再传进来；换方向时清掉旧的累计。
 */
export function accumulateDocxWheel(
  pending: number,
  deltaY: number,
  deltaMode: number,
): { steps: number; pending: number } {
  const delta = -docxWheelDeltaPx(deltaY, deltaMode);
  const base = pending !== 0 && Math.sign(pending) !== Math.sign(delta) ? 0 : pending;
  const total = base + delta;
  // + 0 把 Math.trunc 得到的 -0 归一成 0
  const steps = Math.trunc(total / DOCX_ZOOM_WHEEL_PX_PER_STEP) + 0;
  return { steps, pending: total - steps * DOCX_ZOOM_WHEEL_PX_PER_STEP };
}

/** 走 steps 档（每档 DOCX_ZOOM_STEP），夹到 DOCX_ZOOM_MIN～MAX，保留到百分之一。 */
export function stepDocxZoom(zoom: number, steps: number): number {
  const next = Math.min(DOCX_ZOOM_MAX, Math.max(DOCX_ZOOM_MIN, zoom + steps * DOCX_ZOOM_STEP));
  return Math.round(next * DOCX_ZOOM_PRECISION) / DOCX_ZOOM_PRECISION;
}

export type DocxZoomAnchorInput = {
  oldZoom: number;
  newZoom: number;
  scrollLeft: number;
  scrollTop: number;
  /** 指针相对滚动容器左上角的 CSS 像素。 */
  pointerX: number;
  pointerY: number;
};

/**
 * 以指针为中心：指针下的那一点缩放前后停在同一屏幕位置。页面按比例缩放，页间距和外边距不缩放，
 * 差几个像素可以忽略。结果不小于 0，上限交给浏览器夹。
 */
export function anchoredDocxScroll(input: DocxZoomAnchorInput): { left: number; top: number } {
  const ratio = input.newZoom / input.oldZoom;
  return {
    left: Math.max(0, (input.scrollLeft + input.pointerX) * ratio - input.pointerX),
    top: Math.max(0, (input.scrollTop + input.pointerY) * ratio - input.pointerY),
  };
}
