// Linux 窗口自绘圆角：index.css 里那几条规则。开关怎么挂见 windowCorners.test.ts、windowCorners.install.test.ts。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { WINDOW_CORNERS_ATTR, WINDOW_CORNERS_ROUNDED } from "./constants";

/** 去掉注释后的 `选择器 { 声明 }` 列表；只取不含嵌套的最内层规则。 */
function cssRules(css: string): { selectors: string[]; body: string }[] {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: { selectors: string[]; body: string }[] = [];
  for (const match of stripped.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    rules.push({
      selectors: match[1].split(",").map((selector) => selector.trim()),
      body: match[2],
    });
  }
  return rules;
}

describe("index.css 的 Linux 窗口圆角规则", () => {
  const css = readFileSync(join(__dirname, "../../index.css"), "utf8");
  const gate = `html[${WINDOW_CORNERS_ATTR}="${WINDOW_CORNERS_ROUNDED}"]`;
  const rules = cssRules(css);
  const cornerRules = rules.filter((rule) =>
    rule.selectors.some((selector) => selector.includes(WINDOW_CORNERS_ATTR)),
  );
  const ruleFor = (selector: string) =>
    cornerRules.find((rule) => rule.selectors.includes(selector))?.body ?? "";

  // 插件窗口永远不挂开关：只要每条规则都挂在开关下，就不可能漏到插件窗口上。
  it("所有规则与变量都只在开关选择器下生效", () => {
    expect(cornerRules.length).toBeGreaterThan(0);
    for (const rule of cornerRules) {
      for (const selector of rule.selectors) expect(selector.startsWith(gate)).toBe(true);
    }
    const definers = rules.filter((rule) => /--window-(corner|outline)-[\w-]+\s*:/.test(rule.body));
    expect(definers.length).toBeGreaterThan(0);
    for (const rule of definers) {
      for (const selector of rule.selectors) expect(selector.startsWith(gate)).toBe(true);
    }
  });

  it("半径默认 12px，描边用语义边框 token", () => {
    const vars = ruleFor(gate);
    expect(vars).toMatch(/--window-corner-radius:\s*12px/);
    expect(vars).toMatch(/--window-outline-color:\s*var\(--border-default\)/);
  });

  it("裁剪作用在 body 上，且不改变 fixed 定位的包含块", () => {
    const body = ruleFor(`${gate} body`);
    expect(body).toMatch(/clip-path:\s*inset\(0 round var\(--window-corner-radius\)\)/);
    expect(body).toMatch(/overflow:\s*hidden/);
    for (const rule of cornerRules) {
      expect(rule.body).not.toMatch(
        /(^|[;\s])(transform|filter|contain|will-change|perspective|backdrop-filter)\s*:/,
      );
    }
  });

  it("描边在最上层且不拦鼠标", () => {
    const outline = ruleFor(`${gate} body::after`);
    expect(outline).toMatch(/pointer-events:\s*none/);
    expect(outline).toMatch(/position:\s*fixed/);
    expect(outline).toMatch(/z-index:\s*var\(--window-outline-z\)/);
  });

  it("圆角外不漏底色：html / body 本身不上色，根元素用透明渐变阻断 body 背景提升到画布", () => {
    for (const rule of cornerRules) {
      expect(rule.body).not.toMatch(/background(-color)?\s*:/);
      expect(rule.body).not.toMatch(/box-shadow\s*:/);
    }
    expect(ruleFor(gate)).toMatch(
      /background-image:\s*linear-gradient\(transparent, transparent\)/,
    );
  });
});
