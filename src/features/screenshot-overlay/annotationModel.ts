/**
 * 标注模型：已落定的标注列表（同时就是撤销栈）+ 正在画的一笔草稿。纯 reducer，不碰画布。
 *
 * 所有坐标是本屏物理像素（与选区同一坐标系），线宽 / 字号 / 画笔直径在落笔时按缩放换成
 * 物理像素存进标注本身，预览和导出照同一份数据重画，结果一致。
 */
import { MIN_SHAPE_PX, type AnnotationColor } from "./constants";
import { distance, type Point } from "./geometry";

export interface RectAnnotation {
  kind: "rect";
  from: Point;
  to: Point;
  color: AnnotationColor;
  lineWidth: number;
}

export interface ArrowAnnotation {
  kind: "arrow";
  from: Point;
  to: Point;
  color: AnnotationColor;
  lineWidth: number;
}

export interface TextAnnotation {
  kind: "text";
  /** 文字框左上角。 */
  at: Point;
  text: string;
  color: AnnotationColor;
  fontPx: number;
}

export interface MosaicAnnotation {
  kind: "mosaic";
  /** 画笔经过的点（按顺序）。 */
  points: readonly Point[];
  /** 画笔直径。 */
  brush: number;
}

/** 框选马赛克：`from`→`to` 张成的矩形内整块打码。 */
export interface MosaicBoxAnnotation {
  kind: "mosaic-box";
  from: Point;
  to: Point;
}

export type Annotation =
  | RectAnnotation
  | ArrowAnnotation
  | TextAnnotation
  | MosaicAnnotation
  | MosaicBoxAnnotation;

export interface AnnotationState {
  /** 已落定的标注，按先后顺序；撤销就是弹出最后一个。 */
  items: readonly Annotation[];
  /** 正在拖动画的一笔；松手后够大才进 items。 */
  draft: Annotation | null;
}

export const EMPTY_ANNOTATIONS: AnnotationState = { items: [], draft: null };

export type AnnotationAction =
  /** 按下开始一笔（矩形、箭头、马赛克）。 */
  | { type: "begin"; annotation: Annotation }
  /** 拖动：草稿延伸到这一点。 */
  | { type: "extend"; point: Point }
  /** 拖动：一帧里放了多个移动点时一次延伸（按先后顺序）。 */
  | { type: "extendMany"; points: readonly Point[] }
  /** 松手：草稿够大就落定，否则丢弃。 */
  | { type: "finish" }
  /** 直接加一条（文字落定）。空的丢弃。 */
  | { type: "add"; annotation: Annotation }
  | { type: "undo" }
  | { type: "reset" };

/** 草稿延伸到 `point`：矩形 / 箭头改终点，马赛克追加一点（与上一点重合时不加）。 */
export function extendAnnotation(annotation: Annotation, point: Point): Annotation {
  switch (annotation.kind) {
    case "rect":
    case "arrow":
    case "mosaic-box":
      return { ...annotation, to: point };
    case "mosaic": {
      const last = annotation.points[annotation.points.length - 1];
      if (last && last.x === point.x && last.y === point.y) return annotation;
      return { ...annotation, points: [...annotation.points, point] };
    }
    case "text":
      return annotation;
  }
}

/** 草稿按顺序延伸到一串点；马赛克只拷贝一次点列，长笔画也不会逐点重拷。 */
export function extendAnnotationMany(annotation: Annotation, points: readonly Point[]): Annotation {
  if (points.length === 0) return annotation;
  if (annotation.kind !== "mosaic") return extendAnnotation(annotation, points[points.length - 1]);
  const next = [...annotation.points];
  for (const point of points) {
    const last = next[next.length - 1];
    if (last && last.x === point.x && last.y === point.y) continue;
    next.push(point);
  }
  return next.length === annotation.points.length ? annotation : { ...annotation, points: next };
}

/** 是否值得留下：矩形与框选马赛克两边、箭头长度不小于 MIN_SHAPE_PX；文字非空；马赛克至少一点。 */
export function isMeaningfulAnnotation(annotation: Annotation): boolean {
  switch (annotation.kind) {
    case "rect":
    case "mosaic-box":
      return (
        Math.abs(annotation.to.x - annotation.from.x) >= MIN_SHAPE_PX &&
        Math.abs(annotation.to.y - annotation.from.y) >= MIN_SHAPE_PX
      );
    case "arrow":
      return distance(annotation.from, annotation.to) >= MIN_SHAPE_PX;
    case "text":
      return annotation.text.trim().length > 0;
    case "mosaic":
      return annotation.points.length > 0;
  }
}

export function annotationReducer(
  state: AnnotationState,
  action: AnnotationAction,
): AnnotationState {
  switch (action.type) {
    case "begin":
      return { ...state, draft: action.annotation };
    case "extend":
      if (!state.draft) return state;
      return { ...state, draft: extendAnnotation(state.draft, action.point) };
    case "extendMany": {
      if (!state.draft) return state;
      const draft = extendAnnotationMany(state.draft, action.points);
      return draft === state.draft ? state : { ...state, draft };
    }
    case "finish": {
      const { draft } = state;
      if (!draft) return state;
      if (!isMeaningfulAnnotation(draft)) return { ...state, draft: null };
      return { items: [...state.items, draft], draft: null };
    }
    case "add":
      if (!isMeaningfulAnnotation(action.annotation)) return state;
      return { ...state, items: [...state.items, action.annotation] };
    case "undo":
      if (state.draft) return { ...state, draft: null };
      if (state.items.length === 0) return state;
      return { ...state, items: state.items.slice(0, -1) };
    case "reset":
      return EMPTY_ANNOTATIONS;
  }
}

/** 要画出来的全部标注：已落定的 + 草稿。 */
export function visibleAnnotations(state: AnnotationState): readonly Annotation[] {
  return state.draft ? [...state.items, state.draft] : state.items;
}

/** 有没有任何标注（含正在画的一笔）；有标注时选区不再整体移动或重新框选。 */
export function hasAnnotations(state: AnnotationState): boolean {
  return state.items.length > 0 || state.draft !== null;
}
