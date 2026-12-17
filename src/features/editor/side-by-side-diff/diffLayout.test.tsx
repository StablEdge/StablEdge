import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { useUiPreferences } from "../../../stores/uiPreferencesStore";
import { DIFF_LAYOUT, DIFF_SIDE_BY_SIDE_MIN_WIDTH, PREF_KEY_EDITOR_DIFF_LAYOUT } from "./constants";
import { effectiveDiffLayout, parseDiffLayout, useDiffLayoutPref } from "./diffLayout";

describe("parseDiffLayout", () => {
  it("缺省与无法识别的值都按并排", () => {
    expect(parseDiffLayout(undefined)).toBe(DIFF_LAYOUT.SIDE_BY_SIDE);
    expect(parseDiffLayout("garbage")).toBe(DIFF_LAYOUT.SIDE_BY_SIDE);
  });

  it("识别已存的单栏选择", () => {
    expect(parseDiffLayout(DIFF_LAYOUT.INLINE)).toBe(DIFF_LAYOUT.INLINE);
  });
});

describe("effectiveDiffLayout", () => {
  it("宽度不足时并排退回单栏", () => {
    expect(effectiveDiffLayout(DIFF_LAYOUT.SIDE_BY_SIDE, DIFF_SIDE_BY_SIDE_MIN_WIDTH - 1)).toBe(
      DIFF_LAYOUT.INLINE,
    );
  });

  it("宽度够时保持并排；恰好等于阈值也算够", () => {
    expect(effectiveDiffLayout(DIFF_LAYOUT.SIDE_BY_SIDE, DIFF_SIDE_BY_SIDE_MIN_WIDTH)).toBe(
      DIFF_LAYOUT.SIDE_BY_SIDE,
    );
  });

  it("尚未测量（0）时按用户选择渲染，不先闪单栏", () => {
    expect(effectiveDiffLayout(DIFF_LAYOUT.SIDE_BY_SIDE, 0)).toBe(DIFF_LAYOUT.SIDE_BY_SIDE);
  });

  it("用户选的单栏不受宽度影响", () => {
    expect(effectiveDiffLayout(DIFF_LAYOUT.INLINE, 4000)).toBe(DIFF_LAYOUT.INLINE);
  });
});

describe("useDiffLayoutPref", () => {
  beforeEach(() => {
    useUiPreferences.setState({ values: {} });
  });

  it("默认并排；切换后写进 UI 偏好并被记住", () => {
    const { result } = renderHook(() => useDiffLayoutPref());
    expect(result.current[0]).toBe(DIFF_LAYOUT.SIDE_BY_SIDE);
    act(() => result.current[1](DIFF_LAYOUT.INLINE));
    expect(useUiPreferences.getState().values[PREF_KEY_EDITOR_DIFF_LAYOUT]).toBe(
      DIFF_LAYOUT.INLINE,
    );
    expect(result.current[0]).toBe(DIFF_LAYOUT.INLINE);
  });

  it("读取已持久化的选择", () => {
    useUiPreferences.setState({ values: { [PREF_KEY_EDITOR_DIFF_LAYOUT]: DIFF_LAYOUT.INLINE } });
    const { result } = renderHook(() => useDiffLayoutPref());
    expect(result.current[0]).toBe(DIFF_LAYOUT.INLINE);
  });
});
