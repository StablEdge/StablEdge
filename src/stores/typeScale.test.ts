import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { FONT_SIZE_OPTIONS, getFontSizePx } from "./themeStore";
import {
  DEFAULT_TYPE_SCALE_BASE_PX,
  MONO_FONT_STACK,
  TYPE_SCALE_BY_BASE_PX,
  TYPE_SCALE_LEADING_PX,
  TYPE_SCALE_TIERS,
  TYPE_SCALE_VAR,
  cssFontStack,
  getTypeScale,
} from "./typeScale";

describe("typeScale", () => {
  it("每档显示设置都有一组整数字号，且小字不低于下限", () => {
    for (const option of FONT_SIZE_OPTIONS) {
      const base = getFontSizePx(option.key);
      expect(base).toBe(option.px);
      const scale = TYPE_SCALE_BY_BASE_PX[base];
      expect(scale, `base ${base}px`).toBeDefined();
      for (const tier of TYPE_SCALE_TIERS) {
        expect(Number.isInteger(scale[tier])).toBe(true);
      }
      expect(scale.micro).toBeGreaterThanOrEqual(11);
      expect(scale.caption).toBeGreaterThanOrEqual(12);
    }
  });

  it("档位单调不减，设置调大时每档都不变小", () => {
    const bases = Object.keys(TYPE_SCALE_BY_BASE_PX)
      .map(Number)
      .sort((a, b) => a - b);
    for (const base of bases) {
      const s = TYPE_SCALE_BY_BASE_PX[base];
      expect(s.micro).toBeLessThanOrEqual(s.caption);
      expect(s.caption).toBeLessThanOrEqual(s.body);
      expect(s.body).toBeLessThanOrEqual(s.subtitle);
      expect(s.subtitle).toBeLessThan(s.title);
    }
    for (let i = 1; i < bases.length; i += 1) {
      const prev = TYPE_SCALE_BY_BASE_PX[bases[i - 1]];
      const next = TYPE_SCALE_BY_BASE_PX[bases[i]];
      for (const tier of TYPE_SCALE_TIERS) expect(next[tier]).toBeGreaterThanOrEqual(prev[tier]);
    }
  });

  it("body-lg 夹在 body 与 subtitle 之间，默认档为 14px", () => {
    for (const s of Object.values(TYPE_SCALE_BY_BASE_PX)) {
      expect(s["body-lg"]).toBeGreaterThanOrEqual(s.body);
      expect(s["body-lg"]).toBeLessThanOrEqual(s.subtitle);
    }
    expect(getTypeScale(DEFAULT_TYPE_SCALE_BASE_PX)["body-lg"]).toBe(14);
    expect(TYPE_SCALE_VAR["body-lg"]).toBe("--fs-body-lg");
  });

  it("行高增量是整数像素", () => {
    for (const tier of TYPE_SCALE_TIERS) {
      expect(Number.isInteger(TYPE_SCALE_LEADING_PX[tier])).toBe(true);
    }
  });

  it("未知基准回落到默认档", () => {
    expect(getTypeScale(99)).toEqual(TYPE_SCALE_BY_BASE_PX[DEFAULT_TYPE_SCALE_BASE_PX]);
  });

  it("等宽栈带中文回退，带空格的字体名加引号", () => {
    expect(MONO_FONT_STACK).toContain("Microsoft YaHei UI");
    expect(MONO_FONT_STACK.at(-1)).toBe("monospace");
    expect(cssFontStack(["JetBrains Mono", "monospace"])).toBe('"JetBrains Mono", monospace');
  });

  it("index.css 的首帧变量与对照表、等宽栈一致", () => {
    const css = readFileSync(resolve(process.cwd(), "src/index.css"), "utf8");
    const root = css.slice(css.indexOf(":root {"), css.indexOf("\n}", css.indexOf(":root {")));
    const scale = getTypeScale(DEFAULT_TYPE_SCALE_BASE_PX);
    for (const tier of TYPE_SCALE_TIERS) {
      expect(root).toContain(`${TYPE_SCALE_VAR[tier]}: ${scale[tier]}px;`);
    }
    const mono = /--font-mono:\s*([^;]+);/.exec(root)?.[1].replace(/\s+/g, " ").trim();
    expect(mono).toBe(cssFontStack(MONO_FONT_STACK));
  });
});
