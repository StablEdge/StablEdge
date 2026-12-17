import { describe, expect, it } from "vitest";
import { applyTextCommit, resolveColor } from "./useAnnotatorEditor";
import { buildDraftShape, clientToImagePoint } from "./useAnnotatorPointer";
import { fitScale } from "./useFittedImage";
import { ANNOTATOR_COLOR_VALUES, MAX_FIT_SCALE } from "./annotatorConstants";
import type { Shape, TextShape } from "./shapes";
import type { TextEditSession } from "./TextBoxOverlay";

const style = { stroke: "#f00", width: 4 };
const session: TextEditSession = {
  shapeId: null,
  x: 5,
  y: 6,
  text: "",
  color: "#0f0",
  fontSize: 20,
};
const existing: TextShape = {
  id: "t1",
  type: "text",
  x: 1,
  y: 1,
  text: "old",
  color: "#0f0",
  fontSize: 20,
};

describe("applyTextCommit", () => {
  it("新建：非空文本追加 text 形状，去掉尾部空白", () => {
    const next = applyTextCommit([], session, "hello \n", () => "new");
    expect(next).toEqual([
      { id: "new", type: "text", x: 5, y: 6, text: "hello", color: "#0f0", fontSize: 20 },
    ]);
  });

  it("新建：空文本丢弃，原列表引用不变（不记历史）", () => {
    const shapes: Shape[] = [];
    expect(applyTextCommit(shapes, session, "  \n ", () => "x")).toBe(shapes);
  });

  it("再编辑：改文字替换原形状；没变时引用不变", () => {
    const shapes: Shape[] = [existing];
    const edit = { ...session, shapeId: "t1" };
    expect(applyTextCommit(shapes, edit, "new", () => "x")).toEqual([{ ...existing, text: "new" }]);
    expect(applyTextCommit(shapes, edit, "old", () => "x")).toBe(shapes);
  });

  it("再编辑：清空文字等于删除", () => {
    expect(applyTextCommit([existing], { ...session, shapeId: "t1" }, "", () => "x")).toEqual([]);
  });
});

describe("buildDraftShape", () => {
  it("方形 Shift 为正方形", () => {
    expect(
      buildDraftShape("rect", { x: 0, y: 0 }, { x: 20, y: 5 }, true, style, "s"),
    ).toMatchObject({
      type: "rect",
      w: 20,
      h: 20,
    });
  });

  it("圆形不按 Shift 时保留椭圆", () => {
    expect(
      buildDraftShape("ellipse", { x: 0, y: 0 }, { x: 20, y: 5 }, false, style, "s"),
    ).toMatchObject({
      type: "ellipse",
      w: 20,
      h: 5,
    });
  });

  it("箭头 Shift 吸附 45°", () => {
    const arrow = buildDraftShape("arrow", { x: 0, y: 0 }, { x: 100, y: 8 }, true, style, "s");
    expect(arrow.type).toBe("arrow");
    if (arrow.type === "arrow") expect(arrow.y2).toBeCloseTo(0);
  });
});

describe("坐标换算与适配", () => {
  it("客户区坐标按显示比例换成原图像素", () => {
    expect(clientToImagePoint(150, 120, { left: 50, top: 20 }, 0.5)).toEqual({ x: 200, y: 200 });
  });

  it("等比适配容器，小图不放大", () => {
    expect(fitScale({ width: 2000, height: 1000 }, { width: 1000, height: 1000 })).toBe(0.5);
    expect(fitScale({ width: 100, height: 100 }, { width: 1000, height: 1000 })).toBe(
      MAX_FIT_SCALE,
    );
    expect(fitScale({ width: 100, height: 100 }, { width: 0, height: 0 })).toBe(0);
  });

  it("颜色 id 换成色值，mono 用当前黑白", () => {
    expect(resolveColor("blue", "#000")).toBe(ANNOTATOR_COLOR_VALUES.blue);
    expect(resolveColor("mono", "#fff")).toBe("#fff");
  });
});
