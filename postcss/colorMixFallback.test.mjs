/**
 * colorMixFallback 插件单测：直接用 postcss(plugin).process 跑，断言降级块的结构与取值，
 * 以及原声明原样保留（新版引擎渲染结果不变）。
 */
import { readFileSync } from "node:fs";
import { URL, fileURLToPath } from "node:url";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
import loadConfig from "tailwindcss/loadConfig.js";
import { describe, expect, it } from "vitest";
import colorMixFallback, {
  SUPPORTS_PARAMS,
  fallbackValue,
  isTextProp,
  parseWeight,
} from "./colorMixFallback.mjs";

const repoFile = (rel) => fileURLToPath(new URL(`../${rel}`, import.meta.url));

/** @param {string} css */
async function run(css) {
  const result = await postcss([colorMixFallback()]).process(css, { from: undefined });
  return result.css;
}

/** 收集所有降级块：返回 [{ parentChain, selector, decls: {prop: value} }]。 */
function fallbackBlocks(css) {
  const root = postcss.parse(css);
  const blocks = [];
  root.walkAtRules("supports", (at) => {
    if (at.params !== SUPPORTS_PARAMS) return;
    const chain = [];
    for (let p = at.parent; p && p.type !== "root"; p = p.parent) {
      chain.unshift(p.type === "atrule" ? `@${p.name} ${p.params}` : p.selector);
    }
    at.each((rule) => {
      const decls = {};
      rule.each((d) => {
        decls[d.prop] = d.value;
      });
      blocks.push({ chain, selector: rule.selector, decls, prev: at.prev() });
    });
  });
  return blocks;
}

/** 统计 color-mix 声明，用于确认原声明未被修改或删除。 */
function colorMixDecls(css) {
  const out = [];
  postcss.parse(css).walkDecls((d) => {
    if (/color-mix\(/.test(d.value)) out.push(`${d.parent.selector ?? ""}|${d.prop}|${d.value}`);
  });
  return out;
}

describe("parseWeight", () => {
  it("解析百分比字面量与 calc 形式", () => {
    expect(parseWeight("12%")).toBeCloseTo(0.12);
    expect(parseWeight("calc(0.07 * 100%)")).toBeCloseTo(0.07);
    expect(parseWeight("calc(var(--tw-bg-opacity, 1) * 100%)")).toBe(1);
    expect(parseWeight("calc(var(--tw-bg-opacity, 0.2) * 100%)")).toBeCloseTo(0.2);
    expect(parseWeight("calc(var(--tw-bg-opacity) * 100%)")).toBe(1);
    expect(parseWeight("calc(100% * 0.5)")).toBeCloseTo(0.5);
    expect(parseWeight("calc(var(--x) - 3%)")).toBe(1);
  });
});

describe("isTextProp", () => {
  it("文本类属性归类", () => {
    for (const p of ["color", "fill", "stroke", "caret-color", "-webkit-text-fill-color"]) {
      expect(isTextProp(p)).toBe(true);
    }
    for (const p of ["--tw-text-color", "--tw-placeholder-color", "--fg-muted", "--text-soft"]) {
      expect(isTextProp(p)).toBe(true);
    }
    for (const p of ["background", "border-color", "box-shadow", "--tw-ring-color", "--context"]) {
      expect(isTextProp(p)).toBe(false);
    }
  });
});

describe("fallbackValue", () => {
  it("处理各种顺序与权重", () => {
    expect(fallbackValue("color-mix(in srgb, var(--a) 40%, transparent)", false)).toBe("var(--a)");
    expect(fallbackValue("color-mix(in srgb, var(--a) 20%, transparent)", false)).toBe(
      "transparent",
    );
    expect(fallbackValue("color-mix(in srgb, transparent 80%, var(--a))", false)).toBe(
      "transparent",
    );
    expect(fallbackValue("color-mix(in srgb, transparent 20%, var(--a))", false)).toBe("var(--a)");
    expect(fallbackValue("color-mix(in srgb, var(--a) 30%, transparent 70%)", false)).toBe(
      "transparent",
    );
    expect(fallbackValue("color-mix(in srgb, 50% var(--a), transparent)", false)).toBe("var(--a)");
    // 两侧缺省：各 50%
    expect(fallbackValue("color-mix(in srgb, #fff, transparent)", false)).toBe("#fff");
    // A 带 var 默认值 / rgb()
    expect(
      fallbackValue("color-mix(in srgb, var(--a, rgb(1, 2, 3)) 50%, transparent)", false),
    ).toBe("var(--a, rgb(1, 2, 3))");
    expect(fallbackValue("color-mix(in oklab, rgb(1 2 3 / 0.5) 90%, transparent)", false)).toBe(
      "rgb(1 2 3 / 0.5)",
    );
  });

  it("嵌套 color-mix 由内向外处理", () => {
    expect(
      fallbackValue(
        "color-mix(in srgb, color-mix(in srgb, var(--a) 60%, var(--b)) 50%, transparent)",
        false,
      ),
    ).toBe("var(--a)");
  });

  it("无法识别的语法返回 null（跳过该声明）", () => {
    expect(fallbackValue("color-mix(var(--a), var(--b))", false)).toBeNull();
    expect(fallbackValue("color-mix(in srgb, var(--a) 50%", false)).toBeNull();
  });
});

describe("colorMixFallback 插件", () => {
  it("普通声明：生成紧跟原规则的 @supports 降级块，原声明原样保留", async () => {
    const input = `.a { background-color: color-mix(in srgb, var(--brand-500) 16%, transparent); border-color: color-mix(in srgb, var(--fg) 40%, transparent); padding: 1px; }`;
    const out = await run(input);
    expect(colorMixDecls(out)).toEqual(colorMixDecls(input));
    const blocks = fallbackBlocks(out);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].selector).toBe(".a");
    // 同一规则多条声明合并进一个降级规则；无 color-mix 的声明不复制。
    expect(blocks[0].decls).toEqual({
      "background-color": "transparent",
      "border-color": "var(--fg)",
    });
    expect(blocks[0].prev.selector).toBe(".a");
  });

  it("自定义属性：两实色混合按占比取色", async () => {
    const input = `.workspace-pane {
  --workspace-pane-chrome: color-mix(
    in srgb,
    var(--workspace-pane-surface) 96%,
    var(--workspace-pane-contrast)
  );
  --x: color-mix(in srgb, var(--a) 30%, var(--b));
  --y: color-mix(in srgb, var(--a), var(--b));
}`;
    const [block] = fallbackBlocks(await run(input));
    expect(block.decls).toEqual({
      "--workspace-pane-chrome": "var(--workspace-pane-surface)",
      "--x": "var(--b)",
      "--y": "var(--a)",
    });
  });

  it("Tailwind calc(var(--tw-*-opacity, 1) * 100%) 形式与 /10 /50 修饰符", async () => {
    const input = `
.bg-brand-500 { --tw-bg-opacity: 1; background-color: color-mix(in srgb, var(--brand-500) calc(var(--tw-bg-opacity, 1) * 100%), transparent) }
.bg-brand-500\\/10 { background-color: color-mix(in srgb, var(--brand-500) calc(0.1 * 100%), transparent) }
.bg-brand-500\\/50 { background-color: color-mix(in srgb, var(--brand-500) calc(0.5 * 100%), transparent) }
.ring-brand-500 { --tw-ring-opacity: 1; --tw-ring-color: color-mix(in srgb, var(--brand-500) calc(var(--tw-ring-opacity, 1) * 100%), transparent) }
.from-brand-500 {
  --tw-gradient-from: color-mix(in srgb, var(--brand-500) calc(1 * 100%), transparent) var(--tw-gradient-from-position);
  --tw-gradient-to: color-mix(in srgb, var(--brand-500) calc(0 * 100%), transparent) var(--tw-gradient-to-position);
  --tw-gradient-stops: var(--tw-gradient-from), var(--tw-gradient-to)
}`;
    const out = await run(input);
    expect(colorMixDecls(out)).toEqual(colorMixDecls(input));
    const map = Object.fromEntries(fallbackBlocks(out).map((b) => [b.selector, b.decls]));
    expect(map[".bg-brand-500"]).toEqual({ "background-color": "var(--brand-500)" });
    expect(map[".bg-brand-500\\/10"]).toEqual({ "background-color": "transparent" });
    expect(map[".bg-brand-500\\/50"]).toEqual({ "background-color": "var(--brand-500)" });
    expect(map[".ring-brand-500"]).toEqual({ "--tw-ring-color": "var(--brand-500)" });
    expect(map[".from-brand-500"]).toEqual({
      "--tw-gradient-from": "var(--brand-500) var(--tw-gradient-from-position)",
      "--tw-gradient-to": "transparent var(--tw-gradient-to-position)",
    });
  });

  it("渐变中多个 color-mix 与 box-shadow", async () => {
    const input = `.g {
  background: conic-gradient(from 0deg, transparent 0deg, color-mix(in srgb, var(--c1) 85%, transparent) 90deg, color-mix(in srgb, var(--c2) 10%, transparent) 270deg);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--danger) 85%, transparent), 0 8px 24px color-mix(in srgb, var(--fg) 12%, transparent);
}`;
    const [block] = fallbackBlocks(await run(input));
    expect(block.decls.background).toBe(
      "conic-gradient(from 0deg, transparent 0deg, var(--c1) 90deg, transparent 270deg)",
    );
    expect(block.decls["box-shadow"]).toBe("0 0 0 2px var(--danger), 0 8px 24px transparent");
  });

  it("@media / @container 嵌套：保留外层 at-rule 链", async () => {
    const input = `@media (min-width: 768px) { @container (min-width: 28rem) { .m { background: color-mix(in srgb, var(--a) 40%, transparent) } } }`;
    const blocks = fallbackBlocks(await run(input));
    expect(blocks).toHaveLength(1);
    expect(blocks[0].chain).toEqual(["@media (min-width: 768px)", "@container (min-width: 28rem)"]);
    expect(blocks[0].decls).toEqual({ background: "var(--a)" });
  });

  it("@keyframes 内的声明跳过", async () => {
    const input = `@keyframes k { 0% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--a) 60%, transparent) } 100% { box-shadow: none } }`;
    const out = await run(input);
    expect(out).toBe(input);
  });

  it("文本属性一律取实色", async () => {
    const input = `.t { color: color-mix(in srgb, var(--fg) 10%, transparent); fill: color-mix(in srgb, var(--fg) 5%, transparent); --tw-placeholder-color: color-mix(in srgb, var(--fg) 20%, transparent); background: color-mix(in srgb, var(--fg) 10%, transparent) }`;
    const [block] = fallbackBlocks(await run(input));
    expect(block.decls).toEqual({
      color: "var(--fg)",
      fill: "var(--fg)",
      "--tw-placeholder-color": "var(--fg)",
      background: "transparent",
    });
  });

  it("无 color-mix 的规则不受影响", async () => {
    const input = `.a { color: red; } @media (x) { .b { background: var(--x) } }`;
    expect(await run(input)).toBe(input);
  });

  it("重复执行不会重复生成降级块", async () => {
    const input = `.a { background: color-mix(in srgb, var(--a) 40%, transparent) }`;
    const once = await run(input);
    expect(await run(once)).toBe(once);
  });

  it("项目 CSS（index.css / island.css）：输出合法、原 color-mix 声明不变", async () => {
    for (const rel of ["src/index.css", "src/features/island/island.css"]) {
      const input = readFileSync(repoFile(rel), "utf8");
      const out = await run(input);
      expect(() => postcss.parse(out)).not.toThrow();
      expect(colorMixDecls(out)).toEqual(colorMixDecls(input));
      const blocks = fallbackBlocks(out);
      expect(blocks.length).toBeGreaterThan(0);
      for (const b of blocks) {
        for (const v of Object.values(b.decls)) expect(v).not.toMatch(/color-mix\(/);
      }
    }
  });

  it("真实 Tailwind 配置 + index.css：输出合法、原 color-mix 声明数量不变", async () => {
    const config = loadConfig(repoFile("tailwind.config.ts"));
    const content = [
      {
        raw: '<div class="bg-brand-500 bg-brand-500/10 text-brand-500/50 ring-2 ring-brand-500 md:bg-brand-500/30 placeholder:text-brand-500"></div>',
        extension: "html",
      },
    ];
    const input = readFileSync(repoFile("src/index.css"), "utf8");
    const tw = [tailwindcss({ ...config, content })];
    const base = await postcss(tw).process(input, { from: undefined });
    const out = await postcss([...tw, colorMixFallback()]).process(input, { from: undefined });
    expect(() => postcss.parse(out.css)).not.toThrow();
    expect(colorMixDecls(out.css)).toEqual(colorMixDecls(base.css));
    const map = Object.fromEntries(fallbackBlocks(out.css).map((b) => [b.selector, b]));
    expect(map[".bg-brand-500"].decls).toEqual({ "background-color": "var(--brand-500)" });
    expect(map[".text-brand-500\\/50"].decls).toEqual({ color: "var(--brand-500)" });
    expect(map[".md\\:bg-brand-500\\/30"].chain).toEqual(["@media (min-width: 768px)"]);
  }, 30000);
});
