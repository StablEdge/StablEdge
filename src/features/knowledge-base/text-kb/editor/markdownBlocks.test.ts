import { describe, expect, it } from "vitest";
import type { DocBlock } from "./blockTypes";
import { parseMarkdownBlocks, serializeMarkdownBlocks } from "./markdownBlocks";

const AGENT_SAMPLE = [
  "### 安装",
  "",
  "先准备环境：",
  "",
  "1. 安装 **Node 22**",
  "   - Windows 用 `winget`",
  "   - macOS 用 *brew*",
  "2. 克隆仓库",
  "",
  "```bash",
  "npm install",
  "```",
  "",
  "#### 常见问题",
  "| 项 | 值 |",
  "|---|---|",
  "| a | b |",
  "",
  "> 注意：不要用 Node 24。",
  "",
  "---",
  "",
  "###### 附注",
  "见 [文档](https://example.com) 与 [[安装指南#环境]]。",
  "",
].join("\n");

const SAMPLES: Record<string, string> = {
  agent: AGENT_SAMPLE,
  crlf: AGENT_SAMPLE.replace(/\n/g, "\r\n"),
  noTrailingNewline: "### 标题\n正文第一行\n第二行",
  leadingBlank: "\n\n### 标题\n\n\n正文\n\n",
  loneHashes: "## 不该出现的二级标题\n\n# 一级\n",
  setext: "标题\n===\n\n正文\n---\n",
  indentedCode: "    code line\n\n正文\n",
  unclosedFence: "```js\nconst a = 1;\n",
  tildeFence: "~~~\n```\n~~~\n",
  htmlAndComment: "<div>x</div>\n\n<!-- note -->\n",
  listContinuation: "- 第一项\n  续行\n- 第二项\n\n  属于第二项的段落\n",
  empty: "",
};

describe("parseMarkdownBlocks / serializeMarkdownBlocks", () => {
  it.each(Object.entries(SAMPLES))("未修改时逐字节往返：%s", (_name, markdown) => {
    expect(serializeMarkdownBlocks(parseMarkdownBlocks(markdown))).toBe(markdown);
  });

  it("识别第一期开放的块类型，其余记为 raw", () => {
    const kinds = parseMarkdownBlocks(AGENT_SAMPLE).blocks.map((b) =>
      b.kind === "heading" ? `h${b.level}` : b.kind,
    );
    expect(kinds).toEqual([
      "h3",
      "paragraph",
      "list",
      "list",
      "list",
      "list",
      "code",
      "h4",
      "raw",
      "raw",
      "raw",
      "h6",
      "paragraph",
    ]);
  });

  it("列表项记录缩进、有序与标记", () => {
    const lists = parseMarkdownBlocks(AGENT_SAMPLE).blocks.filter(
      (b): b is Extract<DocBlock, { kind: "list" }> => b.kind === "list",
    );
    expect(lists.map((b) => [b.indent, b.ordered, b.marker, b.text])).toEqual([
      [0, true, "1.", "安装 **Node 22**"],
      [3, false, "-", "Windows 用 `winget`"],
      [3, false, "-", "macOS 用 *brew*"],
      [0, true, "2.", "克隆仓库"],
    ]);
  });

  it("缩进段落和代码块里的伪标题不会被识别成标题", () => {
    const doc = parseMarkdownBlocks("```\n# 不是标题\n```\n");
    expect(doc.blocks).toHaveLength(1);
    expect(doc.blocks[0]).toMatchObject({ kind: "code", code: "# 不是标题", lang: "" });
  });

  it("段落里非 1 开头的数字行不打断段落", () => {
    const doc = parseMarkdownBlocks("今年是\n2026. 年份\n");
    expect(doc.blocks).toHaveLength(1);
    expect(doc.blocks[0].kind).toBe("paragraph");
  });

  it("只重新生成改过的块，其余原文不动", () => {
    const doc = parseMarkdownBlocks("### 标题\n正文 *原样*\n\n- a\n- b\n");
    const [heading, ...rest] = doc.blocks;
    const edited = {
      ...doc,
      blocks: [{ ...heading, text: "新标题", edited: true }, ...rest],
    };
    expect(serializeMarkdownBlocks(edited)).toBe("### 新标题\n\n正文 *原样*\n\n- a\n- b\n");
  });

  it("改过的段落转义会被当成块语法的行首", () => {
    const doc = parseMarkdownBlocks("正文\n");
    const [para] = doc.blocks;
    const lines = ["# 不是标题", "- 不是列表", "1. 不是编号", "> 不是引用", "    去掉缩进"];
    const edited = { ...doc, blocks: [{ ...para, text: lines.join("\n"), edited: true }] };
    expect(serializeMarkdownBlocks(edited)).toBe(
      "\\# 不是标题\n\\- 不是列表\n1\\. 不是编号\n\\> 不是引用\n去掉缩进\n",
    );
  });

  it("CRLF 文档里改过的块沿用 CRLF", () => {
    const doc = parseMarkdownBlocks("- a\r\n- b\r\n");
    const [first, second] = doc.blocks;
    const edited = { ...doc, blocks: [first, { ...second, text: "b\n续", edited: true }] };
    expect(serializeMarkdownBlocks(edited)).toBe("- a\r\n- b\r\n  续\r\n");
  });

  it("代码块正文含反引号时加长围栏", () => {
    const doc = parseMarkdownBlocks("```\nx\n```\n");
    const [code] = doc.blocks;
    const edited = { ...doc, blocks: [{ ...code, code: "a ``` b", lang: "md", edited: true }] };
    expect(serializeMarkdownBlocks(edited)).toBe("````md\na ``` b\n````\n");
  });

  it("新插入的段落与相邻列表之间补空行，避免被并入列表项", () => {
    const doc = parseMarkdownBlocks("- a\n");
    const [item] = doc.blocks;
    const para: DocBlock = {
      id: "new",
      kind: "paragraph",
      text: "段落",
      source: "",
      after: item.after,
      edited: true,
    };
    const edited = { ...doc, blocks: [{ ...item, after: "\n" }, para] };
    expect(serializeMarkdownBlocks(edited)).toBe("- a\n\n段落\n");
  });
});
