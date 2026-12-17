import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_SLIDE_HEIGHT_EMU,
  DEFAULT_SLIDE_WIDTH_EMU,
  PPTX_ALIGN,
  PPTX_ANCHOR,
} from "../constants";
import type { PptxModel, PptxSlide, PptxTextShape } from "../model/pptxModel";
import { OfficeEditorBody } from "../../OfficeEditorBody";

const session = vi.hoisted(() => ({ model: null as PptxModel | null }));

vi.mock("../../../../../features/office-save/useOfficeEditSession", () => ({
  useOfficeEditSession: () => ({
    model: session.model,
    setModel: () => {},
    baseDataUrl: null,
    error: null,
    pendingCount: 0,
    dirty: false,
    saving: false,
    saveError: null,
    save: async () => ({ ok: true }),
    // 容器把保存快捷键和撤销快捷键串在同一个 onKeyDownCapture 里，这里要给一个真函数。
    containerProps: { onKeyDownCapture: () => {} },
  }),
}));

vi.mock("../../../../../features/office-save/OfficeSaveControls", () => ({
  OfficeSaveControls: () => null,
}));

const SLIDE_COUNT = 40;

function textShape(): PptxTextShape {
  return {
    shapeId: "s1",
    name: "title",
    xEmu: 0,
    yEmu: 0,
    cxEmu: 3000000,
    cyEmu: 1000000,
    anchor: PPTX_ANCHOR.TOP,
    fillHex: null,
    fillColor: null,
    gradient: null,
    line: null,
    geometry: null,
    transform: { rotationDeg: 0, flipH: false, flipV: false },
    shadow: null,
    effects: null,
    groupKey: null,
    groupEffects: null,
    textInsets: { leftEmu: 0, rightEmu: 0, topEmu: 0, bottomEmu: 0 },
    wrap: "square",
    autofit: null,
    paragraphs: [
      {
        id: "s1-p0",
        align: PPTX_ALIGN.LEFT,
        bullet: false,
        bulletColorHex: null,
        metrics: {
          marginLeftEmu: null,
          indentEmu: null,
          spaceBeforePct: null,
          spaceBeforePt: null,
          spaceAfterPct: null,
          spaceAfterPt: null,
          lineSpacingPct: null,
          lineSpacingPt: null,
        },
        runs: [
          {
            id: "s1-p0-r0",
            text: "Title",
            style: {
              fontFamily: "Calibri",
              fontSizeHpt: 1800,
              bold: false,
              italic: false,
              underline: false,
              colorHex: "#222222",
              shadow: null,
            },
          },
        ],
      },
    ],
  };
}

function slide(index: number): PptxSlide {
  return {
    index,
    partName: `ppt/slides/slide${index + 1}.xml`,
    graphics: [],
    shapes: index === 0 ? [textShape()] : [],
    images: [],
    tables: [],
    charts: [],
    background: null,
  };
}

function deck(): PptxModel {
  return {
    slideWidthEmu: DEFAULT_SLIDE_WIDTH_EMU,
    slideHeightEmu: DEFAULT_SLIDE_HEIGHT_EMU,
    slides: Array.from({ length: SLIDE_COUNT }, (_, i) => slide(i)),
    theme: { colors: { dk1: "#000000", lt1: "#ffffff" }, majorLatin: null, minorLatin: null },
  };
}

function thumbs(): HTMLElement[] {
  return within(screen.getByTestId("pptx-slide-rail")).getAllByRole("button");
}

function currentIndex(): number {
  return thumbs().findIndex((thumb) => thumb.getAttribute("aria-current") === "true");
}

function pagingRoot(): HTMLElement {
  const root = document.querySelector<HTMLElement>("[data-doc-paging-focus-root]");
  if (!root) throw new Error("paging root missing");
  return root;
}

/**
 * 编辑器外壳（翻页监听挂在这里）：第一个孩子是 ribbon，后面的孩子包着画布与缩略图栏。
 * 画布外面可能还套着撤销监听层、和批注栏并排的布局层，所以不数层数，往上找到「第一个孩子
 * 不含画布」的那一层。
 */
function editorShell(): HTMLElement {
  const root = pagingRoot();
  let node = root.parentElement;
  while (node) {
    const first = node.firstElementChild;
    if (first && !first.contains(root)) return node;
    node = node.parentElement;
  }
  throw new Error("editor shell missing");
}

function ribbonElement(): HTMLElement {
  const ribbon = editorShell().firstElementChild;
  if (!(ribbon instanceof HTMLElement)) throw new Error("ribbon missing");
  return ribbon;
}

function editableParagraph(): HTMLElement {
  const editable = document.querySelector<HTMLElement>('[contenteditable="true"]');
  if (!editable) throw new Error("editable paragraph missing");
  return editable;
}

function press(key: string, init: { shiftKey?: boolean } = {}): void {
  fireEvent.keyDown(document.activeElement ?? document.body, { key, ...init });
}

let scrollSpy: ReturnType<typeof vi.fn<(arg?: boolean | ScrollIntoViewOptions) => void>>;

beforeEach(() => {
  session.model = deck();
  scrollSpy = vi.fn<(arg?: boolean | ScrollIntoViewOptions) => void>();
  Element.prototype.scrollIntoView = scrollSpy;
  render(<OfficeEditorBody path="D:/deck.pptx" name="deck.pptx" dataUrl="data:," byteSize={1} />);
});

afterEach(() => {
  (document.activeElement as HTMLElement | null)?.blur();
  Reflect.deleteProperty(Element.prototype, "scrollIntoView");
});

describe("PPTX keyboard paging", () => {
  it("pages with arrows, PageUp/Down, Home/End and Space once the canvas has focus", () => {
    pagingRoot().focus();
    press("ArrowRight");
    expect(currentIndex()).toBe(1);
    press("ArrowDown");
    press("PageDown");
    expect(currentIndex()).toBe(3);
    press("ArrowUp");
    press("ArrowLeft");
    press("PageUp");
    expect(currentIndex()).toBe(0);
    press("ArrowLeft");
    expect(currentIndex()).toBe(0);
    press("End");
    expect(currentIndex()).toBe(SLIDE_COUNT - 1);
    press("ArrowRight");
    expect(currentIndex()).toBe(SLIDE_COUNT - 1);
    press("Home");
    expect(currentIndex()).toBe(0);
    press(" ");
    expect(currentIndex()).toBe(1);
    press(" ", { shiftKey: true });
    expect(currentIndex()).toBe(0);
  });

  it("scrolls the thumbnail rail to the current slide", () => {
    pagingRoot().focus();
    scrollSpy.mockClear();
    press("End");
    expect(scrollSpy).toHaveBeenCalledWith({ block: "nearest" });
    expect(scrollSpy.mock.contexts.at(-1)).toBe(thumbs()[SLIDE_COUNT - 1]);
  });

  it("does not page while editing text; Esc leaves editing and paging works again", () => {
    const editable = editableParagraph();
    // jsdom 里 contenteditable 不可聚焦，补 tabindex 模拟「光标在文字里」。
    editable.setAttribute("tabindex", "-1");
    editable.focus();
    expect(document.activeElement).toBe(editable);
    for (const key of ["ArrowRight", "ArrowDown", " ", "End"]) {
      expect(fireEvent.keyDown(editable, { key })).toBe(true);
    }
    expect(currentIndex()).toBe(0);

    expect(fireEvent.keyDown(editable, { key: "Escape" })).toBe(false);
    expect(document.activeElement).toBe(pagingRoot());
    press("ArrowRight");
    expect(currentIndex()).toBe(1);
  });

  it("keeps paging after clicking the ribbon arrow, but leaves ribbon selects alone", () => {
    const ribbon = ribbonElement();
    // 按 title 找（本文件不初始化 i18n，title 就是键名）：ribbon 前面还有撤销 / 重做按钮，按序号取会取错。
    const ribbonNext = within(ribbon).getByTitle("office.pptx.nextSlide");
    ribbonNext.focus();
    fireEvent.click(ribbonNext);
    expect(currentIndex()).toBe(1);
    press("ArrowRight");
    expect(currentIndex()).toBe(2);

    press("Home");
    fireEvent.mouseDown(editableParagraph());
    const [fontSelect] = within(ribbon).getAllByRole("combobox");
    expect(fontSelect).not.toBeDisabled();
    fontSelect.focus();
    fireEvent.keyDown(fontSelect, { key: "ArrowDown" });
    expect(currentIndex()).toBe(0);
  });

  it("pages on hover only while no control holds focus", () => {
    fireEvent.mouseEnter(editorShell());
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    expect(currentIndex()).toBe(1);

    const outside = document.createElement("textarea");
    document.body.appendChild(outside);
    outside.focus();
    fireEvent.keyDown(outside, { key: "ArrowRight" });
    expect(currentIndex()).toBe(1);
    outside.remove();
  });
});
