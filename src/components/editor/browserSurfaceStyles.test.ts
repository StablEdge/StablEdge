import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BROWSER_SURFACE_CLASS } from "./browserSurfaceStyles";

const tabBodySource = readFileSync(join(__dirname, "BrowserTabBody.tsx"), "utf8");
const indexCss = readFileSync(join(__dirname, "../../index.css"), "utf8");

/** 宿主主题表面色：网页标签容器一个都不能用，否则深色底会透进没给背景的网页。 */
const THEME_SURFACE_CLASSES = /\bbg-(surface|app|workspace|chat|zinc|gray|slate|neutral)\b/;

describe("browser tab surface (11-22 深色宿主底渗进网页)", () => {
  it("容器用不跟主题反转的纸面底，不带 dark: 配对和深色 color-scheme", () => {
    expect(BROWSER_SURFACE_CLASS).toContain("bg-preview-paper");
    expect(BROWSER_SURFACE_CLASS).toContain("[color-scheme:normal]");
    expect(BROWSER_SURFACE_CLASS).not.toMatch(/dark:/);
    expect(BROWSER_SURFACE_CLASS).not.toMatch(/color-scheme:\s*dark/);
    expect(BROWSER_SURFACE_CLASS).not.toMatch(THEME_SURFACE_CLASSES);
  });

  it("BrowserTabBody 的原生表面容器只用这组样式，不自己写主题底色或 color-scheme", () => {
    expect(tabBodySource).toMatch(
      /data-browser-native-surface\s+className=\{BROWSER_SURFACE_CLASS\}/,
    );
    expect(tabBodySource).not.toMatch(/dark:bg-/);
    expect(tabBodySource).not.toMatch(/colorScheme|color-scheme/);
  });

  it("纸面 token 在浅色和深色主题里都是白底", () => {
    const values = [...indexCss.matchAll(/--preview-paper:\s*([^;]+);/g)].map((m) => m[1].trim());
    expect(values.length).toBeGreaterThanOrEqual(2);
    expect(new Set(values)).toEqual(new Set(["#ffffff"]));
  });
});
