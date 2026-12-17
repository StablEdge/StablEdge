/**
 * 用户主题白名单 → 内置 Skill theme-creator 的 references/tokens.md（由 user-theme-codegen.mjs 调用）。
 *
 * 和 docs 字段表不同，这份给 Agent 设计配色用，所以带上官方默认值：从 src/index.css 的 :root（浅色）
 * 与 .dark（深色）里原样读出，不另存一份，index.css 一改，重跑 codegen 就跟着变。
 */

const KIND_TEXT = {
  color: "颜色",
  length: "长度",
  number: "数值",
  percent: "百分比",
  shadow: "阴影",
};

/** 选择器后第一个 `{` 起，到配对的 `}` 为止的块体。 */
function blockBodies(css, selector) {
  const bodies = [];
  const opener = new RegExp(`^\\s*${selector}\\s*\\{`, "gm");
  for (const match of css.matchAll(opener)) {
    let depth = 1;
    let index = match.index + match[0].length;
    const start = index;
    while (depth > 0 && index < css.length) {
      if (css[index] === "{") depth += 1;
      else if (css[index] === "}") depth -= 1;
      index += 1;
    }
    bodies.push(css.slice(start, index - 1));
  }
  return bodies;
}

function declarations(bodies) {
  const out = new Map();
  for (const body of bodies) {
    for (const match of body.matchAll(/(--[A-Za-z0-9_-]+)\s*:\s*([^;]+);/g)) {
      if (!out.has(match[1])) out.set(match[1], match[2].replace(/\s+/g, " ").trim());
    }
  }
  return out;
}

/** index.css 里 `:root`（浅色）与 `.dark`（深色）声明的默认值。 */
export function cssDefaults(cssText) {
  const css = cssText.replace(/\/\*[\s\S]*?\*\//g, "");
  return {
    light: declarations(blockBodies(css, ":root")),
    dark: declarations(blockBodies(css, "\\.dark")),
  };
}

const cell = (value) => `\`${String(value).replace(/\|/g, "\\|")}\``;

function rangeText(token) {
  if (token.min === null) return "—";
  const unit = token.kind === "length" ? "px" : token.kind === "percent" ? "%" : "";
  return `${token.min}～${token.max}${unit}`;
}

/**
 * @param {{ version: number, tokens: Array<{name:string, group:string, kind:string, min:number|null, max:number|null, login:boolean}>, monotonicGroups: string[][] }} spec
 * @param {string} cssText
 * @param {{ header: string, source: string, groups: string[], groupLabel: Record<string, string> }} meta
 */
export function renderSkillTokens(spec, cssText, meta) {
  const defaults = cssDefaults(cssText);
  const lines = [
    `<!-- ${meta.header}；源头 ${meta.source} 与 src/index.css，白名单版本 ${spec.version} -->`,
    "",
    "# 主题 token 白名单与官方默认值",
    "",
    `共 ${spec.tokens.length} 个变量。manifest 的 \`tokens.light\` / \`tokens.dark\` 只能写下表里的变量，`,
    "表外的会被丢弃并写进导入报告；`login.tokens` 只能写「登录页」列标了「可用」的。",
    "",
    "- 值一律写字符串。颜色支持 `#rgb` / `#rrggbb` / `#rrggbbaa`、`rgb()` / `rgba()`、`hsl()` / `hsla()`、",
    "  `transparent`、`color-mix(in srgb, 颜色 N%, 颜色)`（不能嵌套）和 `var(--白名单变量)`（不收回落值，不能成环）。",
    "- 长度只收 `px`（宿主按范围校验）；百分比写 `40%`；数值写纯数字；阴影最多 3 层，偏移 ≤ 64px、模糊 ≤ 96px，",
    "  阴影里的颜色用 `rgba(r, g, b, a)`。",
    "- 默认值列是官方主题的取值：没写的变量就用它。「同浅色」表示深色没有单独声明。",
    "  默认值里的 `rem` / `em` 和 `rgb(r g b / a)` 只是官方写法，主题里要换成 `px`（1rem = 16px）和",
    "  `rgba(r, g, b, a)`。",
    "",
  ];
  if (spec.monotonicGroups.length > 0) {
    lines.push("取值必须单调不减的组（只比较主题写了的项）：", "");
    for (const group of spec.monotonicGroups)
      lines.push(`- ${group.map((n) => `\`${n}\``).join(" ≤ ")}`);
    lines.push("");
  }
  for (const group of meta.groups) {
    const inGroup = spec.tokens.filter((t) => t.group === group);
    if (inGroup.length === 0) continue;
    lines.push(`## ${meta.groupLabel[group]}（\`${group}\`）`, "");
    lines.push(
      "| 变量 | 类型 | 范围 | 登录页 | 浅色默认 | 深色默认 |",
      "| --- | --- | --- | --- | --- | --- |",
    );
    for (const t of inGroup) {
      const light = defaults.light.get(t.name);
      const dark = defaults.dark.get(t.name);
      const lightCell = light === undefined ? "—" : cell(light);
      const darkCell = dark === undefined ? "同浅色" : cell(dark);
      const login = t.login ? "可用" : "—";
      lines.push(
        `| \`${t.name}\` | ${KIND_TEXT[t.kind]} | ${rangeText(t)} | ${login} | ${lightCell} | ${darkCell} |`,
      );
    }
    lines.push("");
  }
  return lines.join("\n");
}
