// @vitest-environment jsdom
/** 跨段选区接上写回：接收框里打字交给 onRangeEdit，不再出「暂时不能这样修改」。 */
import { act, render } from "@testing-library/react";
import { useRef } from "react";
import { describe, expect, it, vi } from "vitest";

import type { DocxModel } from "../../model/docxModel";
import type { DocxSelectionEditing } from "../../selection/docxSelectionEditTypes";
import {
  DOCX_RANGE_EDIT_ERROR,
  type DocxSelectionController,
} from "../../selection/docxSelectionTypes";
import { useDocxSelectionLayer } from "../../selection/useDocxSelectionLayer";
import { OFFICE_FOCUS_HOME_ATTR } from "../../../office-save/constants";
import { paragraph, run } from "../__fixtures__/docxReviewFixtures";

const NOTICE = "docx-selection-notice";

const model = {
  blocks: [paragraph("p0", [run("r0", "abc")]), paragraph("p1", [run("r1", "def")])],
} as unknown as DocxModel;

const range = {
  start: { paragraphId: "p0", offset: 1 },
  end: { paragraphId: "p1", offset: 2 },
};

function Harness({
  editing,
  expose,
}: {
  editing: DocxSelectionEditing | null;
  expose: (controller: DocxSelectionController) => void;
}) {
  const scrollRootRef = useRef<HTMLDivElement | null>(null);
  const editorRootRef = useRef<HTMLDivElement | null>(null);
  const layer = useDocxSelectionLayer({
    path: "C:/w/a.docx",
    workspaceRoot: "C:/w",
    model,
    baseModel: model,
    scrollRootRef,
    editorRootRef,
    // 和 DocxEditorBody 一样直接传 review.rangeEditing（useDocxReviewEditing 里 useMemo 过的稳定对象）。
    editing,
    showNewComment: false,
  });
  expose(layer.controller);
  return (
    <div ref={editorRootRef} tabIndex={-1}>
      <div ref={scrollRootRef}>{layer.overlay}</div>
      {layer.notice}
    </div>
  );
}

function typeIntoSink(container: HTMLElement, data: string): Event {
  const sink = container.querySelector<HTMLTextAreaElement>("[data-docx-selection-sink]")!;
  const event = Object.assign(new Event("beforeinput", { bubbles: true, cancelable: true }), {
    inputType: "insertText",
    data,
    isComposing: false,
  });
  act(() => {
    sink.dispatchEvent(event);
  });
  return event;
}

function renderLayer(editing: DocxSelectionEditing | null) {
  let controller: DocxSelectionController | null = null;
  const view = render(<Harness editing={editing} expose={(value) => (controller = value)} />);
  act(() => {
    expect(controller!.set(range, { focus: true })).toBeNull();
  });
  return view;
}

describe("cross-paragraph selection wired to range editing", () => {
  it("hands typed text to onRangeEdit without a blocked notice", () => {
    const editing: DocxSelectionEditing = {
      onRangeEdit: vi.fn(() => ({ ok: true as const, caret: range.start })),
      checkRange: vi.fn(() => null),
    };
    const view = renderLayer(editing);

    const event = typeIntoSink(view.container, "x");

    expect(event.defaultPrevented).toBe(true);
    expect(editing.onRangeEdit).toHaveBeenCalledWith(range, ["x"]);
    expect(view.queryByTestId(NOTICE)).toBeNull();
  });

  it("shows the refusal from onRangeEdit", () => {
    const editing: DocxSelectionEditing = {
      onRangeEdit: vi.fn(() => ({
        ok: false as const,
        code: DOCX_RANGE_EDIT_ERROR.LOCKED,
        blockIds: ["p1"],
      })),
      checkRange: vi.fn(() => null),
    };
    const view = renderLayer(editing);

    typeIntoSink(view.container, "x");

    expect(view.getByTestId(NOTICE)).toBeInTheDocument();
  });

  it("marks the sink as the focus home only while text is selected", () => {
    let controller: DocxSelectionController | null = null;
    const view = render(<Harness editing={null} expose={(value) => (controller = value)} />);
    const sink = () => view.container.querySelector("[data-docx-selection-sink]");

    // 没选区时接收框可能还没渲染，有也不带标记。
    expect(sink()?.hasAttribute(OFFICE_FOCUS_HOME_ATTR) ?? false).toBe(false);
    act(() => {
      expect(controller!.set(range, { focus: true })).toBeNull();
    });
    expect(sink()).toHaveAttribute(OFFICE_FOCUS_HOME_ATTR);
  });

  it("without range editing every edit is blocked", () => {
    const view = renderLayer(null);

    typeIntoSink(view.container, "x");

    expect(view.getByTestId(NOTICE)).toBeInTheDocument();
  });
});
