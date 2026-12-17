/**
 * 舞台的纯决策：在某点按下鼠标该做什么、悬停时显示什么指针、按工具新建一笔标注。
 */
import type { Annotation } from "./annotationModel";
import {
  ANNOTATION_TOOL,
  MOSAIC_BRUSH_OPTIONS,
  STROKE_WIDTH_CSS_PX,
  TEXT_FONT_CSS_PX,
  type AnnotationColor,
  type AnnotationTool,
} from "./constants";
import {
  HANDLE_CURSOR,
  hitHandle,
  pointInRect,
  type HandleId,
  type Point,
  type Rect,
} from "./geometry";

export type PressAction =
  | { kind: "resize"; handle: HandleId }
  /** 文字工具：在这点开输入框。 */
  | { kind: "text" }
  /** 矩形 / 箭头 / 马赛克：开始画一笔。 */
  | { kind: "draw" }
  | { kind: "move" }
  /** 新建（或重新）框选。 */
  | { kind: "create" }
  | { kind: "none" };

export interface StageState {
  selection: Rect | null;
  tool: AnnotationTool | null;
  /** 已有标注（含输入中的文字）：选区不再整体移动，框外也不重新框选；手柄缩放仍可用。 */
  annotated: boolean;
  /** 手柄命中半径（物理像素）。 */
  handleTolerance: number;
}

/** 在 `point`（物理像素）按下左键时的动作。 */
export function pressAction(state: StageState, point: Point): PressAction {
  const { selection, tool, annotated } = state;
  if (!selection) return { kind: "create" };
  const handle = hitHandle(selection, point, state.handleTolerance);
  if (handle) return { kind: "resize", handle };
  if (pointInRect(selection, point)) {
    if (tool === ANNOTATION_TOOL.TEXT) return { kind: "text" };
    if (tool) return { kind: "draw" };
    return annotated ? { kind: "none" } : { kind: "move" };
  }
  return annotated ? { kind: "none" } : { kind: "create" };
}

/** 悬停在 `point` 时的鼠标指针，和按下后的动作对应。 */
export function cursorFor(state: StageState, point: Point, inactive: boolean): string {
  if (inactive) return "default";
  const action = pressAction(state, point);
  switch (action.kind) {
    case "resize":
      return HANDLE_CURSOR[action.handle];
    case "text":
      return "text";
    case "draw":
    case "create":
      return "crosshair";
    case "move":
      return "move";
    case "none":
      return "default";
  }
}

/** 矩形 / 箭头线宽（物理像素），按本屏缩放换算，至少 1。 */
export function strokeWidthPx(scaleFactor: number): number {
  return Math.max(1, Math.round(STROKE_WIDTH_CSS_PX * scaleFactor));
}

/** 文字字号（物理像素）。 */
export function textFontPx(scaleFactor: number): number {
  return Math.max(1, Math.round(TEXT_FONT_CSS_PX * scaleFactor));
}

/** 缺省笔触（中档）直径，CSS 像素。 */
const DEFAULT_BRUSH_CSS_PX = MOSAIC_BRUSH_OPTIONS[1].diameterCssPx;

/**
 * 按工具在 `point` 起一笔；文字工具不走拖动，返回 null。`brushCssPx` 是涂抹马赛克当前笔触直径。
 */
export function startAnnotation(
  tool: AnnotationTool,
  point: Point,
  color: AnnotationColor,
  scaleFactor: number,
  brushCssPx: number = DEFAULT_BRUSH_CSS_PX,
): Annotation | null {
  switch (tool) {
    case ANNOTATION_TOOL.RECT:
      return { kind: "rect", from: point, to: point, color, lineWidth: strokeWidthPx(scaleFactor) };
    case ANNOTATION_TOOL.ARROW:
      return {
        kind: "arrow",
        from: point,
        to: point,
        color,
        lineWidth: strokeWidthPx(scaleFactor),
      };
    case ANNOTATION_TOOL.MOSAIC:
      return {
        kind: "mosaic",
        points: [point],
        brush: Math.max(1, Math.round(brushCssPx * scaleFactor)),
      };
    case ANNOTATION_TOOL.MOSAIC_BOX:
      return { kind: "mosaic-box", from: point, to: point };
    case ANNOTATION_TOOL.TEXT:
      return null;
  }
}
