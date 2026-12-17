import {
  ARROW_HEAD_ANGLE_RAD,
  ARROW_HEAD_MIN_LENGTH_PX,
  ARROW_HEAD_WIDTH_RATIO,
  SELECTION_COLOR_CSS_VAR,
  SELECTION_COLOR_FALLBACK,
  SELECTION_HANDLE_FILL,
  SELECTION_HANDLE_SCREEN_PX,
  SELECTION_PADDING_SCREEN_PX,
  SELECTION_STROKE_SCREEN_PX,
  TEXT_ESTIMATED_CHAR_WIDTH_RATIO,
  TEXT_FONT_FAMILY,
  TEXT_FONT_WEIGHT,
} from "./annotatorConstants";
import {
  shapeBounds,
  textLineHeight,
  textLines,
  type ArrowShape,
  type BoxShape,
  type MeasureText,
  type PenShape,
  type Shape,
  type TextShape,
} from "./shapes";

/** Canvas 2D 绘制。所有坐标是原图像素，调用方负责把 context 变换到显示比例。 */

export function textFont(fontSize: number): string {
  return `${TEXT_FONT_WEIGHT} ${fontSize}px ${TEXT_FONT_FAMILY}`;
}

let measureContext: CanvasRenderingContext2D | null | undefined;

function getMeasureContext(): CanvasRenderingContext2D | null {
  if (measureContext !== undefined) return measureContext;
  measureContext =
    typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  return measureContext;
}

/** 量文字宽度；没有 2D 上下文（如测试环境）时按字号估算。 */
export const measureTextWidth: MeasureText = (text, fontSize) => {
  const ctx = getMeasureContext();
  if (!ctx) return text.length * fontSize * TEXT_ESTIMATED_CHAR_WIDTH_RATIO;
  ctx.font = textFont(fontSize);
  return ctx.measureText(text).width;
};

export function arrowHeadLength(width: number): number {
  return Math.max(ARROW_HEAD_MIN_LENGTH_PX, width * ARROW_HEAD_WIDTH_RATIO);
}

function strokeSetup(ctx: CanvasRenderingContext2D, color: string, width: number) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
}

function drawBox(ctx: CanvasRenderingContext2D, s: BoxShape) {
  strokeSetup(ctx, s.stroke, s.width);
  ctx.beginPath();
  if (s.type === "rect") {
    ctx.rect(s.x, s.y, s.w, s.h);
  } else {
    ctx.ellipse(s.x + s.w / 2, s.y + s.h / 2, s.w / 2, s.h / 2, 0, 0, Math.PI * 2);
  }
  ctx.stroke();
}

function drawArrow(ctx: CanvasRenderingContext2D, s: ArrowShape) {
  strokeSetup(ctx, s.stroke, s.width);
  const angle = Math.atan2(s.y2 - s.y1, s.x2 - s.x1);
  const head = arrowHeadLength(s.width);
  ctx.beginPath();
  ctx.moveTo(s.x1, s.y1);
  ctx.lineTo(s.x2, s.y2);
  ctx.moveTo(
    s.x2 - head * Math.cos(angle - ARROW_HEAD_ANGLE_RAD),
    s.y2 - head * Math.sin(angle - ARROW_HEAD_ANGLE_RAD),
  );
  ctx.lineTo(s.x2, s.y2);
  ctx.lineTo(
    s.x2 - head * Math.cos(angle + ARROW_HEAD_ANGLE_RAD),
    s.y2 - head * Math.sin(angle + ARROW_HEAD_ANGLE_RAD),
  );
  ctx.stroke();
}

function drawPen(ctx: CanvasRenderingContext2D, s: PenShape) {
  if (s.points.length === 0) return;
  strokeSetup(ctx, s.stroke, s.width);
  ctx.beginPath();
  const [[x0, y0], ...rest] = s.points;
  ctx.moveTo(x0, y0);
  if (rest.length === 0) ctx.lineTo(x0, y0);
  for (const [x, y] of rest) ctx.lineTo(x, y);
  ctx.stroke();
}

function drawText(ctx: CanvasRenderingContext2D, s: TextShape) {
  ctx.fillStyle = s.color;
  ctx.font = textFont(s.fontSize);
  ctx.textBaseline = "top";
  const lineHeight = textLineHeight(s.fontSize);
  textLines(s.text).forEach((line, index) => {
    ctx.fillText(line, s.x, s.y + index * lineHeight);
  });
}

export function drawShape(ctx: CanvasRenderingContext2D, shape: Shape) {
  ctx.save();
  switch (shape.type) {
    case "rect":
    case "ellipse":
      drawBox(ctx, shape);
      break;
    case "arrow":
      drawArrow(ctx, shape);
      break;
    case "pen":
      drawPen(ctx, shape);
      break;
    case "text":
      drawText(ctx, shape);
      break;
  }
  ctx.restore();
}

export function drawShapes(
  ctx: CanvasRenderingContext2D,
  shapes: readonly Shape[],
  hiddenId?: string | null,
) {
  for (const shape of shapes) {
    if (shape.id !== hiddenId) drawShape(ctx, shape);
  }
}

export function resolveSelectionColor(): string {
  if (typeof document === "undefined") return SELECTION_COLOR_FALLBACK;
  const value = getComputedStyle(document.documentElement)
    .getPropertyValue(SELECTION_COLOR_CSS_VAR)
    .trim();
  return value || SELECTION_COLOR_FALLBACK;
}

/**
 * 选中框：虚线外框 + 四角手柄（只示意，不可拖拽缩放）。
 * `scale` 是显示比例，用于把屏幕像素尺寸换成原图像素。
 */
export function drawSelection(
  ctx: CanvasRenderingContext2D,
  shape: Shape,
  scale: number,
  color: string,
) {
  const b = shapeBounds(shape, measureTextWidth);
  const pad = (SELECTION_PADDING_SCREEN_PX + ("width" in shape ? shape.width / 2 : 0)) / scale;
  const x = b.x - pad;
  const y = b.y - pad;
  const w = b.w + pad * 2;
  const h = b.h + pad * 2;
  const handle = SELECTION_HANDLE_SCREEN_PX / scale;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = SELECTION_STROKE_SCREEN_PX / scale;
  ctx.setLineDash([handle / 2, handle / 2]);
  ctx.strokeRect(x, y, w, h);
  ctx.setLineDash([]);
  ctx.fillStyle = SELECTION_HANDLE_FILL;
  for (const [cx, cy] of [
    [x, y],
    [x + w, y],
    [x, y + h],
    [x + w, y + h],
  ]) {
    ctx.fillRect(cx - handle / 2, cy - handle / 2, handle, handle);
    ctx.strokeRect(cx - handle / 2, cy - handle / 2, handle, handle);
  }
  ctx.restore();
}
