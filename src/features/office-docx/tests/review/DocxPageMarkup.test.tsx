import { fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { DocxComment } from "../../../../generated/commands";
import {
  DOCX_CHANGE_BAR_OFFSET_PX,
  DOCX_CHANGE_BAR_WIDTH_PX,
  DOCX_COMMENT_BUBBLE_ESTIMATED_HEIGHT_PX,
  DOCX_COMMENT_BUBBLE_GAP_PX,
  DOCX_MARKUP_RAIL_WIDTH_PX,
  DOCX_REVIEW_VIEW,
  type DocxReviewView,
} from "../../constants";
import { DocxPageMarkup } from "../../ui/review/DocxPageMarkup";
import { MarkupFirstPageOddContext } from "../../ui/review/docxReviewContext";
import {
  comment,
  paragraph,
  paragraphElement,
  renderWithReview,
  run,
} from "../__fixtures__/docxReviewFixtures";

vi.mock("react-i18next", () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t, i18n: { language: "zh-CN" } }) };
});

const XSS_AUTHOR = '<img src=x onerror="alert(1)">';
const XSS_TEXT =
  '见 https://example.com/x <script>alert("x")</script><a href="javascript:1">点</a>';

const block = paragraph("p1", [
  run("r1", "甲", { commentIds: ["c1", "c2"] }),
  run("r2", "乙", { commentIds: ["c3"] }),
  run("r3", "丙"),
]);

const comments: DocxComment[] = [
  comment("c1", { author: XSS_AUTHOR, text: XSS_TEXT }),
  comment("c2", { parentId: "c1", author: "回复人", text: "回复内容" }),
  comment("c3", { done: true, text: "已处理的意见" }),
  comment("c4", { anchor: null, author: "", text: "页眉批注" }),
];

function renderPage(view: DocxReviewView, model: { comments?: DocxComment[] } = { comments }) {
  return renderWithReview(
    <div style={{ position: "relative" }}>
      {paragraphElement(block)}
      <DocxPageMarkup zoom={1} pageWidth={600} pageHeight={800} paddingLeft={96} includeOrphans />
    </div>,
    view,
    model,
  );
}

function thread(container: HTMLElement, id: string) {
  return container.querySelector<HTMLElement>(`[data-docx-comment-thread="${id}"]`);
}

describe("DocxPageMarkup comment rail", () => {
  it("renders a rail outside the page width with one bubble per thread", () => {
    const view = renderPage(DOCX_REVIEW_VIEW.MARKUP);
    const rail = screen.getByRole("complementary", { name: "office.docx.review.railTitle" });

    expect(rail).toHaveStyle({ left: "600px", width: `${DOCX_MARKUP_RAIL_WIDTH_PX}px` });
    expect(rail.querySelectorAll("[data-docx-comment-thread]")).toHaveLength(3);
    expect(thread(view.container, "c2")).toBeNull();
    expect(thread(view.container, "c4")).toHaveTextContent("office.docx.review.unknownAuthor");
  });

  it("stacks bubbles that share an anchor without overlapping", () => {
    const view = renderPage(DOCX_REVIEW_VIEW.MARKUP);
    const step = DOCX_COMMENT_BUBBLE_ESTIMATED_HEIGHT_PX + DOCX_COMMENT_BUBBLE_GAP_PX;

    expect(thread(view.container, "c1")).toHaveStyle({ top: "0px" });
    expect(thread(view.container, "c3")).toHaveStyle({ top: `${step}px` });
    expect(thread(view.container, "c4")).toHaveStyle({ top: `${step * 2}px` });
  });

  it("threads replies under their root comment", () => {
    const view = renderPage(DOCX_REVIEW_VIEW.MARKUP);
    const reply = screen.getByRole("region", { name: "office.docx.review.reply" });

    expect(thread(view.container, "c1")).toContainElement(reply);
    expect(reply).toHaveTextContent("回复人");
    expect(reply).toHaveTextContent("回复内容");
  });

  it("greys out resolved threads and collapses them until expanded", () => {
    const view = renderPage(DOCX_REVIEW_VIEW.MARKUP);
    const resolved = thread(view.container, "c3")!;

    expect(resolved).toHaveAttribute("data-docx-comment-resolved");
    expect(resolved).toHaveClass("text-fg-muted");
    expect(resolved).toHaveTextContent("office.docx.review.resolved");
    expect(resolved).not.toHaveTextContent("已处理的意见");

    const toggle = screen.getByRole("button", { name: "office.docx.review.expand" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);

    expect(resolved).toHaveTextContent("已处理的意见");
    expect(screen.getByRole("button", { name: "office.docx.review.collapse" })).toBeVisible();
  });

  it("highlights the bubble when hovering its anchor and the anchor when clicking the bubble", () => {
    const view = renderPage(DOCX_REVIEW_VIEW.MARKUP);
    const anchor = view.container.querySelector<HTMLElement>('[data-docx-comment-ids="c3"]')!;

    fireEvent.mouseEnter(anchor);
    expect(thread(view.container, "c3")).toHaveAttribute("data-docx-comment-active");
    fireEvent.mouseLeave(anchor);
    expect(thread(view.container, "c3")).not.toHaveAttribute("data-docx-comment-active");

    fireEvent.click(thread(view.container, "c1")!);
    const replyAnchor = view.container.querySelector('[data-docx-comment-ids="c1 c2"]');
    expect(replyAnchor).toHaveAttribute("data-docx-comment-active");
    expect(anchor).not.toHaveAttribute("data-docx-comment-active");
  });

  it("renders comment authors and bodies as plain text only", () => {
    const view = renderPage(DOCX_REVIEW_VIEW.MARKUP);
    const bubble = thread(view.container, "c1")!;

    expect(bubble).toHaveTextContent(XSS_AUTHOR);
    expect(bubble).toHaveTextContent("https://example.com/x");
    expect(bubble.textContent).toContain('<script>alert("x")</script>');
    expect(view.container.querySelector("img, script, a, iframe")).toBeNull();
  });

  it("hides the rail and highlights outside the markup view", () => {
    for (const reviewView of [DOCX_REVIEW_VIEW.FINAL, DOCX_REVIEW_VIEW.ORIGINAL]) {
      const view = renderPage(reviewView);
      expect(view.container.querySelector("[data-docx-markup-rail]")).toBeNull();
      expect(view.container.querySelector("[data-docx-change-bars]")).toBeNull();
      view.unmount();
    }
  });

  it("hides the rail when the document has no comments or revisions", () => {
    const view = renderWithReview(
      <div>
        {paragraphElement(paragraph("p9", [run("r9", "普通")]))}
        <DocxPageMarkup zoom={1} pageWidth={600} pageHeight={800} paddingLeft={96} includeOrphans />
      </div>,
      DOCX_REVIEW_VIEW.MARKUP,
      { comments: [], revisions: [] },
    );
    expect(view.container.querySelector("[data-docx-markup-rail]")).toBeNull();
  });
});

describe("DocxPageMarkup change bars", () => {
  const PAGE = { width: 600, left: 96, right: 72 };
  const originalRect = HTMLElement.prototype.getBoundingClientRect;
  afterEach(() => {
    HTMLElement.prototype.getBoundingClientRect = originalRect;
  });

  /** jsdom 不做布局：带 data-docx-changed 的元素给 20px 高，其余为 0。 */
  function stubChangedHeight() {
    HTMLElement.prototype.getBoundingClientRect = function rect(this: HTMLElement) {
      const height = this.hasAttribute("data-docx-changed") ? 20 : 0;
      const box = { top: 0, bottom: height, height, left: 0, right: 0, width: 0, x: 0, y: 0 };
      return { ...box, toJSON: () => box } as DOMRect;
    };
  }

  /** 段落属性修订：整段标竖线。 */
  const changed = paragraph("p1", [run("r1", "甲")], {
    formatChange: { id: "f1", author: "张三" },
  });

  function renderBars(pageIndex: number, firstPageOdd = true) {
    stubChangedHeight();
    return renderWithReview(
      <MarkupFirstPageOddContext.Provider value={firstPageOdd}>
        <div style={{ position: "relative" }}>
          {paragraphElement(changed)}
          <DocxPageMarkup
            zoom={1}
            pageWidth={PAGE.width}
            pageHeight={800}
            paddingLeft={PAGE.left}
            paddingRight={PAGE.right}
            pageIndex={pageIndex}
            includeOrphans={false}
          />
        </div>
      </MarkupFirstPageOddContext.Provider>,
      DOCX_REVIEW_VIEW.MARKUP,
      { comments: [] },
    );
  }

  const leftSide = `${PAGE.left - DOCX_CHANGE_BAR_OFFSET_PX}px`;
  const textRight = PAGE.width - PAGE.right;
  const rightSide = `${textRight + DOCX_CHANGE_BAR_OFFSET_PX - DOCX_CHANGE_BAR_WIDTH_PX}px`;

  function bar(container: HTMLElement) {
    return container.querySelector<HTMLElement>("[data-docx-change-bar]");
  }

  it("draws the bar left of the text area on odd pages and right of it on even pages", () => {
    const odd = renderBars(0);
    expect(bar(odd.container)).toHaveStyle({ left: leftSide, height: "20px" });
    odd.unmount();

    const even = renderBars(1);
    expect(bar(even.container)).toHaveStyle({ left: rightSide, height: "20px" });
  });

  it("follows the page number when the section starts on an even page", () => {
    const first = renderBars(0, false);
    expect(bar(first.container)).toHaveStyle({ left: rightSide });
    first.unmount();

    const second = renderBars(1, false);
    expect(bar(second.container)).toHaveStyle({ left: leftSide });
  });
});
