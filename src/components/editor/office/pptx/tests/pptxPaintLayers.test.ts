// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { PptxGraphicShape } from "../model/pptxGraphicShapes";
import type { PptxImageShape } from "../model/pptxMedia";
import type { PptxTextShape } from "../model/pptxModel";
import type { PptxTableShape } from "../model/pptxTable";
import { parseXml, treeOrderOf } from "../model/pptxXmlTree";
import { buildPaintLayers, paintBounds } from "../render/pptxPaintLayers";
import type { PptxRenderItem, ShapeBox } from "../render/pptxShapeTreeRenderer";

function box(leftPx: number, topPx: number, widthPx: number, heightPx: number): ShapeBox {
  return { leftPx, topPx, widthPx, heightPx };
}

function upright(rotationDeg = 0) {
  return { rotationDeg, flipH: false, flipV: false };
}

// 分层只读 kind、布局盒、旋转、文档顺序和文本框有没有底，夹具里其余字段省略。
const NO_BACKGROUND = {
  fillColor: null,
  fillHex: null,
  gradient: null,
  line: null,
  effects: null,
  groupEffects: null,
};

function text(
  key: string,
  order: number | undefined,
  at: ShapeBox,
  filled = false,
): PptxRenderItem {
  const shape = {
    ...NO_BACKGROUND,
    fillHex: filled ? "#fde68a" : null,
    shapeId: key,
    order,
    transform: upright(),
  } as unknown as PptxTextShape;
  return { kind: "text", key, shape, box: at };
}

function graphic(
  key: string,
  order: number | undefined,
  at: ShapeBox,
  rotationDeg = 0,
): PptxRenderItem {
  const shape = { shapeId: key, order, transform: upright(rotationDeg) } as PptxGraphicShape;
  return { kind: "graphic", key, shape, box: at };
}

function image(key: string, order: number | undefined, at: ShapeBox): PptxRenderItem {
  const picture = { imageId: key, order, transform: upright() } as PptxImageShape;
  return { kind: "image", key, image: picture, box: at };
}

function table(key: string, order: number | undefined, at: ShapeBox): PptxRenderItem {
  const shape = { shapeId: key, order } as PptxTableShape;
  return { kind: "table", key, table: shape, box: at };
}

function keysByLayer(items: PptxRenderItem[]): string[][] {
  return buildPaintLayers(items).map((layer) => layer.map((item) => item.key));
}

describe("treeOrderOf", () => {
  const XML =
    '<p:sld xmlns:p="urn:p"><p:cSld><p:spTree><p:sp id="a"/><p:pic id="b"/>' +
    '<p:grpSp><p:sp id="c"/></p:grpSp><p:sp id="d"/></p:spTree></p:cSld></p:sld>';

  function ordersById(doc: Document): Record<string, number> {
    const out: Record<string, number> = {};
    for (const el of Array.from(doc.getElementsByTagName("*"))) {
      const id = el.getAttribute("id");
      if (id) out[id] = treeOrderOf(el);
    }
    return out;
  }

  it("按文档里的先后编号，组合里的对象排在组合所在的位置", () => {
    const orders = ordersById(parseXml(XML));
    expect(orders.a).toBeLessThan(orders.b);
    expect(orders.b).toBeLessThan(orders.c);
    expect(orders.c).toBeLessThan(orders.d);
  });

  it("同一份 XML 解析两次，编号相同", () => {
    expect(ordersById(parseXml(XML))).toEqual(ordersById(parseXml(XML)));
  });
});

describe("buildPaintLayers", () => {
  it("没有对象时是一个空层（背景仍要画）", () => {
    expect(buildPaintLayers([])).toEqual([[]]);
  });

  it("互不重叠的对象放在同一层", () => {
    const items = [
      text("a", 1, box(0, 0, 100, 40)),
      image("b", 2, box(200, 0, 100, 40)),
      graphic("c", 3, box(400, 0, 100, 40)),
    ];
    expect(keysByLayer(items)).toEqual([["a", "b", "c"]]);
  });

  it("文字在图片上面（常见情况）只要一层", () => {
    const items = [image("pic", 1, box(0, 0, 300, 200)), text("cap", 2, box(20, 20, 200, 40))];
    expect(keysByLayer(items)).toEqual([["pic", "cap"]]);
  });

  it("图片压在文字上面：图片升到上一层", () => {
    const items = [text("cap", 1, box(20, 20, 200, 40)), image("pic", 2, box(0, 0, 300, 200))];
    expect(keysByLayer(items)).toEqual([["cap"], ["pic"]]);
  });

  it("一个压一个：只在要盖住文字的地方加层", () => {
    const items = [
      text("a", 1, box(0, 0, 300, 50)),
      image("b", 2, box(20, 0, 160, 90)),
      graphic("c", 3, box(140, 60, 110, 80)),
      text("d", 4, box(200, 90, 130, 50), true),
    ];
    // b 要盖住 a 的字，升一层；c 只压着 b、d 只压着 c，都没有字要盖，留在 b 那一层。
    expect(keysByLayer(items)).toEqual([["a"], ["b", "c", "d"]]);
  });

  it("带底色的文字框压在别的文字上面：也要升一层，底色才盖得住下面的字", () => {
    const items = [
      text("below", 1, box(0, 0, 200, 40)),
      text("above", 2, box(50, 10, 200, 40), true),
    ];
    expect(keysByLayer(items)).toEqual([["below"], ["above"]]);
  });

  it("表格压在文本框上面要升一层，反过来不用", () => {
    const words = (order: number) => text("words", order, box(0, 0, 200, 40));
    const grid = (order: number) => table("grid", order, box(50, 10, 200, 100));
    expect(keysByLayer([words(1), grid(2)])).toEqual([["words"], ["grid"]]);
    expect(keysByLayer([grid(1), words(2)])).toEqual([["grid", "words"]]);
  });

  it("旋转过的对象按旋转后的范围算重叠", () => {
    const words = text("words", 1, box(0, 185, 50, 30));
    // 竖条没旋转时在文字右边、不重叠；转 90° 后横过来压在文字上。
    expect(keysByLayer([words, graphic("bar", 2, box(60, 100, 20, 200))])).toEqual([
      ["words", "bar"],
    ]);
    expect(keysByLayer([words, graphic("bar", 2, box(60, 100, 20, 200), 90)])).toEqual([
      ["words"],
      ["bar"],
    ]);
  });

  it("有对象不带文档顺序时不分层", () => {
    const items = [
      text("cap", undefined, box(20, 20, 200, 40)),
      image("pic", 2, box(0, 0, 300, 200)),
    ];
    expect(keysByLayer(items)).toEqual([["cap", "pic"]]);
  });
});

describe("paintBounds", () => {
  it("没旋转就是布局盒", () => {
    const item = graphic("g", 1, box(10, 20, 30, 40));
    expect(paintBounds(item)).toEqual(box(10, 20, 30, 40));
  });

  it("转 90° 后宽高互换，中心不变", () => {
    const bounds = paintBounds(graphic("g", 1, box(60, 100, 20, 200), 90));
    expect(bounds.leftPx).toBeCloseTo(-30);
    expect(bounds.topPx).toBeCloseTo(190);
    expect(bounds.widthPx).toBeCloseTo(200);
    expect(bounds.heightPx).toBeCloseTo(20);
  });
});
