/**
 * Markdown 预览选区浮条水平夹边（11-23 ⑤）：选区贴着预览滚动容器左右边时，浮条按实际宽度整条夹在容器里。
 */
import { useRef } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComposerContent } from "../../chat/composerContent";
import { SELECTION_BAR_EDGE_MARGIN } from "../selection-toolbar/selectionBarPlacement";
import { AnnotationSelectionBar } from "./AnnotationSelectionBar";

vi.mock("../../chat/composerInsert", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../chat/composerInsert")>()),
  insertIntoComposer: (_threadId: string, _content: ComposerContent) => true,
}));
vi.mock("../../side-ask/sideAsk", () => ({
  askContentInSidePane: () => true,
  useCanSplitAside: () => true,
}));

const BAR = "markdown-selection-toolbar";
/** 预览滚动容器占视口 100..600，浮条宽 200。 */
const ROOT = { left: 100, width: 500 };
const BAR_WIDTH = 200;
const HALF = BAR_WIDTH / 2;

function Harness() {
  const ref = useRef<HTMLElement>(null);
  return (
    <>
      <div
        data-testid="preview-scroll"
        style={{ overflowY: "auto" }}
        ref={(el) => {
          if (el) el.getBoundingClientRect = () => new DOMRect(ROOT.left, 0, ROOT.width, 400);
        }}
      >
        <article ref={ref}>
          <p id="para">Alpha beta gamma</p>
        </article>
      </div>
      <AnnotationSelectionBar articleRef={ref} toChatText={(text) => text} />
    </>
  );
}

/** 选中一个词，并让它的矩形落在 left..left+20。 */
function selectAt(left: number) {
  Range.prototype.getBoundingClientRect = () => new DOMRect(left, 10, 20, 16);
  const text = document.getElementById("para")!.firstChild!;
  const range = document.createRange();
  range.setStart(text, 6);
  range.setEnd(text, 10);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  vi.useFakeTimers();
  fireEvent.pointerUp(document, { button: 0 });
  act(() => {
    vi.runAllTimers();
  });
  vi.useRealTimers();
}

function barLeft(): number {
  return Number.parseFloat(screen.getByTestId(BAR).style.left);
}

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(BAR_WIDTH);
});

afterEach(() => {
  vi.restoreAllMocks();
  window.getSelection()?.removeAllRanges();
});

describe("Markdown 预览选区浮条水平夹边", () => {
  it("选区贴容器右边：浮条整条留在容器里", () => {
    render(<Harness />);
    selectAt(ROOT.left + ROOT.width - 20);
    expect(barLeft()).toBe(ROOT.left + ROOT.width - SELECTION_BAR_EDGE_MARGIN - HALF);
  });

  it("选区贴容器左边：浮条整条留在容器里", () => {
    render(<Harness />);
    selectAt(ROOT.left);
    expect(barLeft()).toBe(ROOT.left + SELECTION_BAR_EDGE_MARGIN + HALF);
  });

  it("选区在中间：仍居中对齐选区", () => {
    render(<Harness />);
    selectAt(340);
    expect(barLeft()).toBe(350);
  });
});
