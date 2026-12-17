// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { DocxComment } from "../../../generated/commands";
import { buildCommentThreads } from "../../office-docx/ui/review/docxReviewModel";
import { DOCX_FIND_AREA, firstMatchInView, scanDocxFind } from "./docxFindScan";

const loose = { matchCase: false, wholeWord: false };

function scroller(markup: string): HTMLElement {
  const root = document.createElement("div");
  root.innerHTML = markup;
  document.body.replaceChildren(root);
  return root;
}

function comment(id: string, text: string, paragraphId?: string, parentId?: string): DocxComment {
  return {
    id,
    text,
    parentId,
    anchor: paragraphId
      ? {
          start: { blockId: paragraphId, paragraphId, offset: 0 },
          end: { blockId: paragraphId, paragraphId, offset: 1 },
        }
      : undefined,
  } as unknown as DocxComment;
}

const PAGE_ONE = `
  <div data-docx-page="">
    <div data-docx-page-chrome="">
      <div data-docx-hf-part="footer"><p data-docx-block-id="f1">页脚 key</p></div>
      <div data-docx-hf-part="header"><p data-docx-block-id="h1">页眉 key</p></div>
    </div>
    <p data-docx-block-id="b1">正文 K<span>ey</span><span data-docx-ruby-text="" contenteditable="false">key</span></p>
    <div data-docx-repeat=""><p data-docx-para-id="r1">key</p></div>
    <p data-docx-block-id="b2">删了 <span data-docx-deleted="" contenteditable="false">key</span><span data-docx-review-mark="">key</span></p>
    <aside data-docx-markup-rail="">
      <article data-docx-comment-thread="c1"><span>key 作者</span><p>批注 key</p></article>
      <article data-docx-comment-thread="c9"><div aria-hidden="true"><p>折起来的 key</p></div></article>
      <article data-docx-revision-balloon="x" data-docx-revision="delete"><p>key</p></article>
      <article data-docx-revision-balloon="y"><p>key</p></article>
    </aside>
  </div>
  <div data-docx-page=""><p data-docx-block-id="b3">第二页 key</p></div>`;

describe("scanDocxFind", () => {
  it("按页、页眉 → 正文 → 页脚 → 批注栏 → 没显示的批注排列，跳过重复行、注音字和段落标记", () => {
    const root = scroller(PAGE_ONE);
    const threads = buildCommentThreads([
      comment("c1", "批注 key", "b1"),
      comment("c9", "折起来的 key", "b2"),
      comment("c9r", "回复 key", undefined, "c9"),
      comment("c5", "隐藏批注 KEY", "b3"),
    ]);
    const scan = scanDocxFind(root, threads, "key", loose);
    expect(scan.matches.map((m) => [m.pageIndex, m.area, m.kind])).toEqual([
      [0, DOCX_FIND_AREA.HEADER, "dom"],
      [0, DOCX_FIND_AREA.BODY, "dom"],
      [0, DOCX_FIND_AREA.BODY, "dom"],
      [0, DOCX_FIND_AREA.FOOTER, "dom"],
      [0, DOCX_FIND_AREA.COMMENT, "dom"],
      [0, DOCX_FIND_AREA.REVISION, "dom"],
      [0, DOCX_FIND_AREA.COMMENT, "hidden-comment"],
      [0, DOCX_FIND_AREA.COMMENT, "hidden-comment"],
      [1, DOCX_FIND_AREA.BODY, "dom"],
      [1, DOCX_FIND_AREA.COMMENT, "hidden-comment"],
    ]);
    const body = scan.matches[1];
    expect(body.kind === "dom" && body.range.toString()).toBe("Key");
    const hidden = scan.matches[7];
    expect(hidden.kind === "hidden-comment" && hidden.paragraphKey).toBe("c9r");
    expect(scan.truncated).toBe(false);
  });

  it("不换行空格当普通空格；到上限就停", () => {
    const root = scroller(
      '<div data-docx-page=""><p data-docx-block-id="a">a\u00a0b a b</p></div>',
    );
    expect(scanDocxFind(root, [], "a b", loose).matches).toHaveLength(2);
    const capped = scanDocxFind(root, [], "a b", loose, 1);
    expect(capped.matches).toHaveLength(1);
    expect(capped.truncated).toBe(true);
  });

  it("firstMatchInView 取视口顶端之后的第一个，都在上面就回到第一个", () => {
    const scan = {
      matches: [{ y: 10 }, { y: 300 }] as never[],
      truncated: false,
      contentHeight: 1000,
    };
    expect(firstMatchInView(scan, 100)).toBe(1);
    expect(firstMatchInView(scan, 500)).toBe(0);
    expect(firstMatchInView({ ...scan, matches: [] }, 0)).toBe(-1);
  });
});
