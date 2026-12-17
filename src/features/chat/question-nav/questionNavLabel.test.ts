import { describe, expect, it } from "vitest";
import {
  QUESTION_ATTACHMENT_KIND,
  formatQuestionNavLabel,
  questionNavLabelParts,
} from "./questionNavLabel";

const TAGS = {
  [QUESTION_ATTACHMENT_KIND.IMAGE]: "[图片]",
  [QUESTION_ATTACHMENT_KIND.FILE]: "[附件]",
};
const EMPTY = "(空)";
const label = (content: string) =>
  formatQuestionNavLabel(questionNavLabelParts(content), TAGS, EMPTY);

describe("questionNavLabelParts / formatQuestionNavLabel（标记清洗）", () => {
  it("图片附件标记去掉，前面加 [图片]", () => {
    expect(label("<file:tf-1|image.png|C:\\tmp\\image.png> 这张图里是什么")).toBe(
      "[图片] 这张图里是什么",
    );
  });

  it("非图片附件加 [附件]；图片和其他附件同时存在时标成图片", () => {
    expect(label("看下 <file:tf-2|report.pdf|D:\\r.pdf> 这份")).toBe("[附件] 看下 这份");
    expect(label("<file:a|a.pdf|p> <file:b|b.jpg|q> 对比")).toBe("[图片] 对比");
  });

  it("目录标记算附件不算图片", () => {
    expect(label("<file:d|photos.png|D:\\photos|directory> 整理")).toBe("[附件] 整理");
  });

  it("只有附件时只显示标签", () => {
    expect(label("<file:tf-1|image.png|C:\\image.png>")).toBe("[图片]");
  });

  it("引用类标记去掉、不加标签", () => {
    const text =
      '<ref:src/a.ts|1-3> 解释 <office-ref:{"x":1}> 和 <excerpt:{"text":"x"}> ' +
      '<terminal:{"shell_id":"s"}> <annotations:{"file":"f"}> ' +
      '<conversation:["t","id"]> <page:["p","https://x"]> <subagent:["s","w"]> 一下';
    expect(label(text)).toBe("解释 和 一下");
  });

  it("「/」能力引用标记去掉、不加标签", () => {
    const text =
      '<plugin:["PPT","demo.ppt"]> 用 <mcp:["git","git"]> 和 ' +
      '<mcp-tool:["t","mcp__git__log"]> <cli:["gh","gh"]> 查';
    expect(label(text)).toBe("用 和 查");
  });

  it("Host 索引截断留下的半个附件标记也去掉，并记为附件", () => {
    expect(label("先说正文 <file:tf-1|很长的文件名")).toBe("[附件] 先说正文");
  });

  it("压平空白；正文和附件都没有时用空态文案", () => {
    expect(label("  多行\n\n 问题  ")).toBe("多行 问题");
    expect(label("   ")).toBe(EMPTY);
  });

  it("普通尖括号文本不当成标记", () => {
    expect(label("a <b> c")).toBe("a <b> c");
  });
});
