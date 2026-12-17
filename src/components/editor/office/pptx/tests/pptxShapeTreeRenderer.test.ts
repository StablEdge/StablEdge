import { describe, expect, it } from "vitest";
import type { PptxGraphicShape } from "../model/pptxGraphicShapes";
import type { PptxSlide, PptxTextShape } from "../model/pptxModel";
import { buildSlideRenderItems } from "../render/pptxShapeTreeRenderer";

function text(shapeId: string, xEmu: number | null, yEmu: number | null): PptxTextShape {
  return {
    shapeId,
    xEmu,
    yEmu,
    cxEmu: xEmu === null ? null : 100,
    cyEmu: yEmu === null ? null : 50,
    paragraphs: [{}],
  } as unknown as PptxTextShape;
}

function graphic(shapeId: string, xEmu: number): PptxGraphicShape {
  return { shapeId, xEmu, yEmu: 0, cxEmu: 10, cyEmu: 10 } as unknown as PptxGraphicShape;
}

function slide(graphics: PptxGraphicShape[], shapes: PptxTextShape[]): PptxSlide {
  return {
    index: 0,
    partName: "ppt/slides/slide1.xml",
    graphics,
    shapes,
    images: [],
    tables: [],
    charts: [],
    background: null,
  };
}

describe("buildSlideRenderItems 重复 shape id（0037）", () => {
  it("同页重复 id 的渲染 key 唯一，首个保持原 key", () => {
    const items = buildSlideRenderItems(
      slide([graphic("4", 0), graphic("4", 20)], [text("4", 0, 0), text("4", 1000, 2000)]),
      1,
      960,
      540,
    );
    const keys = items.map((item) => item.key);
    expect(keys).toEqual(["g-4", "g-4-dup1", "t-4", "t-4-dup1"]);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("重复 id 的文本框各自使用自己的几何，不再全部叠到最后一个位置", () => {
    const items = buildSlideRenderItems(
      slide([], [text("7", 0, 0), text("7", 1000, 2000)]),
      1,
      960,
      540,
    );
    expect(items.map((item) => item.box.leftPx)).toEqual([0, 1000]);
    expect(items.map((item) => item.box.topPx)).toEqual([0, 2000]);
  });

  it("重复 id 且无几何的文本框按出现顺序各自竖排堆叠", () => {
    const items = buildSlideRenderItems(
      slide([], [text("9", null, null), text("9", null, null)]),
      1,
      960,
      540,
    );
    expect(items).toHaveLength(2);
    expect(items[1].box.topPx).toBeGreaterThan(items[0].box.topPx);
  });

  it("id 不重复时 key 不变", () => {
    const items = buildSlideRenderItems(
      slide([graphic("2", 0)], [text("3", 0, 0), text("5", 10, 10)]),
      1,
      960,
      540,
    );
    expect(items.map((item) => item.key)).toEqual(["g-2", "t-3", "t-5"]);
  });
});

describe("buildSlideRenderItems 叠放顺序", () => {
  it("每个对象都带文档顺序时，按文件里的先后由底到顶排", () => {
    const items = buildSlideRenderItems(
      slide(
        [{ ...graphic("3", 0), order: 30 }],
        [
          { ...text("2", 0, 0), order: 20 },
          { ...text("4", 10, 10), order: 40 },
        ],
      ),
      1,
      960,
      540,
    );
    expect(items.map((item) => item.key)).toEqual(["t-2", "g-3", "t-4"]);
  });

  it("有对象不带文档顺序时，保持按类型分层（图形在下、文本在上）", () => {
    const items = buildSlideRenderItems(
      slide(
        [{ ...graphic("3", 0), order: 30 }],
        [{ ...text("2", 0, 0), order: 20 }, text("4", 10, 10)],
      ),
      1,
      960,
      540,
    );
    expect(items.map((item) => item.key)).toEqual(["g-3", "t-2", "t-4"]);
  });

  it("重复 id 的 key 仍按类型内的出现顺序编号，不随叠放顺序变", () => {
    const items = buildSlideRenderItems(
      slide(
        [{ ...graphic("4", 0), order: 20 }],
        [
          { ...text("4", 0, 0), order: 10 },
          { ...text("4", 10, 10), order: 30 },
        ],
      ),
      1,
      960,
      540,
    );
    expect(items.map((item) => item.key)).toEqual(["t-4", "g-4", "t-4-dup1"]);
  });
});
