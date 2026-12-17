// `check-host-spawn-no-window.mjs` 用的 Rust 源码轻量解析：不做完整语法分析，只做三件事——
//   1. 抹掉注释与字符串 / 原始字符串 / 字符字面量的内容（换行保留、长度不变，行号与偏移都对得上），
//      这样 `"Command::new"` 这类字面量不会被误报；
//   2. 找出 `#[cfg(test)]` / `#[cfg(all(test, ..))]` 修饰的条目（函数、`mod tests { .. }`、语句、字段），
//      返回要抹掉的区间；`any(test, ..)` / `not(test)` 不算测试专用，照常检查；
//   3. 列出 `mod x;` 声明（含 `#[path = ".."]`）并按 Rust 的模块文件规则解析成仓库相对路径，
//      供主脚本把「只经测试门控声明的模块文件」整份认作测试代码。
import path from "node:path";

const NEWLINE = "\n";
const CARRIAGE_RETURN = "\r";
const MASK = " ";
/** 字符字面量里转义序列的最长长度（`'\u{10FFFF}'`），超过即当作生命周期。 */
const MAX_ESCAPED_CHAR_LENGTH = 12;
const IDENT_CHAR = /[A-Za-z0-9_]/;
const RAW_STRING_PREFIX = /^(?:br|cr|r)(#*)"/;
const INNER_TEST_CFG = /#!\[\s*cfg\s*\(\s*test\s*\)\s*\]/;
const CFG_ATTRIBUTE = /^#\[\s*cfg\s*\(([\s\S]*)\)\s*\]$/;
const PATH_ATTRIBUTE = /^#\[\s*path\s*=\s*"([^"]*)"\s*\]$/;
const ALL_PREDICATE = /^all\(([\s\S]*)\)$/;
const TEST_PREDICATE = "test";
const WHITESPACE = /\s+/g;
/** 以这些关键字开头的是条目（fn / mod / impl ...）：逗号不结束它，只认 `;` 或 `{..}`。 */
const ITEM_START =
  /^(?:pub(?:\([^)]*\))?\s+)?(?:fn|mod|impl|struct|enum|union|trait|use|const|static|type|macro_rules!|extern|unsafe|async)\b/;
const MOD_DECLARATION = /((?:#\[[^\]]*\]\s*)*)(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_]\w*)\s*;/g;
const ATTRIBUTE = /#\[[^\]]*\]/g;
/** 目录式模块根：子模块文件与它同目录。 */
const MOD_RS_FILES = new Set(["mod.rs", "lib.rs", "main.rs"]);
const RUST_EXTENSION = ".rs";

const isIdentChar = (ch) => ch !== undefined && IDENT_CHAR.test(ch);

function blank(chars, from, to) {
  for (let k = from; k < to && k < chars.length; k += 1) {
    if (chars[k] !== NEWLINE && chars[k] !== CARRIAGE_RETURN) chars[k] = MASK;
  }
}

function blockCommentEnd(source, start) {
  let depth = 1;
  let j = start + 2;
  while (j < source.length && depth > 0) {
    if (source.startsWith("/*", j)) {
      depth += 1;
      j += 2;
    } else if (source.startsWith("*/", j)) {
      depth -= 1;
      j += 2;
    } else {
      j += 1;
    }
  }
  return j;
}

function quotedStringEnd(source, start) {
  let j = start + 1;
  while (j < source.length && source[j] !== '"') j += source[j] === "\\" ? 2 : 1;
  return Math.min(j, source.length);
}

/** `'x'` / `'\n'` 的收尾引号下标；是生命周期（`'a`）时返回 -1。 */
function charLiteralEnd(source, start) {
  if (source[start + 1] === "\\") {
    const close = source.indexOf("'", start + 3);
    return close > 0 && close - start <= MAX_ESCAPED_CHAR_LENGTH ? close : -1;
  }
  const codePoint = source.codePointAt(start + 1);
  if (codePoint === undefined || source[start + 1] === "'") return -1;
  const close = start + 1 + String.fromCodePoint(codePoint).length;
  return source[close] === "'" ? close : -1;
}

/** 抹掉注释与字面量内容，长度与换行不变。 */
export function maskRust(source) {
  const chars = source.split("");
  let i = 0;
  while (i < source.length) {
    if (source.startsWith("//", i)) {
      const end = source.indexOf(NEWLINE, i);
      const stop = end < 0 ? source.length : end;
      blank(chars, i, stop);
      i = stop;
      continue;
    }
    if (source.startsWith("/*", i)) {
      const stop = blockCommentEnd(source, i);
      blank(chars, i, stop);
      i = stop;
      continue;
    }
    const raw = isIdentChar(source[i - 1]) ? null : RAW_STRING_PREFIX.exec(source.slice(i, i + 64));
    if (raw) {
      const contentStart = i + raw[0].length;
      const closing = `"${raw[1]}`;
      const close = source.indexOf(closing, contentStart);
      const stop = close < 0 ? source.length : close;
      blank(chars, contentStart, stop);
      i = stop + closing.length;
      continue;
    }
    if (source[i] === '"') {
      const stop = quotedStringEnd(source, i);
      blank(chars, i + 1, stop);
      i = stop + 1;
      continue;
    }
    if (source[i] === "'") {
      const close = charLiteralEnd(source, i);
      if (close > 0) {
        blank(chars, i + 1, close);
        i = close + 1;
        continue;
      }
    }
    i += 1;
  }
  return chars.join("");
}

function splitTopLevel(text) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let j = 0; j < text.length; j += 1) {
    if (text[j] === "(") depth += 1;
    else if (text[j] === ")") depth -= 1;
    else if (text[j] === "," && depth === 0) {
      parts.push(text.slice(start, j));
      start = j + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.filter((part) => part.length > 0);
}

function isTestOnlyPredicate(predicate) {
  if (predicate === TEST_PREDICATE) return true;
  const all = ALL_PREDICATE.exec(predicate);
  return all !== null && splitTopLevel(all[1]).some(isTestOnlyPredicate);
}

/** `#[cfg(test)]`、`#[cfg(all(test, ..))]` 为真；`any(..)`、`not(test)` 为假。 */
export function isTestOnlyAttribute(maskedAttribute) {
  const cfg = CFG_ATTRIBUTE.exec(maskedAttribute.trim());
  return cfg !== null && isTestOnlyPredicate(cfg[1].replace(WHITESPACE, ""));
}

function matchingClose(masked, open) {
  let depth = 0;
  for (let j = open; j < masked.length; j += 1) {
    if (masked[j] === "[" || masked[j] === "{") depth += 1;
    else if (masked[j] === "]" || masked[j] === "}") {
      depth -= 1;
      if (depth === 0) return j;
    }
  }
  return masked.length - 1;
}

/** 被属性修饰的条目从 `start` 起到哪里结束（不含）。 */
function itemEnd(masked, start) {
  const isItem = ITEM_START.test(masked.slice(start, start + 64));
  let depth = 0;
  for (let j = start; j < masked.length; j += 1) {
    const ch = masked[j];
    if (ch === "(" || ch === "[") depth += 1;
    else if (ch === ")" || ch === "]") {
      depth -= 1;
      if (depth < 0) return j;
    } else if (ch === "{") {
      if (depth === 0) return matchingClose(masked, j) + 1;
      depth += 1;
    } else if (ch === "}") {
      if (depth === 0) return j;
      depth -= 1;
    } else if (depth === 0 && (ch === ";" || (ch === "," && !isItem))) return j + 1;
  }
  return masked.length;
}

const skipWhitespace = (text, from) => {
  let j = from;
  while (j < text.length && /\s/.test(text[j])) j += 1;
  return j;
};

/** 测试门控条目的 `[start, end)` 区间（含其属性），按出现顺序、互不重叠。 */
export function testOnlyRanges(masked) {
  const ranges = [];
  let cursor = masked.indexOf("#[");
  while (cursor >= 0) {
    let next = cursor;
    let gated = false;
    while (masked.startsWith("#[", next)) {
      const close = matchingClose(masked, next + 1);
      gated ||= isTestOnlyAttribute(masked.slice(next, close + 1));
      next = skipWhitespace(masked, close + 1);
    }
    if (gated) {
      const end = itemEnd(masked, next);
      ranges.push([cursor, end]);
      next = end;
    }
    cursor = masked.indexOf("#[", next);
  }
  return ranges;
}

/** 文件级 `#![cfg(test)]`。 */
export const hasInnerTestCfg = (masked) => INNER_TEST_CFG.test(masked);

/** 把区间整段抹成空白（换行保留）。 */
export function blankRanges(masked, ranges) {
  const chars = masked.split("");
  for (const [from, to] of ranges) blank(chars, from, to);
  return chars.join("");
}

/** `mod x;` 声明：`{ name, path, offset }`，`path` 取自原文里的 `#[path = ".."]`。 */
export function moduleDeclarations(source, masked) {
  const declarations = [];
  for (const match of masked.matchAll(MOD_DECLARATION)) {
    let modulePath = null;
    for (const attribute of match[1].matchAll(ATTRIBUTE)) {
      const from = match.index + attribute.index;
      const original = PATH_ATTRIBUTE.exec(source.slice(from, from + attribute[0].length));
      if (original) modulePath = original[1];
    }
    const offset = match.index + match[1].length;
    declarations.push({ name: match[2], path: modulePath, offset });
  }
  return declarations;
}

/** 声明在 `file` 里的模块可能落在哪些文件（仓库相对、`/` 分隔）。 */
export function moduleFileCandidates(file, declaration) {
  const dir = path.posix.dirname(file);
  if (declaration.path !== null) {
    return [path.posix.normalize(path.posix.join(dir, declaration.path))];
  }
  const base = path.posix.basename(file);
  const owner = MOD_RS_FILES.has(base)
    ? dir
    : path.posix.join(dir, base.slice(0, -RUST_EXTENSION.length));
  return [
    path.posix.join(owner, `${declaration.name}${RUST_EXTENSION}`),
    path.posix.join(owner, declaration.name, "mod.rs"),
  ];
}
