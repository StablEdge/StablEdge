/**
 * 标注绘制：预览画布和导出画布共用这一套函数。
 *
 * 两边都按物理像素画、用同一份标注数据：预览画布铺满整块屏（origin = 0,0），导出画布只有
 * 选区那么大（origin = 选区左上角）。裁剪到选区，画出框外的部分不显示也不导出。
 */
import type {
  Annotation,
  ArrowAnnotation,
  MosaicBoxAnnotation,
  RectAnnotation,
  TextAnnotation,
} from "./annotationModel";
import {
  ARROW_HEAD_ANGLE_RAD,
  ARROW_HEAD_LENGTH_RATIO,
  MOSAIC_BLOCK_PX,
  MOSAIC_BOX_DASH_CSS_PX,
  MOSAIC_BOX_OUTLINE_COLOR,
  MOSAIC_BOX_OUTLINE_CSS_PX,
  TEXT_FONT_STACK,
  TEXT_FONT_WEIGHT,
  TEXT_LINE_HEIGHT,
} from "./constants";
import { normalizeRect, type Point, type Rect } from "./geometry";
import {
  mosaicCells,
  mosaicRectCells,
  type MosaicCell,
  type MosaicColorCache,
  type PixelSource,
} from "./mosaic";

export interface RenderOptions {
  /** 冻结帧（马赛克取平均色用）。 */
  source: PixelSource;
  cache: MosaicColorCache;
  /** 画布左上角对应的本屏物理像素坐标。 */
  origin: Point;
  /** 只画在这个物理像素矩形（选区）里。 */
  clip: Rect;
}

/** 文字的 CSS font 串；文字输入框用同一组值，落定前后看起来一样。 */
export function textFont(fontPx: number): string {
  return `${TEXT_FONT_WEIGHT} ${fontPx}px ${TEXT_FONT_STACK}`;
}

/** 输入框里一行的上半行距：画布按字框顶对齐画时要往下挪这么多，才和输入框里的位置重合。 */
export function textTopOffset(fontPx: number): number {
  return (fontPx * (TEXT_LINE_HEIGHT - 1)) / 2;
}

function drawRect(ctx: CanvasRenderingContext2D, annotation: RectAnnotation): void {
  const rect = normalizeRect(annotation.from, annotation.to);
  ctx.strokeStyle = annotation.color;
  ctx.lineWidth = annotation.lineWidth;
  ctx.lineJoin = "round";
  ctx.strokeRect(rect.x, rect.y, rect.width, rect.height);
}

function drawArrow(ctx: CanvasRenderingContext2D, annotation: ArrowAnnotation): void {
  const { from, to, lineWidth } = annotation;
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  const head = lineWidth * ARROW_HEAD_LENGTH_RATIO;
  const wingA = {
    x: to.x - head * Math.cos(angle - ARROW_HEAD_ANGLE_RAD),
    y: to.y - head * Math.sin(angle - ARROW_HEAD_ANGLE_RAD),
  };
  const wingB = {
    x: to.x - head * Math.cos(angle + ARROW_HEAD_ANGLE_RAD),
    y: to.y - head * Math.sin(angle + ARROW_HEAD_ANGLE_RAD),
  };
  ctx.strokeStyle = annotation.color;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(to.x, to.y);
  ctx.moveTo(wingA.x, wingA.y);
  ctx.lineTo(to.x, to.y);
  ctx.lineTo(wingB.x, wingB.y);
  ctx.stroke();
}

function drawText(ctx: CanvasRenderingContext2D, annotation: TextAnnotation): void {
  ctx.font = textFont(annotation.fontPx);
  ctx.fillStyle = annotation.color;
  ctx.textBaseline = "top";
  ctx.fillText(
    annotation.text,
    annotation.at.x,
    annotation.at.y + textTopOffset(annotation.fontPx),
  );
}

function fillCells(ctx: CanvasRenderingContext2D, cells: readonly MosaicCell[]): void {
  for (const cell of cells) {
    ctx.fillStyle = cell.color;
    ctx.fillRect(cell.x, cell.y, cell.width, cell.height);
  }
}

function drawMosaicBox(
  ctx: CanvasRenderingContext2D,
  annotation: MosaicBoxAnnotation,
  options: RenderOptions,
): void {
  const rect = normalizeRect(annotation.from, annotation.to);
  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x, rect.y, rect.width, rect.height);
  ctx.clip();
  fillCells(ctx, mosaicRectCells(options.source, rect, MOSAIC_BLOCK_PX, options.cache));
  ctx.restore();
}

/**
 * 框选马赛克拖动中的虚线框（只画在预览层，不进导出）。`scale` 是本屏缩放，线宽和虚线段按它换成物理像素。
 */
export function drawMosaicBoxOutline(
  ctx: CanvasRenderingContext2D,
  annotation: MosaicBoxAnnotation,
  scale: number,
): void {
  const rect = normalizeRect(annotation.from, annotation.to);
  const dash = MOSAIC_BOX_DASH_CSS_PX * scale;
  ctx.save();
  ctx.strokeStyle = MOSAIC_BOX_OUTLINE_COLOR;
  ctx.lineWidth = Math.max(1, MOSAIC_BOX_OUTLINE_CSS_PX * scale);
  ctx.setLineDash([dash, dash]);
  ctx.strokeRect(rect.x, rect.y, rect.width, rect.height);
  ctx.restore();
}

function drawAnnotation(
  ctx: CanvasRenderingContext2D,
  annotation: Annotation,
  options: RenderOptions,
): void {
  switch (annotation.kind) {
    case "rect":
      drawRect(ctx, annotation);
      return;
    case "arrow":
      drawArrow(ctx, annotation);
      return;
    case "text":
      drawText(ctx, annotation);
      return;
    case "mosaic":
      fillCells(
        ctx,
        mosaicCells(
          options.source,
          annotation.points,
          annotation.brush,
          MOSAIC_BLOCK_PX,
          options.cache,
        ),
      );
      return;
    case "mosaic-box":
      drawMosaicBox(ctx, annotation, options);
      return;
  }
}

/** 按顺序把标注画到 `ctx` 上（后画的盖住先画的），裁剪到 `options.clip`。 */
export function renderAnnotations(
  ctx: CanvasRenderingContext2D,
  items: readonly Annotation[],
  options: RenderOptions,
): void {
  if (items.length === 0) return;
  const { origin, clip } = options;
  ctx.save();
  ctx.translate(-origin.x, -origin.y);
  ctx.beginPath();
  ctx.rect(clip.x, clip.y, clip.width, clip.height);
  ctx.clip();
  for (const annotation of items) drawAnnotation(ctx, annotation, options);
  ctx.restore();
}
