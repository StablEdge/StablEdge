import { describe, expect, it } from "vitest";
import { BlockHistory } from "./blockHistory";
import type { BlockDocument, DocBlock } from "./blockTypes";
import { HISTORY_LIMIT } from "./editorConstants";
import { computeListLayout } from "./listLayout";
import { parseMarkdownBlocks } from "./markdownBlocks";
import { parseHighlight } from "../searchHighlight";

function docWith(text: string): BlockDocument {
  return parseMarkdownBlocks(text);
}

describe("BlockHistory", () => {
  it("同一块连续输入合并为一步，结构操作单独成步", () => {
    const history = new BlockHistory();
    const v0 = docWith("a");
    const v1 = docWith("ab");
    const v2 = docWith("abc");
    const v3 = docWith("abc\n\nd");
    history.record(v0, "text:1");
    history.record(v1, "text:1");
    history.record(v2, null);
    expect(history.undo(v3)).toBe(v2);
    expect(history.undo(v2)).toBe(v0);
    expect(history.undo(v0)).toBeNull();
    expect(history.redo(v0)).toBe(v2);
    expect(history.redo(v2)).toBe(v3);
  });

  it("切换聚焦块后重新开始一组；新的编辑清空重做栈", () => {
    const history = new BlockHistory();
    const v0 = docWith("a");
    const v1 = docWith("b");
    history.record(v0, "text:1");
    history.breakGroup();
    history.record(v1, "text:1");
    expect(history.undo(docWith("c"))).toBe(v1);
    history.record(v1, "text:2");
    expect(history.redo(v1)).toBeNull();
  });

  it("超过上限时丢弃最早的记录", () => {
    const history = new BlockHistory();
    const docs = Array.from({ length: HISTORY_LIMIT + 1 }, (_, i) => docWith(String(i)));
    docs.forEach((doc) => history.record(doc, null));
    let current = docWith("end");
    let steps = 0;
    for (let prev = history.undo(current); prev; prev = history.undo(current)) {
      current = prev;
      steps += 1;
    }
    expect(steps).toBe(HISTORY_LIMIT);
    expect(current).toBe(docs[1]);
  });
});

describe("computeListLayout", () => {
  it("按缩进推算层级，同层连续项编号，被正文隔开后重新编号", () => {
    const doc = parseMarkdownBlocks("1. a\n2. b\n   1. b1\n   2. b2\n3. c\n\n正文\n\n1. x\n");
    const layout = computeListLayout(doc.blocks);
    const lists = doc.blocks.filter(
      (b): b is Extract<DocBlock, { kind: "list" }> => b.kind === "list",
    );
    expect(lists.map((b) => layout.get(b.id))).toEqual([
      { depth: 0, number: 1 },
      { depth: 0, number: 2 },
      { depth: 1, number: 1 },
      { depth: 1, number: 2 },
      { depth: 0, number: 3 },
      { depth: 0, number: 1 },
    ]);
  });

  function orderedNumbers(text: string): number[] {
    const doc = parseMarkdownBlocks(text);
    const layout = computeListLayout(doc.blocks);
    return doc.blocks
      .filter((b): b is Extract<DocBlock, { kind: "list" }> => b.kind === "list" && b.ordered)
      .map((b) => layout.get(b.id)?.number ?? -1);
  }

  it("紧接在无序列表后的有序列表从 1 开始编号", () => {
    expect(orderedNumbers("- a\n- b\n1. x\n2. y\n")).toEqual([1, 2]);
  });

  it("有序列表首项的明确起始号按原文显示，后续项递增", () => {
    expect(orderedNumbers("3. x\n4. y\n")).toEqual([3, 4]);
    expect(orderedNumbers("- a\n3. x\n1. y\n")).toEqual([3, 4]);
  });

  it("嵌套列表各层独立编号，类型切换只影响所在层", () => {
    const text = "1. a\n   - s1\n   - s2\n   1. n1\n   2. n2\n2. b\n- c\n1. d\n";
    expect(orderedNumbers(text)).toEqual([1, 1, 2, 2, 1]);
  });
});

describe("parseHighlight", () => {
  it("拆出 <mark> 片段并解码实体，不保留其他标签", () => {
    expect(parseHighlight("前 <mark>a&amp;b</mark> 后&lt;x&gt;<b>粗</b>")).toEqual([
      { text: "前 ", marked: false },
      { text: "a&b", marked: true },
      { text: " 后<x>粗", marked: false },
    ]);
  });

  it("数字实体与未知实体", () => {
    expect(parseHighlight("&#x4e2d;&#25991;&unknown;")).toEqual([
      { text: "中文&unknown;", marked: false },
    ]);
  });
});
