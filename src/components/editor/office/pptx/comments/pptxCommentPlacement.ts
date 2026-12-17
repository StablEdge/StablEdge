/**
 * 新批注放在哪（相对幻灯片左上角的 EMU），规则见设计 §3：
 * 选中了对象 → 对象左上角往右上偏一点；什么都没选 → 幻灯片左上角；同一位置已有标记就依次错开。
 */
import type { PptxSlide } from "../model/pptxModel";
import {
  PPTX_COMMENT_MARKER_OFFSET_EMU,
  PPTX_COMMENT_STACK_MAX,
  PPTX_COMMENT_STACK_STEP_EMU,
} from "./pptxCommentConstants";
import type { PptxCommentEntry } from "./pptxCommentTypes";

export interface PptxCommentPoint {
  xEmu: number;
  yEmu: number;
}

interface Boxed {
  id: string;
  xEmu: number | null;
  yEmu: number | null;
}

/** 画面上的全部对象（图片用 imageId，其余用 shapeId，与选区里的对象 id 同口径）。 */
function boxesOf(slide: PptxSlide): Boxed[] {
  const withShapeId = [...slide.shapes, ...slide.tables, ...slide.charts, ...slide.graphics];
  return [
    ...withShapeId.map(({ shapeId, xEmu, yEmu }) => ({ id: shapeId, xEmu, yEmu })),
    ...slide.images.map(({ imageId, xEmu, yEmu }) => ({ id: imageId, xEmu, yEmu })),
  ];
}

/** 对象左上角（EMU）；找不到或没有坐标为 null。 */
export function shapeOrigin(slide: PptxSlide, shapeId: string): PptxCommentPoint | null {
  const box = boxesOf(slide).find((item) => item.id === shapeId);
  if (box?.xEmu == null || box.yEmu == null) return null;
  return { xEmu: box.xEmu, yEmu: box.yEmu };
}

export function newCommentPoint(
  slide: PptxSlide,
  existing: readonly PptxCommentEntry[],
  shapeId: string | null,
): PptxCommentPoint {
  const origin = shapeId ? shapeOrigin(slide, shapeId) : null;
  const start = origin
    ? {
        xEmu: origin.xEmu + PPTX_COMMENT_MARKER_OFFSET_EMU,
        yEmu: Math.max(0, origin.yEmu - PPTX_COMMENT_MARKER_OFFSET_EMU),
      }
    : { xEmu: 0, yEmu: 0 };
  const taken = (point: PptxCommentPoint) =>
    existing.some(
      (entry) =>
        Math.abs(entry.xEmu - point.xEmu) < PPTX_COMMENT_STACK_STEP_EMU &&
        Math.abs(entry.yEmu - point.yEmu) < PPTX_COMMENT_STACK_STEP_EMU,
    );
  let point = start;
  for (let step = 1; step <= PPTX_COMMENT_STACK_MAX && taken(point); step += 1) {
    point = {
      xEmu: start.xEmu + step * PPTX_COMMENT_STACK_STEP_EMU,
      yEmu: start.yEmu + step * PPTX_COMMENT_STACK_STEP_EMU,
    };
  }
  return point;
}
