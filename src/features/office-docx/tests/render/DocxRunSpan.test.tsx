import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { DOCX_REVIEW_VIEW } from "../../constants";
import { createAuthorColorOf } from "../../ui/review/docxReviewModel";
import {
  comment,
  mixedRevisionParagraph,
  paragraph,
  paragraphElement,
  renderWithReview,
  rev,
  run,
} from "../__fixtures__/docxReviewFixtures";

vi.mock("react-i18next", () => {
  const t = (key: string, options?: Record<string, unknown>) =>
    options ? `${key} ${Object.values(options).join(" ")}` : key;
  return { useTranslation: () => ({ t, i18n: { language: "zh-CN" } }) };
});

const colorOf = createAuthorColorOf(null);

describe("DocxRunSpan revision styles (markup view)", () => {
  it("renders insertions as <ins> with the author color and a single underline", () => {
    const view = render(paragraphElement(mixedRevisionParagraph()));
    const insertion = screen.getAllByRole("insertion")[0]!;

    expect(insertion.tagName).toBe("INS");
    expect(insertion).toHaveAttribute("data-docx-revision", "ins");
    expect(insertion).toHaveTextContent("新");
    expect(insertion).toHaveStyle({ color: colorOf("张三"), textDecorationLine: "underline" });
    expect(insertion.style.textDecorationStyle).toBe("solid");
    expect(view.container.querySelector("p")).toHaveTextContent("甲新旧乙移出移入");
  });

  it("renders deletions as non-editable <del> with a strikethrough", () => {
    const view = render(paragraphElement(mixedRevisionParagraph()));
    const deletion = view.container.querySelector<HTMLElement>('del[data-docx-revision="del"]')!;

    expect(screen.getAllByRole("deletion")).toHaveLength(2);
    expect(deletion).toHaveTextContent("旧");
    expect(deletion).toHaveAttribute("contenteditable", "false");
    expect(deletion).toHaveAttribute("data-docx-deleted");
    expect(deletion).toHaveStyle({ color: colorOf("王五"), textDecorationLine: "line-through" });
  });

  it("renders moves in the author color with double lines", () => {
    const view = render(paragraphElement(mixedRevisionParagraph()));
    const moveFrom = view.container.querySelector<HTMLElement>('[data-docx-revision="moveFrom"]')!;
    const moveTo = view.container.querySelector<HTMLElement>('[data-docx-revision="moveTo"]')!;

    expect(moveFrom.tagName).toBe("DEL");
    expect(moveFrom).toHaveStyle({ color: colorOf("张三") });
    expect(moveFrom.style.textDecorationLine).toBe("line-through");
    expect(moveFrom.style.textDecorationStyle).toBe("double");
    expect(moveTo.tagName).toBe("INS");
    expect(moveTo).toHaveStyle({ color: colorOf("张三") });
    expect(moveTo.style.textDecorationLine).toBe("underline");
    expect(moveTo.style.textDecorationStyle).toBe("double");
  });

  it("strikes and underlines text that was inserted then deleted", () => {
    const block = paragraph("p1", [
      run("r1", "", { revision: rev("del"), parentRevision: rev("ins"), deletedText: "临时" }),
    ]);
    const view = render(paragraphElement(block));
    const deletion = view.container.querySelector<HTMLElement>("del")!;

    expect(deletion.style.textDecorationLine).toBe("line-through underline");
  });

  it("marks paragraph mark revisions with a non-editable pilcrow", () => {
    const block = paragraph("p1", [run("r1", "段")], { markRevision: rev("ins") });
    const view = render(paragraphElement(block));
    const mark = view.container.querySelector<HTMLElement>("[data-docx-review-mark]")!;

    expect(mark).toHaveTextContent("\u00b6");
    expect(mark).toHaveAttribute("contenteditable", "false");
    expect(mark).toHaveAttribute("data-docx-revision", "ins");
    expect(view.container.querySelector("p")).toHaveAttribute("data-docx-changed");
  });

  it("annotates format changes with a description and a change-bar marker", () => {
    const block = paragraph("p1", [
      run("r1", "粗", { formatChange: { id: "f1", author: "甲", before: "b" } }),
    ]);
    const view = renderWithReview(paragraphElement(block), DOCX_REVIEW_VIEW.MARKUP);
    const formatted = view.container.querySelector<HTMLElement>("[data-docx-format-change]")!;

    expect(formatted).toHaveAttribute("title", "office.docx.review.formatChangeBefore 甲 b");
    expect(view.container.querySelector("p")).toHaveAttribute("data-docx-changed");
  });

  it("describes revisions in a tooltip through the provider", () => {
    const view = renderWithReview(
      paragraphElement(mixedRevisionParagraph()),
      DOCX_REVIEW_VIEW.MARKUP,
    );
    expect(view.container.querySelector("ins")).toHaveAttribute(
      "title",
      "office.docx.review.revisionIns 张三",
    );
    expect(view.container.querySelector('del[data-docx-revision="del"]')).toHaveAttribute(
      "title",
      "office.docx.review.revisionDel 王五",
    );
  });
});

describe("three review views", () => {
  const cases = [
    [DOCX_REVIEW_VIEW.MARKUP, "甲新旧乙移出移入"],
    [DOCX_REVIEW_VIEW.FINAL, "甲新乙移入"],
    [DOCX_REVIEW_VIEW.ORIGINAL, "甲旧乙移出"],
  ] as const;

  it.each(cases)("%s view shows the expected text", (reviewView, expected) => {
    const view = renderWithReview(paragraphElement(mixedRevisionParagraph()), reviewView);
    expect(view.container.querySelector("p")!.textContent).toBe(expected);
  });

  it("final view has no revision decorations, marks or comment highlights", () => {
    const block = paragraph("p1", [run("r1", "甲", { commentIds: ["c1"] })], {
      markRevision: rev("ins"),
    });
    const view = renderWithReview(paragraphElement(block), DOCX_REVIEW_VIEW.FINAL, {
      comments: [comment("c1")],
    });
    expect(view.container.querySelector("ins, del, [data-docx-review-mark]")).toBeNull();
    expect(view.container.querySelector("[data-docx-comment-ids]")).toBeNull();
    expect(view.container.querySelector("p")).not.toHaveAttribute("data-docx-changed");
  });

  it("original view keeps deleted text non-editable but undecorated", () => {
    const view = renderWithReview(
      paragraphElement(mixedRevisionParagraph()),
      DOCX_REVIEW_VIEW.ORIGINAL,
    );
    const deleted = view.container.querySelectorAll("[data-docx-deleted]");
    expect(deleted).toHaveLength(2);
    expect(view.container.querySelector("ins, del")).toBeNull();
    deleted.forEach((node) => expect(node).toHaveAttribute("contenteditable", "false"));
  });

  it("renders an empty-line placeholder when nothing is visible in the view", () => {
    const block = paragraph("p1", [run("r1", "", { revision: rev("del"), deletedText: "删" })]);
    const view = renderWithReview(paragraphElement(block), DOCX_REVIEW_VIEW.FINAL);
    expect(view.container.querySelector("p")!.textContent).toBe("\u00a0");
  });
});
