import { describe, expect, it } from "vitest";
import {
  annotationReducer,
  EMPTY_ANNOTATIONS,
  extendAnnotation,
  hasAnnotations,
  isMeaningfulAnnotation,
  visibleAnnotations,
  type Annotation,
  type AnnotationAction,
  type AnnotationState,
  type RectAnnotation,
  type TextAnnotation,
} from "./annotationModel";
import { ANNOTATION_COLOR, MIN_SHAPE_PX } from "./constants";

const RED = ANNOTATION_COLOR.RED;

/** 从 (x1, y1) 到 (x2, y2) 的矩形；不给终点时是刚按下的一笔。 */
function rect(x1: number, y1: number, x2 = x1, y2 = y1): RectAnnotation {
  return { kind: "rect", from: { x: x1, y: y1 }, to: { x: x2, y: y2 }, color: RED, lineWidth: 3 };
}

function text(value: string): TextAnnotation {
  return { kind: "text", at: { x: 5, y: 5 }, text: value, color: RED, fontPx: 27 };
}

function run(state: AnnotationState, ...actions: AnnotationAction[]): AnnotationState {
  return actions.reduce(annotationReducer, state);
}

describe("草稿延伸", () => {
  it("矩形和箭头改终点", () => {
    const next = extendAnnotation(rect(10, 10), { x: 50, y: 40 });
    expect(next).toMatchObject({ from: { x: 10, y: 10 }, to: { x: 50, y: 40 } });
  });

  it("马赛克追加点，与上一点重合时不追加", () => {
    const mosaic: Annotation = { kind: "mosaic", points: [{ x: 1, y: 1 }], brush: 20 };
    const once = extendAnnotation(mosaic, { x: 5, y: 5 });
    expect(once).toMatchObject({
      points: [
        { x: 1, y: 1 },
        { x: 5, y: 5 },
      ],
    });
    expect(extendAnnotation(once, { x: 5, y: 5 })).toBe(once);
  });
});

describe("是否留下", () => {
  it("矩形两边都要够大，箭头要够长，文字不能全空白", () => {
    expect(isMeaningfulAnnotation(rect(0, 0, MIN_SHAPE_PX, MIN_SHAPE_PX))).toBe(true);
    expect(isMeaningfulAnnotation(rect(0, 0, 100, MIN_SHAPE_PX - 1))).toBe(false);
    expect(
      isMeaningfulAnnotation({
        kind: "arrow",
        from: { x: 0, y: 0 },
        to: { x: 1, y: 1 },
        color: RED,
        lineWidth: 3,
      }),
    ).toBe(false);
    expect(isMeaningfulAnnotation(text("  "))).toBe(false);
    expect(isMeaningfulAnnotation(text("看这里"))).toBe(true);
  });
});

describe("标注 reducer", () => {
  it("按下、拖动、松手落定一笔", () => {
    const state = run(
      EMPTY_ANNOTATIONS,
      { type: "begin", annotation: rect(10, 10) },
      { type: "extend", point: { x: 60, y: 40 } },
      { type: "finish" },
    );
    expect(state.draft).toBeNull();
    expect(state.items).toEqual([rect(10, 10, 60, 40)]);
  });

  it("太小的一笔松手后丢弃", () => {
    const state = run(
      EMPTY_ANNOTATIONS,
      { type: "begin", annotation: rect(10, 10) },
      { type: "extend", point: { x: 11, y: 11 } },
      { type: "finish" },
    );
    expect(state).toEqual(EMPTY_ANNOTATIONS);
  });

  it("草稿也要画出来，算作已有标注", () => {
    const state = run(EMPTY_ANNOTATIONS, { type: "begin", annotation: rect(1, 1) });
    expect(visibleAnnotations(state)).toHaveLength(1);
    expect(hasAnnotations(state)).toBe(true);
    expect(hasAnnotations(EMPTY_ANNOTATIONS)).toBe(false);
  });

  it("文字直接加入；空文字不加", () => {
    const added = run(EMPTY_ANNOTATIONS, { type: "add", annotation: text("看这里") });
    expect(added.items).toEqual([text("看这里")]);
    expect(run(added, { type: "add", annotation: text("") })).toBe(added);
  });

  it("撤销：先丢正在画的草稿，再按后进先出弹出", () => {
    const a = rect(0, 0, 50, 50);
    const b = rect(100, 100, 150, 150);
    const base = run(
      EMPTY_ANNOTATIONS,
      { type: "add", annotation: a },
      { type: "add", annotation: b },
    );
    const drawing = run(base, { type: "begin", annotation: rect(5, 5) });

    const dropDraft = run(drawing, { type: "undo" });
    expect(dropDraft.draft).toBeNull();
    expect(dropDraft.items).toEqual([a, b]);

    expect(run(dropDraft, { type: "undo" }).items).toEqual([a]);
    expect(run(dropDraft, { type: "undo" }, { type: "undo" }, { type: "undo" }).items).toEqual([]);
  });

  it("没有草稿时拖动、松手不改状态；reset 清空", () => {
    expect(run(EMPTY_ANNOTATIONS, { type: "extend", point: { x: 1, y: 1 } })).toBe(
      EMPTY_ANNOTATIONS,
    );
    expect(run(EMPTY_ANNOTATIONS, { type: "finish" })).toBe(EMPTY_ANNOTATIONS);
    const filled = run(EMPTY_ANNOTATIONS, { type: "add", annotation: rect(0, 0, 50, 50) });
    expect(run(filled, { type: "reset" })).toBe(EMPTY_ANNOTATIONS);
  });

  it("一帧攒下的多个点一次延伸：马赛克按序追加并去掉相邻重复点，框选马赛克取最后一点", () => {
    const stroke: Annotation = { kind: "mosaic", points: [{ x: 0, y: 0 }], brush: 20 };
    const points = [
      { x: 0, y: 0 },
      { x: 4, y: 0 },
      { x: 4, y: 0 },
      { x: 8, y: 2 },
    ];
    const extended = run(
      EMPTY_ANNOTATIONS,
      { type: "begin", annotation: stroke },
      { type: "extendMany", points },
    );
    expect(extended.draft).toEqual({ ...stroke, points: [points[0], points[1], points[3]] });

    const box: Annotation = { kind: "mosaic-box", from: { x: 10, y: 10 }, to: { x: 10, y: 10 } };
    const boxed = run(
      EMPTY_ANNOTATIONS,
      { type: "begin", annotation: box },
      {
        type: "extendMany",
        points: [
          { x: 20, y: 30 },
          { x: 40, y: 50 },
        ],
      },
    );
    expect(boxed.draft).toEqual({ ...box, to: { x: 40, y: 50 } });
  });

  it("框选马赛克两边都够大才落定，撤销一次去掉整块", () => {
    const small: Annotation = {
      kind: "mosaic-box",
      from: { x: 0, y: 0 },
      to: { x: MIN_SHAPE_PX - 1, y: 40 },
    };
    expect(isMeaningfulAnnotation(small)).toBe(false);
    const box: Annotation = { kind: "mosaic-box", from: { x: 0, y: 0 }, to: { x: 40, y: 40 } };
    const done = run(EMPTY_ANNOTATIONS, { type: "begin", annotation: box }, { type: "finish" });
    expect(done.items).toEqual([box]);
    expect(run(done, { type: "undo" }).items).toEqual([]);
  });
});
