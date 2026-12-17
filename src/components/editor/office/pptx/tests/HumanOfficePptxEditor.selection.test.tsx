import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SLIDE_WIDTH_EMU, SLIDE_CANVAS_WIDTH_PX } from "../constants";
import { NO_SELECTION, type PptxObjectRef, type PptxSelection } from "../editing/pptxSelection";
import { HumanOfficePptxEditor } from "../ui/HumanOfficePptxEditor";
import { deckFixture, slideFixture, textShapeFixture, type EmuBox } from "./pptxFixtures";

/** 缩放为 1 时，画布上 1 个 CSS 像素对应的 EMU 数。 */
const EMU_PER_PX = DEFAULT_SLIDE_WIDTH_EMU / SLIDE_CANVAS_WIDTH_PX;
const VIEWPORT_PX = 2000;
const SLIDE = 0;

function emuBox(leftPx: number, topPx: number, widthPx: number, heightPx: number): EmuBox {
  return {
    xEmu: leftPx * EMU_PER_PX,
    yEmu: topPx * EMU_PER_PX,
    cxEmu: widthPx * EMU_PER_PX,
    cyEmu: heightPx * EMU_PER_PX,
  };
}

// 标题占 (100..300, 50..110)，便签占 (400..600, 50..110)，其余是空白。
const DECK = deckFixture([
  slideFixture(SLIDE, [
    textShapeFixture("title", emuBox(100, 50, 200, 60)),
    textShapeFixture("note", emuBox(400, 50, 200, 60)),
  ]),
]);
const TITLE: PptxObjectRef = { key: "t-title", type: "text", shapeId: "title" };
const NOTE: PptxObjectRef = { key: "t-note", type: "text", shapeId: "note" };
const TITLE_SELECTED: PptxSelection = { kind: "shape", slideIndex: SLIDE, shapeId: "title" };
const BOTH_SELECTED: PptxSelection = { kind: "objects", slideIndex: SLIDE, objects: [TITLE, NOTE] };

const IN_TITLE = { clientX: 200, clientY: 80 };
const IN_NOTE = { clientX: 500, clientY: 80 };
const IN_BLANK = { clientX: 650, clientY: 300 };

function renderEditor(selection: PptxSelection = NO_SELECTION) {
  const onSelect = vi.fn<(next: PptxSelection) => void>();
  render(
    <HumanOfficePptxEditor
      model={DECK}
      currentSlideIndex={SLIDE}
      selection={selection}
      zoom={1}
      onSelectSlide={vi.fn()}
      onSelect={onSelect}
      onZoomChange={vi.fn()}
      path="D:/deck.pptx"
      workspaceRoot={null}
      onCommitParagraph={vi.fn()}
    />,
  );
  const scroller = screen.getByTestId("pptx-canvas").parentElement?.parentElement;
  const root = document.querySelector<HTMLElement>("[data-doc-paging-focus-root]");
  if (!scroller || !root) throw new Error("editor not rendered");
  // jsdom 不做布局，所有矩形都是 0：给滚动区一个可见尺寸后，指针坐标就等于画布坐标。
  Object.defineProperty(scroller, "clientWidth", { value: VIEWPORT_PX });
  Object.defineProperty(scroller, "clientHeight", { value: VIEWPORT_PX });
  return { onSelect, scroller, root };
}

function marquee(): HTMLElement {
  return screen.getByTestId("pptx-marquee");
}

function editableParagraphs(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[contenteditable="true"]'));
}

describe("PPTX object selection", () => {
  it("selects the object under a click once the mouse is released", () => {
    const { onSelect, scroller } = renderEditor();
    fireEvent.mouseDown(scroller, IN_TITLE);
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.mouseUp(window);
    expect(onSelect).toHaveBeenLastCalledWith(TITLE_SELECTED);
  });

  it("clears the selection on a click in empty space", () => {
    const { onSelect, scroller } = renderEditor(TITLE_SELECTED);
    fireEvent.mouseDown(scroller, IN_BLANK);
    fireEvent.mouseUp(window);
    expect(onSelect).toHaveBeenLastCalledWith(NO_SELECTION);
  });

  it("adds an object with Shift + click", () => {
    const { onSelect, scroller } = renderEditor(TITLE_SELECTED);
    fireEvent.mouseDown(scroller, { ...IN_NOTE, shiftKey: true });
    fireEvent.mouseUp(window);
    expect(onSelect).toHaveBeenLastCalledWith(BOTH_SELECTED);
  });

  it("removes a selected object with Ctrl + click", () => {
    const { onSelect, scroller } = renderEditor(BOTH_SELECTED);
    fireEvent.mouseDown(scroller, { ...IN_NOTE, ctrlKey: true });
    fireEvent.mouseUp(window);
    expect(onSelect).toHaveBeenLastCalledWith(TITLE_SELECTED);
  });

  it("ignores right and middle buttons", () => {
    const { onSelect, scroller } = renderEditor();
    fireEvent.mouseDown(scroller, { ...IN_TITLE, button: 2 });
    fireEvent.mouseUp(window);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("selects fully enclosed objects while dragging a marquee", () => {
    const { onSelect, scroller } = renderEditor();
    fireEvent.mouseDown(scroller, { clientX: 50, clientY: 20 });
    fireEvent.mouseMove(window, { clientX: 52, clientY: 21 });
    expect(marquee().hidden).toBe(true);
    expect(onSelect).not.toHaveBeenCalled();

    // 框住标题，便签只碰到一半。
    fireEvent.mouseMove(window, { clientX: 450, clientY: 150 });
    expect(marquee().hidden).toBe(false);
    expect(marquee().style.width).toBe("400px");
    expect(onSelect).toHaveBeenLastCalledWith(TITLE_SELECTED);

    fireEvent.mouseMove(window, { clientX: 650, clientY: 150 });
    expect(onSelect).toHaveBeenLastCalledWith(BOTH_SELECTED);

    fireEvent.mouseUp(window);
    expect(marquee().hidden).toBe(true);
    expect(onSelect).toHaveBeenCalledTimes(2);
  });

  it("keeps the previous selection when dragging with Shift held", () => {
    const { onSelect, scroller } = renderEditor(TITLE_SELECTED);
    fireEvent.mouseDown(scroller, { clientX: 380, clientY: 20, shiftKey: true });
    fireEvent.mouseMove(window, { clientX: 650, clientY: 150 });
    fireEvent.mouseUp(window);
    expect(onSelect).toHaveBeenLastCalledWith(BOTH_SELECTED);
  });

  it("restores the previous selection when Esc cancels a marquee", () => {
    const { onSelect, scroller, root } = renderEditor(TITLE_SELECTED);
    fireEvent.mouseDown(scroller, IN_BLANK);
    fireEvent.mouseMove(window, { clientX: 690, clientY: 390 });
    expect(onSelect).toHaveBeenLastCalledWith(NO_SELECTION);

    fireEvent.keyDown(root, { key: "Escape" });
    expect(marquee().hidden).toBe(true);
    expect(onSelect).toHaveBeenLastCalledWith(TITLE_SELECTED);

    fireEvent.mouseUp(window);
    expect(onSelect).toHaveBeenCalledTimes(2);
  });

  it("selects every object on the slide with Ctrl+A", () => {
    const { onSelect, root } = renderEditor();
    expect(fireEvent.keyDown(root, { key: "a", ctrlKey: true })).toBe(false);
    expect(onSelect).toHaveBeenLastCalledWith(BOTH_SELECTED);
  });

  it("clears the selection with Esc", () => {
    const { onSelect, root } = renderEditor(BOTH_SELECTED);
    fireEvent.keyDown(root, { key: "Escape" });
    expect(onSelect).toHaveBeenLastCalledWith(NO_SELECTION);
  });

  it("leaves Esc alone when nothing is selected", () => {
    const { onSelect, root } = renderEditor();
    expect(fireEvent.keyDown(root, { key: "Escape" })).toBe(true);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("keeps a plain click on text as the way into typing", () => {
    const { onSelect } = renderEditor();
    fireEvent.mouseDown(editableParagraphs()[0], IN_TITLE);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenLastCalledWith({
      kind: "paragraph",
      slideIndex: SLIDE,
      shapeId: "title",
      paragraphId: "title-p0",
    });
  });

  it("selects the whole text box on Shift + click on its text", () => {
    const { onSelect } = renderEditor(TITLE_SELECTED);
    fireEvent.mouseDown(editableParagraphs()[1], { ...IN_NOTE, shiftKey: true });
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenLastCalledWith(BOTH_SELECTED);
  });

  it("draws a frame per selected object and shows how many are selected", () => {
    renderEditor(BOTH_SELECTED);
    expect(screen.getAllByTestId("pptx-selected-object")).toHaveLength(2);
    expect(screen.getByTestId("pptx-selected-count")).toBeInTheDocument();
  });

  it("shows no frame or count when nothing is selected", () => {
    renderEditor();
    expect(screen.queryByTestId("pptx-selected-object")).toBeNull();
    expect(screen.queryByTestId("pptx-selected-count")).toBeNull();
  });
});
