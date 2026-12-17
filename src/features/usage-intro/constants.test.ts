import { describe, expect, it } from "vitest";
import {
  USAGE_INTRO_STEP_DEFS,
  USAGE_INTRO_TARGET_COMPLETE,
  USAGE_INTRO_TARGET_SHORTCUTS,
  isCenteredIntroStep,
} from "./constants";

describe("isCenteredIntroStep", () => {
  it("快捷键与终态步骤无 DOM 锚点", () => {
    expect(isCenteredIntroStep(USAGE_INTRO_TARGET_COMPLETE)).toBe(true);
    expect(isCenteredIntroStep(USAGE_INTRO_TARGET_SHORTCUTS)).toBe(true);
    expect(isCenteredIntroStep(USAGE_INTRO_STEP_DEFS[0].target)).toBe(false);
  });
});

describe("USAGE_INTRO_STEP_DEFS", () => {
  it("步骤 id 唯一", () => {
    const ids = USAGE_INTRO_STEP_DEFS.map((step) => step.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("首次导览从对话区开始，不含各功能页的步骤（由页面导览讲）", () => {
    expect(USAGE_INTRO_STEP_DEFS[0].id).toBe("chat");
    const moduleSteps = USAGE_INTRO_STEP_DEFS.filter((step) => step.target.startsWith("nav-"));
    expect(moduleSteps).toEqual([]);
  });

  it("相邻两步不高亮同一块", () => {
    USAGE_INTRO_STEP_DEFS.slice(1).forEach((step, i) => {
      expect(step.target).not.toBe(USAGE_INTRO_STEP_DEFS[i].target);
    });
  });
});
