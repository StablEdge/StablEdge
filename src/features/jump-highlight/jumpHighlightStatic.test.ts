/**
 * 跳转落点高亮的静态约束（扫描 src 下全部 CSS 与 TS/TSX）：
 * - 选择器带跳转高亮标记的 CSS 规则（含 @media 内嵌套、::before 层）及其淡出关键帧里，
 *   不出现 border（border-radius 只是圆角，除外）、outline、box-shadow、渐变；
 * - TS/TSX 里出现跳转高亮标记的行不拼描边 / 阴影 / 渐变类名；
 * - 被替换掉的旧描边高亮与问题导航专用高亮的名字在 src 与颜色规范文档里一个都不剩；
 * - 动画时长只有 TS 一份（JUMP_HIGHLIGHT_MS 内联写给 CSS 变量），CSS 里不另写时长。
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { JUMP_HIGHLIGHT_ATTR, JUMP_HIGHLIGHT_DURATION_VAR } from "./constants";

const SRC = resolve("src");
const COLOR_DOC = resolve("docs/前端字体与颜色规范.md");
const SELF = resolve("src/features/jump-highlight/jumpHighlightStatic.test.ts");
const KEYFRAMES = "sd-jump-highlight-out";
const MARK = "jump-highlight";

/** 旧实现留下的名字：四周描边 + 蓝底的共享兜底、问题导航专用闪现、两套时长变量与常量。 */
const RETIRED_NAMES = [
  "data-conversation-find-fallback",
  "data-conversation-find-flash",
  "data-question-nav-flash",
  "sd-find-flash-out",
  "sd-question-nav-flash-out",
  "--sd-find-flash-ms",
  "--question-nav-highlight-bg",
  "FIND_FALLBACK_ATTR",
  "FIND_FLASH_ATTR",
  "FIND_FLASH_DURATION_VAR",
  "FIND_REVEAL_FLASH_MS",
  "QUESTION_NAV_FLASH_ATTR",
  "flashRoots",
];

const STROKE_IN_CSS = [
  /\bborder(?!-radius\b)[\w-]*\s*:/,
  /\boutline[\w-]*\s*:/,
  /box-shadow/,
  /gradient/,
];
const STROKE_IN_CLASS = /\b(?:border|outline|ring|shadow)(?:-[\w/[\].-]+)?\b|gradient/;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

const files = walk(SRC).filter((path) => /\.(ts|tsx|js|jsx|css|json|md|html)$/.test(path));
const cssFiles = files.filter((path) => path.endsWith(".css"));
const codeFiles = files.filter((path) => /\.(ts|tsx)$/.test(path));
const isTest = (path: string) =>
  /\.test\.tsx?$/.test(path) || path.includes(`${sep}__tests__${sep}`);
const read = (path: string) => readFileSync(path, "utf8");
const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

describe("跳转高亮 CSS 规则只换底色", () => {
  const sheets = cssFiles.map((path) => ({ path, css: stripComments(read(path)) }));
  const rules = sheets.flatMap(({ path, css }) =>
    [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter(([, selector]) => selector.includes(MARK))
      .map(([, selector, body]) => ({ path, selector: selector.trim(), body })),
  );
  const keyframes = sheets.flatMap(({ path, css }) =>
    [...css.matchAll(new RegExp(`@keyframes ${KEYFRAMES}\\s*\\{[\\s\\S]*?\\}\\s*\\}`, "g"))].map(
      ([text]) => ({ path, text }),
    ),
  );

  it("能找到规则与关键帧（扫描本身没落空）", () => {
    expect(rules.length).toBeGreaterThan(0);
    expect(keyframes).toHaveLength(1);
    expect(rules.every(({ selector }) => selector.includes(`[${JUMP_HIGHLIGHT_ATTR}=`))).toBe(true);
  });

  it("规则与关键帧里没有 border、outline、box-shadow、渐变", () => {
    for (const { path, selector, body } of rules) {
      for (const pattern of STROKE_IN_CSS) {
        expect({ path: relative(SRC, path), selector, hit: pattern.test(body) }).toEqual({
          path: relative(SRC, path),
          selector,
          hit: false,
        });
      }
    }
    for (const { text } of keyframes) {
      for (const pattern of STROKE_IN_CSS) expect(text).not.toMatch(pattern);
    }
  });

  it("时长只读组件写入的变量，CSS 里没有第二份写死的时长", () => {
    for (const { body } of rules) {
      if (!body.includes("animation:") || body.includes("animation: none")) continue;
      expect(body).toContain(`var(${JUMP_HIGHLIGHT_DURATION_VAR})`);
      expect(body).not.toContain(`var(${JUMP_HIGHLIGHT_DURATION_VAR},`);
      expect(body).not.toMatch(/\b\d+(?:\.\d+)?m?s\b/);
    }
  });
});

describe("TS / TSX 里跳转高亮不拼描边类名", () => {
  it("出现跳转高亮标记的源码行不带 border / outline / ring / shadow / gradient", () => {
    const hits = codeFiles
      .filter((path) => !isTest(path))
      .flatMap((path) =>
        read(path)
          .split("\n")
          .filter((line) => line.includes(MARK) && STROKE_IN_CLASS.test(line))
          .map((line) => `${relative(SRC, path)}: ${line.trim()}`),
      );
    expect(hits).toEqual([]);
  });
});

describe("旧高亮的名字全局不再出现", () => {
  it("src 与颜色规范文档里没有被替换掉的属性、关键帧、变量与常量名", () => {
    const targets = [...files.filter((path) => path !== SELF), COLOR_DOC];
    const hits = targets.flatMap((path) => {
      const text = read(path);
      return RETIRED_NAMES.filter((name) => text.includes(name)).map(
        (name) => `${relative(resolve("."), path)}: ${name}`,
      );
    });
    expect(hits).toEqual([]);
  });
});
