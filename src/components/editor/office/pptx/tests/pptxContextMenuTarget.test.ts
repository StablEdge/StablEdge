import { describe, expect, it } from "vitest";
import type { EditTarget } from "../../../../../shared/ui/editMenu";
import { PPTX_MENU_TARGET } from "../contextmenu/pptxContextMenuConstants";
import { resolveCanvasMenu } from "../contextmenu/pptxContextMenuTarget";
import { NO_SELECTION, type PptxObjectRef, type PptxSelection } from "../editing/pptxSelection";
import type { PptxImageShape } from "../model/pptxMedia";
import type { PptxTextShape } from "../model/pptxModel";
import type { PptxRenderItem, ShapeBox } from "../render/pptxShapeTreeRenderer";

const SLIDE = 0;

function box(leftPx: number, topPx: number, widthPx: number, heightPx: number): ShapeBox {
  return { leftPx, topPx, widthPx, heightPx };
}

// 命中只读 key、kind、id 和布局盒，夹具里其余字段省略。
const TITLE_ITEM: PptxRenderItem = {
  kind: "text",
  key: "t-title",
  shape: { shapeId: "title" } as PptxTextShape,
  box: box(100, 100, 300, 80),
};
const PHOTO_ITEM: PptxRenderItem = {
  kind: "image",
  key: "i-photo",
  image: { imageId: "photo" } as PptxImageShape,
  box: box(500, 100, 200, 200),
};
const ITEMS = [TITLE_ITEM, PHOTO_ITEM];
const TITLE: PptxObjectRef = { key: "t-title", type: "text", shapeId: "title" };
const PHOTO: PptxObjectRef = { key: "i-photo", type: "image", shapeId: "photo" };
const BOTH: PptxSelection = { kind: "objects", slideIndex: SLIDE, objects: [TITLE, PHOTO] };

const IN_TITLE = { x: 200, y: 140 };
const IN_PHOTO = { x: 600, y: 200 };
const IN_BLANK = { x: 50, y: 450 };

function resolve(selection: PptxSelection, point: { x: number; y: number }) {
  return resolveCanvasMenu({
    slideIndex: SLIDE,
    items: ITEMS,
    selection,
    point,
    editingText: null,
  });
}

describe("resolveCanvasMenu", () => {
  it("selects only an unselected object before opening the object menu", () => {
    const { target, selection } = resolve(NO_SELECTION, IN_PHOTO);
    expect(selection).toEqual({ kind: "objects", slideIndex: SLIDE, objects: [PHOTO] });
    expect(target).toEqual({
      kind: PPTX_MENU_TARGET.OBJECTS,
      slideIndex: SLIDE,
      count: 1,
      shapeId: "photo",
    });
  });

  it("replaces a selection that does not include the clicked object", () => {
    const titleOnly: PptxSelection = { kind: "shape", slideIndex: SLIDE, shapeId: "title" };
    const { selection } = resolve(titleOnly, IN_PHOTO);
    expect(selection).toEqual({ kind: "objects", slideIndex: SLIDE, objects: [PHOTO] });
  });

  it("keeps the whole multi-selection when the clicked object is already selected", () => {
    const { target, selection } = resolve(BOTH, IN_TITLE);
    expect(selection).toBe(BOTH);
    expect(target).toMatchObject({ kind: PPTX_MENU_TARGET.OBJECTS, count: 2, shapeId: "title" });
  });

  it("clears the selection and opens the blank menu in empty space", () => {
    const { target, selection } = resolve(BOTH, IN_BLANK);
    expect(selection).toBe(NO_SELECTION);
    expect(target).toEqual({ kind: PPTX_MENU_TARGET.BLANK, slideIndex: SLIDE });
  });

  it("leaves the selection alone on text being typed", () => {
    const edit: EditTarget = { kind: "editable", element: {} as HTMLElement, range: null };
    const titleOnly: PptxSelection = { kind: "shape", slideIndex: SLIDE, shapeId: "title" };
    const { target, selection } = resolveCanvasMenu({
      slideIndex: SLIDE,
      items: ITEMS,
      selection: titleOnly,
      point: IN_TITLE,
      editingText: edit,
    });
    expect(selection).toBe(titleOnly);
    expect(target).toEqual({
      kind: PPTX_MENU_TARGET.TEXT,
      slideIndex: SLIDE,
      shapeId: "title",
      edit,
    });
  });
});
