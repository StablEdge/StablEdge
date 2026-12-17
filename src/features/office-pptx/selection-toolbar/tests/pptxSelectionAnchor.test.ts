// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import type { PptxRenderItem } from "../../../../components/editor/office/pptx/render/pptxShapeTreeRenderer";
import type { PptxTextShape } from "../../../../components/editor/office/pptx/model/pptxModel";
import {
  slideFixture,
  textShapeFixture,
  type EmuBox,
} from "../../../../components/editor/office/pptx/tests/pptxFixtures";
import { PPTX_SELECTION_KIND } from "../constants";
import {
  clipRect,
  objectsRect,
  paragraphOwner,
  rangeOfTextAnchor,
  textAnchorOf,
  type PptxTextAnchor,
} from "../pptxSelectionAnchor";

const EMU: EmuBox = { xEmu: 0, yEmu: 0, cxEmu: 1000, cyEmu: 500 };
const SLIDE = slideFixture(2, [textShapeFixture("7", EMU, "Hello world")]);
const RUN_ID = "7-p0-r0";

function item(key: string, leftPx: number, topPx: number, widthPx: number, heightPx: number) {
  return {
    kind: "text",
    key,
    shape: { shapeId: key } as PptxTextShape,
    box: { leftPx, topPx, widthPx, heightPx },
  } satisfies PptxRenderItem;
}

/** 画布里一段可编辑文字；`bullet` 是项目符号之类不可编辑的装饰。 */
function mountParagraph(runs: string[], bullet?: string) {
  const canvas = document.createElement("div");
  const editable = document.createElement("div");
  editable.setAttribute("contenteditable", "true");
  if (bullet) {
    const mark = document.createElement("span");
    mark.setAttribute("contenteditable", "false");
    mark.textContent = bullet;
    editable.append(mark);
  }
  runs.forEach((text, index) => {
    const span = document.createElement("span");
    span.setAttribute("data-run-id", index === 0 ? RUN_ID : `${RUN_ID}-${index}`);
    span.textContent = text;
    editable.append(span);
  });
  canvas.append(editable);
  document.body.append(canvas);
  const texts = Array.from(editable.querySelectorAll("[data-run-id]")).map(
    (span) => span.firstChild as Text,
  );
  return { canvas, editable, texts };
}

function rangeOf(startNode: Node, startOffset: number, endNode: Node, endOffset: number) {
  const range = document.createRange();
  range.setStart(startNode, startOffset);
  range.setEnd(endNode, endOffset);
  return range;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("paragraphOwner", () => {
  it("maps a run to its shape and the paragraph's first run", () => {
    expect(paragraphOwner(SLIDE, RUN_ID)).toEqual({ shapeId: "7", paragraphKey: RUN_ID });
  });

  it("returns null for a run that is not on the slide", () => {
    expect(paragraphOwner(SLIDE, "missing")).toBeNull();
  });
});

describe("objectsRect", () => {
  it("unions the selected boxes and shifts them by the canvas position", () => {
    const rect = objectsRect([item("a", 10, 20, 100, 50), item("b", 200, 5, 40, 30)], {
      top: 100,
      left: 300,
    });
    expect(rect).toEqual({ top: 105, left: 310, right: 540, bottom: 170 });
  });

  it("returns null when nothing is selected", () => {
    expect(objectsRect([], { top: 0, left: 0 })).toBeNull();
  });
});

describe("clipRect", () => {
  const VIEW = { top: 100, left: 0, right: 800, bottom: 600 };

  it("keeps only the visible part of a selection taller than the view", () => {
    expect(clipRect({ top: 50, left: 10, right: 300, bottom: 900 }, VIEW)).toEqual({
      top: 100,
      left: 10,
      right: 300,
      bottom: 600,
    });
  });

  it("returns null when the selection is scrolled out of view", () => {
    expect(clipRect({ top: 650, left: 10, right: 300, bottom: 700 }, VIEW)).toBeNull();
  });
});

describe("textAnchorOf", () => {
  it("records slide, shape, paragraph and the offset within the paragraph text", () => {
    const { canvas, texts } = mountParagraph(["Hello ", "world"]);
    const anchor = textAnchorOf(rangeOf(texts[1], 0, texts[1], 5), canvas, SLIDE);
    expect(anchor).toEqual({
      kind: PPTX_SELECTION_KIND.TEXT,
      slideIndex: 2,
      shapeId: "7",
      paragraphKey: RUN_ID,
      offset: 6,
      length: 5,
      text: "world",
    });
  });

  it("does not count bullets in the offset", () => {
    const { canvas, texts } = mountParagraph(["Hello world"], "*");
    const anchor = textAnchorOf(rangeOf(texts[0], 6, texts[0], 11), canvas, SLIDE);
    expect(anchor).toMatchObject({ offset: 6, length: 5, text: "world" });
  });

  it("handles a boundary that sits on the editable element itself", () => {
    const { canvas, editable, texts } = mountParagraph(["Hello ", "world"]);
    const anchor = textAnchorOf(rangeOf(editable, 1, texts[1], 3), canvas, SLIDE);
    expect(anchor).toMatchObject({ offset: 6, length: 3, text: "wor" });
  });

  it("ignores collapsed, blank and out-of-canvas selections", () => {
    const { canvas, texts } = mountParagraph(["Hello world"]);
    expect(textAnchorOf(rangeOf(texts[0], 2, texts[0], 2), canvas, SLIDE)).toBeNull();
    expect(textAnchorOf(rangeOf(texts[0], 5, texts[0], 6), canvas, SLIDE)).toBeNull();
    const other = document.createElement("div");
    expect(textAnchorOf(rangeOf(texts[0], 0, texts[0], 5), other, SLIDE)).toBeNull();
  });
});

describe("rangeOfTextAnchor", () => {
  const anchor: PptxTextAnchor = {
    kind: PPTX_SELECTION_KIND.TEXT,
    slideIndex: 2,
    shapeId: "7",
    paragraphKey: RUN_ID,
    offset: 6,
    length: 5,
    text: "world",
  };

  it("finds the text at the recorded offset", () => {
    const { canvas } = mountParagraph(["Hello world"]);
    expect(rangeOfTextAnchor(canvas, anchor)?.toString()).toBe("world");
  });

  it("falls back to searching the paragraph after an edit shifted the text", () => {
    const { canvas } = mountParagraph(["Say hello world"]);
    const range = rangeOfTextAnchor(canvas, anchor);
    expect(range?.toString()).toBe("world");
    expect(range?.startOffset).toBe(10);
  });

  it("returns null when the text is gone or the paragraph is not rendered", () => {
    expect(rangeOfTextAnchor(mountParagraph(["Hello there"]).canvas, anchor)).toBeNull();
    expect(rangeOfTextAnchor(document.createElement("div"), anchor)).toBeNull();
  });
});
