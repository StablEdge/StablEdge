/**
 * 输入框拖动调高（P-039，用户 12-14 15:4x 定，稿 composer-resize.html）：拖顶边，松手回弹到
 * 按行的非线性档位；双击恢复默认；档位记进界面偏好。这里只放纯计算，DOM 在 useComposerResize。
 *
 * 档位按「行」记：2.5 行是现在空框的高度（默认）；之后每档越跳越大；最高一档是原来「放大输入框」
 * 的上限 min(36rem, 70vh)，所以不再需要放大按钮。
 *
 * 默认档下面还有一档「一行」（第二步）：编辑区只剩一行，发送键和它同排，附件、模型、思考、截图
 * 搬到框外上沿。只有带上沿的主输入框有这一档（`allowSingle`）。
 */

import { COMPOSER_LINE_HEIGHT, COMPOSER_MIN_LINES } from "../../../components/Chat/chatInput";

/** 界面偏好键：记住的档位，值是行数（如 "6"）、"max" 或 "single"。 */
export const PREF_KEY_COMPOSER_HEIGHT_STOP = "composer.inputHeightStop";

export const COMPOSER_DEFAULT_STOP_LINES = COMPOSER_MIN_LINES;
/** 默认之后的各档行数；超过最高一档的不出现。 */
export const COMPOSER_STOP_LINES: readonly number[] = [
  COMPOSER_DEFAULT_STOP_LINES,
  4,
  6,
  9,
  13,
  18,
];
/** 最高一档：和原来放大后的上限一致。 */
export const COMPOSER_MAX_HEIGHT_CSS = "min(36rem, 70vh)";
const MAX_REM = 36;
const MAX_VH_RATIO = 0.7;
/** 拖过上下限时按这个比例跟手（橡皮筋）。 */
export const COMPOSER_RESIZE_RUBBER = 0.25;
/** 松手时按最后速度往前推这么多毫秒再找最近的档（轻甩一下能跳档）。 */
export const COMPOSER_RESIZE_FLICK_MS = 90;
/** 停住超过这么久再松手不算甩。 */
export const COMPOSER_RESIZE_FLICK_IDLE_MS = 80;

/** 一行模式：编辑区一行，工具搬到上沿。 */
export const COMPOSER_SINGLE_STOP = "single";

export type ComposerHeightStop = number | "max" | typeof COMPOSER_SINGLE_STOP;

export function composerMaxHeightPx(remPx: number, viewportHeight: number): number {
  return Math.min(MAX_REM * remPx, viewportHeight * MAX_VH_RATIO);
}

export interface ComposerStopPx {
  stop: ComposerHeightStop;
  px: number;
}

/**
 * 各档编辑区的像素高度（升序）：允许一行模式时先放一行；再放比最高一档矮的行数档，最后接上最高一档。
 */
export function composerStopHeights(
  lineHeightPx: number,
  maxPx: number,
  allowSingle = false,
): ComposerStopPx[] {
  const stops: ComposerStopPx[] = allowSingle
    ? [{ stop: COMPOSER_SINGLE_STOP, px: lineHeightPx }]
    : [];
  for (const lines of COMPOSER_STOP_LINES) {
    const px = lines * lineHeightPx;
    if (px < maxPx - lineHeightPx / 2) stops.push({ stop: lines, px });
  }
  stops.push({ stop: "max", px: maxPx });
  return stops;
}

/** 拖动中的高度：超出上下限的部分按橡皮筋比例跟手。 */
export function rubberBand(raw: number, lo: number, hi: number): number {
  if (raw < lo) return lo - (lo - raw) * COMPOSER_RESIZE_RUBBER;
  if (raw > hi) return hi + (raw - hi) * COMPOSER_RESIZE_RUBBER;
  return raw;
}

export function nearestStop(heightPx: number, stops: readonly ComposerStopPx[]): ComposerStopPx {
  let best = stops[0];
  for (const item of stops) {
    if (Math.abs(item.px - heightPx) < Math.abs(best.px - heightPx)) best = item;
  }
  return best;
}

/** 读偏好；不允许一行模式的输入框（Builder、编辑气泡等）把记住的一行当默认。 */
export function parseHeightStop(raw: string | undefined, allowSingle = false): ComposerHeightStop {
  if (raw === "max") return "max";
  if (raw === COMPOSER_SINGLE_STOP)
    return allowSingle ? COMPOSER_SINGLE_STOP : COMPOSER_DEFAULT_STOP_LINES;
  const lines = Number(raw);
  return COMPOSER_STOP_LINES.includes(lines) ? lines : COMPOSER_DEFAULT_STOP_LINES;
}

export function serializeHeightStop(stop: ComposerHeightStop): string {
  return String(stop);
}

/** 档位对应的编辑区最大高度：一行模式固定一行（多出的字在框里滚），其余都到最高一档为止。 */
export function stopMaxHeightCss(stop: ComposerHeightStop): string {
  return stop === COMPOSER_SINGLE_STOP ? `${COMPOSER_LINE_HEIGHT}em` : COMPOSER_MAX_HEIGHT_CSS;
}

/** 档位对应的编辑区最小高度：默认档交回样式类（保留主题给的高度），其余写行数或最高上限。 */
export function stopMinHeightCss(stop: ComposerHeightStop): string {
  if (stop === "max") return COMPOSER_MAX_HEIGHT_CSS;
  if (stop === COMPOSER_SINGLE_STOP) return `${COMPOSER_LINE_HEIGHT}em`;
  if (stop === COMPOSER_DEFAULT_STOP_LINES) return "";
  return `calc(${stop} * ${COMPOSER_LINE_HEIGHT}em)`;
}
