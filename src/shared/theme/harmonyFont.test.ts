// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cssFontStack } from "../../stores/typeScale";
import {
  FONT_SANS_VAR,
  HARMONY_FALLBACK_STACK,
  HARMONY_FONT_FAMILY,
  HARMONY_FONT_STACK,
  applyLocaleFontStack,
  defaultFontCssFor,
  defaultFontStackFor,
  usesHarmonyFont,
} from "./harmonyFont";

const HARMONY_LOCALES = ["zh-CN", "en-US", "en"];
const NON_HARMONY_LOCALES = ["ja", "ja-JP", "ko", "ko-KR", "zh-TW", "de-DE", "ru-RU", "ar-EG"];

describe("默认界面字体按界面语言取", () => {
  it("zh-CN、en 下鸿蒙在第一位，后面接原来的回退字体、顺序不变", () => {
    for (const locale of HARMONY_LOCALES) {
      const stack = defaultFontStackFor(locale);
      expect(stack[0]).toBe(HARMONY_FONT_FAMILY);
      expect(stack.slice(1)).toEqual([...HARMONY_FALLBACK_STACK]);
      expect(usesHarmonyFont(locale)).toBe(true);
    }
    expect(HARMONY_FALLBACK_STACK).toEqual([
      "Inter",
      "Source Han Sans SC",
      "Microsoft YaHei",
      "system-ui",
      "sans-serif",
    ]);
  });

  it("ja、ko、zh-TW 等其他语言的默认字体栈里没有鸿蒙", () => {
    for (const locale of NON_HARMONY_LOCALES) {
      expect(defaultFontStackFor(locale)).not.toContain(HARMONY_FONT_FAMILY);
      expect(defaultFontCssFor(locale)).not.toContain(HARMONY_FONT_FAMILY);
      expect(usesHarmonyFont(locale)).toBe(false);
    }
  });

  it("其他语言先思源系，再接各语种系统字体，最后 sans-serif", () => {
    const expectations: Record<string, string[]> = {
      "ja-JP": ["Source Han Sans", "Yu Gothic", "Meiryo"],
      "ko-KR": ["Source Han Sans K", "Malgun Gothic"],
      "zh-TW": ["Source Han Sans TC", "Microsoft JhengHei"],
      "de-DE": ["Source Han Sans", "Segoe UI"],
    };
    for (const [locale, ordered] of Object.entries(expectations)) {
      const stack = defaultFontStackFor(locale);
      const indexes = ordered.map((font) => stack.indexOf(font));
      expect(indexes.every((index) => index >= 0)).toBe(true);
      expect(indexes).toEqual([...indexes].sort((a, b) => a - b));
      expect(stack[0].startsWith("Source Han Sans")).toBe(true);
      expect(stack.at(-1)).toBe("sans-serif");
    }
  });

  it("切换语言时改写根节点的 --font-sans", () => {
    const root = document.createElement("html");
    applyLocaleFontStack(root, "zh-CN");
    expect(root.style.getPropertyValue(FONT_SANS_VAR)).toContain(HARMONY_FONT_FAMILY);
    applyLocaleFontStack(root, "ko-KR");
    expect(root.style.getPropertyValue(FONT_SANS_VAR)).not.toContain(HARMONY_FONT_FAMILY);
  });

  it("index.css 的首帧值与 zh-CN 默认字体栈一致", () => {
    const css = readFileSync(join(__dirname, "../../index.css"), "utf8").replace(/\s+/g, " ");
    expect(css).toContain(`${FONT_SANS_VAR}: ${cssFontStack(HARMONY_FONT_STACK)};`);
  });

  it("@font-face 三个字重都从本地加载、带 font-display: swap", () => {
    const css = readFileSync(join(__dirname, "harmonyFont.css"), "utf8");
    const faces = css.split("@font-face").slice(1);
    expect(faces).toHaveLength(3);
    for (const weight of [400, 500, 700]) {
      const face = faces.find((block) => block.includes(`font-weight: ${weight};`));
      expect(face).toBeDefined();
      expect(face).toContain(`font-family: "${HARMONY_FONT_FAMILY}";`);
      expect(face).toContain("font-display: swap;");
      expect(face).toMatch(/url\("\/fonts\/harmonyos-sans-sc\/[^"]+\.ttf"\)/);
    }
    expect(css).not.toMatch(/url\("?https?:/);
  });
});
