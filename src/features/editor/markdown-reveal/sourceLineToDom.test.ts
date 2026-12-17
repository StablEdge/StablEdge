// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import { sourceLineCount, sourceLineToRange } from "./sourceLineToDom";

const SOURCE = [
  "# 安装指南", // 1
  "", // 2
  "第一步，**确定工作区**。", // 3
  "", // 4
  "- [ ] 待办事项一", // 5
  "- 重复的话", // 6
  "", // 7
  "> 引用里的一句话", // 8
  "", // 9
  "| 名称 | 说明 |", // 10
  "| --- | --- |", // 11
  "| alpha | 第一行 |", // 12
  "| beta | 第二行 |", // 13
  "", // 14
  "参见 [SSH 远程项目](https://example.com) 与 ![架构图](./arch.png)", // 15
  "", // 16
  "```ts", // 17
  "const a = 1;", // 18
  "```", // 19
  "", // 20
  "---", // 21
  "", // 22
  "重复的话", // 23
  "_斜体_ 与 ~~删除~~ 收尾", // 24
  "", // 25
].join("\n");

/** XMarkdown 渲染结果的近似：代码块带语言标签与复制按钮，任务列表是复选框，图片只有 alt。 */
const RENDERED = [
  "<h1>安装指南</h1>",
  "<p>第一步，<strong>确定工作区</strong>。</p>",
  '<ul><li><input type="checkbox" disabled> 待办事项一</li><li>重复的话</li></ul>',
  "<blockquote><p>引用里的一句话</p></blockquote>",
  "<table><thead><tr><th>名称</th><th>说明</th></tr></thead><tbody>",
  "<tr><td>alpha</td><td>第一行</td></tr><tr><td>beta</td><td>第二行</td></tr></tbody></table>",
  '<p>参见 <a href="https://example.com">SSH 远程项目</a> 与 <img src="./arch.png" alt="架构图"></p>',
  '<div class="code"><div class="header"><span>ts</span><button>复制</button></div>',
  '<pre><code><span class="token keyword">const</span> a <span>=</span> 1;</code></pre></div>',
  "<hr>",
  "<p>重复的话<br>\n<em>斜体</em> 与 <del>删除</del> 收尾</p>",
].join("\n");

function article(html: string = RENDERED): HTMLElement {
  const root = document.createElement("article");
  root.innerHTML = html;
  document.body.appendChild(root);
  return root;
}

function compact(range: Range | null): string | null {
  return range ? range.toString().replace(/\s+/g, "") : null;
}

function reveal(startLine: number, endLine = startLine, root = article()) {
  return sourceLineToRange(SOURCE, startLine, endLine, root);
}

describe("sourceLineToRange", () => {
  it("maps headings, paragraphs with emphasis, task lists and quotes", () => {
    expect(reveal(1)?.toString()).toBe("安装指南");
    expect(reveal(3)?.toString()).toBe("第一步，确定工作区。");
    expect(reveal(5)?.toString()).toBe("待办事项一");
    expect(reveal(8)?.toString()).toBe("引用里的一句话");
    expect(compact(reveal(24))).toBe("斜体与删除收尾");
  });

  it("maps table rows and multi-line ranges across rows", () => {
    expect(compact(reveal(12))).toBe("alpha第一行");
    expect(compact(reveal(12, 13))).toBe("alpha第一行beta第二行");
  });

  it("covers link text and the image of a line", () => {
    const root = article();
    const range = reveal(15, 15, root);
    expect(range?.toString()).toContain("参见 SSH 远程项目 与");
    expect(range?.intersectsNode(root.querySelector("img")!)).toBe(true);
  });

  it("finds lines inside a fenced code block", () => {
    expect(reveal(18)?.toString()).toBe("const a = 1;");
    // 围栏行本身没有文字：先向下找到代码行。
    expect(reveal(17)?.toString()).toBe("const a = 1;");
  });

  it("falls back from blank lines, rules and table delimiters to the nearest text line", () => {
    expect(compact(reveal(11))).toBe("alpha第一行");
    expect(reveal(20)?.toString()).toBe("重复的话");
    expect(reveal(21)?.toString()).toBe("重复的话");
    // 文件末尾的空行下面没有字：向上回退。
    expect(compact(reveal(25))).toBe("斜体与删除收尾");
    expect(compact(reveal(sourceLineCount(SOURCE) + 10))).toBe("斜体与删除收尾");
  });

  it("picks the right occurrence when the same sentence appears more than once", () => {
    const root = article();
    const listItem = root.querySelectorAll("li")[1];
    const lastParagraph = root.querySelector("hr + p");
    const first = reveal(6, 6, root);
    const second = reveal(23, 23, root);
    expect(first?.toString()).toBe("重复的话");
    expect(second?.toString()).toBe("重复的话");
    expect(listItem.contains(first!.startContainer)).toBe(true);
    expect(lastParagraph!.contains(second!.startContainer)).toBe(true);
  });

  it("returns null when the text is not rendered or the body has no text at all", () => {
    const root = article("<h1>标题</h1>");
    expect(sourceLineToRange("# 标题\n\n页面里没有的话", 3, 3, root)).toBeNull();
    expect(sourceLineToRange("\n\n---\n", 2, 2, root)).toBeNull();
  });
});
