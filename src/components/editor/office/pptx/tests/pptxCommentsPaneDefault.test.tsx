/**
 * PPT 批注栏（用户 11-22 反馈）：打开文件默认收起；文件里有批注时「显示批注」按钮带红色计数角标
 * （全文件批注串数，含已解决、不含回复），没有批注不画；用户手动展开 / 收起后，同一个文件里保持。
 */
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PptxCommentRibbonGroup } from "../comments/PptxCommentRibbonGroup";
import { PptxCommentsPane } from "../comments/PptxCommentsPane";
import { PptxCommentsProvider } from "../comments/pptxCommentsContext";
import { PPTX_COMMENT_FORMAT, PPTX_COMMENT_TEST_ID } from "../comments/pptxCommentConstants";
import type { PptxCommentEntry } from "../comments/pptxCommentTypes";
import type { PptxCommentSessionLike } from "../comments/usePptxCommentActions";
import { usePptxCommentsController } from "../comments/usePptxCommentsController";
import type { PptxModel } from "../model/pptxModel";

const PATH = "C:/w/deck.pptx";
const OTHER_PATH = "C:/w/other.pptx";
const SESSION = {
  dirty: false,
  baseDataUrl: null,
  save: vi.fn(),
  noteWritten: vi.fn(),
  rebase: vi.fn(),
} as unknown as PptxCommentSessionLike;

function entry(id: string, overrides: Partial<PptxCommentEntry> = {}): PptxCommentEntry {
  return {
    id,
    parentId: null,
    format: PPTX_COMMENT_FORMAT.LEGACY,
    author: "Ann",
    initials: "A",
    date: null,
    text: `comment ${id}`,
    resolved: false,
    xEmu: 0,
    yEmu: 0,
    anchorShapeId: null,
    ...overrides,
  };
}

/** 两页：第 1 页一串（带一条回复），第 2 页两串（其中一串已解决）→ 全文件 3 串。 */
function modelWith(slides: PptxCommentEntry[][]): PptxModel {
  return {
    slides: slides.map((_, index) => ({ index })),
    slideWidthEmu: 9144000,
    slideHeightEmu: 6858000,
    comments: { format: PPTX_COMMENT_FORMAT.LEGACY, slides },
  } as unknown as PptxModel;
}
const WITH_COMMENTS = modelWith([
  [entry("c1"), entry("c2", { parentId: "c1" })],
  [entry("c3"), entry("c4", { resolved: true })],
]);
const NO_COMMENTS = modelWith([[], []]);

function Harness({ path, model, slide = 0 }: { path: string; model: PptxModel; slide?: number }) {
  const comments = usePptxCommentsController({
    path,
    model,
    session: SESSION,
    currentSlideIndex: slide,
    goToSlide: () => undefined,
    selectedShapeId: () => null,
  });
  return (
    <PptxCommentsProvider value={comments}>
      <PptxCommentRibbonGroup />
      <PptxCommentsPane />
    </PptxCommentsProvider>
  );
}

function pane(container: HTMLElement): Element | null {
  return container.querySelector("aside");
}

function toggle() {
  fireEvent.click(screen.getByTestId(PPTX_COMMENT_TEST_ID.SHOW_BUTTON));
}

describe("PPT comments pane default", () => {
  it("starts collapsed and counts every thread in the file", () => {
    const { result } = renderHook(() =>
      usePptxCommentsController({
        path: PATH,
        model: WITH_COMMENTS,
        session: SESSION,
        currentSlideIndex: 0,
        goToSlide: () => undefined,
        selectedShapeId: () => null,
      }),
    );
    expect(result.current.visible).toBe(false);
    expect(result.current.totalThreads).toBe(3);
  });

  it("renders no pane by default and a badge with the file-wide count", () => {
    const { container } = render(<Harness path={PATH} model={WITH_COMMENTS} />);
    expect(pane(container)).toBeNull();
    const button = screen.getByTestId(PPTX_COMMENT_TEST_ID.SHOW_BUTTON);
    expect(button).toHaveAttribute("aria-pressed", "false");
    const badge = screen.getByTestId(PPTX_COMMENT_TEST_ID.COUNT_BADGE);
    expect(button).toContainElement(badge);
    expect(badge.firstElementChild?.textContent).toBe("3");
  });

  it("draws no badge when the file has no comments", () => {
    const { container } = render(<Harness path={PATH} model={NO_COMMENTS} />);
    expect(pane(container)).toBeNull();
    expect(screen.queryByTestId(PPTX_COMMENT_TEST_ID.COUNT_BADGE)).toBeNull();
  });

  it("keeps the user's choice within the same file, resets for another file", () => {
    const { container, rerender } = render(<Harness path={PATH} model={WITH_COMMENTS} />);
    toggle();
    expect(pane(container)).not.toBeNull();
    expect(screen.getByTestId(PPTX_COMMENT_TEST_ID.SHOW_BUTTON)).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // 翻页、批注写盘后换了新模型：仍然展开。
    rerender(<Harness path={PATH} model={WITH_COMMENTS} slide={1} />);
    expect(pane(container)).not.toBeNull();
    rerender(<Harness path={PATH} model={modelWith([[entry("c1")], []])} slide={1} />);
    expect(pane(container)).not.toBeNull();
    expect(
      screen.getByTestId(PPTX_COMMENT_TEST_ID.COUNT_BADGE).firstElementChild?.textContent,
    ).toBe("1");

    // 手动收起也保持。
    toggle();
    rerender(<Harness path={PATH} model={WITH_COMMENTS} slide={0} />);
    expect(pane(container)).toBeNull();

    // 展开后换到另一个文件：回到默认收起。
    toggle();
    expect(pane(container)).not.toBeNull();
    act(() => {
      rerender(<Harness path={OTHER_PATH} model={WITH_COMMENTS} />);
    });
    expect(pane(container)).toBeNull();
  });
});
