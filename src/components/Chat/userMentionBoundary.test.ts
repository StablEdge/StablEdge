import { describe, expect, it } from "vitest";

import { findCodeRanges, isMentionAt } from "./userMentionBoundary";

function mentionAt(text: string, needle: string): boolean {
  return isMentionAt(text, text.indexOf(needle), findCodeRanges(text));
}

describe("isMentionAt：前一个字符兜底", () => {
  it("user@host、邮箱里的 @ 不算提及", () => {
    expect(mentionAt("tester@se-desk-u2404:~/ftwork$ ls", "@")).toBe(false);
    expect(mentionAt("发信到 dev@example.com 吧", "@")).toBe(false);
    expect(mentionAt("first.last@corp.cn", "@")).toBe(false);
    expect(mentionAt("a_b@c", "@")).toBe(false);
    expect(mentionAt("x-1@c", "@")).toBe(false);
    expect(mentionAt("9@c", "@")).toBe(false);
  });

  it("行首、空白、标点后的 @名字 仍算提及", () => {
    expect(mentionAt("@alice 看下", "@")).toBe(true);
    expect(mentionAt("请 @alice 看下", "@")).toBe(true);
    expect(mentionAt("第一行\n@alice", "@")).toBe(true);
    expect(mentionAt("（@alice）", "@")).toBe(true);
    expect(mentionAt("好的，@alice", "@")).toBe(true);
  });

  it("中文紧跟 @ 照常算提及", () => {
    expect(mentionAt("请@alice看下", "@")).toBe(true);
  });
});

describe("isMentionAt：代码结构排除", () => {
  it("围栏代码块里的 @ 不算提及，块外照常", () => {
    const text = "终端报错：Bash\n```text\n$ ssh @prod-box\n```\n@alice 看下";
    expect(mentionAt(text, "@prod-box")).toBe(false);
    expect(mentionAt(text, "@alice")).toBe(true);
  });

  it("~~~ 围栏和未闭合的围栏都算代码", () => {
    expect(mentionAt("~~~~text\n echo @x\n~~~~\n", "@x")).toBe(false);
    expect(mentionAt("```\n @x 没有收尾", "@x")).toBe(false);
  });

  it("行内代码里的 @ 不算提及", () => {
    const text = "运行 `npm i @scope/pkg` 后 @alice 看下";
    expect(mentionAt(text, "@scope")).toBe(false);
    expect(mentionAt(text, "@alice")).toBe(true);
  });

  it("findCodeRanges 给出围栏块和行内代码的区间", () => {
    const text = "a `b` c\n```\nd\n```\ne";
    expect(findCodeRanges(text)).toEqual([
      { start: 2, end: 5 },
      { start: 8, end: 17 },
    ]);
  });
});
