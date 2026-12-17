// @vitest-environment jsdom
import type { TFunction } from "i18next";
import { afterEach, describe, expect, it } from "vitest";
import type { PptxRenderItem } from "../../../../components/editor/office/pptx/render/pptxShapeTreeRenderer";
import {
  slideFixture,
  textShapeFixture,
  type EmuBox,
} from "../../../../components/editor/office/pptx/tests/pptxFixtures";
import { PPTX_SELECTION_KIND, PPTX_TEXT_REFERENCE_LABEL_KEY } from "../constants";
import { pptxSlideReference, pptxTextReference } from "../pptxSelectionReference";
import {
  isObjectLevelSelection,
  nextSnapshot,
  readPptxSelection,
  type PptxSelectionTarget,
} from "../pptxSelectionTarget";

const EMU: EmuBox = { xEmu: 0, yEmu: 0, cxEmu: 1000, cyEmu: 500 };
const TITLE = textShapeFixture("4", EMU, "Title");
const BODY = textShapeFixture("9", EMU, "Body text");
const SLIDE = slideFixture(1, [TITLE, BODY]);
const BODY_ITEM: PptxRenderItem = {
  kind: "text",
  key: "t-9",
  shape: BODY,
  box: { leftPx: 10, topPx: 20, widthPx: 100, heightPx: 40 },
};

// 文案按键名 + 页号回显，断言不依赖具体语言。
const t = ((key: string, options?: { index?: number }) =>
  `${key}#${options?.index ?? ""}`) as unknown as TFunction;
const SOURCE = { path: "/ws/deck.pptx", workspaceRoot: "/ws", t };

afterEach(() => {
  document.body.innerHTML = "";
});

describe("pptxSlideReference", () => {
  it("locates only the selected objects", () => {
    const { ref, plain } = pptxSlideReference(SOURCE, SLIDE, [BODY_ITEM]);
    expect(ref.locator).toEqual({ kind: "pptx", slideIndex: 1, shapeIds: ["9"] });
    expect(ref.text).toBe("Body text");
    expect(plain).toBe("Body text");
  });

  it("references the whole slide without shapeIds when nothing is selected", () => {
    const { ref } = pptxSlideReference(SOURCE, SLIDE, []);
    expect(ref.locator).toEqual({ kind: "pptx", slideIndex: 1 });
  });
});

describe("pptxTextReference", () => {
  it("points at the text box and carries only the selected words", () => {
    const { ref, plain } = pptxTextReference(SOURCE, {
      kind: PPTX_SELECTION_KIND.TEXT,
      slideIndex: 1,
      shapeId: "9",
      paragraphKey: "9-p0-r0",
      offset: 5,
      length: 4,
      text: "text",
    });
    expect(ref.locator).toEqual({ kind: "pptx", slideIndex: 1, shapeIds: ["9"] });
    expect(ref.text).toBe("text");
    expect(ref.label).toBe(`${PPTX_TEXT_REFERENCE_LABEL_KEY}#2`);
    expect(plain).toBe("text");
  });
});

describe("readPptxSelection", () => {
  function mountBody() {
    const canvas = document.createElement("div");
    const editable = document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    const span = document.createElement("span");
    span.setAttribute("data-run-id", "9-p0-r0");
    span.textContent = "Body text";
    editable.append(span);
    canvas.append(editable);
    document.body.append(canvas);
    return { canvas, text: span.firstChild as Text };
  }

  function selectionOf(range: Range | null): Selection {
    return {
      rangeCount: range ? 1 : 0,
      getRangeAt: () => range as Range,
    } as unknown as Selection;
  }

  it("prefers a text selection over selected objects", () => {
    const { canvas, text } = mountBody();
    const range = document.createRange();
    range.setStart(text, 5);
    range.setEnd(text, 9);
    // jsdom 的 Range 没有布局，矩形给个固定值。
    range.getBoundingClientRect = () =>
      ({ top: 1, left: 2, right: 3, bottom: 4 }) as unknown as DOMRect;
    const target = readPptxSelection({
      canvas,
      slide: SLIDE,
      selectedItems: [BODY_ITEM],
      source: SOURCE,
      selection: selectionOf(range),
    });
    expect(target?.anchor).toMatchObject({ kind: PPTX_SELECTION_KIND.TEXT, shapeId: "9" });
    expect(target?.rect).toEqual({ top: 1, left: 2, right: 3, bottom: 4 });
    expect(target?.reference.ref.text).toBe("text");
  });

  it("falls back to the selected objects", () => {
    const { canvas } = mountBody();
    const target = readPptxSelection({
      canvas,
      slide: SLIDE,
      selectedItems: [BODY_ITEM],
      source: SOURCE,
      selection: selectionOf(null),
    });
    expect(target?.anchor).toEqual({
      kind: PPTX_SELECTION_KIND.OBJECTS,
      slideIndex: 1,
      shapeIds: ["9"],
    });
    expect(target?.reference.ref.locator).toEqual({
      kind: "pptx",
      slideIndex: 1,
      shapeIds: ["9"],
    });
  });

  it("treats a typing caret as text editing, not as an object selection", () => {
    expect(isObjectLevelSelection({ kind: "shape", slideIndex: 1, shapeId: "9" })).toBe(true);
    expect(isObjectLevelSelection({ kind: "objects", slideIndex: 1, objects: [] })).toBe(true);
    expect(
      isObjectLevelSelection({
        kind: "paragraph",
        slideIndex: 1,
        shapeId: "9",
        paragraphId: "9-p0",
      }),
    ).toBe(false);
    expect(isObjectLevelSelection({ kind: "none" })).toBe(false);
  });

  it("returns null when there is nothing to act on", () => {
    const { canvas } = mountBody();
    expect(
      readPptxSelection({
        canvas,
        slide: SLIDE,
        selectedItems: [],
        source: SOURCE,
        selection: selectionOf(null),
      }),
    ).toBeNull();
  });
});

describe("nextSnapshot", () => {
  function objectsTarget(shapeIds: string[], top: number): PptxSelectionTarget {
    const built = pptxSlideReference(SOURCE, SLIDE, [BODY_ITEM]);
    return {
      anchor: { kind: PPTX_SELECTION_KIND.OBJECTS, slideIndex: 1, shapeIds },
      rect: { top, left: 0, right: 10, bottom: top + 10 },
      reference: built,
    };
  }

  it("keeps the same object while the selection is unchanged", () => {
    const first = nextSnapshot(null, objectsTarget(["9"], 0));
    expect(nextSnapshot(first, objectsTarget(["9"], 50))).toBe(first);
  });

  it("hands out a new object when the user selects the same thing again", () => {
    const first = nextSnapshot(null, objectsTarget(["9"], 0));
    const again = nextSnapshot(first, objectsTarget(["9"], 50), true);
    expect(again).not.toBe(first);
    expect(again?.rect.top).toBe(50);
  });

  it("hands out a new object when the selection changes, and null when it is gone", () => {
    const first = nextSnapshot(null, objectsTarget(["9"], 0));
    const second = nextSnapshot(first, objectsTarget(["4", "9"], 0));
    expect(second).not.toBe(first);
    expect(second?.anchor).toMatchObject({ shapeIds: ["4", "9"] });
    expect(nextSnapshot(second, null)).toBeNull();
  });

  it("describes objects by the reference label and text by the selected words", () => {
    const objects = nextSnapshot(null, objectsTarget(["9"], 0));
    expect(objects?.text).toBe(objects?.ref?.label);
    const anchor = {
      kind: PPTX_SELECTION_KIND.TEXT,
      slideIndex: 1,
      shapeId: "9",
      paragraphKey: "9-p0-r0",
      offset: 5,
      length: 4,
      text: "text",
    } as const;
    const text = nextSnapshot(null, {
      anchor,
      rect: { top: 0, left: 0, right: 1, bottom: 1 },
      reference: pptxTextReference(SOURCE, anchor),
    });
    expect(text?.text).toBe("text");
    expect(text?.ref?.locator).toEqual({ kind: "pptx", slideIndex: 1, shapeIds: ["9"] });
  });
});
