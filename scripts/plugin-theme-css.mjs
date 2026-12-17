/**
 * 插件主题 codegen 的 CSS 求值部分：解析 src/index.css 顶层规则，按「元素上下文」
 * 展开 var() 与 color-mix(in srgb, …)，得到宿主 token 的计算值。
 *
 * 只覆盖 index.css 里 token 实际用到的语法：十六进制色、rgb()/rgba()、var() 带或不带
 * 回退、srgb 的 color-mix。遇到无法展开的值直接抛错，不静默输出半成品。
 */

const HEX_SHORT_LENGTH = 3;
const HEX_SHORT_ALPHA_LENGTH = 4;
const HEX_LONG_LENGTH = 6;
const HEX_LONG_ALPHA_LENGTH = 8;
const CHANNEL_MAX = 255;
const PERCENT_SCALE = 100;
const MAX_VAR_DEPTH = 32;
const ALPHA_DIGITS = 3;
const TRANSPARENT_KEYWORD = "transparent";

/** 去掉注释并把空白归一，便于按原文匹配选择器。 */
export function normalizeSelector(selector) {
  return selector
    .replace(/\s+/g, " ")
    .replace(/\s*,\s*/g, ", ")
    .trim();
}

function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, "");
}

/** 顶层规则列表 `[{ selector, body }]`；@ 规则整体跳过。 */
export function parseTopLevelRules(cssText) {
  const text = stripComments(cssText);
  const rules = [];
  let depth = 0;
  let prelude = "";
  let bodyStart = -1;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === "{") {
      if (depth === 0) bodyStart = index + 1;
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        const selector = prelude.trim();
        if (!selector.startsWith("@")) {
          rules.push({
            selector: normalizeSelector(selector),
            body: text.slice(bodyStart, index),
          });
        }
        prelude = "";
      }
    } else if (depth === 0) {
      prelude = char === ";" ? "" : prelude + char;
    }
  }
  return rules;
}

/** 规则体里的自定义属性声明（按出现顺序，后者覆盖前者）。 */
export function parseCustomProperties(body) {
  const declarations = new Map();
  let depth = 0;
  let current = "";
  const flush = () => {
    const match = /^\s*(--[A-Za-z0-9_-]+)\s*:([\s\S]*)$/.exec(current);
    if (match) declarations.set(match[1], match[2].replace(/\s+/g, " ").trim());
    current = "";
  };
  for (const char of body) {
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (char === ";" && depth === 0) flush();
    else current += char;
  }
  flush();
  return declarations;
}

/** 截取 `name(` 起始处的完整括号段，返回 `{ args, end }`。 */
function readCall(text, openIndex) {
  let depth = 0;
  for (let index = openIndex; index < text.length; index += 1) {
    if (text[index] === "(") depth += 1;
    if (text[index] === ")") {
      depth -= 1;
      if (depth === 0) return { args: text.slice(openIndex + 1, index), end: index + 1 };
    }
  }
  throw new Error(`unbalanced parentheses in: ${text}`);
}

function splitTopLevel(text, separator) {
  const parts = [];
  let depth = 0;
  let current = "";
  for (const char of text) {
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (char === separator && depth === 0) {
      parts.push(current.trim());
      current = "";
    } else current += char;
  }
  parts.push(current.trim());
  return parts;
}

function parseColor(text) {
  const value = text.trim().toLowerCase();
  if (value === TRANSPARENT_KEYWORD) return { r: 0, g: 0, b: 0, a: 0 };
  const hex = /^#([0-9a-f]+)$/.exec(value);
  if (hex) {
    let digits = hex[1];
    if (digits.length === HEX_SHORT_LENGTH || digits.length === HEX_SHORT_ALPHA_LENGTH) {
      digits = [...digits].map((digit) => digit + digit).join("");
    }
    if (digits.length !== HEX_LONG_LENGTH && digits.length !== HEX_LONG_ALPHA_LENGTH) return null;
    const channel = (offset) => Number.parseInt(digits.slice(offset, offset + 2), 16);
    const alpha = digits.length === HEX_LONG_ALPHA_LENGTH ? channel(6) / CHANNEL_MAX : 1;
    return { r: channel(0), g: channel(2), b: channel(4), a: alpha };
  }
  const rgb = /^rgba?\(([^)]*)\)$/.exec(value);
  if (rgb) {
    const parts = rgb[1]
      .split(/[\s,/]+/)
      .filter(Boolean)
      .map(Number);
    if (parts.length < 3 || parts.some(Number.isNaN)) return null;
    return { r: parts[0], g: parts[1], b: parts[2], a: parts[3] ?? 1 };
  }
  return null;
}

function hexByte(value) {
  return Math.round(Math.min(CHANNEL_MAX, Math.max(0, value)))
    .toString(16)
    .padStart(2, "0");
}

/** 不透明色输出 `#rrggbb`，带透明度输出 `rgba(r, g, b, a)`，与 index.css 的写法一致。 */
export function formatColor({ r, g, b, a }) {
  if (a >= 1) return `#${hexByte(r)}${hexByte(g)}${hexByte(b)}`;
  const round = (value) => Math.round(value);
  const alpha = Number(a.toFixed(ALPHA_DIGITS));
  return `rgba(${round(r)}, ${round(g)}, ${round(b)}, ${alpha})`;
}

function parseMixOperand(text) {
  const match = /^(.*?)(?:\s+(\d+(?:\.\d+)?)%)?$/.exec(text.trim());
  return { color: match[1], percent: match[2] === undefined ? null : Number(match[2]) };
}

/** CSS Color 5：srgb 下按预乘 alpha 插值。 */
function colorMix(args) {
  const [space, first, second] = splitTopLevel(args, ",");
  if (space !== "in srgb" || first === undefined || second === undefined) {
    throw new Error(`unsupported color-mix: ${args}`);
  }
  const left = parseMixOperand(first);
  const right = parseMixOperand(second);
  const leftPercent = left.percent ?? PERCENT_SCALE - (right.percent ?? PERCENT_SCALE / 2);
  const rightPercent = right.percent ?? PERCENT_SCALE - leftPercent;
  const total = leftPercent + rightPercent;
  const p = leftPercent / total;
  const a = parseColor(left.color);
  const b = parseColor(right.color);
  if (!a || !b) throw new Error(`color-mix operands must be colors: ${args}`);
  const alpha = a.a * p + b.a * (1 - p);
  const channel = (key) => (alpha === 0 ? 0 : (a[key] * a.a * p + b[key] * b.a * (1 - p)) / alpha);
  const mixed = { r: channel("r"), g: channel("g"), b: channel("b"), a: alpha };
  if (total < PERCENT_SCALE) mixed.a *= total / PERCENT_SCALE;
  return formatColor(mixed);
}

/** 展开一个值里的 var() 与 color-mix()。`lookup(name)` 返回已展开的值或 undefined。 */
export function resolveValue(value, lookup, depth = 0) {
  if (depth > MAX_VAR_DEPTH) throw new Error(`var() nesting too deep: ${value}`);
  let output = "";
  let index = 0;
  while (index < value.length) {
    const rest = value.slice(index);
    const fn = /^(var|color-mix)\(/.exec(rest);
    if (!fn) {
      output += value[index];
      index += 1;
      continue;
    }
    const { args, end } = readCall(value, index + fn[1].length);
    if (fn[1] === "var") {
      const [name, ...fallbackParts] = splitTopLevel(args, ",");
      const resolved = lookup(name.trim());
      if (resolved !== undefined) output += resolved;
      else if (fallbackParts.length > 0) {
        output += resolveValue(fallbackParts.join(","), lookup, depth + 1);
      } else throw new Error(`undefined custom property ${name.trim()}`);
    } else {
      output += colorMix(resolveValue(args, lookup, depth + 1));
    }
    index = end;
  }
  return output.trim();
}

/**
 * 计算一个元素上的自定义属性：先继承父元素的计算值，再叠加本元素命中的规则，
 * 最后在本元素上展开 var()（与浏览器的自定义属性求值顺序一致）。
 */
export function computeElement(rules, selectors, inherited = new Map()) {
  const declared = new Map(inherited);
  for (const selector of selectors) {
    const wanted = normalizeSelector(selector);
    const matches = rules.filter((rule) => rule.selector === wanted);
    if (matches.length === 0) throw new Error(`selector not found in index.css: ${selector}`);
    for (const rule of matches) {
      for (const [name, value] of parseCustomProperties(rule.body)) declared.set(name, value);
    }
  }
  const computed = new Map();
  const visiting = new Set();
  const lookup = (name) => {
    if (computed.has(name)) return computed.get(name);
    if (!declared.has(name)) return undefined;
    if (visiting.has(name)) throw new Error(`cyclic custom property ${name}`);
    visiting.add(name);
    const value = resolveValue(declared.get(name), lookup);
    visiting.delete(name);
    computed.set(name, value);
    return value;
  };
  for (const name of declared.keys()) lookup(name);
  return computed;
}
