import { describe, expect, it } from "vitest";
import { ANNOTATION_COLOR, ANNOTATION_TOOL } from "./constants";
import {
  cursorFor,
  pressAction,
  startAnnotation,
  strokeWidthPx,
  textFontPx,
  type StageState,
} from "./stageModel";

const SELECTION = { x: 100, y: 100, width: 200, height: 100 };
const base: StageState = { selection: SELECTION, tool: null, annotated: false, handleTolerance: 6 };
const INSIDE = { x: 150, y: 150 };
const OUTSIDE = { x: 500, y: 500 };

describe("按下鼠标的动作", () => {
  it("没有选区时拉框", () => {
    expect(pressAction({ ...base, selection: null }, INSIDE)).toEqual({ kind: "create" });
  });

  it("手柄上缩放，优先于工具", () => {
    const state = { ...base, tool: ANNOTATION_TOOL.RECT, annotated: true };
    expect(pressAction(state, { x: 300, y: 200 })).toEqual({ kind: "resize", handle: "se" });
  });

  it("框内：没选工具时移动，选了工具时画，文字工具开输入框", () => {
    expect(pressAction(base, INSIDE)).toEqual({ kind: "move" });
    expect(pressAction({ ...base, tool: ANNOTATION_TOOL.ARROW }, INSIDE)).toEqual({ kind: "draw" });
    expect(pressAction({ ...base, tool: ANNOTATION_TOOL.TEXT }, INSIDE)).toEqual({ kind: "text" });
  });

  it("还没标注时框外重新框选；有标注后选区锁定", () => {
    expect(pressAction(base, OUTSIDE)).toEqual({ kind: "create" });
    expect(pressAction({ ...base, annotated: true }, OUTSIDE)).toEqual({ kind: "none" });
    expect(pressAction({ ...base, annotated: true }, INSIDE)).toEqual({ kind: "none" });
  });
});

describe("鼠标指针", () => {
  it("和按下后的动作对应", () => {
    expect(cursorFor(base, { x: 100, y: 100 }, false)).toBe("nwse-resize");
    expect(cursorFor(base, INSIDE, false)).toBe("move");
    expect(cursorFor({ ...base, tool: ANNOTATION_TOOL.TEXT }, INSIDE, false)).toBe("text");
    expect(cursorFor(base, OUTSIDE, false)).toBe("crosshair");
    expect(cursorFor(base, OUTSIDE, true)).toBe("default");
  });
});

describe("新建一笔", () => {
  it("线宽、字号、画笔按缩放换成物理像素", () => {
    expect(strokeWidthPx(1)).toBe(3);
    expect(strokeWidthPx(1.5)).toBe(5);
    expect(textFontPx(1.25)).toBe(23);
    const mosaic = startAnnotation(ANNOTATION_TOOL.MOSAIC, { x: 1, y: 2 }, ANNOTATION_COLOR.RED, 2);
    expect(mosaic).toEqual({ kind: "mosaic", points: [{ x: 1, y: 2 }], brush: 56 });
  });

  it("矩形带颜色起笔，文字工具不走拖动", () => {
    const point = { x: 5, y: 6 };
    expect(startAnnotation(ANNOTATION_TOOL.RECT, point, ANNOTATION_COLOR.BLUE, 1)).toEqual({
      kind: "rect",
      from: point,
      to: point,
      color: ANNOTATION_COLOR.BLUE,
      lineWidth: 3,
    });
    expect(startAnnotation(ANNOTATION_TOOL.TEXT, point, ANNOTATION_COLOR.BLUE, 1)).toBeNull();
  });

  it("涂抹马赛克按传入的笔触直径起笔，框选马赛克从按下点张开", () => {
    const point = { x: 5, y: 6 };
    const red = ANNOTATION_COLOR.RED;
    expect(startAnnotation(ANNOTATION_TOOL.MOSAIC, point, red, 1.5, 48)).toEqual({
      kind: "mosaic",
      points: [point],
      brush: 72,
    });
    expect(startAnnotation(ANNOTATION_TOOL.MOSAIC_BOX, point, red, 2)).toEqual({
      kind: "mosaic-box",
      from: point,
      to: point,
    });
  });
});
