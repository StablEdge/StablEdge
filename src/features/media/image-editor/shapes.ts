import {
  ARROW_SNAP_STEP_RAD,
  SHAPE_ID_PREFIX,
  SIZE_SCALE_MIN,
  SIZE_SCALE_REFERENCE_LONG_SIDE,
  TEXT_LINE_HEIGHT_RATIO,
  TEXT_LINE_SEPARATOR,
} from "./annotatorConstants";

/** 形状模型：坐标一律是原图像素。 */
export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface Bounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface ShapeBase {
  id: string;
}

export interface BoxShape extends ShapeBase {
  type: "rect" | "ellipse";
  x: number;
  y: number;
  w: number;
  h: number;
  stroke: string;
  width: number;
}

export interface ArrowShape extends ShapeBase {
  type: "arrow";
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  stroke: string;
  width: number;
}

export interface PenShape extends ShapeBase {
  type: "pen";
  points: [number, number][];
  stroke: string;
  width: number;
}

export interface TextShape extends ShapeBase {
  type: "text";
  x: number;
  y: number;
  text: string;
  color: string;
  fontSize: number;
}

export type Shape = BoxShape | ArrowShape | PenShape | TextShape;

/** 量文字宽度的函数；纯逻辑里注入，便于单测时不依赖 canvas。 */
export type MeasureText = (text: string, fontSize: number) => number;

let shapeSeq = 0;
export function nextShapeId(): string {
  shapeSeq += 1;
  return `${SHAPE_ID_PREFIX}-${Date.now().toString(36)}-${shapeSeq}`;
}

/** 大图按长边放大笔画和字号，保证缩小显示后仍然清楚。 */
export function sizeScaleFor(size: Size): number {
  const longSide = Math.max(size.width, size.height);
  return Math.max(SIZE_SCALE_MIN, longSide / SIZE_SCALE_REFERENCE_LONG_SIDE);
}

/** 由起点和当前点得到规范化的框；`square` 时取两边较大值做正方形（正圆）。 */
export function boxFromDrag(start: Point, end: Point, square: boolean): Bounds {
  let dx = end.x - start.x;
  let dy = end.y - start.y;
  if (square) {
    const side = Math.max(Math.abs(dx), Math.abs(dy));
    dx = Math.sign(dx || 1) * side;
    dy = Math.sign(dy || 1) * side;
  }
  return {
    x: Math.min(start.x, start.x + dx),
    y: Math.min(start.y, start.y + dy),
    w: Math.abs(dx),
    h: Math.abs(dy),
  };
}

/** 箭头终点吸附到 45° 的整数倍，长度不变。 */
export function snapArrowEnd(start: Point, end: Point): Point {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const length = Math.hypot(dx, dy);
  if (length === 0) return { ...end };
  const angle = Math.round(Math.atan2(dy, dx) / ARROW_SNAP_STEP_RAD) * ARROW_SNAP_STEP_RAD;
  return { x: start.x + Math.cos(angle) * length, y: start.y + Math.sin(angle) * length };
}

export function textLines(text: string): string[] {
  return text.split(TEXT_LINE_SEPARATOR);
}

export function textLineHeight(fontSize: number): number {
  return fontSize * TEXT_LINE_HEIGHT_RATIO;
}

export function textBounds(shape: TextShape, measure: MeasureText): Bounds {
  const lines = textLines(shape.text);
  const width = Math.max(0, ...lines.map((line) => measure(line, shape.fontSize)));
  return { x: shape.x, y: shape.y, w: width, h: lines.length * textLineHeight(shape.fontSize) };
}

export function shapeBounds(shape: Shape, measure: MeasureText): Bounds {
  switch (shape.type) {
    case "rect":
    case "ellipse":
      return { x: shape.x, y: shape.y, w: shape.w, h: shape.h };
    case "arrow":
      return {
        x: Math.min(shape.x1, shape.x2),
        y: Math.min(shape.y1, shape.y2),
        w: Math.abs(shape.x2 - shape.x1),
        h: Math.abs(shape.y2 - shape.y1),
      };
    case "pen": {
      const xs = shape.points.map(([x]) => x);
      const ys = shape.points.map(([, y]) => y);
      const minX = Math.min(...xs);
      const minY = Math.min(...ys);
      return { x: minX, y: minY, w: Math.max(...xs) - minX, h: Math.max(...ys) - minY };
    }
    case "text":
      return textBounds(shape, measure);
  }
}

export function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSq = dx * dx + dy * dy;
  if (lengthSq === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function inBounds(p: Point, b: Bounds, pad: number): boolean {
  return p.x >= b.x - pad && p.x <= b.x + b.w + pad && p.y >= b.y - pad && p.y <= b.y + b.h + pad;
}

function hitRectOutline(p: Point, s: BoxShape, tolerance: number): boolean {
  const pad = tolerance + s.width / 2;
  if (!inBounds(p, s, pad)) return false;
  const insideInner =
    p.x > s.x + pad && p.x < s.x + s.w - pad && p.y > s.y + pad && p.y < s.y + s.h - pad;
  return !insideInner;
}

function hitEllipseOutline(p: Point, s: BoxShape, tolerance: number): boolean {
  const rx = s.w / 2;
  const ry = s.h / 2;
  const pad = tolerance + s.width / 2;
  const cx = s.x + rx;
  const cy = s.y + ry;
  const norm = (r1: number, r2: number) =>
    r1 <= 0 || r2 <= 0 ? Infinity : ((p.x - cx) / r1) ** 2 + ((p.y - cy) / r2) ** 2;
  const outer = norm(rx + pad, ry + pad);
  if (outer > 1) return false;
  if (rx <= pad || ry <= pad) return true;
  return norm(rx - pad, ry - pad) >= 1;
}

function hitPolyline(p: Point, points: [number, number][], tolerance: number): boolean {
  if (points.length === 1) {
    const [x, y] = points[0];
    return Math.hypot(p.x - x, p.y - y) <= tolerance;
  }
  for (let i = 1; i < points.length; i += 1) {
    const [ax, ay] = points[i - 1];
    const [bx, by] = points[i];
    if (distanceToSegment(p, { x: ax, y: ay }, { x: bx, y: by }) <= tolerance) return true;
  }
  return false;
}

/** 单个形状的命中测试：框和圆只认描边，文字认整个文字框。 */
export function hitTestShape(
  shape: Shape,
  p: Point,
  tolerance: number,
  measure: MeasureText,
): boolean {
  switch (shape.type) {
    case "rect":
      return hitRectOutline(p, shape, tolerance);
    case "ellipse":
      return hitEllipseOutline(p, shape, tolerance);
    case "arrow":
      return (
        distanceToSegment(p, { x: shape.x1, y: shape.y1 }, { x: shape.x2, y: shape.y2 }) <=
        tolerance + shape.width / 2
      );
    case "pen":
      return hitPolyline(p, shape.points, tolerance + shape.width / 2);
    case "text":
      return inBounds(p, textBounds(shape, measure), tolerance);
  }
}

/** 从上往下（后画的在上）找第一个命中的形状。 */
export function hitTestShapes(
  shapes: readonly Shape[],
  p: Point,
  tolerance: number,
  measure: MeasureText,
): Shape | null {
  for (let i = shapes.length - 1; i >= 0; i -= 1) {
    if (hitTestShape(shapes[i], p, tolerance, measure)) return shapes[i];
  }
  return null;
}

export function moveShape(shape: Shape, dx: number, dy: number): Shape {
  switch (shape.type) {
    case "rect":
    case "ellipse":
    case "text":
      return { ...shape, x: shape.x + dx, y: shape.y + dy };
    case "arrow":
      return {
        ...shape,
        x1: shape.x1 + dx,
        y1: shape.y1 + dy,
        x2: shape.x2 + dx,
        y2: shape.y2 + dy,
      };
    case "pen":
      return { ...shape, points: shape.points.map(([x, y]) => [x + dx, y + dy]) };
  }
}

export function replaceShape(shapes: readonly Shape[], next: Shape): Shape[] {
  return shapes.map((shape) => (shape.id === next.id ? next : shape));
}

export function removeShape(shapes: readonly Shape[], id: string): Shape[] {
  return shapes.filter((shape) => shape.id !== id);
}

/** 把点限制在图片范围内，避免画到图外导出时被裁掉还看不出来。 */
export function clampPoint(p: Point, size: Size): Point {
  return {
    x: Math.max(0, Math.min(size.width, p.x)),
    y: Math.max(0, Math.min(size.height, p.y)),
  };
}
