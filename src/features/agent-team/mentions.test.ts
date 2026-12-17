import { describe, expect, it } from "vitest";
import { activeMentionQuery, findMentions, insertMention, splitMentions } from "./mentions";

const targets = [
  { id: "reviewer", name: "审查员" },
  { id: "code-reviewer", name: "代码审查员" },
  { id: "tester", name: "测试执行员" },
];

describe("mentions", () => {
  it("长名字优先匹配，并保留普通文字", () => {
    expect(splitMentions("请 @代码审查员 看下", targets)).toEqual([
      { text: "请 " },
      { text: "@代码审查员", roleId: "code-reviewer" },
      { text: " 看下" },
    ]);
  });

  it("不认识的 @ 当普通文字", () => {
    expect(splitMentions("发邮件到 a@b.com", targets)).toEqual([{ text: "发邮件到 a@b.com" }]);
  });

  it("按首次出现顺序去重", () => {
    expect(findMentions("@测试执行员 和 @审查员，再 @测试执行员", targets)).toEqual([
      "tester",
      "reviewer",
    ]);
  });

  it("只在 @ 之后没有空白时才算正在输入提及", () => {
    expect(activeMentionQuery("你好 @代码", 6)).toBe("代码");
    expect(activeMentionQuery("你好 @代码 审查", 9)).toBeNull();
    expect(activeMentionQuery("你好", 2)).toBeNull();
  });

  it("插入提及时替换掉正在输入的关键词", () => {
    expect(insertMention("请 @代 看下", 4, "代码审查员")).toEqual({
      text: "请 @代码审查员  看下",
      caret: 9,
    });
  });
});
