import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { DOCX_REVIEW_VIEW } from "../../constants";
import { readEditableText } from "../../ui/docxEditableText";
import {
  comment,
  mixedRevisionParagraph,
  paragraph,
  paragraphElement,
  renderWithReview,
  rev,
  PLAIN_RUN_STYLE,
  run,
} from "../__fixtures__/docxReviewFixtures";

vi.mock("react-i18next", () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t, i18n: { language: "zh-CN" } }) };
});

/** 覆盖 tab、西文字体分段、批注锚点、段落标记、编号前缀的复杂段落。 */
function richParagraph() {
  const latin = { ...PLAIN_RUN_STYLE, fontFamily: "宋体", latinFontFamily: "Arial" };
  return paragraph(
    "p1",
    [
      run("r1", "甲\tAB", { style: latin, commentIds: ["c1"] }),
      run("r2", "插入", { revision: rev("ins") }),
      run("r3", "", { revision: rev("del"), deletedText: "删\t除" }),
      run("r4", "Ω", { formatChange: { id: "f1" } }),
      run("r5", "", { revision: rev("moveFrom"), deletedText: "移走" }),
      run("r6", "移来", { revision: rev("moveTo"), style: latin }),
    ],
    { numberingText: "1.", markRevision: rev("del") },
  );
}

describe("edit protection", () => {
  it("does not enter edit mode for paragraphs with revisions", () => {
    const onEditStart = vi.fn();
    const view = render(paragraphElement(mixedRevisionParagraph(), { onEditStart }));
    const p = view.container.querySelector("p")!;

    fireEvent.doubleClick(p);

    expect(onEditStart).not.toHaveBeenCalled();
    expect(p).toHaveAttribute("data-docx-locked");
  });

  it("keeps a locked paragraph read-only even when asked to edit", () => {
    const onParagraphChange = vi.fn();
    const view = render(
      paragraphElement(mixedRevisionParagraph(), { editable: true, onParagraphChange }),
    );
    const p = view.container.querySelector("p")!;

    expect(p).toHaveAttribute("contenteditable", "false");
    fireEvent.blur(p);
    expect(onParagraphChange).not.toHaveBeenCalled();
  });

  it("locks paragraphs that only carry a comment anchor position", () => {
    const onEditStart = vi.fn();
    const block = paragraph("p1", [run("r1", "普通文字")]);
    const view = renderWithReview(
      paragraphElement(block, { onEditStart }),
      DOCX_REVIEW_VIEW.FINAL,
      { comments: [comment("c1")] },
    );

    fireEvent.doubleClick(view.container.querySelector("p")!);

    expect(onEditStart).not.toHaveBeenCalled();
  });

  it("still edits paragraphs without review marks", () => {
    const onEditStart = vi.fn();
    const block = paragraph("p7", [run("r1", "普通文字")]);
    const view = renderWithReview(
      paragraphElement(block, { onEditStart }),
      DOCX_REVIEW_VIEW.MARKUP,
      { comments: [comment("c1")] },
    );

    fireEvent.doubleClick(view.container.querySelector("p")!);

    expect(onEditStart).toHaveBeenCalledWith("p7");
  });

  it("marks deleted text and paragraph marks as non-editable", () => {
    const view = render(paragraphElement(richParagraph()));
    const nonEditable = view.container.querySelectorAll(
      "[data-docx-deleted], [data-docx-review-mark]",
    );

    expect(nonEditable).toHaveLength(3);
    nonEditable.forEach((node) => expect(node).toHaveAttribute("contenteditable", "false"));
  });
});

describe("read-back round trip", () => {
  it.each([DOCX_REVIEW_VIEW.MARKUP, DOCX_REVIEW_VIEW.FINAL])(
    "reads back exactly block.text in the %s view",
    (reviewView) => {
      const block = richParagraph();
      const view = renderWithReview(paragraphElement(block), reviewView, {
        comments: [comment("c1")],
      });
      expect(readEditableText(view.container.querySelector("p")!)).toBe(block.text);
      expect(block.text).toBe("甲\tAB插入Ω移来");
    },
  );

  it("reads back the edited text of a plain paragraph on blur", () => {
    const onParagraphChange = vi.fn();
    const block = paragraph("p8", [run("r1", "原文\t尾")]);
    const view = render(paragraphElement(block, { editable: true, onParagraphChange }));

    fireEvent.blur(view.container.querySelector("p")!);

    expect(onParagraphChange).toHaveBeenCalledWith("p8", "原文\t尾");
  });

  it("skips deleted text and review marks when reading raw DOM", () => {
    const root = document.createElement("p");
    const append = (tag: string, text: string, flag?: string) => {
      const el = document.createElement(tag);
      el.textContent = text;
      if (flag) el.setAttribute(flag, "");
      root.appendChild(el);
    };
    append("span", "甲");
    append("del", "旧", "data-docx-deleted");
    append("span", "原", "data-docx-deleted");
    append("ins", "新");
    append("span", "\u00b6", "data-docx-review-mark");

    expect(readEditableText(root)).toBe("甲新");
  });
});
