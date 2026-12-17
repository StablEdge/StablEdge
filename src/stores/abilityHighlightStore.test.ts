import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ABILITY_HIGHLIGHT_MS,
  markAbilityInstalled,
  useAbilityHighlightStore,
} from "./abilityHighlightStore";

function keys(): readonly string[] {
  return useAbilityHighlightStore.getState().keys;
}

beforeEach(() => {
  vi.useFakeTimers();
  useAbilityHighlightStore.getState().reset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("abilityHighlightStore", () => {
  it("技能与插件各自成键，互不覆盖", () => {
    markAbilityInstalled("skill", "dws");
    markAbilityInstalled("plugin", "com.acme.demo");

    expect(keys()).toEqual(["skill:dws", "plugin:com.acme.demo"]);
  });

  it("到期自动熄灭", () => {
    markAbilityInstalled("skill", "dws");

    vi.advanceTimersByTime(ABILITY_HIGHLIGHT_MS - 1);
    expect(keys()).toEqual(["skill:dws"]);

    vi.advanceTimersByTime(1);
    expect(keys()).toEqual([]);
  });

  it("重复安装同一能力时重新计时，不被上一轮计时器提前掐掉", () => {
    markAbilityInstalled("skill", "dws");
    vi.advanceTimersByTime(ABILITY_HIGHLIGHT_MS - 1_000);
    markAbilityInstalled("skill", "dws");

    vi.advanceTimersByTime(1_000);
    expect(keys()).toEqual(["skill:dws"]);

    vi.advanceTimersByTime(ABILITY_HIGHLIGHT_MS);
    expect(keys()).toEqual([]);
  });

  it("忽略空 id，避免整类能力被误亮", () => {
    markAbilityInstalled("skill", "   ");

    expect(keys()).toEqual([]);
  });
});
