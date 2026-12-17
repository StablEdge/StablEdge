import { describe, expect, it } from "vitest";
import {
  DEFAULT_PEEK_DOCK_SETTINGS,
  PEEK_DOCK_RATIO_MIN,
  PEEK_DOCK_SIDE,
  PREF_KEY_CHAT_PEEK_RATIO,
  PREF_KEY_CHAT_PEEK_SIDE,
  clampPeekDockRatio,
  peekDockFromPrefValues,
} from "./peekDockPrefs";

describe("peekDockPrefs", () => {
  it("没有偏好时用默认值", () => {
    expect(peekDockFromPrefValues({})).toEqual(DEFAULT_PEEK_DOCK_SETTINGS);
  });

  it("读取已存的侧别与宽度", () => {
    expect(
      peekDockFromPrefValues({
        [PREF_KEY_CHAT_PEEK_SIDE]: PEEK_DOCK_SIDE.RIGHT,
        [PREF_KEY_CHAT_PEEK_RATIO]: "0.55",
      }),
    ).toEqual({ side: PEEK_DOCK_SIDE.RIGHT, ratio: 0.55 });
  });

  it("非法值回落默认，越界宽度被夹住", () => {
    expect(
      peekDockFromPrefValues({
        [PREF_KEY_CHAT_PEEK_SIDE]: "top",
        [PREF_KEY_CHAT_PEEK_RATIO]: "abc",
      }),
    ).toEqual(DEFAULT_PEEK_DOCK_SETTINGS);
    expect(clampPeekDockRatio(0.1)).toBe(PEEK_DOCK_RATIO_MIN);
  });
});
