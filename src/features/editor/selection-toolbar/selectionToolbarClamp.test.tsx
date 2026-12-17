/**
 * 选区浮条水平夹边（11-23 ⑤）：PPT、Word、旧表格三个编辑器挂的共用浮条，选区贴着编辑器右边、左边时，
 * 浮条按实际宽度整条夹在编辑器滚动容器里。Markdown 预览浮条见 AnnotationSelectionBarClamp.test.tsx。
 */
import { cloneElement, type ReactElement } from "react";
import type { TFunction } from "i18next";
import { render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NO_SELECTION } from "../../../components/editor/office/pptx/editing/pptxSelection";
import type { ComposerContent } from "../../chat/composerContent";
import { useDocxSelectionToolbar } from "../../office-docx/selection/useDocxSelectionToolbar";
import type { DocxSelectionController } from "../../office-docx/selection/docxSelectionTypes";
import { usePptxSelectionToolbar } from "../../office-pptx/selection-toolbar/usePptxSelectionToolbar";
import { useXlsxGridSelectionToolbar } from "../../office-xlsx/annotate/useXlsxGridSelectionToolbar";
import { SELECTION_BAR_EDGE_MARGIN } from "./selectionBarPlacement";
import type { EditorSelectionSnapshot, EditorSelectionToolbarProps } from "./selectionToolbarTypes";
import { setPanes, TOOLBAR } from "./selectionToolbarTestUtils";

vi.mock("../../chat/composerInsert", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../chat/composerInsert")>()),
  insertIntoComposer: (_threadId: string, _content: ComposerContent) => true,
}));
vi.mock("../../side-ask/sideAsk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../side-ask/sideAsk")>()),
  askContentInSidePane: () => true,
  useCanSplitAside: () => true,
}));

/** 编辑器滚动容器占视口 100..600，浮条宽 200。 */
const ROOT = { left: 100, width: 500 };
const BAR_WIDTH = 200;
const HALF = BAR_WIDTH / 2;
const MAX_CENTER = ROOT.left + ROOT.width - SELECTION_BAR_EDGE_MARGIN - HALF;
const MIN_CENTER = ROOT.left + SELECTION_BAR_EDGE_MARGIN + HALF;

type Toolbar = ReactElement<EditorSelectionToolbarProps<unknown>>;
const t = ((key: string) => key) as unknown as TFunction;

function pptxToolbar(root: HTMLElement): Toolbar {
  const { result } = renderHook(() =>
    usePptxSelectionToolbar({
      enabled: true,
      source: { path: "C:/w/a.pptx", workspaceRoot: null, t },
      canvasRef: { current: null },
      scrollRootRef: { current: root as HTMLDivElement },
      slide: undefined,
      items: [],
      selectedItems: [],
      selection: NO_SELECTION,
      onSelect: vi.fn(),
    }),
  );
  const overlays = result.current.overlays as ReactElement<{ children: Toolbar[] }>;
  return overlays.props.children[0]!;
}

function docxToolbar(root: HTMLElement): Toolbar {
  const controller: DocxSelectionController = {
    get: () => null,
    set: () => null,
    clear: vi.fn(),
    subscribe: () => () => undefined,
  };
  const { result } = renderHook(() =>
    useDocxSelectionToolbar({
      path: "C:/w/a.docx",
      model: null,
      controller,
      clipboard: { path: "C:/w/a.docx", workspaceRoot: null, wireIdOf: () => null },
      scrollRootRef: { current: root },
    }),
  );
  return result.current.toolbar as Toolbar;
}

/** 旧表格编辑器的滚动容器由 AG Grid 回调填进来；这里直接把网格换成测试容器。 */
function xlsxGridToolbar(root: HTMLElement): Toolbar {
  const { result } = renderHook(() => useXlsxGridSelectionToolbar("C:/w/a.xlsx", "s1"));
  const toolbar = result.current.toolbar as Toolbar;
  const ref = toolbar.props.scrollRootRef as { current: HTMLElement | null };
  ref.current = root;
  return toolbar;
}

const EDITORS = [
  { name: "pptx", make: pptxToolbar },
  { name: "docx", make: docxToolbar },
  { name: "xlsx-grid", make: xlsxGridToolbar },
] as const;

function snapAt(left: number): EditorSelectionSnapshot<unknown> {
  return {
    rect: { top: 10, bottom: 26, left, right: left + 20 },
    text: "x",
    ref: null,
    anchor: "a",
  };
}

function scrollRoot(): HTMLElement {
  const root = document.createElement("div");
  root.getBoundingClientRect = () => new DOMRect(ROOT.left, 0, ROOT.width, 400);
  document.body.appendChild(root);
  return root;
}

function barLeft(): number {
  return Number.parseFloat(screen.getByTestId(TOOLBAR).style.left);
}

beforeEach(() => {
  setPanes(["t1"]);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(BAR_WIDTH);
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe.each(EDITORS)("$name 选区浮条水平夹边", ({ make }) => {
  it("选区贴容器右边：浮条整条留在容器里", () => {
    const toolbar = make(scrollRoot());
    render(cloneElement(toolbar, { selection: snapAt(ROOT.left + ROOT.width - 20) }));
    expect(barLeft()).toBe(MAX_CENTER);
  });

  it("选区贴容器左边：浮条整条留在容器里", () => {
    const toolbar = make(scrollRoot());
    render(cloneElement(toolbar, { selection: snapAt(ROOT.left) }));
    expect(barLeft()).toBe(MIN_CENTER);
  });

  it("选区在中间：仍居中对齐选区", () => {
    const toolbar = make(scrollRoot());
    render(cloneElement(toolbar, { selection: snapAt(340) }));
    expect(barLeft()).toBe(350);
  });
});
