/**
 * AI 回复底板的静态约束（对齐稿 2026-12-01）：
 * - 底板外沿就是对话列原来的内容盒：规则里只许几项不改盒子大小与位置的属性，且没有负值；
 * - 背景、描边、圆角、内边距、毛玻璃的默认值让界面与不挂底板时逐像素一致；
 * - backdrop-filter 只在主题某模式 blur > 0 时生成，纯色背景原样写入；
 * - 类名只经常量拼出，不会在别处被重复挂上（一轮一块、不叠双层底）。
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { USER_THEME_TOKENS } from "../../../generated/userThemeTokens";
import { ASSISTANT_MESSAGE_CLASS } from "../../../shared/theme/constants";
import { sourceTreeReader } from "../../../test/sourceTree";
import { buildThemeTokenCss, sanitizeTokenValue } from "../../theme/runtime/themeTokenCss";

type CssRule = { selector: string; declarations: Array<[property: string, value: string]> };

/**
 * 只认最内层的 `选择器 { 声明 }`，够解析这份样式、index.css 与主题生成的样式。
 * 选择器只取最后一个 `;` 之后：样式头部的 `@tailwind …;` 这类语句会被带进第一条规则的前缀。
 */
function parseRules(css: string): CssRule[] {
  const rules: CssRule[] = [];
  const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const declarations = match[2]
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part): [string, string] => {
        const colon = part.indexOf(":");
        return [part.slice(0, colon).trim().toLowerCase(), part.slice(colon + 1).trim()];
      });
    rules.push({ selector: match[1].split(";").pop()!.trim(), declarations });
  }
  return rules;
}

const PANEL_SELECTOR = `.${ASSISTANT_MESSAGE_CLASS}`;
const ALLOWED_PROPERTIES = new Set([
  "background-color",
  "box-shadow",
  "border-radius",
  "padding",
  "backdrop-filter",
  "-webkit-backdrop-filter",
]);
/** 负数、`calc(-…)`、`* -1` 都算往外伸。 */
const NEGATIVE_VALUE = /(^|[\s(,])-\d|calc\(\s*-|\*\s*-\s*1/;
const LIGHT = ":root:not(.dark)";
const DARK = ":root.dark";
const BG = "--assistant-message-bg";
const BLUR = "--assistant-message-blur";

const PANEL_CSS = readFileSync(join(__dirname, "assistantMessagePanel.css"), "utf8");
const panelRules = (css: string) =>
  parseRules(css).filter((rule) => rule.selector.split(/\s+/).includes(PANEL_SELECTOR));

function expectOnlyInwardProperties(rules: CssRule[]) {
  expect(rules.length).toBeGreaterThan(0);
  for (const { selector, declarations } of rules) {
    for (const [property, value] of declarations) {
      expect(ALLOWED_PROPERTIES.has(property), `${selector} 不许写 ${property}`).toBe(true);
      expect(NEGATIVE_VALUE.test(value), `${selector} ${property} 带负值：${value}`).toBe(false);
      if (property === "box-shadow") expect(value.startsWith("inset ")).toBe(true);
    }
  }
}

describe("assistantMessagePanel.css", () => {
  it("只有一条底板规则，属性都在白名单里、没有负 margin、描边是 inset 阴影", () => {
    const rules = panelRules(PANEL_CSS);
    expect(rules.map((rule) => rule.selector)).toEqual([PANEL_SELECTOR]);
    expectOnlyInwardProperties(rules);
    expect(Object.fromEntries(rules[0].declarations)).toEqual({
      "background-color": `var(${BG})`,
      "box-shadow": "inset 0 0 0 1px var(--assistant-message-border)",
      "border-radius": "var(--radius-assistant-message)",
      padding: "var(--space-assistant-message-padding)",
    });
  });

  it("静态样式里不常驻 backdrop-filter", () => {
    expect(PANEL_CSS.replace(/\/\*[\s\S]*?\*\//g, "")).not.toMatch(/backdrop-filter/);
  });

  it("index.css 的默认值让底板不可见：透明、内边距 0、blur 0", () => {
    const css = readFileSync(resolve("src/index.css"), "utf8");
    const root = parseRules(css).find(
      (rule) => rule.selector === ":root" && rule.declarations.some(([name]) => name === BG),
    );
    expect(root).toBeDefined();
    const values = Object.fromEntries(root!.declarations);
    expect(values[BG]).toBe("transparent");
    expect(values["--assistant-message-border"]).toBe("transparent");
    expect(values["--radius-assistant-message"]).toBe("var(--radius-chat-block)");
    expect(values["--space-assistant-message-padding"]).toBe("0px");
    expect(values[BLUR]).toBe("0px");
  });
});

describe("主题生成的底板规则", () => {
  it("blur 未写、为 0 时不生成 backdrop-filter", () => {
    for (const blur of [undefined, "0px", "0"]) {
      const light: Record<string, string> = { [BG]: "#ffffff" };
      if (blur !== undefined) light[BLUR] = blur;
      const css = buildThemeTokenCss({ light, dark: { [BLUR]: "0px" } });
      expect(css).not.toMatch(/backdrop-filter/);
    }
  });

  it("blur > 0 只在对应明暗选择器下生成，属性仍在白名单里", () => {
    const lightOnly = panelRules(buildThemeTokenCss({ light: { [BLUR]: "3px" }, dark: {} }));
    expect(lightOnly.map((rule) => rule.selector)).toEqual([`${LIGHT} ${PANEL_SELECTOR}`]);
    expectOnlyInwardProperties(lightOnly);
    expect(Object.fromEntries(lightOnly[0].declarations)["backdrop-filter"]).toBe(
      `blur(var(${BLUR}))`,
    );

    const darkOnly = panelRules(buildThemeTokenCss({ light: {}, dark: { [BLUR]: "6px" } }));
    expect(darkOnly.map((rule) => rule.selector)).toEqual([`${DARK} ${PANEL_SELECTOR}`]);
    expectOnlyInwardProperties(darkOnly);

    const both = panelRules(
      buildThemeTokenCss({ light: { [BLUR]: "14px" }, dark: { [BLUR]: "14px" } }),
    );
    expect(both.map((rule) => rule.selector)).toEqual([
      `${LIGHT} ${PANEL_SELECTOR}`,
      `${DARK} ${PANEL_SELECTOR}`,
    ]);
  });

  it("不透明纯色背景通过校验并原样写入", () => {
    const spec = USER_THEME_TOKENS.find((token) => token.name === BG)!;
    for (const color of [
      "#fff",
      "#1c1c1c",
      "#1c1c1cff",
      "rgb(28, 28, 28)",
      "rgba(255, 255, 255, 1)",
      "hsla(0, 0%, 100%, 1)",
    ]) {
      expect(sanitizeTokenValue(spec, color)).toBe(color);
      const css = buildThemeTokenCss({ light: { [BG]: color, [BLUR]: "0px" }, dark: {} });
      expect(css).toContain(`  ${BG}: ${color};`);
      expect(css).not.toMatch(/backdrop-filter/);
    }
  });
});

describe("底板类名只有一处来源", () => {
  // 异步并行读、两个用例共用一次扫描：同步串行读冷文件会超过 5 秒（见 test/sourceTree.ts）。
  const readSources = sourceTreeReader(
    resolve("src"),
    (name) => /\.(ts|tsx|css)$/.test(name) && !/\.test\.tsx?$/.test(name),
  );
  const pathsContaining = async (needle: string, pathFilter: (relPath: string) => boolean) =>
    (await readSources())
      .filter(({ relPath, text }) => pathFilter(relPath) && text.includes(needle))
      .map(({ relPath }) => relPath)
      .sort();

  it("类名字面量只出现在常量文件和底板样式里", async () => {
    expect(await pathsContaining(ASSISTANT_MESSAGE_CLASS, () => true)).toEqual([
      "features/chat/render-window/assistantMessagePanel.css",
      "shared/theme/constants.ts",
    ]);
  });

  it("常量只被 TurnBlock 挂类、themeTokenCss 拼毛玻璃选择器", async () => {
    const isUser = (path: string) => /\.tsx?$/.test(path) && path !== "shared/theme/constants.ts";
    expect(await pathsContaining("ASSISTANT_MESSAGE_CLASS", isUser)).toEqual([
      "features/chat/render-window/TurnBlock.tsx",
      "features/theme/runtime/themeTokenCss.ts",
    ]);
  });
});
