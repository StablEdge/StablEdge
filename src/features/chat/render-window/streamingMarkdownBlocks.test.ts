import { describe, expect, it } from "vitest";
import {
  openStreamingFence,
  splitStreamingMarkdown,
  type StreamingMarkdownSplit,
} from "./streamingMarkdownBlocks";

function join(split: StreamingMarkdownSplit): string {
  return split.frozen.join("") + split.live;
}

describe("splitStreamingMarkdown", () => {
  it("在空行处定稿前面的块，但要等下一块开头出现", () => {
    expect(splitStreamingMarkdown("第一段\n\n").frozen).toEqual([]);
    const split = splitStreamingMarkdown("第一段\n\n第二");
    expect(split.frozen).toEqual(["第一段\n\n"]);
    expect(split.live).toBe("第二");
  });

  it("代码围栏内的空行不切分，未闭合的围栏整体留在在写块", () => {
    const open = "前言\n\n```ts\nconst a = 1;\n\nconst b = 2;\n";
    const split = splitStreamingMarkdown(open);
    expect(split.frozen).toEqual(["前言\n\n"]);
    expect(split.live).toBe("```ts\nconst a = 1;\n\nconst b = 2;\n");

    const closed = splitStreamingMarkdown(`${open}\`\`\`\n\n之后`, split);
    expect(closed.frozen).toEqual(["前言\n\n", "```ts\nconst a = 1;\n\nconst b = 2;\n```\n\n"]);
    expect(closed.live).toBe("之后");
  });

  it("更长的反引号围栏不会被较短的标记关闭", () => {
    const split = splitStreamingMarkdown("````md\n```\n\n内部\n````\n\n尾");
    expect(split.frozen).toEqual(["````md\n```\n\n内部\n````\n\n"]);
  });

  it("数学块内的空行不切分", () => {
    const split = splitStreamingMarkdown("$$\na\n\nb\n");
    expect(split.frozen).toEqual([]);
    expect(splitStreamingMarkdown("$$\na\n\nb\n$$\n\n文").frozen).toEqual(["$$\na\n\nb\n$$\n\n"]);
  });

  it("松散列表与缩进续行不拆开", () => {
    expect(splitStreamingMarkdown("- 甲\n\n- 乙\n\n结束").frozen).toEqual(["- 甲\n\n- 乙\n\n"]);
    expect(splitStreamingMarkdown("1. 甲\n\n   续行\n\n结束").frozen).toEqual([
      "1. 甲\n\n   续行\n\n",
    ]);
    // 段落之后开始的列表是新结构，可以切。
    expect(splitStreamingMarkdown("引言\n\n- 甲\n").frozen).toEqual(["引言\n\n"]);
  });

  it("增量切分与一次性切分结果一致，且旧块引用保持不变", () => {
    const text = [
      "# 标题\n\n",
      "段落一，",
      "继续。\n\n",
      "| a | b |\n|---|---|\n| 1 | 2 |\n\n",
      "```py\nprint(1)\n\n",
      "print(2)\n```\n\n",
      "- x\n- y\n\n",
      "收尾",
    ];
    let split: StreamingMarkdownSplit | null = null;
    let content = "";
    const seen = new Map<number, string>();
    for (const chunk of text) {
      content += chunk;
      const next = splitStreamingMarkdown(content, split);
      next.frozen.forEach((block, index) => {
        if (seen.has(index)) expect(block).toBe(seen.get(index));
        seen.set(index, block);
      });
      if (split && next.frozen.length === split.frozen.length) {
        expect(next.frozen).toBe(split.frozen);
      }
      split = next;
      expect(join(split)).toBe(content);
    }
    expect(split?.frozen).toEqual(splitStreamingMarkdown(content).frozen);
    expect(split?.live).toBe("收尾");
  });

  it("文本不是旧文本的延续时（撤回 / 编辑）从头重切", () => {
    const first = splitStreamingMarkdown("甲\n\n乙\n\n丙");
    const rewritten = splitStreamingMarkdown("丁\n\n戊", first);
    expect(rewritten.frozen).toEqual(["丁\n\n"]);
    expect(rewritten.live).toBe("戊");
  });

  it("CRLF 换行同样识别空行", () => {
    expect(splitStreamingMarkdown("甲\r\n\r\n乙").frozen).toEqual(["甲\r\n\r\n"]);
  });
});

describe("openStreamingFence", () => {
  it("在写块停在未闭合围栏里时返回信息串和正文", () => {
    expect(openStreamingFence("说明\n```ts:src/a.ts\nconst a = 1;\nconst b")).toEqual({
      info: "ts:src/a.ts",
      body: "const a = 1;\nconst b",
    });
  });

  it("围栏已闭合或开围栏行还没写完时返回 null", () => {
    expect(openStreamingFence("```ts\nconst a = 1;\n```\n后文")).toBeNull();
    expect(openStreamingFence("说明\n```t")).toBeNull();
  });

  it("闭合围栏必须同字符且不短于开围栏", () => {
    expect(openStreamingFence("````\na\n```\nb")?.body).toBe("a\n```\nb");
    expect(openStreamingFence("~~~\na\n```\n")?.body).toBe("a\n```\n");
  });
});
