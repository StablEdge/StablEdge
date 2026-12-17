// check-tui-i18n 用的 Rust 源码扫描：把一个 .rs 文件切成记号（去掉注释），
// 跳过 `#[cfg(test)]` 条目和 tracing 日志宏，产出「要检查的字符串字面量」和「语言键调用」。
//
// 只是够用的词法：字符串（含 r#"…"#、b"…"）、字符字面量与生命周期、标识符、单字符标点。
// 不做语法分析；cfg(test) 条目按「属性之后到顶层 `;` 或配平的 `{…}`」截取。

/** 中日韩字符与全角标点：汉字（含扩展 A、兼容）、假名、谚文、CJK 标点、全角形式。 */
export const CJK =
  /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef]/u;

/** 日志宏：tracing / log 的五个级别。宏名后跟 `!` 才算。 */
export const LOG_MACROS = new Set(["trace", "debug", "info", "warn", "error", "event"]);

/** 取语言键的函数：`t("…")`、`tf("…", …)`、`t!("…")`、`render("…", …)`、`desc_text("…")`。 */
export const KEY_FUNCTIONS = new Set(["t", "tf", "render", "desc_text"]);

const IDENT_START = /[A-Za-z_]/;
const IDENT_PART = /[A-Za-z0-9_]/;
const RAW_PREFIXES = new Set(["r", "br", "cr"]);
const PLAIN_PREFIXES = new Set(["b", "c"]);
const OPENERS = new Set(["(", "[", "{"]);
const CLOSERS = new Set([")", "]", "}"]);

function readQuoted(src, start, state) {
  // src[start] === '"'
  let i = start + 1;
  let value = "";
  while (i < src.length && src[i] !== '"') {
    if (src[i] === "\\") {
      value += src.slice(i, i + 2);
      if (src[i + 1] === "\n") state.line += 1;
      i += 2;
      continue;
    }
    if (src[i] === "\n") state.line += 1;
    value += src[i];
    i += 1;
  }
  return { value, end: i + 1 };
}

function readRaw(src, start, state) {
  // src[start] 是 '#' 或 '"'
  let i = start;
  let hashes = 0;
  while (src[i] === "#") {
    hashes += 1;
    i += 1;
  }
  if (src[i] !== '"') return null;
  const close = `"${"#".repeat(hashes)}`;
  const endAt = src.indexOf(close, i + 1);
  const stop = endAt < 0 ? src.length : endAt;
  const value = src.slice(i + 1, stop);
  state.line += (value.match(/\n/g) ?? []).length;
  return { value, end: stop + close.length };
}

/** 切记号：`{ type: "str" | "ident" | "punct", value, line }`；注释、空白、数字丢掉。 */
export function tokenize(src) {
  const tokens = [];
  const state = { line: 1 };
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "\n") {
      state.line += 1;
      i += 1;
    } else if (/\s/.test(ch)) {
      i += 1;
    } else if (ch === "/" && src[i + 1] === "/") {
      while (i < src.length && src[i] !== "\n") i += 1;
    } else if (ch === "/" && src[i + 1] === "*") {
      let depth = 1;
      i += 2;
      while (i < src.length && depth > 0) {
        if (src[i] === "/" && src[i + 1] === "*") {
          depth += 1;
          i += 2;
        } else if (src[i] === "*" && src[i + 1] === "/") {
          depth -= 1;
          i += 2;
        } else {
          if (src[i] === "\n") state.line += 1;
          i += 1;
        }
      }
    } else if (ch === '"') {
      const line = state.line;
      const { value, end } = readQuoted(src, i, state);
      tokens.push({ type: "str", value, line });
      i = end;
    } else if (ch === "'") {
      i = skipQuote(src, i);
    } else if (IDENT_START.test(ch)) {
      let j = i;
      while (j < src.length && IDENT_PART.test(src[j])) j += 1;
      const word = src.slice(i, j);
      const line = state.line;
      if (RAW_PREFIXES.has(word) && (src[j] === '"' || src[j] === "#")) {
        const raw = readRaw(src, j, state);
        if (raw) {
          tokens.push({ type: "str", value: raw.value, line });
          i = raw.end;
          continue;
        }
      }
      if (PLAIN_PREFIXES.has(word) && src[j] === '"') {
        const { value, end } = readQuoted(src, j, state);
        tokens.push({ type: "str", value, line });
        i = end;
        continue;
      }
      tokens.push({ type: "ident", value: word, line });
      i = j;
    } else if (/[0-9]/.test(ch)) {
      while (
        i < src.length &&
        /[0-9A-Za-z_.]/.test(src[i]) &&
        !(src[i] === "." && src[i + 1] === ".")
      ) {
        i += 1;
      }
    } else {
      tokens.push({ type: "punct", value: ch, line: state.line });
      i += 1;
    }
  }
  return tokens;
}

/** `'x'`、`'\n'`、`'中'` 是字符字面量，整个跳过；`'a` 是生命周期，只跳过引号。 */
function skipQuote(src, i) {
  if (src[i + 1] === "\\") {
    const close = src.indexOf("'", i + 3);
    return close < 0 ? src.length : close + 1;
  }
  const cp = src.codePointAt(i + 1);
  if (cp === undefined) return i + 1;
  const width = cp > 0xffff ? 2 : 1;
  if (src[i + 1 + width] === "'") return i + 2 + width;
  return i + 1;
}

/** 从 `tokens[open]`（开括号）跳到配平的闭括号之后。 */
function skipGroup(tokens, open) {
  let depth = 0;
  for (let k = open; k < tokens.length; k += 1) {
    const tok = tokens[k];
    if (tok.type !== "punct") continue;
    if (OPENERS.has(tok.value)) depth += 1;
    else if (CLOSERS.has(tok.value)) {
      depth -= 1;
      if (depth === 0) return k + 1;
    }
  }
  return tokens.length;
}

/** `tokens[at]` 是 `#`：读出 `#[...]` / `#![...]`，返回 `{ end, inner, isCfgTest }`；不是属性返回 null。 */
function readAttribute(tokens, at) {
  let k = at + 1;
  const inner = tokens[k]?.value === "!";
  if (inner) k += 1;
  if (tokens[k]?.value !== "[") return null;
  const end = skipGroup(tokens, k);
  const body = tokens.slice(k + 1, end - 1);
  const isCfg = body[0]?.type === "ident" && body[0].value === "cfg";
  const words = body.filter((t) => t.type === "ident").map((t) => t.value);
  const isCfgTest = isCfg && words.includes("test") && !words.includes("not");
  return { end, inner, isCfgTest };
}

/** 跳过一个条目：到顶层 `;`，或到从顶层打开的 `{…}` 配平为止。 */
function skipItem(tokens, start) {
  let depth = 0;
  for (let k = start; k < tokens.length; k += 1) {
    const tok = tokens[k];
    if (tok.type !== "punct") continue;
    if (tok.value === ";" && depth === 0) return k + 1;
    if (OPENERS.has(tok.value)) depth += 1;
    else if (CLOSERS.has(tok.value)) {
      depth -= 1;
      if (depth === 0 && tok.value === "}") return k + 1;
      if (depth < 0) return k;
    }
  }
  return tokens.length;
}

/**
 * 扫一个文件：返回 `{ literals, keyCalls }`。
 * - literals：要检查的字符串字面量 `{ value, line }`（已去掉注释、cfg(test) 条目、日志宏）；
 * - keyCalls：`t("…")` 这类调用的第一个字面量参数 `{ value, line, fn }`。
 */
export function scanRust(src) {
  const tokens = tokenize(src);
  const literals = [];
  const keyCalls = [];
  let k = 0;
  while (k < tokens.length) {
    const tok = tokens[k];
    if (tok.type === "punct" && tok.value === "#") {
      const attr = readAttribute(tokens, k);
      if (attr?.isCfgTest) {
        if (attr.inner) return { literals: [], keyCalls: [] };
        let next = attr.end;
        // 同一条目上还可能叠着别的属性。
        while (tokens[next]?.value === "#") {
          const more = readAttribute(tokens, next);
          if (!more) break;
          next = more.end;
        }
        k = skipItem(tokens, next);
        continue;
      }
    }
    if (tok.type === "ident" && tokens[k + 1]?.value === "!" && LOG_MACROS.has(tok.value)) {
      const open = tokens[k + 2];
      if (open && OPENERS.has(open.value)) {
        k = skipGroup(tokens, k + 2);
        continue;
      }
    }
    if (tok.type === "ident" && KEY_FUNCTIONS.has(tok.value)) {
      let p = k + 1;
      const isMacro = tokens[p]?.value === "!";
      if (isMacro) p += 1;
      if (tokens[p]?.value === "(" && tokens[p + 1]?.type === "str") {
        keyCalls.push({ value: tokens[p + 1].value, line: tokens[p + 1].line, fn: tok.value });
      }
    }
    if (tok.type === "str") literals.push({ value: tok.value, line: tok.line });
    k += 1;
  }
  return { literals, keyCalls };
}
