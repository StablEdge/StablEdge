// `check-vendor-literals.mjs` 用的轻量分段器：不做语法分析，只把源码切成三类区段——
//   - code：标识符、关键字、运算符（字面量两侧的引号也算 code）；
//   - string：字符串 / 原始字符串 / 字符 / 模板字面量的文字部分 / JS 正则字面量的内容；
//   - comment：行注释、块注释、Rust 文档注释，以及 Python 的 docstring。
// 区段按出现顺序、首尾相接，`start` / `end` 是原文下标（`end` 不含）。三端各自的边界：
//   - Rust：`//`、嵌套 `/* */`、`"..."`（可跨行）、`r#"..."#` / `br".."`、`'x'`（`'a` 生命周期算 code）；
//   - TS / JS：`//`、`/* */`、`'..'` / `".."`（遇换行即止，防止 JSX 文本里的撇号吞掉后文）、
//     模板字面量（`${..}` 里按 code 继续切）、正则字面量（按前一个有效字符判定，遇换行即止）；
//   - Python：`#`、`'..'` / `".."`（遇换行即止）、三引号字符串；三引号字符串独占行首、且上一行
//     有效代码以 `:` 结尾或位于文件开头时算 docstring（归 comment）。
export const SEGMENT = Object.freeze({ CODE: "code", STRING: "string", COMMENT: "comment" });
export const LANG = Object.freeze({ RUST: "rust", TS: "ts", PYTHON: "python" });

const NEWLINE = "\n";
const BACKSLASH = "\\";
const IDENT_CHAR = /[A-Za-z0-9_$]/;
const RUST_RAW_STRING_PREFIX = /^(?:br|cr|r)(#*)"/;
/** 字符字面量里转义序列的最长长度（`'\u{10FFFF}'`），超过即当作生命周期。 */
const MAX_ESCAPED_CHAR_LENGTH = 12;
/** 正则字面量只能出现在这些字符之后（或文件开头、或下列关键字之后）；`)`、`]`、`}`、标识符之后是除号。 */
const REGEX_AFTER_CHAR = new Set("(,=:[!&|?{;+-*%~^".split(""));
const REGEX_AFTER_WORD = new Set([
  "return",
  "typeof",
  "case",
  "in",
  "of",
  "delete",
  "void",
  "throw",
  "new",
  "else",
  "do",
  "yield",
  "await",
]);
const PY_STRING_PREFIX_TAIL = /[rRbBuUfF]{0,2}$/;
const PY_BLOCK_OPENER = /:\s*$/;
const PY_COMMENT_LINE = /^\s*#/;

const isIdentChar = (ch) => ch !== undefined && IDENT_CHAR.test(ch);

function lineEnd(source, from) {
  const end = source.indexOf(NEWLINE, from);
  return end < 0 ? source.length : end;
}

class SegmentList {
  constructor() {
    this.items = [];
  }

  push(kind, start, end) {
    if (end <= start) return;
    const last = this.items[this.items.length - 1];
    if (last && last.kind === kind && last.end === start) {
      last.end = end;
      return;
    }
    this.items.push({ kind, start, end });
  }
}

/** 从 `from`（开引号之后）找收尾引号；`stopAtNewline` 时遇到未转义的换行即止。返回收尾下标。 */
function quotedEnd(source, from, quote, stopAtNewline) {
  let j = from;
  while (j < source.length) {
    const ch = source[j];
    if (ch === BACKSLASH) {
      j += 2;
      continue;
    }
    if (ch === quote || (stopAtNewline && ch === NEWLINE)) return j;
    j += 1;
  }
  return source.length;
}

function blockCommentEnd(source, start, nested) {
  if (!nested) {
    const close = source.indexOf("*/", start + 2);
    return close < 0 ? source.length : close + 2;
  }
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

/** `'x'` / `'\n'` 的收尾引号下标；是生命周期（`'a`）时返回 -1。 */
function rustCharEnd(source, start) {
  if (source[start + 1] === BACKSLASH) {
    const close = source.indexOf("'", start + 3);
    return close > 0 && close - start <= MAX_ESCAPED_CHAR_LENGTH ? close : -1;
  }
  const codePoint = source.codePointAt(start + 1);
  if (codePoint === undefined || source[start + 1] === "'") return -1;
  const close = start + 1 + String.fromCodePoint(codePoint).length;
  return source[close] === "'" ? close : -1;
}

function lexRust(source) {
  const out = new SegmentList();
  let codeStart = 0;
  let i = 0;
  const literal = (kind, from, to, resume) => {
    out.push(SEGMENT.CODE, codeStart, from);
    out.push(kind, from, to);
    codeStart = to;
    i = resume;
  };
  while (i < source.length) {
    if (source.startsWith("//", i)) {
      const end = lineEnd(source, i);
      literal(SEGMENT.COMMENT, i, end, end);
      continue;
    }
    if (source.startsWith("/*", i)) {
      const end = blockCommentEnd(source, i, true);
      literal(SEGMENT.COMMENT, i, end, end);
      continue;
    }
    const raw = isIdentChar(source[i - 1])
      ? null
      : RUST_RAW_STRING_PREFIX.exec(source.slice(i, i + 64));
    if (raw) {
      const from = i + raw[0].length;
      const closing = `"${raw[1]}`;
      const close = source.indexOf(closing, from);
      const to = close < 0 ? source.length : close;
      literal(SEGMENT.STRING, from, to, close < 0 ? to : to + closing.length);
      continue;
    }
    if (source[i] === '"') {
      const close = quotedEnd(source, i + 1, '"', false);
      literal(SEGMENT.STRING, i + 1, close, close + 1);
      continue;
    }
    if (source[i] === "'") {
      const close = rustCharEnd(source, i);
      if (close > 0) {
        literal(SEGMENT.STRING, i + 1, close, close + 1);
        continue;
      }
    }
    i += 1;
  }
  out.push(SEGMENT.CODE, codeStart, source.length);
  return out.items;
}

function wordEndingAt(source, end) {
  let start = end;
  while (start > 0 && isIdentChar(source[start - 1])) start -= 1;
  return source.slice(start, end);
}

/** `/` 处是否开始正则字面量：看前一个有效 code 字符（`lastPos` 是它的下标，-1 表示还没有）。 */
function regexAllowed(source, lastPos) {
  if (lastPos < 0) return true;
  const ch = source[lastPos];
  if (REGEX_AFTER_CHAR.has(ch)) return true;
  return isIdentChar(ch) && REGEX_AFTER_WORD.has(wordEndingAt(source, lastPos + 1));
}

/** 正则字面量 `/` 之后的收尾 `/` 下标；同一行内找不到时返回 -1（当作除号）。 */
function regexEnd(source, start) {
  let inClass = false;
  for (let j = start + 1; j < source.length; j += 1) {
    const ch = source[j];
    if (ch === NEWLINE) return -1;
    if (ch === BACKSLASH) j += 1;
    else if (ch === "[") inClass = true;
    else if (ch === "]") inClass = false;
    else if (ch === "/" && !inClass) return j;
  }
  return -1;
}

function lexTs(source) {
  const out = new SegmentList();
  /** 每层未闭合的 `${`：记录这一层里 `{` 的嵌套深度。 */
  const templates = [];
  let codeStart = 0;
  let lastPos = -1;
  let i = 0;
  const literal = (kind, from, to, resume) => {
    out.push(SEGMENT.CODE, codeStart, from);
    out.push(kind, from, to);
    codeStart = to;
    i = resume;
  };
  /** 从 `from` 起切模板文字，直到收尾反引号或 `${`。 */
  const templateText = (from) => {
    let j = from;
    while (j < source.length) {
      if (source[j] === BACKSLASH) {
        j += 2;
        continue;
      }
      if (source[j] === "`") {
        literal(SEGMENT.STRING, from, j, j + 1);
        lastPos = j;
        return;
      }
      if (source.startsWith("${", j)) {
        literal(SEGMENT.STRING, from, j, j + 2);
        templates.push(0);
        lastPos = j + 1;
        return;
      }
      j += 1;
    }
    literal(SEGMENT.STRING, from, source.length, source.length);
  };
  while (i < source.length) {
    const ch = source[i];
    if (source.startsWith("//", i)) {
      const end = lineEnd(source, i);
      literal(SEGMENT.COMMENT, i, end, end);
      continue;
    }
    if (source.startsWith("/*", i)) {
      const end = blockCommentEnd(source, i, false);
      literal(SEGMENT.COMMENT, i, end, end);
      continue;
    }
    if (ch === "'" || ch === '"') {
      const close = quotedEnd(source, i + 1, ch, true);
      literal(SEGMENT.STRING, i + 1, close, close + 1);
      lastPos = Math.min(close, source.length - 1);
      continue;
    }
    if (ch === "`") {
      templateText(i + 1);
      continue;
    }
    if (ch === "/" && regexAllowed(source, lastPos)) {
      const close = regexEnd(source, i);
      if (close > 0) {
        literal(SEGMENT.STRING, i + 1, close, close + 1);
        lastPos = close;
        continue;
      }
    }
    if (ch === "{" && templates.length > 0) templates[templates.length - 1] += 1;
    if (ch === "}" && templates.length > 0) {
      if (templates[templates.length - 1] === 0) {
        templates.pop();
        out.push(SEGMENT.CODE, codeStart, i + 1);
        codeStart = i + 1;
        templateText(i + 1);
        continue;
      }
      templates[templates.length - 1] -= 1;
    }
    if (!/\s/.test(ch)) lastPos = i;
    i += 1;
  }
  out.push(SEGMENT.CODE, codeStart, source.length);
  return out.items;
}

/** 三引号字符串是否是 docstring：独占行首，且上一行有效代码以 `:` 结尾或前面没有代码。 */
function isPythonDocstring(source, quoteStart) {
  const lineStart = source.lastIndexOf(NEWLINE, quoteStart - 1) + 1;
  const lead = source.slice(lineStart, quoteStart).replace(PY_STRING_PREFIX_TAIL, "");
  if (lead.trim() !== "") return false;
  const before = source.slice(0, lineStart).split(/\r?\n/);
  for (let k = before.length - 1; k >= 0; k -= 1) {
    const text = before[k];
    if (text.trim() === "" || PY_COMMENT_LINE.test(text)) continue;
    return PY_BLOCK_OPENER.test(text.replace(/\s+#[^"']*$/, ""));
  }
  return true;
}

function lexPython(source) {
  const out = new SegmentList();
  let codeStart = 0;
  let i = 0;
  const literal = (kind, from, to, resume) => {
    out.push(SEGMENT.CODE, codeStart, from);
    out.push(kind, from, to);
    codeStart = to;
    i = resume;
  };
  while (i < source.length) {
    const ch = source[i];
    if (ch === "#") {
      const end = lineEnd(source, i);
      literal(SEGMENT.COMMENT, i, end, end);
      continue;
    }
    if (ch === "'" || ch === '"') {
      const triple = ch.repeat(3);
      if (source.startsWith(triple, i)) {
        let close = i + 3;
        while (close < source.length && !source.startsWith(triple, close)) {
          close += source[close] === BACKSLASH ? 2 : 1;
        }
        close = Math.min(close, source.length);
        const kind = isPythonDocstring(source, i) ? SEGMENT.COMMENT : SEGMENT.STRING;
        literal(kind, i + 3, close, close + 3);
        continue;
      }
      const close = quotedEnd(source, i + 1, ch, true);
      literal(SEGMENT.STRING, i + 1, close, close + 1);
      continue;
    }
    i += 1;
  }
  out.push(SEGMENT.CODE, codeStart, source.length);
  return out.items;
}

const LEXERS = Object.freeze({ [LANG.RUST]: lexRust, [LANG.TS]: lexTs, [LANG.PYTHON]: lexPython });

/** 把 `source` 切成 `{ kind, start, end }` 区段（首尾相接、按顺序）。 */
export function segment(source, lang) {
  const lex = LEXERS[lang];
  if (!lex) throw new Error(`unknown lang: ${lang}`);
  return lex(source).filter((item) => item.end > item.start && item.start < source.length);
}
