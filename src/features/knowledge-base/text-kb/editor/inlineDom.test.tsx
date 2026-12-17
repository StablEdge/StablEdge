import { describe, expect, it } from "vitest";
import { domToInlineMarkdown, inlineMarkdownToHtml, RAW_ATOM_ATTR } from "./inlineDom";
import { inlineToPlain, parseInline } from "./inlineMarkdown";

function roundTrip(inlineMd: string): string {
  const root = document.createElement("div");
  root.innerHTML = inlineMarkdownToHtml(inlineMd);
  return domToInlineMarkdown(root);
}

describe("行内 Markdown ⇄ DOM", () => {
  it.each([
    "普通文字",
    "**加粗** 与 *斜体* 与 `代码`",
    "见 [文档](https://example.com/a?b=1)",
    "嵌套 **粗 *斜* 粗**",
    "图片 ![示意](a.png) 与双链 [[安装指南#环境]]",
    "转义 \\*不是斜体\\* 与 1\\_2",
    "含反引号的代码 ``a`b`` 与 `` `首尾` ``",
    "第一行\\\n第二行",
  ])("编辑态往返后语义不变：%s", (inlineMd) => {
    expect(roundTrip(inlineMd)).toBe(inlineMd);
  });

  it("编辑态不出现 Markdown 符号", () => {
    const root = document.createElement("div");
    root.innerHTML = inlineMarkdownToHtml("**粗** *斜* `码` [链](https://x.y)");
    expect(root.textContent).toBe("粗 斜 码 链");
  });

  it("未识别的行内语法作为不可编辑原子保留原文", () => {
    const root = document.createElement("div");
    root.innerHTML = inlineMarkdownToHtml("前 [[目标]] 后");
    const atom = root.querySelector(`[${RAW_ATOM_ATTR}]`);
    expect(atom?.getAttribute("contenteditable")).toBe("false");
    expect(atom?.textContent).toBe("目标");
    expect(domToInlineMarkdown(root)).toBe("前 [[目标]] 后");
  });

  it("浏览器生成的 b / i / nbsp 归一为 Markdown", () => {
    const root = document.createElement("div");
    root.innerHTML = "a\u00a0<b>粗 </b><i>斜</i><br>";
    expect(domToInlineMarkdown(root)).toBe("a **粗** *斜*");
  });

  it("用户输入的符号被转义，不会变成语法", () => {
    const root = document.createElement("div");
    root.textContent = "2*3 = 6，[注] <tag>";
    expect(domToInlineMarkdown(root)).toBe("2\\*3 = 6，\\[注\\] \\<tag>");
  });

  it("不安全的链接地址不生成可点击 title，但地址原样保留", () => {
    const html = inlineMarkdownToHtml("[x](javascript:alert)");
    expect(html).not.toContain("title=");
    expect(roundTrip("[x](javascript:alert)")).toBe("[x](javascript:alert)");
  });

  it("云盘链接在编辑态往返后地址不变，并生成 title", () => {
    const md = "见 [报告.pdf](stabledge-cloud://object/0123456789abcdef0123456789abcdef)";
    expect(roundTrip(md)).toBe(md);
    expect(inlineMarkdownToHtml(md)).toContain('title="stabledge-cloud://object/');
  });

  it("纯文本提取去掉格式", () => {
    expect(inlineToPlain(parseInline("**a** *b* `c` [d](e)"))).toBe("a b c d");
  });
});
