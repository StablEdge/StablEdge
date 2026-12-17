import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  HIT_TOLERANCE_SCREEN_PX,
  MIN_SHAPE_DRAG_SCREEN_PX,
  PEN_MIN_POINT_DISTANCE_SCREEN_PX,
  type AnnotatorTool,
} from "./annotatorConstants";
import { measureTextWidth } from "./renderShapes";
import {
  boxFromDrag,
  clampPoint,
  hitTestShapes,
  moveShape,
  nextShapeId,
  replaceShape,
  snapArrowEnd,
  type Point,
  type Shape,
  type Size,
  type TextShape,
} from "./shapes";

export interface StrokeStyle {
  stroke: string;
  width: number;
}

export interface AnnotatorPointerOptions {
  tool: AnnotatorTool;
  shapes: readonly Shape[];
  /** 显示比例：屏幕像素 / 原图像素。 */
  scale: number;
  naturalSize: Size | null;
  strokeStyle: StrokeStyle;
  /** 文字框打开中：此时点画布只用来让 textarea 失焦提交，不开新框。 */
  textEditing: boolean;
  onSelect: (id: string | null) => void;
  /** 一次完整操作（一笔、一次拖动）结束时提交新的形状列表，记一步历史。 */
  onCommit: (next: Shape[]) => void;
  /** 文字工具点空白处 / 点到已有文字时打开文字框。 */
  onRequestText: (point: Point, existing: TextShape | null) => void;
}

type Gesture =
  | { kind: "draw"; start: Point; tool: "rect" | "ellipse" | "arrow" }
  | { kind: "pen"; points: [number, number][] }
  | { kind: "move"; start: Point; shape: Shape; moved: boolean };

/** 把指针的客户区坐标换算成原图像素。 */
export function clientToImagePoint(
  clientX: number,
  clientY: number,
  rect: Pick<DOMRect, "left" | "top">,
  scale: number,
): Point {
  return { x: (clientX - rect.left) / scale, y: (clientY - rect.top) / scale };
}

/** 依据当前工具和起止点生成草稿形状；Shift 约束正圆 / 正方形 / 45° 箭头。 */
export function buildDraftShape(
  tool: "rect" | "ellipse" | "arrow",
  start: Point,
  end: Point,
  shift: boolean,
  style: StrokeStyle,
  id: string,
): Shape {
  if (tool === "arrow") {
    const tip = shift ? snapArrowEnd(start, end) : end;
    return { id, type: "arrow", x1: start.x, y1: start.y, x2: tip.x, y2: tip.y, ...style };
  }
  return { id, type: tool, ...boxFromDrag(start, end, shift), ...style };
}

function shapeIsLargeEnough(shape: Shape, min: number): boolean {
  if (shape.type === "arrow") return Math.hypot(shape.x2 - shape.x1, shape.y2 - shape.y1) >= min;
  if (shape.type === "rect" || shape.type === "ellipse") return shape.w >= min || shape.h >= min;
  return true;
}

/** 画布指针交互：画框 / 圆 / 箭头 / 画笔、选择与拖动、文字工具落点。 */
export function useAnnotatorPointer(options: AnnotatorPointerOptions) {
  const optionsRef = useRef(options);
  useLayoutEffect(() => {
    optionsRef.current = options;
  });
  const gestureRef = useRef<Gesture | null>(null);
  const draftIdRef = useRef<string>("");
  const suppressMouseDownRef = useRef(false);
  const [draft, setDraft] = useState<Shape | null>(null);
  const [movingShapes, setMovingShapes] = useState<Shape[] | null>(null);

  const toPoint = useCallback((event: ReactPointerEvent<HTMLElement>): Point | null => {
    const { scale, naturalSize } = optionsRef.current;
    if (!naturalSize || scale <= 0) return null;
    const rect = event.currentTarget.getBoundingClientRect();
    return clampPoint(clientToImagePoint(event.clientX, event.clientY, rect, scale), naturalSize);
  }, []);

  const finish = useCallback(() => {
    gestureRef.current = null;
    setDraft(null);
    setMovingShapes(null);
  }, []);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0) return;
      const point = toPoint(event);
      if (!point) return;
      const { tool, shapes, scale, strokeStyle, textEditing, onSelect, onRequestText } =
        optionsRef.current;
      const tolerance = HIT_TOLERANCE_SCREEN_PX / scale;
      if (tool === "text") {
        if (textEditing) return;
        const hit = hitTestShapes(shapes, point, tolerance, measureTextWidth);
        // 随后的 mousedown 默认行为会把焦点移到 body，刚挂上的 textarea 立刻失焦提交。
        suppressMouseDownRef.current = true;
        onRequestText(point, hit?.type === "text" ? hit : null);
        return;
      }
      event.currentTarget.setPointerCapture?.(event.pointerId);
      if (tool === "select") {
        const hit = hitTestShapes(shapes, point, tolerance, measureTextWidth);
        onSelect(hit?.id ?? null);
        gestureRef.current = hit ? { kind: "move", start: point, shape: hit, moved: false } : null;
        return;
      }
      onSelect(null);
      draftIdRef.current = nextShapeId();
      if (tool === "pen") {
        gestureRef.current = { kind: "pen", points: [[point.x, point.y]] };
        setDraft({
          id: draftIdRef.current,
          type: "pen",
          points: [[point.x, point.y]],
          ...strokeStyle,
        });
        return;
      }
      gestureRef.current = { kind: "draw", start: point, tool };
    },
    [toPoint],
  );

  const onPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const gesture = gestureRef.current;
      if (!gesture) return;
      const point = toPoint(event);
      if (!point) return;
      const { shapes, scale, strokeStyle } = optionsRef.current;
      if (gesture.kind === "pen") {
        const [lx, ly] = gesture.points[gesture.points.length - 1];
        const minDistance = PEN_MIN_POINT_DISTANCE_SCREEN_PX / scale;
        if (Math.hypot(point.x - lx, point.y - ly) < minDistance) return;
        gesture.points = [...gesture.points, [point.x, point.y]];
        setDraft({ id: draftIdRef.current, type: "pen", points: gesture.points, ...strokeStyle });
        return;
      }
      if (gesture.kind === "draw") {
        const id = draftIdRef.current;
        setDraft(
          buildDraftShape(gesture.tool, gesture.start, point, event.shiftKey, strokeStyle, id),
        );
        return;
      }
      const dx = point.x - gesture.start.x;
      const dy = point.y - gesture.start.y;
      gesture.moved = gesture.moved || dx !== 0 || dy !== 0;
      setMovingShapes(replaceShape(shapes, moveShape(gesture.shape, dx, dy)));
    },
    [toPoint],
  );

  const onPointerUp = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const gesture = gestureRef.current;
      if (!gesture) return;
      const { shapes, scale, strokeStyle, onCommit } = optionsRef.current;
      const point = toPoint(event);
      if (gesture.kind === "pen") {
        onCommit([
          ...shapes,
          { id: draftIdRef.current, type: "pen", points: gesture.points, ...strokeStyle },
        ]);
      } else if (gesture.kind === "draw" && point) {
        const shape = buildDraftShape(
          gesture.tool,
          gesture.start,
          point,
          event.shiftKey,
          strokeStyle,
          draftIdRef.current,
        );
        const minSize = MIN_SHAPE_DRAG_SCREEN_PX / scale;
        if (shapeIsLargeEnough(shape, minSize)) onCommit([...shapes, shape]);
      } else if (gesture.kind === "move" && gesture.moved && point) {
        const dx = point.x - gesture.start.x;
        const dy = point.y - gesture.start.y;
        onCommit(replaceShape(shapes, moveShape(gesture.shape, dx, dy)));
      }
      finish();
    },
    [finish, toPoint],
  );

  const onMouseDown = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    if (!suppressMouseDownRef.current) return;
    suppressMouseDownRef.current = false;
    event.preventDefault();
  }, []);

  const onDoubleClick = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    const { tool, shapes, scale, naturalSize, onRequestText } = optionsRef.current;
    if (tool !== "select" || !naturalSize || scale <= 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const point = clientToImagePoint(event.clientX, event.clientY, rect, scale);
    const hit = hitTestShapes(shapes, point, HIT_TOLERANCE_SCREEN_PX / scale, measureTextWidth);
    if (hit?.type === "text") {
      event.preventDefault();
      onRequestText(point, hit);
    }
  }, []);

  return {
    draft,
    /** 拖动过程中的形状列表；没在拖时为 null，渲染用 history.present。 */
    movingShapes,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel: finish,
      onMouseDown,
      onDoubleClick,
    },
  };
}
