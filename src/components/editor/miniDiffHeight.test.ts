import { describe, expect, it } from "vitest";
import { MINI_DIFF_LINE_HEIGHT } from "./constants";
import { estimateMiniDiffHeight, stabilizeMiniDiffHeight } from "./miniDiffHeight";

describe("stabilizeMiniDiffHeight", () => {
  it("整像素取整，1px 抖动保持原值以免宿主高度和 contentHeight 互喂", () => {
    expect(stabilizeMiniDiffHeight(80, 80.4)).toBe(80);
    expect(stabilizeMiniDiffHeight(80, 79.6)).toBe(80);
    expect(stabilizeMiniDiffHeight(80, 81)).toBe(80);
    expect(stabilizeMiniDiffHeight(80, 79)).toBe(80);
  });

  it("超过 1px 的真实变化才采纳", () => {
    expect(stabilizeMiniDiffHeight(80, 82)).toBe(82);
    expect(stabilizeMiniDiffHeight(80, 77.2)).toBe(77);
  });

  it("不低于一行高度", () => {
    expect(stabilizeMiniDiffHeight(MINI_DIFF_LINE_HEIGHT, 0)).toBe(MINI_DIFF_LINE_HEIGHT);
    expect(stabilizeMiniDiffHeight(MINI_DIFF_LINE_HEIGHT, 4)).toBe(MINI_DIFF_LINE_HEIGHT);
  });
});

describe("estimateMiniDiffHeight", () => {
  it("按两侧行数估算，且至少一行", () => {
    expect(estimateMiniDiffHeight("", "")).toBe(MINI_DIFF_LINE_HEIGHT);
    expect(estimateMiniDiffHeight("a", "b\nc")).toBe(3 * MINI_DIFF_LINE_HEIGHT);
  });
});
