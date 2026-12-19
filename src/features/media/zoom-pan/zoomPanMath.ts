/**
 * 图片缩放 / 平移的纯计算：编辑区 `ImagePreview` 与媒体查看器共用（经 `useZoomPan`）。
 */
import { MAX_NATURAL_ZOOM_SCALE } from "./zoomPanConstants";

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 8;
export const DEFAULT_ZOOM = 1;
export const ZOOM_BUTTON_FACTOR = 1.25;
/** 像素滚轮增量到指数缩放的灵敏度；兼容离散鼠标滚轮与高精度触控板。 */
export const ZOOM_WHEEL_SENSITIVITY = 0.001;
/**
 * macOS 专用（保护清单 §45）：触控板捏合在 WKWebView 里是每次只有几个像素的 Ctrl+滚轮，
 * 按 0.001 的灵敏度整套捏合才变一两成；带 Ctrl/Cmd 的滚轮提到 0.01，并把单次增量夹在 ±30 像素，
 * 鼠标 Cmd+滚轮一格仍约 1.35 倍。不带修饰键的滚轮缩放沿用上面的灵敏度。
 */
export const MAC_ZOOM_WHEEL_SENSITIVITY = 0.01;
export const MAC_ZOOM_WHEEL_STEP_LIMIT = 30;
/** 图片四周留白（适应窗口时扣除）。 */
export const VIEWPORT_PADDING = 32;
/** 视口向内留出的距离，避免贴边滚动条与分栏 splitter 的透明命中区重叠。 */
export const VIEWPORT_EDGE_GUTTER = 6;
export const QUARTER_TURN_DEGREES = 90;
export const FULL_TURN_DEGREES = 360;
export const PERCENT = 100;

/** `WheelEvent.deltaMode` 取值。 */
const WHEEL_DELTA_LINE = 1;
const WHEEL_DELTA_PAGE = 2;
/** 按行滚动时一行折算的像素。 */
const WHEEL_LINE_PIXELS = 16;
/** 锚点缺失时以图片中心为准。 */
const CENTER_RATIO = 0.5;

export interface Size {
  width: number;
  height: number;
}

export interface FittedSize {
  imageWidth: number;
  imageHeight: number;
  boundsWidth: number;
  boundsHeight: number;
}

/** 判断滚轮意图所需的事件字段（DOM `WheelEvent` 的子集）。 */
export interface WheelInput {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
}

/** 一次滚轮落在图片画布上要做的事：以光标为锚点缩放，或平移画布（像素）。 */
export type WheelAction =
  | { kind: "zoom"; pixelDelta: number }
  | { kind: "pan"; dx: number; dy: number }
  | { kind: "none" };

const NO_WHEEL_ACTION: WheelAction = { kind: "none" };

export function clampZoom(value: number, max = MAX_ZOOM): number {
  return Math.min(max, Math.max(MIN_ZOOM, value));
}

/** 放大上限：不低于 `MAX_ZOOM`，并保证能放到原图 `MAX_NATURAL_ZOOM_SCALE` 倍；尺寸未知时取 `MAX_ZOOM`。 */
export function maxZoomForFit(fit: number | null): number {
  return fit && fit > 0 ? Math.max(MAX_ZOOM, MAX_NATURAL_ZOOM_SCALE / fit) : MAX_ZOOM;
}

export function normalizeRotation(current: number, delta: number): number {
  return (current + delta + FULL_TURN_DEGREES) % FULL_TURN_DEGREES;
}

export function zoomPercent(zoom: number): number {
  return Math.round(zoom * PERCENT);
}

/** 视口可用尺寸（扣掉两侧边距，不为负）。 */
export function innerViewportSize(frame: Size): Size {
  return {
    width: Math.max(0, frame.width - VIEWPORT_EDGE_GUTTER * 2),
    height: Math.max(0, frame.height - VIEWPORT_EDGE_GUTTER * 2),
  };
}

function rotatedSize(natural: Size, rotation: number): Size {
  const quarterTurn = Math.abs(rotation / QUARTER_TURN_DEGREES) % 2 === 1;
  return quarterTurn ? { width: natural.height, height: natural.width } : natural;
}

/** 适应窗口的比例（不放大超过原尺寸）；图片尺寸未知时为 null。 */
export function fitScale(natural: Size, viewport: Size, rotation: number): number | null {
  if (!natural.width || !natural.height) return null;
  const availableWidth = Math.max(1, viewport.width - VIEWPORT_PADDING);
  const availableHeight = Math.max(1, viewport.height - VIEWPORT_PADDING);
  const rotated = rotatedSize(natural, rotation);
  return Math.min(1, availableWidth / rotated.width, availableHeight / rotated.height);
}

/** 适应窗口（不放大超过原尺寸）后再乘缩放的图片尺寸；旋转 90° 时宽高互换。 */
export function computeFittedSize(
  natural: Size,
  viewport: Size,
  rotation: number,
  zoom: number,
): FittedSize | null {
  const fit = fitScale(natural, viewport, rotation);
  if (fit === null) return null;
  const { width: rotatedWidth, height: rotatedHeight } = rotatedSize(natural, rotation);
  return {
    imageWidth: Math.max(1, natural.width * fit * zoom),
    imageHeight: Math.max(1, natural.height * fit * zoom),
    boundsWidth: Math.max(1, rotatedWidth * fit * zoom),
    boundsHeight: Math.max(1, rotatedHeight * fit * zoom),
  };
}

/** 滚轮增量统一折算成像素（按页滚动时乘该方向的页长）。 */
export function wheelPixelDelta(delta: number, deltaMode: number, pageLength: number): number {
  if (deltaMode === WHEEL_DELTA_LINE) return delta * WHEEL_LINE_PIXELS;
  if (deltaMode === WHEEL_DELTA_PAGE) return delta * pageLength;
  return delta;
}

/**
 * 滚轮意图：纵向滚轮直接缩放（带不带 Ctrl/Cmd 都一样，触控板捏合自带 ctrlKey）；
 * 横向为主的滑动（触控板左右划）与 Shift + 滚轮横向平移。
 * Windows 上鼠标滚轮与触控板都报像素增量，按增量大小猜设备不可靠，所以按方向区分。
 */
export function resolveWheelAction(input: WheelInput, page: Size): WheelAction {
  const dx = wheelPixelDelta(input.deltaX, input.deltaMode, page.width);
  const dy = wheelPixelDelta(input.deltaY, input.deltaMode, page.height);
  const zoom = (pixelDelta: number): WheelAction =>
    pixelDelta === 0 ? NO_WHEEL_ACTION : { kind: "zoom", pixelDelta };
  if (input.ctrlKey || input.metaKey) return zoom(dy);
  if (input.shiftKey) {
    const horizontal = dx !== 0 ? dx : dy;
    return horizontal === 0 ? NO_WHEEL_ACTION : { kind: "pan", dx: horizontal, dy: 0 };
  }
  if (Math.abs(dx) > Math.abs(dy)) return { kind: "pan", dx, dy: 0 };
  return zoom(dy);
}

/** 图片（含四周留白）是否超出视口、可以拖动平移；与 `ZoomPanCanvas` 内容层尺寸同一算法。 */
export function isPannable(fitted: FittedSize | null, viewport: Size): boolean {
  // 视口还没量到尺寸时一律不算，免得第一帧就显示可拖动的光标。
  if (!fitted || !viewport.width || !viewport.height) return false;
  return (
    fitted.boundsWidth + VIEWPORT_PADDING > viewport.width ||
    fitted.boundsHeight + VIEWPORT_PADDING > viewport.height
  );
}

/** 滚轮缩放后的倍率（指数曲线，夹在上下限内）。 */
export function nextWheelZoom(current: number, pixelDelta: number, max = MAX_ZOOM): number {
  return clampZoom(current * Math.exp(-pixelDelta * ZOOM_WHEEL_SENSITIVITY), max);
}

/** macOS 的 Cmd/Ctrl+滚轮（含捏合合成的 Ctrl+滚轮）缩放：灵敏度更高、单次增量有上限（§45）。 */
export function nextMacWheelZoom(current: number, pixelDelta: number, max = MAX_ZOOM): number {
  const step = Math.max(
    -MAC_ZOOM_WHEEL_STEP_LIMIT,
    Math.min(MAC_ZOOM_WHEEL_STEP_LIMIT, pixelDelta),
  );
  return clampZoom(current * Math.exp(-step * MAC_ZOOM_WHEEL_SENSITIVITY), max);
}

/** 指针在图片内的相对位置（0–1）；图片尺寸为 0 时取中心。 */
export function anchorRatio(client: number, start: number, length: number): number {
  return length ? (client - start) / length : CENTER_RATIO;
}
