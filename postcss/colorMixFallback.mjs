/**
 * PostCSS 插件：为 `color-mix()` 生成 `@supports not (...)` 降级样式。
 *
 * 背景：macOS 12 自带的 WKWebView（Safari / WebKit 15.4）不支持 CSS `color-mix()`
 * （Safari 16.2 起才支持）。项目的 Tailwind 主题色（tailwind.config.ts 的 `token()`）
 * 以及 index.css / island.css 大量使用 color-mix，在 15.4 上这些声明整体无效，界面
 * 颜色、背景、边框大面积丢失。
 *
 * 做法：
 * - 本插件注册在 tailwindcss、autoprefixer 之后，并在 `OnceExit` 阶段处理最终产物。
 * - 对每条值中含 `color-mix(` 的声明（包括自定义属性 `--x: ...`），计算一份不含
 *   color-mix 的降级值；同一规则内的多条降级声明合并进一个降级规则，并包在
 *   `@supports not (color: color-mix(in srgb, red 50%, transparent)) { <同选择器> { ... } }`
 *   中，紧跟在原规则之后插入（与原规则同一父节点，因此 @media / @container /
 *   @supports 等外层 at-rule 链原样保留）。
 * - 降级块与原规则同选择器、同特异性、出现在原规则之后、且只在不支持 color-mix 的
 *   引擎上生效：新版 WebKit / Chromium 上该块整体不生效，渲染结果完全不变；原声明
 *   一律原样保留，不做任何改动。
 * - 为什么不用「前面多写一行普通值」：自定义属性在解析期总是有效，后写的 color-mix
 *   会覆盖前一行，导致 var() 使用处在计算期无效，所以必须用 @supports 块。
 * - @keyframes 内的声明跳过：关键帧里不能嵌套 @supports，也无法用同选择器规则覆盖
 *   关键帧取值；动画在 15.4 上的颜色帧会失效，但动画结束后的静态样式不受影响。
 * - CSS 嵌套（规则直接位于另一条样式规则内）同样跳过：15.4 本身不支持 CSS 嵌套。
 * - 声明直接位于非样式规则的 at-rule（如 @font-face、@page）里时跳过。
 *
 * 降级值策略（逐个替换值中的 `color-mix(in <空间>, C1 [P1], C2 [P2])`，括号严格匹配，
 * 由内向外处理嵌套）：
 * 1. 权重 p∈[0,1]：
 *    - 百分比字面量（如 `12%`）直接取；
 *    - `calc(<数字> * 100%)`（Tailwind 的 `/10`、`/[0.07]` 修饰符形式）取该数字；
 *    - `calc(var(--tw-bg-opacity, 1) * 100%)` 之类取 var 的默认值，无默认值按 1；
 *    - 两侧都缺省按 CSS 规范各 50%；只给一侧时另一侧为 100% 减去它；
 *    - 两侧都给且总和 > 100% 时按比例归一；总和 < 100% 时（规范会乘 alpha）与
 *      transparent 混合的有效不透明度就是该侧百分比本身；
 *    - 无法解析时按 1。
 * 2. 一侧为 `transparent`（与透明色混合，即「给颜色 A 加透明度」）：
 *    - 文本类属性（color、fill、stroke、caret-color、-webkit-text-fill-color、
 *      -webkit-text-stroke-color、text-decoration-color、text-emphasis-color、
 *      column-rule-color；以及名字形如 `--tw-text*`、`--tw-placeholder*`、
 *      `--tw-caret*`、`--tw-decoration*` 或含 `text` / `fg` / `foreground` 词段的自定义属性）：
 *      一律替换为 A —— 宁可不透明，不能让文字 / 图标消失。
 *    - 其余属性：p ≥ 0.35 替换为 A，否则替换为 `transparent`（淡色底纹 / 阴影直接
 *      去掉，比变成实色块更接近原观感）。
 * 3. 两侧都是实色（如 `A 96%, #000`）：p ≥ 0.5 取 C1，否则取 C2。
 * 4. 两侧都是 transparent：结果为 transparent。
 * 5. 降级值仍包含无法处理的 color-mix（语法不认识）时，跳过该声明，不生成降级。
 */

/** 降级块的 @supports 条件；也用于识别本插件已生成的块，避免重复处理。 */
export const SUPPORTS_PARAMS = "not (color: color-mix(in srgb, red 50%, transparent))";

/** 与 transparent 混合时，非文本属性保留颜色所需的最低权重。 */
const KEEP_THRESHOLD = 0.35;

/** 文本类（含 SVG 图标描边 / 填充）标准属性：降级时一律取实色。 */
const TEXT_PROPS = new Set([
  "color",
  "fill",
  "stroke",
  "caret-color",
  "-webkit-text-fill-color",
  "-webkit-text-stroke-color",
  "-webkit-text-stroke",
  "text-decoration-color",
  "-webkit-text-decoration-color",
  "text-emphasis-color",
  "-webkit-text-emphasis-color",
  "column-rule-color",
]);

/**
 * 判断属性是否按「文本类」处理。
 * @param {string} prop
 */
export function isTextProp(prop) {
  const p = prop.toLowerCase();
  if (p.startsWith("--")) {
    // Tailwind 文本相关变量，以及项目自定义的前景色变量（--fg、--text-muted、--xxx-foreground 等）。
    if (/^--tw-(text|placeholder|caret|decoration)/.test(p)) return true;
    return /(^--|-)(text|fg|foreground)(-|$)/.test(p);
  }
  return TEXT_PROPS.has(p);
}

/**
 * 在 `start`（指向 `(`）处找到匹配的 `)`，跳过引号内内容。找不到返回 -1。
 * @param {string} s
 * @param {number} start
 */
function findClose(s, start) {
  let depth = 0;
  let quote = "";
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * 按顶层分隔符切分（括号、引号内的不切）。
 * @param {string} s
 * @param {(ch: string) => boolean} isSep
 */
function splitTop(s, isSep) {
  const parts = [];
  let depth = 0;
  let quote = "";
  let cur = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      cur += ch;
      if (ch === "\\" && i + 1 < s.length) cur += s[++i];
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(") depth++;
    else if (ch === ")") depth--;
    if (depth === 0 && isSep(ch)) {
      parts.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  parts.push(cur);
  return parts;
}

/** @param {string} s */
const splitComma = (s) => splitTop(s, (ch) => ch === ",").map((x) => x.trim());
/** @param {string} s */
const splitSpace = (s) =>
  splitTop(s, (ch) => /\s/.test(ch))
    .map((x) => x.trim())
    .filter(Boolean);

/** @param {number} n */
const clamp01 = (n) => Math.min(1, Math.max(0, n));

const NUM = String.raw`[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?`;
const PERCENT_RE = new RegExp(`^(${NUM})%$`, "i");
const NUMBER_RE = new RegExp(`^${NUM}$`, "i");

/** 是否形如百分比（字面量或 calc），用来区分颜色与权重。 @param {string} tok */
function looksLikePercent(tok) {
  return PERCENT_RE.test(tok) || /^calc\(/i.test(tok);
}

/**
 * 解析 `<数字>` 或 `var(--x, <数字>)`（无默认值按 1）。无法解析返回 null。
 * @param {string} s
 */
function parseFactor(s) {
  const t = s.trim();
  if (NUMBER_RE.test(t)) return Number(t);
  const m = /^var\(\s*--[\w-]+\s*(?:,\s*(.*))?\)$/is.exec(t);
  if (m) {
    if (m[1] === undefined || m[1].trim() === "") return 1;
    return parseFactor(m[1]);
  }
  if (/^calc\(/i.test(t) && t.endsWith(")")) return parseFactor(t.slice(5, -1));
  if (t.startsWith("(") && t.endsWith(")")) return parseFactor(t.slice(1, -1));
  return null;
}

/**
 * 解析权重 token 为 [0,1]；无法解析按 1。
 * @param {string} tok
 */
export function parseWeight(tok) {
  const t = tok.trim();
  const pm = PERCENT_RE.exec(t);
  if (pm) return clamp01(Number(pm[1]) / 100);
  if (/^calc\(/i.test(t) && t.endsWith(")")) {
    const inner = t.slice(5, -1).trim();
    // `<x> * 100%` 或 `100% * <x>`
    const parts = splitTop(inner, (ch) => ch === "*").map((x) => x.trim());
    if (parts.length === 2) {
      const [a, b] = parts;
      const other = a === "100%" ? b : b === "100%" ? a : null;
      if (other !== null) {
        const f = parseFactor(other);
        if (f !== null && Number.isFinite(f)) return clamp01(f);
      }
    }
    // `calc(12%)` 之类
    const inner2 = PERCENT_RE.exec(inner);
    if (inner2) return clamp01(Number(inner2[1]) / 100);
  }
  return 1;
}

/**
 * 把 color-mix 的一个颜色分量拆成 { color, weight }。weight 为 null 表示缺省。
 * @param {string} comp
 */
function parseComponent(comp) {
  const toks = splitSpace(comp);
  if (toks.length === 1) return { color: toks[0], weight: null };
  if (toks.length === 2) {
    const [a, b] = toks;
    if (looksLikePercent(b)) return { color: a, weight: parseWeight(b) };
    if (looksLikePercent(a)) return { color: b, weight: parseWeight(a) };
    // 两个 token 都不像百分比（如 `var(--c) var(--p)`）：按「颜色在前」处理，权重无法解析按 1。
    return { color: a, weight: 1 };
  }
  return null;
}

/** @param {string} c */
const isTransparent = (c) => c.trim().toLowerCase() === "transparent";

/**
 * 计算单个 color-mix 的降级颜色；无法处理返回 null。
 * @param {string} inner  `color-mix(` 与 `)` 之间的内容（内层 color-mix 已替换）
 * @param {boolean} text  是否文本类属性
 */
function fallbackForMix(inner, text) {
  const args = splitComma(inner);
  if (args.length !== 3 || !/^in\s/i.test(args[0])) return null;
  const c1 = parseComponent(args[1]);
  const c2 = parseComponent(args[2]);
  if (!c1 || !c2) return null;

  // 按规范补全缺省权重。
  let w1 = c1.weight;
  let w2 = c2.weight;
  if (w1 === null && w2 === null) {
    w1 = 0.5;
    w2 = 0.5;
  } else if (w1 === null) {
    w1 = 1 - /** @type {number} */ (w2);
  } else if (w2 === null) {
    w2 = 1 - w1;
  }
  const sum = /** @type {number} */ (w1) + /** @type {number} */ (w2);

  const t1 = isTransparent(c1.color);
  const t2 = isTransparent(c2.color);
  if (t1 && t2) return "transparent";
  if (t1 || t2) {
    const color = t1 ? c2.color : c1.color;
    const w = /** @type {number} */ (t1 ? w2 : w1);
    // 总和 > 100% 时归一；< 100% 时规范会乘 alpha，有效不透明度就是 w 本身。
    const p = sum > 1 ? w / sum : w;
    if (text) return color;
    return p >= KEEP_THRESHOLD ? color : "transparent";
  }
  // 两种实色混合：取占比大者。
  const p1 = sum > 0 ? /** @type {number} */ (w1) / sum : 0.5;
  return p1 >= 0.5 ? c1.color : c2.color;
}

/**
 * 把值中的所有 color-mix 替换为降级颜色（由内向外）。返回替换后的值；
 * 若结果仍含 color-mix（有无法处理的写法）返回 null。
 * @param {string} value
 * @param {boolean} text
 */
export function fallbackValue(value, text) {
  const re = /(^|[^\w-])color-mix\(/gi;
  let out = "";
  let last = 0;
  let m;
  while ((m = re.exec(value))) {
    const nameStart = m.index + m[1].length;
    const open = nameStart + "color-mix".length;
    const close = findClose(value, open);
    if (close < 0) return null;
    const innerRaw = value.slice(open + 1, close);
    const inner = /color-mix\(/i.test(innerRaw) ? fallbackValue(innerRaw, text) : innerRaw;
    if (inner === null) return null;
    const replaced = fallbackForMix(inner, text);
    if (replaced === null) return null;
    out += value.slice(last, nameStart) + replaced;
    last = close + 1;
    re.lastIndex = close + 1;
  }
  out += value.slice(last);
  return /color-mix\(/i.test(out) ? null : out;
}

/**
 * 规则是否处于不能/不该生成降级块的位置。
 * @param {import("postcss").Rule} rule
 */
function shouldSkipRule(rule) {
  // 只处理父节点为 root 或 at-rule 的规则：CSS 嵌套（父节点是规则）跳过。
  if (!rule.parent || (rule.parent.type !== "root" && rule.parent.type !== "atrule")) return true;
  for (let p = rule.parent; p && p.type !== "root"; p = p.parent) {
    if (p.type !== "atrule") continue;
    const at = /** @type {import("postcss").AtRule} */ (p);
    // @keyframes（含 -webkit-keyframes）里的关键帧无法用 @supports 覆盖，跳过。
    if (/keyframes$/i.test(at.name)) return true;
    // 本插件已生成的降级块，避免重复处理。
    if (at.name.toLowerCase() === "supports" && at.params === SUPPORTS_PARAMS) return true;
  }
  return false;
}

/**
 * @returns {import("postcss").Plugin}
 */
export default function colorMixFallback() {
  return {
    postcssPlugin: "stabledge-color-mix-fallback",
    OnceExit(root, { AtRule, Rule }) {
      /** @type {import("postcss").Rule[]} */
      const rules = [];
      root.walkRules((rule) => {
        if (rule.some((n) => n.type === "decl" && /color-mix\(/i.test(n.value))) {
          rules.push(rule);
        }
      });

      for (const rule of rules) {
        if (shouldSkipRule(rule)) continue;
        // 已经紧跟着本插件生成的同选择器降级块（重复执行 / HMR 二次处理），不再生成。
        const next = rule.next();
        if (
          next?.type === "atrule" &&
          next.name === "supports" &&
          next.params === SUPPORTS_PARAMS &&
          next.first?.type === "rule" &&
          next.first.selector === rule.selector
        ) {
          continue;
        }
        /** @type {import("postcss").Declaration[]} */
        const decls = [];
        rule.each((node) => {
          if (node.type !== "decl" || !/color-mix\(/i.test(node.value)) return;
          const value = fallbackValue(node.value, isTextProp(node.prop));
          if (value === null) return;
          decls.push(
            node.clone({ value: value.trim(), raws: { before: "\n    ", between: ": " } }),
          );
        });
        if (decls.length === 0) continue;

        const fallbackRule = new Rule({
          selector: rule.selector,
          source: rule.source,
          raws: { before: "\n  ", between: " ", after: "\n  ", semicolon: true },
        });
        fallbackRule.append(decls);
        const block = new AtRule({
          name: "supports",
          params: SUPPORTS_PARAMS,
          source: rule.source,
          raws: { before: "\n", between: " ", afterName: " ", after: "\n" },
        });
        block.append(fallbackRule);
        rule.after(block);
      }
    },
  };
}
colorMixFallback.postcss = true;
