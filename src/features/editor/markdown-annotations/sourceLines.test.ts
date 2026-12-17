import { describe, expect, it } from "vitest";
import { locateSourceLines, plainMarkdownLine } from "./sourceLines";

const SOURCE = [
  "# 安装指南",
  "",
  "第一步，**确定工作区**。每条对话都绑定一个工作区：",
  "全局、本地项目或 [SSH 远程项目](https://example.com)。",
  "",
  "- 列表项：重复的话",
  "- 另一项",
  "",
  "```ts",
  "const a = 1;",
  "```",
  "",
  "结尾段落：重复的话",
].join("\n");

describe("plainMarkdownLine", () => {
  it("strips markdown syntax down to the rendered text", () => {
    expect(plainMarkdownLine("## 标题")).toBe("标题");
    expect(plainMarkdownLine("- [x] **完成** 的 [链接](http://a)")).toBe("完成的链接");
    expect(plainMarkdownLine("```ts")).toBe("");
    expect(plainMarkdownLine("| --- | :-: |")).toBe("");
  });
});

describe("locateSourceLines", () => {
  it("maps a selection across a soft-wrapped paragraph to its source lines", () => {
    const lines = locateSourceLines(
      SOURCE,
      "确定工作区。每条对话都绑定一个工作区：\n全局、本地项目或 SSH 远程项目",
      "安装指南第一步，",
    );
    expect(lines).toMatchObject({ startLine: 3, endLine: 4 });
    expect(lines?.text).toContain("[SSH 远程项目]");
  });

  it("picks the right occurrence of a repeated phrase from the text before it", () => {
    const first = locateSourceLines(SOURCE, "重复的话", "安装指南第一步");
    const second = locateSourceLines(
      SOURCE,
      "重复的话",
      "列表项：重复的话另一项const a = 1;结尾段落：",
    );
    expect(first?.startLine).toBe(6);
    expect(second?.startLine).toBe(13);
  });

  it("finds code inside fenced blocks and gives up on text that is not in the file", () => {
    expect(locateSourceLines(SOURCE, "const a = 1;", "")?.startLine).toBe(10);
    expect(locateSourceLines(SOURCE, "完全不存在的文字", "")).toBeNull();
    expect(locateSourceLines(SOURCE, "   ", "")).toBeNull();
  });
});
