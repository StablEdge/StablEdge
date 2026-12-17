// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { findRangesInElement, resolveParagraphRanges, skipDecorations } from "./officeFindDom";

const loose = { matchCase: false, wholeWord: false };

function html(markup: string): HTMLElement {
  const root = document.createElement("div");
  root.innerHTML = markup;
  return root;
}

describe("findRangesInElement", () => {
  it("命中可跨多个 run，Range 起止落在对应文本节点上", () => {
    const root = html("<span>收入增</span><span>长率</span>");
    const [range] = findRangesInElement(root, "增长", loose);
    expect(range.toString()).toBe("增长");
    expect(range.startContainer.textContent).toBe("收入增");
    expect(range.endContainer.textContent).toBe("长率");
  });

  it("跳过不可编辑的装饰（项目符号）", () => {
    const root = html('<span contenteditable="false">•增长</span><span>增长</span>');
    expect(findRangesInElement(root, "增长", loose, skipDecorations)).toHaveLength(1);
    expect(findRangesInElement(root, "增长", loose)).toHaveLength(2);
  });
});

describe("resolveParagraphRanges", () => {
  it("同段多个命中都高亮，当前命中按段内序号取，段落找不到就跳过", () => {
    const root = html('<p data-k="a">增长 增长</p><p data-k="b">增长</p>');
    const locate = (key: string) => root.querySelector(`[data-k="${key}"]`);
    const refs = [
      { paragraphKey: "a", ordinalInParagraph: 0 },
      { paragraphKey: "a", ordinalInParagraph: 1 },
      { paragraphKey: "gone", ordinalInParagraph: 0 },
      { paragraphKey: "b", ordinalInParagraph: 0 },
    ];
    const painted = resolveParagraphRanges(refs, refs[1], locate, "增长", loose);
    expect(painted.matches).toHaveLength(3);
    expect(painted.current?.startOffset).toBe(3);
  });
});
