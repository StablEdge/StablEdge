import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { DocxBlock } from "../../../../generated/commands";
import { DocxParagraphBlock } from "../../ui/DocxParagraphBlock";

const block: Extract<DocxBlock, { kind: "paragraph" }> = {
  kind: "paragraph",
  id: "p-1",
  text: "甲\tA",
  numberingText: "1.",
  runs: [
    {
      id: "r-1",
      text: "甲\tA",
      style: {
        bold: false,
        italic: false,
        underline: false,
        fontFamily: "宋体",
        latinFontFamily: "Arial",
        color: "112233",
        sizeHalfPt: 22,
      },
    },
  ],
  style: {
    align: "left",
    marginTopTwips: 120,
    marginBottomTwips: 240,
    lineTwips: null,
    lineRule: null,
    leftIndentTwips: null,
    rightIndentTwips: null,
    firstLineIndentTwips: null,
  },
};

function renderParagraph(editable: boolean) {
  const onEditStart = vi.fn();
  const onEditEnd = vi.fn();
  const onParagraphChange = vi.fn();
  const view = render(
    <DocxParagraphBlock
      block={block}
      editable={editable}
      defaultFontFamily={null}
      grid={null}
      onEditStart={onEditStart}
      onEditEnd={onEditEnd}
      onParagraphChange={onParagraphChange}
      blockIndex={3}
    />,
  );
  return { ...view, onEditStart, onEditEnd, onParagraphChange };
}

describe("DocxParagraphBlock", () => {
  it("renders numbering, script fonts, tab placeholders and block metadata", () => {
    const view = renderParagraph(false);
    const paragraph = view.container.querySelector("p");
    const numbering = view.container.querySelector("[data-docx-numbering]");
    const tab = view.container.querySelector("[data-docx-tab]");

    expect(paragraph).toHaveAttribute("data-docx-unit", "p:p-1");
    expect(paragraph).toHaveAttribute("data-docx-block-index", "3");
    expect(numbering).toHaveTextContent("1.");
    expect(tab).not.toBeNull();
    expect(view.container.querySelector('[style*="Arial"]')).not.toBeNull();
  });

  it("requests edit mode on double click only when read-only", () => {
    const view = renderParagraph(false);

    fireEvent.doubleClick(view.container.querySelector("p")!);

    expect(view.onEditStart).toHaveBeenCalledWith("p-1");
  });

  it("restores edited text on blur without persisting the numbering prefix", () => {
    const view = renderParagraph(true);
    const paragraph = view.container.querySelector("p")!;
    paragraph.innerHTML =
      '<span data-docx-numbering="">1.</span>新<span data-docx-tab=""></span>文本';

    fireEvent.blur(paragraph);

    expect(view.onParagraphChange).toHaveBeenCalledWith("p-1", "新\t文本");
    expect(view.onEditEnd).toHaveBeenCalledOnce();
  });

  it("wraps clipped fragments without exposing a measurement unit", () => {
    const view = render(
      <DocxParagraphBlock
        block={block}
        editable={false}
        defaultFontFamily={null}
        grid={null}
        clip={{ offsetPx: 20, heightPx: 40, first: false, last: true }}
        onEditStart={() => {}}
        onEditEnd={() => {}}
        onParagraphChange={() => {}}
        blockIndex={3}
      />,
    );
    const paragraph = view.container.querySelector("p")!;

    expect(paragraph).not.toHaveAttribute("data-docx-unit");
    expect(paragraph.parentElement).toHaveStyle({ overflow: "hidden", height: "40px" });
    expect(paragraph).toHaveStyle({ marginTop: "-20px" });
  });

  it("tells pagination about borders and page-top spacing, except on clipped fragments", () => {
    const edge = { style: "single", color: null, sizeEighthPt: 4, spacePt: 1, widthPt: 0.5 };
    const bordered = {
      ...block,
      style: { ...block.style, borders: { bottom: edge, pageTop: edge }, pageTopBeforeTwips: 60 },
    };
    const props = {
      block: bordered,
      editable: false,
      defaultFontFamily: null,
      grid: null,
      onEditStart: () => {},
      onEditEnd: () => {},
      onParagraphChange: () => {},
      blockIndex: 3,
    };
    const whole = render(<DocxParagraphBlock {...props} />);
    const paragraph = whole.container.querySelector("p")!;
    // 排到页首要多出的高度（组的上边框 1 + 0.5 磅）、段末边框占的高度（同样 1.5 磅），单位 px。
    const band = 1.5 * (96 / 72);
    expect(paragraph).toHaveAttribute("data-docx-border-box", `${band} ${band}`);
    expect(Number.parseFloat(paragraph.getAttribute("data-docx-top-before")!)).toBeCloseTo(4, 6);
    whole.unmount();

    const clip = { offsetPx: 0, heightPx: 40, first: true, last: false };
    const clipped = render(<DocxParagraphBlock {...props} clip={clip} />);
    const fragment = clipped.container.querySelector("p")!;
    expect(fragment).not.toHaveAttribute("data-docx-border-box");
    expect(fragment).not.toHaveAttribute("data-docx-top-before");
  });

  it("gives blank paragraphs a natural line height for pagination when the engine applies", () => {
    const blank = (text: string) => ({
      ...block,
      text,
      numberingText: null,
      runs: [{ ...block.runs[0]!, text }],
    });
    const props = {
      editable: false,
      defaultFontFamily: null,
      grid: null,
      onEditStart: () => {},
      onEditEnd: () => {},
      onParagraphChange: () => {},
      blockIndex: 3,
    };
    for (const text of ["", "  "]) {
      // 有内容区宽度（引擎适用）：没有字的段不走断行，但照样写自然行高（y45：放不放得下看自然行盒的底）。
      const flow = render(
        <DocxParagraphBlock {...props} block={blank(text)} containerWidthPx={400} />,
      );
      const paragraph = flow.container.querySelector("p")!;
      expect(paragraph).not.toHaveAttribute("data-docx-line-engine");
      const natural = paragraph.getAttribute("data-docx-line-natural");
      expect(Number.parseFloat(natural!)).toBeGreaterThan(0);
      flow.unmount();
      // 没有内容区宽度（引擎整体不适用）：不写，分页照旧。
      const legacy = render(<DocxParagraphBlock {...props} block={blank(text)} />);
      expect(legacy.container.querySelector("p")).not.toHaveAttribute("data-docx-line-natural");
      legacy.unmount();
    }
  });
});
