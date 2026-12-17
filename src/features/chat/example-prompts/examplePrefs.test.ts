import { beforeEach, describe, expect, it } from "vitest";
import { useUiPreferences } from "../../../stores/uiPreferencesStore";
import {
  PREF_KEY_EXAMPLES_HIDDEN,
  PREF_KEY_EXAMPLES_MORE,
  hideExampleCard,
  isExamplePrefOn,
  parseHiddenCards,
  restoreHiddenExampleCards,
  setExampleTogglePref,
} from "./examplePrefs";

const hiddenRaw = () => useUiPreferences.getState().values[PREF_KEY_EXAMPLES_HIDDEN];

describe("示例卡偏好", () => {
  beforeEach(() => {
    useUiPreferences.setState({ values: {} });
  });

  it('缺省开启，只有 "0" 算关', () => {
    expect(isExamplePrefOn(undefined)).toBe(true);
    expect(isExamplePrefOn("1")).toBe(true);
    expect(isExamplePrefOn("0")).toBe(false);
  });

  it('开关写进 ui_pref 的 "1" / "0"', () => {
    setExampleTogglePref(PREF_KEY_EXAMPLES_MORE, false);
    expect(useUiPreferences.getState().values[PREF_KEY_EXAMPLES_MORE]).toBe("0");

    setExampleTogglePref(PREF_KEY_EXAMPLES_MORE, true);
    expect(useUiPreferences.getState().values[PREF_KEY_EXAMPLES_MORE]).toBe("1");
  });

  it("藏卡追加到 JSON 列表，重复藏同一张不重复记", () => {
    hideExampleCard("preset:newPpt");
    hideExampleCard("preset:newPpt");
    hideExampleCard("plugin:x:1");

    expect(parseHiddenCards(hiddenRaw())).toEqual(["preset:newPpt", "plugin:x:1"]);
  });

  it("全部恢复后列表清空", () => {
    hideExampleCard("preset:newPpt");
    restoreHiddenExampleCards();

    expect(parseHiddenCards(hiddenRaw())).toEqual([]);
  });

  it("坏数据当作空列表，非字符串项丢掉", () => {
    expect(parseHiddenCards("{not json")).toEqual([]);
    expect(parseHiddenCards('{"a":1}')).toEqual([]);
    expect(parseHiddenCards('["a", 1, null, "b"]')).toEqual(["a", "b"]);
  });
});
