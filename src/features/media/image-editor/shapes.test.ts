import { describe, expect, it } from "vitest";
import {
  boxFromDrag,
  clampPoint,
  hitTestShape,
  hitTestShapes,
  moveShape,
  removeShape,
  shapeBounds,
  sizeScaleFor,
  snapArrowEnd,
  type ArrowShape,
  type BoxShape,
  type MeasureText,
  type PenShape,
  type Shape,
  type TextShape,
} from "./shapes";
import { SIZE_SCALE_REFERENCE_LONG_SIDE } from "./annotatorConstants";

const measure: MeasureText = (text, fontSize) => text.length * fontSize * 0.5;
const TOL = 4;

const rect: BoxShape = {
  id: "r",
  type: "rect",
  x: 10,
  y: 10,
  w: 100,
  h: 50,
  stroke: "#f00",
  width: 2,
};
const ellipse: BoxShape = { ...rect, id: "e", type: "ellipse" };
const arrow: ArrowShape = {
  id: "a",
  type: "arrow",
  x1: 0,
  y1: 0,
  x2: 100,
  y2: 0,
  stroke: "#f00",
  width: 2,
};
const pen: PenShape = {
  id: "p",
  type: "pen",
  points: [
    [0, 0],
    [50, 50],
    [100, 50],
  ],
  stroke: "#f00",
  width: 2,
};
const text: TextShape = {
  id: "t",
  type: "text",
  x: 20,
  y: 20,
  text: "ab\nabcd",
  color: "#f00",
  fontSize: 10,
};

describe("hitTestShape", () => {
  it("方形只认描边，内部和外部都不命中", () => {
    expect(hitTestShape(rect, { x: 10, y: 30 }, TOL, measure)).toBe(true);
    expect(hitTestShape(rect, { x: 60, y: 59 }, TOL, measure)).toBe(true);
    expect(hitTestShape(rect, { x: 60, y: 35 }, TOL, measure)).toBe(false);
    expect(hitTestShape(rect, { x: 200, y: 35 }, TOL, measure)).toBe(false);
  });

  it("圆形只认描边", () => {
    expect(hitTestShape(ellipse, { x: 60, y: 10 }, TOL, measure)).toBe(true);
    expect(hitTestShape(ellipse, { x: 110, y: 35 }, TOL, measure)).toBe(true);
    expect(hitTestShape(ellipse, { x: 60, y: 35 }, TOL, measure)).toBe(false);
    expect(hitTestShape(ellipse, { x: 12, y: 12 }, TOL, measure)).toBe(false);
  });

  it("箭头按到线段的距离", () => {
    expect(hitTestShape(arrow, { x: 50, y: 3 }, TOL, measure)).toBe(true);
    expect(hitTestShape(arrow, { x: 50, y: 20 }, TOL, measure)).toBe(false);
    expect(hitTestShape(arrow, { x: 110, y: 0 }, TOL, measure)).toBe(false);
  });

  it("画笔按折线距离", () => {
    expect(hitTestShape(pen, { x: 25, y: 26 }, TOL, measure)).toBe(true);
    expect(hitTestShape(pen, { x: 75, y: 51 }, TOL, measure)).toBe(true);
    expect(hitTestShape(pen, { x: 80, y: 10 }, TOL, measure)).toBe(false);
  });

  it("单点画笔按到该点的距离", () => {
    const dot: PenShape = { ...pen, points: [[5, 5]] };
    expect(hitTestShape(dot, { x: 6, y: 6 }, TOL, measure)).toBe(true);
    expect(hitTestShape(dot, { x: 30, y: 30 }, TOL, measure)).toBe(false);
  });

  it("文字认整个多行文字框", () => {
    // 最宽行 4 字 × 5 = 20；两行 × 12.5 = 25
    expect(shapeBounds(text, measure)).toEqual({ x: 20, y: 20, w: 20, h: 25 });
    expect(hitTestShape(text, { x: 35, y: 40 }, TOL, measure)).toBe(true);
    expect(hitTestShape(text, { x: 60, y: 40 }, TOL, measure)).toBe(false);
  });

  it("多个形状重叠时取最上层（后画的）", () => {
    const top: BoxShape = { ...rect, id: "top" };
    const shapes: Shape[] = [rect, top];
    expect(hitTestShapes(shapes, { x: 10, y: 30 }, TOL, measure)?.id).toBe("top");
    expect(hitTestShapes(shapes, { x: 500, y: 500 }, TOL, measure)).toBeNull();
  });
});

describe("moveShape", () => {
  it("各类型整体平移且不改原对象", () => {
    expect(moveShape(rect, 5, -5)).toMatchObject({ x: 15, y: 5, w: 100, h: 50 });
    expect(moveShape(arrow, 1, 2)).toMatchObject({ x1: 1, y1: 2, x2: 101, y2: 2 });
    expect((moveShape(pen, 1, 1) as PenShape).points).toEqual([
      [1, 1],
      [51, 51],
      [101, 51],
    ]);
    expect(moveShape(text, -20, 0)).toMatchObject({ x: 0, y: 20 });
    expect(rect.x).toBe(10);
  });

  it("removeShape 按 id 删除", () => {
    expect(removeShape([rect, arrow], "r")).toEqual([arrow]);
  });
});

describe("Shift 约束", () => {
  it("不按 Shift 时框随拖动方向规范化", () => {
    expect(boxFromDrag({ x: 50, y: 50 }, { x: 10, y: 20 }, false)).toEqual({
      x: 10,
      y: 20,
      w: 40,
      h: 30,
    });
  });

  it("按 Shift 时取较大边做正方形，并保持拖动方向", () => {
    expect(boxFromDrag({ x: 0, y: 0 }, { x: 30, y: 10 }, true)).toEqual({
      x: 0,
      y: 0,
      w: 30,
      h: 30,
    });
    expect(boxFromDrag({ x: 50, y: 50 }, { x: 40, y: 10 }, true)).toEqual({
      x: 10,
      y: 10,
      w: 40,
      h: 40,
    });
  });

  it("箭头吸附到 45° 的整数倍且长度不变", () => {
    const start = { x: 0, y: 0 };
    const nearHorizontal = snapArrowEnd(start, { x: 100, y: 10 });
    expect(nearHorizontal.y).toBeCloseTo(0);
    expect(nearHorizontal.x).toBeCloseTo(Math.hypot(100, 10));

    const nearDiagonal = snapArrowEnd(start, { x: 100, y: 90 });
    expect(nearDiagonal.x).toBeCloseTo(nearDiagonal.y);

    const nearVerticalUp = snapArrowEnd(start, { x: -5, y: -100 });
    expect(nearVerticalUp.x).toBeCloseTo(0);
    expect(nearVerticalUp.y).toBeLessThan(0);
  });

  it("零长度箭头原样返回", () => {
    expect(snapArrowEnd({ x: 3, y: 3 }, { x: 3, y: 3 })).toEqual({ x: 3, y: 3 });
  });
});

describe("辅助函数", () => {
  it("clampPoint 把点限制在图片内", () => {
    expect(clampPoint({ x: -5, y: 500 }, { width: 100, height: 200 })).toEqual({ x: 0, y: 200 });
  });

  it("sizeScaleFor：小图为 1，大图按长边放大", () => {
    expect(sizeScaleFor({ width: 300, height: 200 })).toBe(1);
    expect(sizeScaleFor({ width: SIZE_SCALE_REFERENCE_LONG_SIDE * 2, height: 100 })).toBe(2);
  });
});
