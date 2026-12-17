import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { PptxTextShape } from "../../../../components/editor/office/pptx/model/pptxModel";
import type { PptxRenderItem } from "../../../../components/editor/office/pptx/render/pptxShapeTreeRenderer";
import type { OfficeReference } from "../../../../entities/chat";
import { PPTX_SELECTION_KIND } from "../constants";
import { PptxAnnotationCanvasLayer } from "../PptxAnnotationCanvasLayer";
import { objectFrames, textRangesByColor } from "../pptxAnnotationHighlight";
import { annotationsOnSlide, type PptxAnnotation } from "../pptxAnnotationList";

const REFERENCE = { id: "ref" } as OfficeReference;

const OBJECTS: PptxAnnotation = {
  id: "a-1",
  anchor: { kind: PPTX_SELECTION_KIND.OBJECTS, slideIndex: 0, shapeIds: ["4", "gone"] },
  ref: REFERENCE,
  quote: "objects",
  color: "green",
  note: "check",
};
const TEXT: PptxAnnotation = {
  id: "a-2",
  anchor: {
    kind: PPTX_SELECTION_KIND.TEXT,
    slideIndex: 1,
    shapeId: "9",
    paragraphKey: "9-p0-r0",
    offset: 0,
    length: 4,
    text: "Body",
  },
  ref: REFERENCE,
  quote: "Body",
  color: "red",
  note: "",
};
const LIST = [OBJECTS, TEXT];

const ITEM: PptxRenderItem = {
  kind: "text",
  key: "t-4",
  shape: { shapeId: "4" } as PptxTextShape,
  box: { leftPx: 5, topPx: 6, widthPx: 10, heightPx: 20 },
};

describe("annotationsOnSlide", () => {
  it("keeps only the annotations on that slide", () => {
    expect(annotationsOnSlide(LIST, 1).map((annotation) => annotation.id)).toEqual(["a-2"]);
  });
});

describe("objectFrames", () => {
  it("frames only objects still on the slide", () => {
    expect(objectFrames(annotationsOnSlide(LIST, 0), [ITEM])).toEqual([
      { key: "a-1:4", color: "green", item: ITEM },
    ]);
  });
});

describe("textRangesByColor", () => {
  it("groups ranges by colour and skips text that can no longer be found", () => {
    const canvas = document.createElement("div");
    canvas.innerHTML =
      '<div contenteditable="true"><span data-run-id="9-p0-r0">Body text</span></div>';
    const ranges = textRangesByColor(canvas, annotationsOnSlide(LIST, 1));
    expect(ranges.red?.map((range) => range.toString())).toEqual(["Body"]);
    canvas.innerHTML = '<div contenteditable="true"><span data-run-id="9-p0-r0">Gone</span></div>';
    expect(textRangesByColor(canvas, annotationsOnSlide(LIST, 1))).toEqual({});
  });
});

describe("PptxAnnotationCanvasLayer", () => {
  it("draws a coloured frame at the object's box without catching the pointer", () => {
    const { getAllByTestId } = render(
      <PptxAnnotationCanvasLayer annotations={LIST} slideIndex={0} items={[ITEM]} />,
    );
    const [frame] = getAllByTestId("pptx-annotation-frame");
    expect(frame.dataset.color).toBe("green");
    expect(frame.className).toContain("pointer-events-none");
    expect(frame.style.left).toBe("5px");
    expect(frame.style.height).toBe("20px");
  });

  it("draws nothing for annotations on other slides", () => {
    const { queryAllByTestId } = render(
      <PptxAnnotationCanvasLayer annotations={LIST} slideIndex={3} items={[ITEM]} />,
    );
    expect(queryAllByTestId("pptx-annotation-frame")).toHaveLength(0);
  });
});
