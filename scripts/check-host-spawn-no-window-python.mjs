// Python 端规则（sidecar `python/app`、渠道连接器 `python/connector_app`、`plugin/` 下官方 Provider 的
// Python 运行时；测试、构建脚本与 `python/scripts` 不查）：
//   - `subprocess.Popen / run / call / check_call / check_output / getoutput / getstatusoutput`、
//     `asyncio.create_subprocess_exec / _shell`（含 `import x as y`、`from x import f as g` 别名）
//     的实参里必须有 `**no_window_kwargs()`（sidecar / connector 的统一 helper），或
//     `creationflags=` 的取值里有 `*NO_WINDOW*` 名字，或 `startupinfo=` 且本文件设了 `SW_HIDE`；
//   - `os.system` / `os.popen` 无法隐藏窗口，一律报；
//   - helper 必须在登记的模块里定义、且模块里出现 CREATE_NO_WINDOW，否则报 wrapper-unverified。
// 源码先抹掉注释与字符串内容（长度与换行不变），字面量里的 `subprocess.run(` 不会误报。
import { entriesFor, isFileExempt, isSiteExempt } from "./check-host-spawn-no-window-allowlist.mjs";
import {
  LANG,
  LINE_BREAK,
  RULE,
  baseName,
  blank,
  callArguments,
  escapeRegExp,
  hasDirSegment,
  isUnder,
  lineAt,
  splitArguments,
  toPosix,
  violationAt,
} from "./check-host-spawn-no-window-shared.mjs";

export const PYTHON_SCAN_ROOTS = Object.freeze(["python/app", "python/connector_app", "plugin"]);
export const PYTHON_EXTENSIONS = Object.freeze([".py"]);
export const PYTHON_HELPER = "no_window_kwargs";
/** 各包自己的 helper（连接器单独打包，不能 import sidecar 的模块）。 */
export const PYTHON_HELPER_MODULES = Object.freeze([
  { scope: "python/app", module: "python/app/process/no_window.py" },
  { scope: "python/connector_app", module: "python/connector_app/no_window.py" },
]);

const SPAWN_FUNCTIONS = Object.freeze({
  subprocess: Object.freeze([
    "Popen",
    "run",
    "call",
    "check_call",
    "check_output",
    "getoutput",
    "getstatusoutput",
  ]),
  asyncio: Object.freeze(["create_subprocess_exec", "create_subprocess_shell"]),
  "asyncio.subprocess": Object.freeze(["create_subprocess_exec", "create_subprocess_shell"]),
});
const SHELL_FUNCTIONS = Object.freeze({ os: Object.freeze(["system", "popen"]) });
const KNOWN_MODULES = Object.freeze([
  ...Object.keys(SPAWN_FUNCTIONS),
  ...Object.keys(SHELL_FUNCTIONS),
]);

const TEST_FILE_NAME = /^(?:test_\w*\.py|\w+_test\.py|conftest\.py)$/;
const TEST_DIRS = new Set(["tests", "testdata", "test-fixtures"]);

const QUOTES = "'\"";
const TRIPLE = 3;
const ESCAPE = "\\";
const COMMENT = "#";
const NEWLINE = "\n";
const IMPORT_STATEMENT = /^[ \t]*import[ \t]+([^\n]+)/gm;
const FROM_IMPORT = /^[ \t]*from[ \t]+([\w.]+)[ \t]+import[ \t]+(\([^)]*\)|[^\n]+)/gm;
const IMPORT_ITEM = /^([\w.]+)(?:\s+as\s+(\w+))?$/;
const IMPORT_PARENS = /[()]/g;
const HELPER_CALL = new RegExp(`\\b${PYTHON_HELPER}\\s*\\(`);
const HELPER_DEFINITION = new RegExp(`\\bdef\\s+${PYTHON_HELPER}\\b`);
const KWARGS_SPREAD = "**";
const CREATIONFLAGS = /^creationflags\s*=(?!=)([\s\S]*)$/;
const STARTUPINFO = /^startupinfo\s*=(?!=)/;
const NO_WINDOW_NAME = /\w*NO_WINDOW\w*/;
const CREATE_NO_WINDOW = /\bCREATE_NO_WINDOW\b/;
const SW_HIDE = /\bSW_HIDE\b/;

export function isPythonTestFile(file) {
  return TEST_FILE_NAME.test(baseName(file)) || hasDirSegment(file, TEST_DIRS);
}

export const definesPythonFunction = (code, name) =>
  new RegExp(`\\bdef\\s+${escapeRegExp(name)}\\b`).test(code);

/** 抹掉 `#` 注释与字符串（含三引号、任意前缀）内容，长度与换行不变。 */
export function maskPython(source) {
  const chars = source.split("");
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === COMMENT) {
      const end = source.indexOf(NEWLINE, i);
      const stop = end < 0 ? source.length : end;
      blank(chars, i, stop);
      i = stop;
      continue;
    }
    if (!QUOTES.includes(ch)) {
      i += 1;
      continue;
    }
    const quote = source.startsWith(ch.repeat(TRIPLE), i) ? ch.repeat(TRIPLE) : ch;
    let j = i + quote.length;
    while (j < source.length && !source.startsWith(quote, j)) {
      if (quote.length === 1 && source[j] === NEWLINE) break;
      j += source[j] === ESCAPE ? 2 : 1;
    }
    blank(chars, i + quote.length, j);
    i = source.startsWith(quote, j) ? j + quote.length : j;
  }
  return chars.join("");
}

const importItems = (text) =>
  text
    .replace(IMPORT_PARENS, " ")
    .split(",")
    .map((item) => IMPORT_ITEM.exec(item.trim()))
    .filter((item) => item !== null);

/** 本文件可用的模块别名（local → module）与直接导入的函数（local → { module, fn }）。 */
function importsOf(code) {
  const modules = new Map(KNOWN_MODULES.map((name) => [name, name]));
  const names = new Map();
  for (const statement of code.matchAll(IMPORT_STATEMENT)) {
    for (const [, name, alias] of importItems(statement[1])) {
      if (KNOWN_MODULES.includes(name)) modules.set(alias ?? name, name);
    }
  }
  for (const statement of code.matchAll(FROM_IMPORT)) {
    const from = statement[1];
    for (const [, name, alias] of importItems(statement[2])) {
      const local = alias ?? name;
      const nested = `${from}.${name}`;
      if (KNOWN_MODULES.includes(nested)) modules.set(local, nested);
      const functions = SPAWN_FUNCTIONS[from] ?? SHELL_FUNCTIONS[from] ?? [];
      if (functions.includes(name)) names.set(local, { module: from, fn: name });
    }
  }
  return { modules, names };
}

/** 调用点：`{ open, shell }`，open 是 `(` 的下标，shell 表示 os.system 这类无法隐藏的调用。 */
function callSites(code) {
  const { modules, names } = importsOf(code);
  const sites = [];
  const collect = (pattern, shell) => {
    for (const hit of code.matchAll(pattern)) {
      sites.push({ open: hit.index + hit[0].length - 1, offset: hit.index, shell });
    }
  };
  for (const [local, module] of modules) {
    const spawn = SPAWN_FUNCTIONS[module];
    const shell = SHELL_FUNCTIONS[module];
    const functions = spawn ?? shell;
    if (functions === undefined) continue;
    const pattern = `(?<![\\w.])${escapeRegExp(local)}\\s*\\.\\s*(?:${functions.join("|")})\\s*\\(`;
    collect(new RegExp(pattern, "g"), shell !== undefined);
  }
  for (const [local, target] of names) {
    const pattern = new RegExp(`(?<!\\bdef\\s+)(?<![\\w.])${escapeRegExp(local)}\\s*\\(`, "g");
    collect(pattern, SHELL_FUNCTIONS[target.module] !== undefined);
  }
  return sites.sort((a, b) => a.offset - b.offset);
}

/** 实参是否把窗口藏起来；返回 `"helper"`、`"flags"` 或 null。 */
function hiddenBy(argumentsText, code) {
  for (const part of splitArguments(argumentsText)) {
    if (part.startsWith(KWARGS_SPREAD) && HELPER_CALL.test(part)) return "helper";
    const flags = CREATIONFLAGS.exec(part);
    if (flags && NO_WINDOW_NAME.test(flags[1])) return "flags";
    if (STARTUPINFO.test(part) && SW_HIDE.test(code)) return "flags";
  }
  return null;
}

function verifyHelper(files, file) {
  const owner = PYTHON_HELPER_MODULES.find((helper) => isUnder(file, helper.scope));
  const module = owner?.module ?? `${file} (no ${PYTHON_HELPER} module for this package)`;
  const code = owner ? files.get(owner.module) : undefined;
  if (code !== undefined && HELPER_DEFINITION.test(code) && CREATE_NO_WINDOW.test(code)) return [];
  return [{ file: module, line: 0, rule: RULE.WRAPPER_UNVERIFIED, text: PYTHON_HELPER }];
}

/** `entries` 为 `{ file, source }`（`.py`）；返回 `{ violations, scanned }`。 */
export function pythonViolations(entries, allowlist) {
  const masked = new Map(entries.map((entry) => [toPosix(entry.file), maskPython(entry.source)]));
  const violations = [];
  const scanned = new Map();
  const helperUsers = new Set();
  for (const entry of entries) {
    const file = toPosix(entry.file);
    if (!PYTHON_SCAN_ROOTS.some((root) => isUnder(file, root)) || isPythonTestFile(file)) continue;
    const code = masked.get(file);
    const lines = entry.source.split(LINE_BREAK);
    const sites = callSites(code).map((site) => ({ ...site, line: lineAt(code, site.offset) }));
    scanned.set(file, { lang: LANG.PYTHON, code, siteTexts: sites.map((s) => lines[s.line - 1]) });
    const allowed = entriesFor(allowlist, LANG.PYTHON, file);
    if (isFileExempt(allowed)) continue;
    for (const site of sites) {
      if (isSiteExempt(allowed, lines[site.line - 1])) continue;
      if (site.shell) {
        violations.push(violationAt(file, entry.source, site.line, RULE.PYTHON_SHELL_API));
        continue;
      }
      const hidden = hiddenBy(callArguments(code, site.open), code);
      if (hidden === "helper") helperUsers.add(file);
      if (hidden === null) {
        violations.push(violationAt(file, entry.source, site.line, RULE.PYTHON_SPAWN));
      }
    }
  }
  const unverified = new Map();
  for (const file of helperUsers) {
    for (const item of verifyHelper(masked, file)) unverified.set(item.file, item);
  }
  violations.push(...unverified.values());
  return { violations, scanned };
}
