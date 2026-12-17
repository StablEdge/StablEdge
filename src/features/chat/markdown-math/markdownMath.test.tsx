import { describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { XMarkdown } from "@ant-design/x-markdown";
import { markdownDomPurifyConfig } from "../../../components/Chat/markdownConfig";
import { MATH_CLASS } from "./constants";
import { markdownMathConfig, renderMathHtml } from "./markdownMath";

vi.mock("katex/dist/katex.min.css", () => ({}));

function renderMarkdown(content: string) {
  return render(
    <XMarkdown
      content={content}
      dompurifyConfig={markdownDomPurifyConfig}
      config={markdownMathConfig}
    />,
  ).container;
}

const inline = (c: HTMLElement) => c.querySelectorAll(`.${MATH_CLASS.INLINE}`);
const block = (c: HTMLElement) => c.querySelectorAll(`.${MATH_CLASS.BLOCK}`);

describe("markdownMath", () => {
  it("renders $...$ and \\(...\\) as inline (non-display) KaTeX", () => {
    const c = renderMarkdown("质能方程 $E=mc^2$ 与 \\(a^2+b^2=c^2\\) 成立");
    expect(inline(c)).toHaveLength(2);
    expect(c.querySelector(".katex")).not.toBeNull();
    expect(c.querySelector(".katex-display")).toBeNull();
    expect(c.textContent).not.toContain("$E=mc^2$");
  });

  it("renders $$...$$ and \\[...\\] on their own lines as display blocks", () => {
    const c = renderMarkdown("前文\n\n$$\n\\int_0^1 x\\,dx\n$$\n\n\\[\n\\frac{1}{2}\n\\]\n\n后文");
    expect(block(c)).toHaveLength(2);
    expect(c.querySelectorAll(".katex-display")).toHaveLength(2);
    expect(c.textContent).toContain("前文");
    expect(c.textContent).toContain("后文");
  });

  it("interrupts a paragraph when a line starts a display formula", () => {
    const c = renderMarkdown("公式如下：\n$$x^2$$\n结束");
    expect(block(c)).toHaveLength(1);
  });

  it("does not treat prices as formulas", () => {
    const c = renderMarkdown("苹果 $5，香蕉 $10，合计 $15 元");
    expect(c.querySelector(".katex")).toBeNull();
    expect(c.textContent).toContain("$5");
  });

  it("leaves math inside code spans and fences untouched", () => {
    const c = renderMarkdown("`$x$` 示例\n\n```\n$$y$$\n```");
    expect(c.querySelector(".katex")).toBeNull();
    expect(c.textContent).toContain("$x$");
    expect(c.textContent).toContain("$$y$$");
  });

  it("keeps escaped dollars literal", () => {
    const c = renderMarkdown("价格 \\$3 与 \\$4");
    expect(c.querySelector(".katex")).toBeNull();
  });

  it("marks syntax errors in place instead of throwing", () => {
    const html = renderMathHtml("\\frac{1}{", false);
    expect(html).toContain("katex-error");
  });

  it("supports align* via aligned", () => {
    const html = renderMathHtml("\\begin{align*} a &= b \\end{align*}", true);
    expect(html).not.toContain("katex-error");
  });

  it("caches rendered html for repeated formulas", () => {
    expect(renderMathHtml("x+y", false)).toBe(renderMathHtml("x+y", false));
  });
});
