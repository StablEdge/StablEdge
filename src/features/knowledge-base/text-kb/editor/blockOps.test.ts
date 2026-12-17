import { describe, expect, it } from "vitest";
import {
  insertParagraphAfter,
  isLockedBlock,
  mergeWithPrevious,
  removeBlock,
  setBlockStyle,
  shiftListIndent,
  splitBlock,
  updateBlockText,
} from "./blockOps";
import { parseMarkdownBlocks, serializeMarkdownBlocks } from "./markdownBlocks";

const md = (doc: ReturnType<typeof parseMarkdownBlocks>) => serializeMarkdownBlocks(doc);

describe("blockOps", () => {
  it("改文字只重写该块", () => {
    const doc = parseMarkdownBlocks("### 标题\n\n正文\n");
    const next = updateBlockText(doc, doc.blocks[1].id, "新正文");
    expect(md(next)).toBe("### 标题\n\n新正文\n");
  });

  it("标题只能是 3～6 级，切换样式时文字保留", () => {
    const doc = parseMarkdownBlocks("正文 **粗**\n");
    const id = doc.blocks[0].id;
    expect(md(setBlockStyle(doc, id, { kind: "heading", level: 4 }))).toBe("#### 正文 **粗**\n");
    expect(md(setBlockStyle(doc, id, { kind: "list", ordered: true }))).toBe("1. 正文 **粗**\n");
    expect(md(setBlockStyle(doc, id, { kind: "code" }))).toBe("```\n正文 粗\n```\n");
  });

  it("只读块（raw、1/2 级标题）不能被修改", () => {
    const doc = parseMarkdownBlocks("## 二级\n\n| a |\n|---|\n");
    expect(doc.blocks.every(isLockedBlock)).toBe(true);
    const id = doc.blocks[0].id;
    expect(md(updateBlockText(doc, id, "x"))).toBe(md(doc));
    expect(md(removeBlock(doc, id))).toBe(md(doc));
  });

  it("回车拆块：列表延续列表项，段落延续段落", () => {
    const doc = parseMarkdownBlocks("- 甲乙\n");
    const { doc: next, focusId } = splitBlock(doc, doc.blocks[0].id, "甲", "乙");
    expect(md(next)).toBe("- 甲\n- 乙\n");
    expect(next.blocks.at(-1)?.id).toBe(focusId);
    const para = parseMarkdownBlocks("前后\n");
    expect(md(splitBlock(para, para.blocks[0].id, "前", "后").doc)).toBe("前\n\n后\n");
  });

  it("空列表项上回车退出列表", () => {
    const doc = parseMarkdownBlocks("- a\n-\n");
    const { doc: next } = splitBlock(doc, doc.blocks[1].id, "", "");
    expect(next.blocks[1].kind).toBe("paragraph");
  });

  it("行首退格：列表项先变段落，段落再并入上一块", () => {
    const doc = parseMarkdownBlocks("前\n\n- 后\n");
    const listId = doc.blocks[1].id;
    const step1 = mergeWithPrevious(doc, listId);
    expect(step1?.doc.blocks[1].kind).toBe("paragraph");
    const step2 = step1 ? mergeWithPrevious(step1.doc, listId) : null;
    expect(step2 && md(step2.doc)).toBe("前后\n");
    expect(step2?.focusId).toBe(doc.blocks[0].id);
  });

  it("上一块是只读块时不合并", () => {
    const doc = parseMarkdownBlocks("> 引用\n\n正文\n");
    expect(mergeWithPrevious(doc, doc.blocks[1].id)).toBeNull();
  });

  it("Tab 缩进到上一项正文起点，Shift+Tab 退回", () => {
    const doc = parseMarkdownBlocks("1. a\n2. b\n");
    const id = doc.blocks[1].id;
    const indented = shiftListIndent(doc, id, 1);
    expect(md(indented)).toBe("1. a\n   2. b\n");
    expect(md(shiftListIndent(indented, id, -1))).toBe("1. a\n2. b\n");
  });

  it("删除列表末项后，后面的段落不会贴上来变成续行", () => {
    const doc = parseMarkdownBlocks("- a\n- b\n\n段落\n");
    expect(md(removeBlock(doc, doc.blocks[1].id))).toBe("- a\n\n段落\n");
  });

  it("在末尾插入段落", () => {
    const doc = parseMarkdownBlocks("### 标题");
    const { doc: next } = insertParagraphAfter(doc, null);
    expect(md(updateBlockText(next, next.blocks[1].id, "正文"))).toBe("### 标题\n\n正文");
  });
});
