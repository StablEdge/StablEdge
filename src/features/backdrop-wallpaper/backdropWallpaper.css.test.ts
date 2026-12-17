import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BACKDROP_WALLPAPER_ATTR,
  BACKDROP_WALLPAPER_IMAGE_VAR,
  BACKDROP_WALLPAPER_ON,
} from "./constants";

const wallpaperCss = readFileSync(join(__dirname, "backdropWallpaper.css"), "utf8");
const indexCss = readFileSync(join(__dirname, "../../index.css"), "utf8");
const mainTsx = readFileSync(join(__dirname, "../../main.tsx"), "utf8");

const SWITCH = `[${BACKDROP_WALLPAPER_ATTR}="${BACKDROP_WALLPAPER_ON}"]`;

/** 去掉注释后的规则文本，免得注释里的示例选择器被当成规则。 */
function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

describe("backdropWallpaper.css", () => {
  const rules = stripComments(wallpaperCss);

  it("图层只挂在页面根容器与极简态 body 上，且都排除岛形态", () => {
    const layerRule = rules.slice(0, rules.indexOf("background:"));
    expect(layerRule).toContain(`html${SWITCH}:not([data-app-form="island"]) .bg-system-backdrop`);
    expect(layerRule).toContain(`html.se-clean-mode${SWITCH}:not([data-app-form="island"]) body`);
  });

  it("从上到下：半透明底色 → 模糊壁纸 → 不透明实色基色", () => {
    const declaration = rules.slice(rules.indexOf("background:"));
    const tint = declaration.indexOf("var(--system-backdrop-bg)");
    const image = declaration.indexOf(`var(${BACKDROP_WALLPAPER_IMAGE_VAR}`);
    const base = declaration.indexOf("var(--backdrop-wallpaper-base)");
    expect(tint).toBeGreaterThan(-1);
    expect(image).toBeGreaterThan(tint);
    expect(base).toBeGreaterThan(image);
    expect(rules).toMatch(/--backdrop-wallpaper-base:\s*var\(--system-backdrop-bg-light-solid\)/);
    expect(rules).toMatch(/--backdrop-wallpaper-base:\s*var\(--system-backdrop-bg-dark-solid\)/);
  });
});

describe("index.css 实色兜底", () => {
  it("明 / 暗两条兜底规则都给壁纸开关让位", () => {
    const fallbacks =
      stripComments(indexCss).match(/:root(?:\.dark)?\[data-native-backdrop="none"\][^{]*/g) ?? [];
    expect(fallbacks).toHaveLength(2);
    for (const selector of fallbacks) {
      expect(selector).toContain(`:not(${SWITCH})`);
      expect(selector).toContain('[data-native-backdrop-reason="style_solid"]');
    }
  });
});

describe("main.tsx", () => {
  it("壁纸样式排在 index.css 之后引入", () => {
    const index = mainTsx.indexOf('import "./index.css"');
    const wallpaper = mainTsx.indexOf(
      'import "./features/backdrop-wallpaper/backdropWallpaper.css"',
    );
    expect(index).toBeGreaterThan(-1);
    expect(wallpaper).toBeGreaterThan(index);
  });
});
