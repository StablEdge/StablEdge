/**
 * 「要不要停动效」只有一个来源（Q-286-4），扫描 src 下的 TS/TSX/CSS（测试与 installer 除外）：
 * - 不用 Tailwind 内置的 `motion-reduce:` / `motion-safe:`，改用认「动效：始终开启」的 `reduce-motion:`；
 * - 减少动态效果的媒体查询字面量只写在 shared/ui/motion/constants.ts，查询常量只在
 *   shared/ui/motion 与 Tailwind 插件里用，别处一律调 prefersReducedMotion / useReducedMotion；
 * - CSS 里每个 `@media (prefers-reduced-motion: reduce)` 块的选择器都带
 *   `:where(html:not([data-motion-forced]))`，选了「始终开启」时这些规则不生效。
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { MOTION_FORCED_ATTR } from "./constants";

const SRC = resolve("src");
const MOTION_DIR = resolve("src/shared/ui/motion");
const QUERY_HOME = join(MOTION_DIR, "constants.ts");
const TAILWIND_PLUGINS = resolve("src/shared/theme/tailwindPlugins.ts");
const FORCED_GUARD = `:where(html:not([${MOTION_FORCED_ATTR}]))`;
const REDUCE_MEDIA = /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{/g;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

const isTest = (path: string) =>
  /\.test\.tsx?$/.test(path) ||
  path.includes(`${sep}__tests__${sep}`) ||
  path.includes(`${sep}test${sep}`);
const isInstaller = (path: string) => path.includes(`${sep}installer${sep}`);
const files = walk(SRC).filter(
  (path) => /\.(ts|tsx|css)$/.test(path) && !isTest(path) && !isInstaller(path),
);
const codeFiles = files.filter((path) => /\.tsx?$/.test(path));
const cssFiles = files.filter((path) => path.endsWith(".css"));
const read = (path: string) => readFileSync(path, "utf8");
const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "");
const rel = (path: string) => relative(SRC, path);

/** `@media (...reduce) { ... }` 块的内部文本（按花括号配对）。 */
function reduceBlocks(css: string): string[] {
  const blocks: string[] = [];
  for (const match of css.matchAll(REDUCE_MEDIA)) {
    const start = (match.index ?? 0) + match[0].length;
    let depth = 1;
    let i = start;
    while (i < css.length && depth > 0) {
      if (css[i] === "{") depth += 1;
      else if (css[i] === "}") depth -= 1;
      i += 1;
    }
    blocks.push(css.slice(start, i - 1));
  }
  return blocks;
}

describe("动效判断只有一个来源", () => {
  it("扫描没有落空", () => {
    expect(codeFiles.length).toBeGreaterThan(0);
    expect(cssFiles.some((path) => reduceBlocks(stripComments(read(path))).length > 0)).toBe(true);
  });

  it("不用 Tailwind 内置的 motion-reduce: / motion-safe:", () => {
    const hits = files.flatMap((path) =>
      read(path)
        .split("\n")
        .filter((line) => /\bmotion-(?:reduce|safe):/.test(line))
        .map((line) => `${rel(path)}: ${line.trim()}`),
    );
    expect(hits).toEqual([]);
  });

  it("媒体查询字面量只在 shared/ui/motion/constants.ts", () => {
    const hits = codeFiles
      .filter((path) => path !== QUERY_HOME)
      .filter((path) => read(path).includes("(prefers-reduced-motion"))
      .map(rel);
    expect(hits).toEqual([]);
  });

  it("查询常量只在 shared/ui/motion 与 Tailwind 插件里用", () => {
    const hits = codeFiles
      .filter((path) => !path.startsWith(MOTION_DIR + sep) && path !== TAILWIND_PLUGINS)
      .filter((path) => /\bREDUCED_MOTION_QUERY\b/.test(read(path)))
      .map(rel);
    expect(hits).toEqual([]);
  });

  it("CSS 减少动态块里的每个选择器都让「始终开启」跳过", () => {
    const blocks = cssFiles.flatMap((path) =>
      reduceBlocks(stripComments(read(path))).map((body) => ({ path, body })),
    );
    expect(blocks.length).toBeGreaterThan(0);
    const unguarded = blocks.flatMap(({ path, body }) =>
      [...body.matchAll(/([^{}]+)\{[^{}]*\}/g)]
        .flatMap(([, selectorList]) => selectorList.split(","))
        .map((selector) => selector.trim())
        .filter((selector) => selector && !selector.startsWith(FORCED_GUARD))
        .map((selector) => `${rel(path)}: ${selector}`),
    );
    expect(unguarded).toEqual([]);
  });

  it("Tailwind 的 reduce-motion: 变体认同一个属性", () => {
    const plugin = read(TAILWIND_PLUGINS);
    expect(plugin).toContain("MOTION_FORCED_ATTR");
    expect(plugin).toContain(":where(html:not([${MOTION_FORCED_ATTR}])) &");
    expect(read(resolve("tailwind.config.ts"))).toContain("plugins: TAILWIND_PLUGINS");
  });
});
