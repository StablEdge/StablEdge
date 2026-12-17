import { act, fireEvent, render } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import type { DocxBlock } from "../../../../generated/commands";
import { requestDocxCaret } from "../../selection/useDocxCaretRequest";
import { DocxParagraphBlock } from "../../ui/DocxParagraphBlock";

const TEXT = "abcdef";

const block: Extract<DocxBlock, { kind: "paragraph" }> = {
  kind: "paragraph",
  id: "p-7",
  text: TEXT,
  numberingText: null,
  runs: [
    {
      id: "r-1",
      text: TEXT,
      style: {
        bold: false,
        italic: false,
        underline: false,
        fontFamily: null,
        latinFontFamily: null,
        color: "000000",
        sizeHalfPt: 22,
      },
    },
  ],
  style: {
    align: "left",
    marginTopTwips: null,
    marginBottomTwips: null,
    lineTwips: null,
    lineRule: null,
    leftIndentTwips: null,
    rightIndentTwips: null,
    firstLineIndentTwips: null,
  },
};

/** 和 DocxFlow 一样：onEditStart 后这一段变成可编辑；copies=2 模拟跨页段落的两份副本。 */
function Harness({ nested = false, copies = 1 }: { nested?: boolean; copies?: number }) {
  const [editingId, setEditingId] = useState<string | null>(null);
  return (
    <>
      {Array.from({ length: copies }, (_, index) => (
        <DocxParagraphBlock
          key={index}
          block={block}
          editable={editingId === block.id}
          defaultFontFamily={null}
          grid={null}
          nested={nested}
          onEditStart={setEditingId}
          onEditEnd={() => setEditingId(null)}
          onParagraphChange={() => {}}
          blockIndex={0}
        />
      ))}
    </>
  );
}

/**
 * 编辑状态由外面给：onEditStart 不生效，请求发出后拥有者进不了编辑（残留）；
 * 之后不走双击、直接把某段设成可编辑，模拟以后的键盘导航、查找跳转。
 */
function Controlled({
  copies,
  editingId,
}: {
  copies: { key: string; block: typeof block }[];
  editingId: string | null;
}) {
  return (
    <>
      {copies.map(({ key, block: copy }) => (
        <DocxParagraphBlock
          key={key}
          block={copy}
          editable={editingId === copy.id}
          defaultFontFamily={null}
          grid={null}
          onEditStart={() => {}}
          onEditEnd={() => {}}
          onParagraphChange={() => {}}
          blockIndex={0}
        />
      ))}
    </>
  );
}

/** 当前光标在段落文字里的偏移。 */
function caretOffset(paragraph: HTMLElement): number {
  const range = window.getSelection()!.getRangeAt(0);
  const before = document.createRange();
  before.selectNodeContents(paragraph);
  before.setEnd(range.startContainer, range.startOffset);
  return before.toString().length;
}

describe("paragraph caret request", () => {
  it("enters edit mode and puts the caret at the requested offset", () => {
    const view = render(<Harness />);
    const paragraph = view.container.querySelector("p")!;

    let accepted = false;
    act(() => {
      accepted = requestDocxCaret(paragraph, 2);
    });

    expect(accepted).toBe(true);
    expect(paragraph).toHaveAttribute("contenteditable", "true");
    expect(caretOffset(paragraph)).toBe(2);
  });

  it("clamps an out-of-range offset to the paragraph end", () => {
    const view = render(<Harness />);
    const paragraph = view.container.querySelector("p")!;

    act(() => {
      requestDocxCaret(paragraph, TEXT.length + 10);
    });

    expect(caretOffset(paragraph)).toBe(TEXT.length);
  });

  it("keeps the caret at the paragraph end when editing starts by double click", () => {
    const view = render(<Harness />);
    const paragraph = view.container.querySelector("p")!;

    fireEvent.doubleClick(paragraph);

    expect(paragraph).toHaveAttribute("contenteditable", "true");
    expect(caretOffset(paragraph)).toBe(TEXT.length);
  });

  it("keeps focus and caret on the requested copy of a split paragraph", () => {
    const view = render(<Harness copies={2} />);
    const [first, second] = Array.from(view.container.querySelectorAll("p"));
    // jsdom 不一定把 contenteditable 的 p 当成可聚焦元素：直接看谁被调了 focus。
    const firstFocus = vi.spyOn(first!, "focus");
    const secondFocus = vi.spyOn(second!, "focus");

    act(() => {
      requestDocxCaret(first!, 2);
    });

    expect(second).toHaveAttribute("contenteditable", "true");
    const range = window.getSelection()!.getRangeAt(0);
    expect(first!.contains(range.startContainer)).toBe(true);
    expect(caretOffset(first!)).toBe(2);
    expect(firstFocus).toHaveBeenCalled();
    expect(secondFocus).not.toHaveBeenCalled();
  });

  it("a stale request on one paragraph does not block another paragraph", () => {
    const other = { ...block, id: "p-8" };
    const copies = [
      { key: "a", block },
      { key: "b", block: other },
    ];
    const view = render(<Controlled copies={copies} editingId={null} />);
    const [first, second] = Array.from(view.container.querySelectorAll("p"));
    const secondFocus = vi.spyOn(second!, "focus");

    act(() => {
      requestDocxCaret(first!, 2);
    });
    view.rerender(<Controlled copies={copies} editingId={other.id} />);

    expect(second).toHaveAttribute("contenteditable", "true");
    expect(secondFocus).toHaveBeenCalled();
  });

  it("a removed requesting copy does not block the remaining copy", () => {
    const view = render(
      <Controlled
        copies={[
          { key: "a", block },
          { key: "b", block },
        ]}
        editingId={null}
      />,
    );
    const [first, second] = Array.from(view.container.querySelectorAll("p"));
    const secondFocus = vi.spyOn(second!, "focus");

    act(() => {
      requestDocxCaret(first!, 2);
    });
    view.rerender(<Controlled copies={[{ key: "b", block }]} editingId={block.id} />);

    expect(first!.isConnected).toBe(false);
    expect(secondFocus).toHaveBeenCalled();
  });

  it("drops a request that did not start editing, so a later entry lands at the end", () => {
    const copies = [{ key: "a", block }];
    const view = render(<Controlled copies={copies} editingId={null} />);
    const paragraph = view.container.querySelector("p")!;

    act(() => {
      requestDocxCaret(paragraph, 2);
    });
    expect(paragraph).not.toHaveAttribute("contenteditable", "true");
    view.rerender(<Controlled copies={copies} editingId={block.id} />);

    expect(caretOffset(paragraph)).toBe(TEXT.length);
  });

  it("refuses paragraphs that cannot be edited", () => {
    const view = render(<Harness nested />);
    const paragraph = view.container.querySelector("p")!;

    let accepted = true;
    act(() => {
      accepted = requestDocxCaret(paragraph, 1);
    });

    expect(accepted).toBe(false);
    expect(paragraph).not.toHaveAttribute("contenteditable", "true");
  });
});
