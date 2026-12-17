import { describe, expect, it } from "vitest";

import { SKILL_TRIGGER_CHAR } from "./chatInput/skillToken";
import { matchSkillTrigger } from "./useChatAutocomplete";

describe("matchSkillTrigger", () => {
  it("触发字符是 /", () => {
    expect(SKILL_TRIGGER_CHAR).toBe("/");
  });

  it("行首或空白之后输入 / 触发", () => {
    expect(matchSkillTrigger("/")).toBe("");
    expect(matchSkillTrigger("/pp")).toBe("pp");
    expect(matchSkillTrigger("你好 /")).toBe("");
    expect(matchSkillTrigger("第一行\n/pdf")).toBe("pdf");
    expect(matchSkillTrigger("tab\t/x")).toBe("x");
  });

  it("带点的插件技能名在输入中途持续触发补全", () => {
    expect(matchSkillTrigger("用 /plugin.")).toBe("plugin.");
    expect(matchSkillTrigger("/plugin.com.stabledge.pc-control")).toBe(
      "plugin.com.stabledge.pc-control",
    );
  });

  it.each([
    ["Windows 路径", "打开 D:/a/b"],
    ["相对路径", "看 src/x.ts"],
    ["网址", "https://example.com/docs"],
    ["分数", "1/2"],
    ["日期", "2026/10/31"],
    ["中文后紧贴", "目录/子目录"],
  ])("%s 里的 / 不触发", (_label, before) => {
    expect(matchSkillTrigger(before)).toBeNull();
  });

  it("# 不再触发，成为普通字符", () => {
    expect(matchSkillTrigger("#")).toBeNull();
    expect(matchSkillTrigger("用 #pptx")).toBeNull();
  });

  it("光标前不是 /技能 时不触发", () => {
    expect(matchSkillTrigger("/pptx 之后")).toBeNull();
    expect(matchSkillTrigger("没有斜杠")).toBeNull();
  });
});
