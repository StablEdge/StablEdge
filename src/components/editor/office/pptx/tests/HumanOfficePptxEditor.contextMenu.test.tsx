import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { OFFICE_EDITOR_ATTR } from "../../../../../features/office-save/constants";
import { DEFAULT_SLIDE_WIDTH_EMU, SLIDE_CANVAS_WIDTH_PX } from "../constants";
import { PPTX_CONTEXT_MENU_TEST_ID } from "../contextmenu/pptxContextMenuConstants";
import { NO_SELECTION, type PptxObjectRef, type PptxSelection } from "../editing/pptxSelection";
import type { PptxHistoryControls } from "../history/usePptxHistory";
import { HumanOfficePptxEditor } from "../ui/HumanOfficePptxEditor";
import { deckFixture, slideFixture, textShapeFixture, type EmuBox } from "./pptxFixtures";

// 本文件不初始化 i18n：菜单文案就是键名。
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
const IN_BLANK = { clientX: 650, clientY: 300 };

function historyControls(overrides: Partial<PptxHistoryControls> = {}): PptxHistoryControls {
  return {
    canUndo: true,
    canRedo: false,
    busy: false,
    undo: vi.fn(async () => true),
    redo: vi.fn(async () => true),
    ...overrides,
  } as unknown as PptxHistoryControls;
}

function renderEditor(
  selection: PptxSelection = NO_SELECTION,
  // 不开菜单传 null：传 undefined 会落到默认值上。
  contextMenu: { history?: PptxHistoryControls } | null = { history: historyControls() },
) {
  const onSelect = vi.fn<(next: PptxSelection) => void>();
  const onSelectSlide = vi.fn<(index: number) => void>();
  // 外面包一层 Office 编辑器根节点（OfficeEditorBody 里由保存会话挂上）：关菜单时从这里找焦点落脚点。
  render(
    <div {...{ [OFFICE_EDITOR_ATTR]: "" }}>
      <HumanOfficePptxEditor
        model={DECK}
        currentSlideIndex={SLIDE}
        selection={selection}
        zoom={1}
        onSelectSlide={onSelectSlide}
        onSelect={onSelect}
        onZoomChange={vi.fn()}
        path="D:/deck.pptx"
        workspaceRoot={null}
        onCommitParagraph={vi.fn()}
        contextMenu={contextMenu ?? undefined}
      />
    </div>,
  );
  const scroller = screen.getByTestId("pptx-canvas").parentElement?.parentElement;
  const root = document.querySelector<HTMLElement>("[data-doc-paging-focus-root]");
  if (!scroller || !root) throw new Error("editor not rendered");
  // jsdom 不做布局，所有矩形都是 0：给滚动区一个可见尺寸后，指针坐标就等于画布坐标。
  Object.defineProperty(scroller, "clientWidth", { value: VIEWPORT_PX });
  Object.defineProperty(scroller, "clientHeight", { value: VIEWPORT_PX });
  return { onSelect, onSelectSlide, scroller, root };
}

function menu(): HTMLElement | null {
  return screen.queryByTestId(PPTX_CONTEXT_MENU_TEST_ID);
}

function item(label: string): HTMLButtonElement {
  return screen.getByText(label).closest("button") as HTMLButtonElement;
}

describe("PPTX context menu", () => {
  it("selects an unselected object, then opens the object menu", () => {
    const { onSelect, scroller } = renderEditor();
    fireEvent.contextMenu(scroller, IN_TITLE);
    expect(onSelect).toHaveBeenLastCalledWith(TITLE_SELECTED);
    expect(menu()).not.toBeNull();
    expect(screen.getByText("office.pptx.contextMenu.copyObjects")).toBeTruthy();
  });

  it("keeps a multi-selection that includes the clicked object", () => {
    const { onSelect, scroller } = renderEditor(BOTH_SELECTED);
    fireEvent.contextMenu(scroller, IN_TITLE);
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByText("office.pptx.contextMenu.selectedHeader")).toBeTruthy();
  });

  it("does not touch the selection on a right-button press", () => {
    const { onSelect, scroller } = renderEditor(TITLE_SELECTED);
    fireEvent.mouseDown(scroller, { ...IN_BLANK, button: 2 });
    fireEvent.mouseUp(window);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("opens the blank menu with undo greyed out when there is nothing to undo", () => {
    const history = historyControls({ canUndo: false });
    const { scroller } = renderEditor(NO_SELECTION, { history });
    fireEvent.contextMenu(scroller, IN_BLANK);
    expect(item("office.pptx.contextMenu.undo").disabled).toBe(true);
    expect(item("office.pptx.contextMenu.copySlide").disabled).toBe(false);
  });

  it("claims the right-click so the global edit menu stays away", () => {
    const { scroller } = renderEditor();
    const claimed = !fireEvent.contextMenu(scroller, IN_BLANK);
    expect(claimed).toBe(true);
  });

  it("leaves right-clicks to the global edit menu when not enabled", () => {
    const { scroller } = renderEditor(NO_SELECTION, null);
    const claimed = !fireEvent.contextMenu(scroller, IN_BLANK);
    expect(claimed).toBe(false);
    expect(menu()).toBeNull();
  });

  it("closes and hands focus back to the editor root after picking an item", async () => {
    const { onSelect, scroller, root } = renderEditor(TITLE_SELECTED);
    fireEvent.contextMenu(scroller, IN_TITLE);
    (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.click(item("office.pptx.contextMenu.clearSelection"));
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(root);
    // 动作在弹层卸载、还完焦点之后才执行。
    await waitFor(() => expect(onSelect).toHaveBeenLastCalledWith(NO_SELECTION));
  });

  it("keeps a multi-selection when the right button goes down on one of its texts", () => {
    const { onSelect } = renderEditor(BOTH_SELECTED);
    const [titleText] = Array.from(
      document.querySelectorAll<HTMLElement>(
        '[data-testid="pptx-canvas"] [contenteditable="true"]',
      ),
    );
    if (!titleText) throw new Error("no editable text");
    fireEvent.mouseDown(titleText, { ...IN_TITLE, button: 2 });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("turns to the right-clicked thumbnail's slide and opens the slide menu", () => {
    const { onSelectSlide } = renderEditor();
    const thumb = screen.getByTestId("pptx-slide-rail").querySelector("button");
    if (!thumb) throw new Error("no thumbnail");
    fireEvent.contextMenu(thumb);
    expect(onSelectSlide).toHaveBeenCalledWith(SLIDE);
    expect(screen.getByText("office.pptx.contextMenu.copyThisSlide")).toBeTruthy();
  });
});
