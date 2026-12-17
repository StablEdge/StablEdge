/** 使用引导按身份换键（Q-305）：只有个人身份、且表里有变体的键才换；变体键在 zh-CN 里都有。 */
import { describe, expect, it } from "vitest";
import zhCN from "../../i18n/locales/zh-CN/usage-intro.json";
import { PERSONAL_INTRO_KEY, introKeyFor } from "./personalVariant";

describe("introKeyFor", () => {
  it("个人身份换成 .personal 变体，企业和未登录用原键", () => {
    expect(introKeyFor("steps.composer.body", true)).toBe("steps.composer.body.personal");
    expect(introKeyFor("welcome.point.composer", true)).toBe("welcome.point.composer.personal");
    expect(introKeyFor("steps.composer.body", false)).toBe("steps.composer.body");
  });

  it("没有变体的键在个人身份下也不变", () => {
    expect(introKeyFor("steps.chat.body", true)).toBe("steps.chat.body");
  });

  it("变体键都在 zh-CN 里，和原文不同，且不提 @、同事和团队", () => {
    const zh = zhCN as Record<string, string>;
    for (const [base, personal] of Object.entries(PERSONAL_INTRO_KEY)) {
      expect(zh[base]).toBeTruthy();
      expect(zh[personal]).toBeTruthy();
      expect(zh[personal]).not.toBe(zh[base]);
      expect(zh[personal]).not.toMatch(/@|同事|团队/);
    }
  });
});
