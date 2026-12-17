import { describe, expect, it } from "vitest";
import { readOptIn, readSwitch } from "./notifyPrefs";
import { NOTIFY_PREF_FALSE, NOTIFY_PREF_KEY, NOTIFY_PREF_TRUE } from "./osNotifyConstants";

const KEY = NOTIFY_PREF_KEY.PUSH_CHANNEL_INBOUND;

describe("readOptIn（默认关的开关，D9 渠道来信推到手机）", () => {
  it("缺省和读不懂的值都算关，和宿主 push_watch 一致", () => {
    expect(readOptIn({}, KEY)).toBe(false);
    expect(readOptIn({ [KEY]: "" }, KEY)).toBe(false);
    expect(readOptIn({ [KEY]: "yes" }, KEY)).toBe(false);
    expect(readOptIn({ [KEY]: NOTIFY_PREF_FALSE }, KEY)).toBe(false);
  });

  it("只有字符串 true 算开", () => {
    expect(readOptIn({ [KEY]: NOTIFY_PREF_TRUE }, KEY)).toBe(true);
  });

  it("和默认开的 readSwitch 相反：缺省时 readSwitch 为开", () => {
    expect(readSwitch({}, KEY)).toBe(true);
  });
});
