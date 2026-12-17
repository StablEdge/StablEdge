// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";

import {
  bodyParagraphs,
  domRangeIn,
  finalTextLength,
  paragraphCopyMap,
  pointFromDom,
} from "../../selection/docxSelectionDom";

/** 一页正文 + 页眉 + 测量流；p1 里有编号、删除字、tab 占位、排版换行。 */
const PAGE_HTML = `
  <div aria-hidden="true"><p data-docx-block-id="p1">量</p></div>
  <div data-docx-page="">
    <div data-docx-page-chrome=""><p data-docx-block-id="h1">页眉</p></div>
    <p data-docx-block-id="p1"><span data-docx-numbering="">1.</span>ab<span data-docx-deleted="">删</span>c<span data-docx-tab=""></span>d<br data-docx-line-break="">e</p>
    <div data-docx-clip=""><p data-docx-block-id="p2">跨页</p></div>
    <div data-docx-clip=""><p data-docx-block-id="p2">跨页</p></div>
  </div>`;

function mount(): HTMLElement {
  const root = document.createElement("div");
  root.innerHTML = PAGE_HTML;
  document.body.appendChild(root);
  return root;
}

function bodyP1(root: HTMLElement): HTMLElement {
  return bodyParagraphs(root).find((el) => el.dataset.docxBlockId === "p1")!;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("docxSelectionDom", () => {
  it("正文段落不含测量流和页眉页脚，跨页段落有两份副本", () => {
    const root = mount();
    const keys = bodyParagraphs(root).map((el) => el.dataset.docxBlockId);
    expect(keys).toEqual(["p1", "p2", "p2"]);
    expect(paragraphCopyMap(root).get("p2")).toHaveLength(2);
  });

  it("最终版长度：编号、删除字、排版换行不算，tab 算 1", () => {
    // ab c \t d e
    expect(finalTextLength(bodyP1(mount()))).toBe(6);
  });

  it("DOM 位置 → 最终版偏移；落在删除字里退到它前面", () => {
    const p1 = bodyP1(mount());
    const c = p1.childNodes[3]!; // "c"
    expect(pointFromDom(c, 1)).toEqual({ paragraphId: "p1", offset: 3 });
    const deleted = p1.childNodes[2]!.firstChild!;
    expect(pointFromDom(deleted, 1)).toEqual({ paragraphId: "p1", offset: 2 });
    const e = p1.lastChild!;
    expect(pointFromDom(e, 1)).toEqual({ paragraphId: "p1", offset: 6 });
  });

  it("偏移 → DOM 范围，取回的文字就是最终版那几个字", () => {
    const p1 = bodyP1(mount());
    expect(domRangeIn(p1, 1, 3).toString()).toBe("b删c");
    expect(domRangeIn(p1, 5, 6).toString()).toBe("e");
  });
});
