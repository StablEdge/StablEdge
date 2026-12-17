// @vitest-environment jsdom
/** 同事提示条：规则表和文案对齐（从 stripItems.test.ts 拆出，那边按 loc 上限压到 300 行以内）。 */
import { describe, expect, it } from "vitest";
import enChat from "../../../i18n/locales/en-US/chat.json";
import zhChat from "../../../i18n/locales/zh-CN/chat.json";
import {
  COLLEAGUE_NOTIFY_EVENT as EVENT,
  COLLEAGUE_NOTIFY_RULES,
} from "../../collab/colleague-notify/notifyRules";
import { STRIP_BRIEF_KEY, STRIP_I18N, STRIP_LINE_KEY } from "./stripConstants";

const ZH = zhChat as Record<string, string>;
const EN = enChat as Record<string, string>;

describe("和统一规则、文案对齐", () => {
  it("规则里进提示条的事件都有两句文案，不进的没有；中英文都写了", () => {
    for (const event of Object.values(EVENT)) {
      const inStrip = COLLEAGUE_NOTIFY_RULES[event].strip;
      const keys = [STRIP_LINE_KEY[event], STRIP_BRIEF_KEY[event]];
      expect(keys.map(Boolean), event).toEqual([inStrip, inStrip]);
      for (const key of keys) {
        if (!key) continue;
        expect(ZH[key], key).toBeTruthy();
        expect(EN[key], key).toBeTruthy();
      }
    }
    for (const key of Object.values(STRIP_I18N)) {
      expect(ZH[key], key).toBeTruthy();
      expect(EN[key], key).toBeTruthy();
    }
  });

  it("已自动接收只告知，不进提示条", () => {
    expect(COLLEAGUE_NOTIFY_RULES[EVENT.INTAKE_AUTO_ACCEPTED].strip).toBe(false);
    expect(STRIP_LINE_KEY[EVENT.INTAKE_AUTO_ACCEPTED]).toBeUndefined();
  });
});
