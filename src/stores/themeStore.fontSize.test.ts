// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PERSIST_KEY } from "../platform/storage";
import {
  DEFAULT_FONT_SIZE,
  FONT_SIZE_OPTIONS,
  getFontSizePx,
  resolveFontSize,
  type FontSizeKey,
} from "./themeStore";

async function loadStore() {
  vi.resetModules();
  return (await import("./themeStore")).useThemeStore;
}

function seed(state: Record<string, unknown>) {
  localStorage.setItem(PERSIST_KEY.THEME_STORAGE, JSON.stringify({ state, version: 0 }));
}

/** 7 档时代就有的 key 与像素，改成 10 档后不能变。 */
const LEGACY: Array<[FontSizeKey, number]> = [
  ["xs", 12],
  ["sm", 13],
  ["base", 14],
  ["md", 15],
  ["lg", 16],
  ["xl", 17],
  ["2xl", 18],
];

describe("全局字号档位", () => {
  beforeEach(() => localStorage.clear());

  it("10 档，12–21px 每档 1px；旧 7 档的 key 与像素不变，末尾追加 3xl/4xl/5xl", () => {
    expect(FONT_SIZE_OPTIONS).toHaveLength(10);
    FONT_SIZE_OPTIONS.forEach((option, index) => expect(option.px).toBe(12 + index));
    for (const [key, px] of LEGACY) expect(getFontSizePx(key)).toBe(px);
    expect(FONT_SIZE_OPTIONS.slice(7).map((o) => o.key)).toEqual(["3xl", "4xl", "5xl"]);
  });

  it("默认第 4 档（md，15px）", async () => {
    expect(DEFAULT_FONT_SIZE).toBe("md");
    expect(FONT_SIZE_OPTIONS.findIndex((o) => o.key === DEFAULT_FONT_SIZE)).toBe(3);
    expect((await loadStore()).getState().fontSize).toBe("md");
  });

  it("旧版本存下的 key 原样读出", async () => {
    for (const [key] of LEGACY) {
      seed({ fontSize: key });
      expect((await loadStore()).getState().fontSize).toBe(key);
    }
    seed({ fontSize: "5xl" });
    expect((await loadStore()).getState().fontSize).toBe("5xl");
  });

  it("不认识的值、缺字段回到默认档，其他设置不受影响", async () => {
    for (const bad of ["huge", 16, null, "", "6xl"]) {
      seed({ mode: "dark", fontSize: bad });
      const state = (await loadStore()).getState();
      expect(state.fontSize).toBe("md");
      expect(state.mode).toBe("dark");
    }
    seed({ mode: "light" });
    expect((await loadStore()).getState().fontSize).toBe("md");
    expect(resolveFontSize(undefined)).toBe("md");
    expect(resolveFontSize("4xl")).toBe("4xl");
  });
});
