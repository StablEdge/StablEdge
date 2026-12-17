// `check-host-spawn-no-window.mjs` 三端（Rust / Python / Node）共用的小工具：规则名、路径归一、
// 行号换算、源码空白化、调用实参截取。各端的源码解析与规则分别在 `-rust*.mjs` / `-python.mjs` /
// `-node.mjs` 里，白名单在 `-allowlist.mjs`。
export const POSIX_SEP = "/";
const WINDOWS_SEP = /\\/g;
const LEADING_DOT_SLASH = /^\.\//;
export const NEWLINE = "\n";
const CARRIAGE_RETURN = "\r";
export const LINE_BREAK = /\r?\n/;
const MASK = " ";
const OPENERS = "([{";
const CLOSERS = ")]}";
const ARGUMENT_SEPARATOR = ",";

export const LANG = Object.freeze({ RUST: "rust", PYTHON: "python", NODE: "node" });

export const RULE = Object.freeze({
  BARE_COMMAND: "command-without-no-window",
  LAUNCH_FLAGS: "appcontainer-launch-without-no-window-flags",
  DETACHING_FLAG: "detaching-creation-flag",
  RAW_LAUNCH: "raw-launch-without-hidden-window",
  SYSTEM_OPEN: "system-open-not-allowlisted",
  PYTHON_SPAWN: "python-spawn-without-no-window",
  PYTHON_SHELL_API: "python-shell-api-cannot-hide-window",
  NODE_SPAWN: "node-spawn-without-windows-hide",
  NODE_INDIRECT: "node-spawn-referenced-indirectly",
  WRAPPER_UNVERIFIED: "wrapper-unverified",
  EXEMPTION_STALE: "exemption-stale",
  ALLOWLIST_INVALID: "allowlist-invalid",
  MISSING_ROOT: "scan-root-missing",
});

export function toPosix(file) {
  return file.replace(WINDOWS_SEP, POSIX_SEP).replace(LEADING_DOT_SLASH, "");
}

export function isUnder(file, dir) {
  return file === dir || file.startsWith(`${dir}${POSIX_SEP}`);
}

export const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const count = (text, pattern) => [...text.matchAll(pattern)].length;

export function lineAt(text, offset) {
  let line = 1;
  for (let k = text.indexOf(NEWLINE); k >= 0 && k < offset; k = text.indexOf(NEWLINE, k + 1)) {
    line += 1;
  }
  return line;
}

/** 把 `[from, to)` 抹成空白，换行保留（行号与偏移不变）。 */
export function blank(chars, from, to) {
  for (let k = from; k < to && k < chars.length; k += 1) {
    if (chars[k] !== NEWLINE && chars[k] !== CARRIAGE_RETURN) chars[k] = MASK;
  }
}

/** `open` 是调用 `(` 的下标：返回括号里的文本（按 ()[]{} 配平，未闭合时取到文末）。 */
export function callArguments(code, open) {
  let depth = 0;
  for (let j = open; j < code.length; j += 1) {
    if (OPENERS.includes(code[j])) depth += 1;
    else if (CLOSERS.includes(code[j])) {
      depth -= 1;
      if (depth === 0) return code.slice(open + 1, j);
    }
  }
  return code.slice(open + 1);
}

/** 按顶层逗号拆实参，去掉首尾空白与空项。 */
export function splitArguments(text) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let j = 0; j < text.length; j += 1) {
    if (OPENERS.includes(text[j])) depth += 1;
    else if (CLOSERS.includes(text[j])) depth -= 1;
    else if (text[j] === ARGUMENT_SEPARATOR && depth === 0) {
      parts.push(text.slice(start, j));
      start = j + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.map((part) => part.trim()).filter((part) => part.length > 0);
}

/** 一条违规：`text` 取原文那一行（去首尾空白），便于对照。 */
export function violationAt(file, source, line, rule, suffix = "") {
  const text = (source.split(LINE_BREAK)[line - 1] ?? "").trim();
  return { file, line, rule, text: suffix ? `${text} ${suffix}` : text };
}

/** 路径各段里出现任一目录名即算命中（如 `tests` / `node_modules`）。 */
export function hasDirSegment(file, names) {
  return file
    .split(POSIX_SEP)
    .slice(0, -1)
    .some((segment) => names.has(segment));
}

export const baseName = (file) => file.slice(file.lastIndexOf(POSIX_SEP) + 1);
