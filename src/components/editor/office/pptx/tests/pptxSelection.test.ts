import { describe, expect, it } from "vitest";
import {
  isObjectSelected,
  NO_SELECTION,
  objectsSelection,
  primarySelectedShapeId,
  selectedObjects,
  toggleObject,
  type PptxObjectRef,
  type PptxSelection,
} from "../editing/pptxSelection";
import { applySelectionStyle, selectionEffectiveStyle } from "../editing/pptxSelectionStyle";
import type { PptxModel } from "../model/pptxModel";
import { deckFixture, slideFixture, textShapeFixture } from "./pptxFixtures";

const SLIDE = 0;
const TITLE: PptxObjectRef = { key: "t-title", type: "text", shapeId: "title" };
const NOTE: PptxObjectRef = { key: "t-note", type: "text", shapeId: "note" };
const PHOTO: PptxObjectRef = { key: "i-photo", type: "image", shapeId: "photo" };
const TABLE: PptxObjectRef = { key: "tbl-grid", type: "table", shapeId: "grid" };
const ALL = [PHOTO, TABLE, TITLE, NOTE];

describe("objectsSelection", () => {
  it("is none for an empty list", () => {
    expect(objectsSelection(SLIDE, [])).toBe(NO_SELECTION);
  });

  it("writes a single text box as a shape selection", () => {
    expect(objectsSelection(SLIDE, [TITLE])).toEqual({
      kind: "shape",
      slideIndex: SLIDE,
      shapeId: "title",
    });
  });

  it("keeps a single non-text object, or several objects, as an objects selection", () => {
    expect(objectsSelection(SLIDE, [PHOTO])).toEqual({
      kind: "objects",
      slideIndex: SLIDE,
      objects: [PHOTO],
    });
    expect(objectsSelection(SLIDE, [TITLE, NOTE]).kind).toBe("objects");
  });
});

describe("primarySelectedShapeId", () => {
  it("is null without a selection", () => {
    expect(primarySelectedShapeId(NO_SELECTION)).toBeNull();
  });

  it("is the owning shape for shape, paragraph and run selections", () => {
    const shape = { slideIndex: SLIDE, shapeId: "title" };
    expect(primarySelectedShapeId({ kind: "shape", ...shape })).toBe("title");
    expect(primarySelectedShapeId({ kind: "paragraph", ...shape, paragraphId: "p0" })).toBe(
      "title",
    );
    expect(primarySelectedShapeId({ kind: "run", ...shape, paragraphId: "p0", runId: "r0" })).toBe(
      "title",
    );
  });

  it("is the first member of an objects selection", () => {
    expect(primarySelectedShapeId(objectsSelection(SLIDE, [PHOTO, NOTE]))).toBe("photo");
  });
});

describe("isObjectSelected / selectedObjects", () => {
  it("matches members of an objects selection by key", () => {
    const selection = objectsSelection(SLIDE, [PHOTO, NOTE]);
    expect(selectedObjects(selection, ALL)).toEqual([PHOTO, NOTE]);
  });

  it("counts a paragraph selection on the text box that owns it", () => {
    const selection: PptxSelection = {
      kind: "paragraph",
      slideIndex: SLIDE,
      shapeId: "title",
      paragraphId: "title-p0",
    };
    expect(selectedObjects(selection, ALL)).toEqual([TITLE]);
  });

  it("counts a paragraph inside a table cell on the table", () => {
    const selection: PptxSelection = {
      kind: "paragraph",
      slideIndex: SLIDE,
      shapeId: "grid",
      paragraphId: "grid-r0c0-p0",
    };
    expect(selectedObjects(selection, ALL)).toEqual([TABLE]);
  });

  it("does not match an image that happens to share the id of the selected text box", () => {
    const twin: PptxObjectRef = { key: "i-title", type: "image", shapeId: "title" };
    expect(isObjectSelected(objectsSelection(SLIDE, [TITLE]), twin)).toBe(false);
  });

  it("selects nothing when there is no selection", () => {
    expect(selectedObjects(NO_SELECTION, ALL)).toEqual([]);
  });
});

describe("toggleObject", () => {
  it("adds an object that is not selected yet", () => {
    const next = toggleObject(objectsSelection(SLIDE, [TITLE]), SLIDE, PHOTO, ALL);
    expect(selectedObjects(next, ALL)).toEqual([PHOTO, TITLE]);
  });

  it("removes an object that is already selected", () => {
    const next = toggleObject(objectsSelection(SLIDE, [TITLE, PHOTO]), SLIDE, PHOTO, ALL);
    expect(next).toEqual({ kind: "shape", slideIndex: SLIDE, shapeId: "title" });
  });

  it("clears the selection when the last object is toggled off", () => {
    expect(toggleObject(objectsSelection(SLIDE, [PHOTO]), SLIDE, PHOTO, ALL)).toBe(NO_SELECTION);
  });
});

describe("selection style with several objects", () => {
  const BOX = { xEmu: 0, yEmu: 0, cxEmu: 1000000, cyEmu: 500000 };
  const deck = deckFixture([
    slideFixture(SLIDE, [
      textShapeFixture("title", BOX),
      textShapeFixture("note", BOX),
      textShapeFixture("footer", BOX),
    ]),
  ]);

  function boldOf(model: PptxModel, shapeId: string): boolean | undefined {
    const shape = model.slides[SLIDE].shapes.find((s) => s.shapeId === shapeId);
    return shape?.paragraphs[0].runs[0].style.bold;
  }

  it("applies the patch to every selected text box and leaves the others alone", () => {
    const selection = objectsSelection(SLIDE, [PHOTO, TITLE, NOTE]);
    const next = applySelectionStyle(deck, selection, { bold: true });
    expect(boldOf(next, "title")).toBe(true);
    expect(boldOf(next, "note")).toBe(true);
    expect(boldOf(next, "footer")).toBe(false);
    expect(boldOf(deck, "title")).toBe(false);
  });

  it("reads the toolbar style from the first selected text box", () => {
    const bolded = applySelectionStyle(deck, objectsSelection(SLIDE, [NOTE]), { bold: true });
    const selection = objectsSelection(SLIDE, [PHOTO, NOTE, TITLE]);
    expect(selectionEffectiveStyle(bolded, selection)?.bold).toBe(true);
  });

  it("has no toolbar style when no text box is selected", () => {
    expect(selectionEffectiveStyle(deck, objectsSelection(SLIDE, [PHOTO, TABLE]))).toBeNull();
  });
});
