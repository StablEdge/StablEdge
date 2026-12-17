// Node 端规则（宿主托管的 `office-worker`、`plugin/` 下官方 Provider 与 SDK / 模板的运行时、
// `python/app` 里随 sidecar 分发的 JS；scripts、构建配置、测试、e2e、一次性 probes 不查）：
//   - 从 `child_process` / `node:child_process` 导入的 `spawn / spawnSync / exec / execSync /
//     execFile / execFileSync / fork`（ESM 具名 / 默认 / 命名空间导入，`require` 与 `await import`
//     解构均认），每次调用的实参里必须有 `windowsHide: true`，或经统一 helper `withHiddenWindow(`；
//   - 这些函数只能直接调用：当值传走（`promisify(execFile)`、`{ spawn }`）后看不到选项，报
//     node-spawn-referenced-indirectly；
//   - helper 必须在登记的模块里定义且模块里写着 `windowsHide: true`，否则报 wrapper-unverified。
// 源码先抹掉注释、字符串、模板字符串与正则字面量内容（长度与换行不变）。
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
  toPosix,
  violationAt,
} from "./check-host-spawn-no-window-shared.mjs";

export const NODE_SCAN_ROOTS = Object.freeze(["office-worker", "plugin", "python/app"]);
export const NODE_EXTENSIONS = Object.freeze([".mjs", ".js", ".cjs", ".ts"]);
export const NODE_HELPER = "withHiddenWindow";
export const NODE_HELPER_MODULES = Object.freeze([
  { scope: "office-worker", module: "office-worker/child-process-options.mjs" },
]);
const SPAWN_FUNCTIONS = Object.freeze([
  "spawn",
  "spawnSync",
  "exec",
  "execSync",
  "execFile",
  "execFileSync",
  "fork",
]);

const TEST_FILE_NAME = /(?:\.(?:test|spec)(?:-helper)?\.[cm]?[jt]s|^test-fixtures\.[cm]?[jt]s)$/;
const TEST_DIRS = new Set(["tests", "test-fixtures", "__tests__", "testdata", "probes", "e2e"]);

const MODULE_SPEC = String.raw`["'](?:node:)?child_process["']`;
const ESM_PATTERN = String.raw`\bimport\s+([^;'"]*?)\s+from\s*${MODULE_SPEC}`;
const ESM_IMPORT = new RegExp(ESM_PATTERN, "g");
const BINDING = String.raw`\b(?:const|let|var)\s+(\{[^}]*\}|[\w$]+)\s*=\s*`;
const LOADER = String.raw`(?:require|await\s+import)\s*\(\s*${MODULE_SPEC}\s*\)`;
const REQUIRE_BIND = new RegExp(BINDING + LOADER, "g");
const NAMED_BLOCK = /\{([^}]*)\}/;
const NAMESPACE = /^\s*(?:\*\s+as\s+)?([\w$]+)\s*$/;
const DEFAULT_BEFORE_BLOCK = /^\s*([\w$]+)\s*,/;
const NAMED_ITEM = /^([\w$]+)(?:\s*(?:as|:)\s*([\w$]+))?$/;
const WINDOWS_HIDE_TRUE = /\bwindowsHide\s*:\s*true\b/;
const HELPER_CALL = new RegExp(String.raw`\b${NODE_HELPER}\s*\(`);

const SPAWN_ALTERNATION = SPAWN_FUNCTIONS.join("|");
const CALL_OR_VALUE = String.raw`(?![\w$])(?:\s*\()?`;
// `(?!\s*:)`：同名对象键（`{ spawn: x }`）不是对导入函数的引用。
const namedReference = (local) => {
  const pattern = String.raw`(?<!\bfunction\s*)(?<![\w$.])${local}(?![\w$])(?!\s*:)(?:\s*\()?`;
  return new RegExp(pattern, "g");
};
const namespaceReference = (local) => {
  const pattern = String.raw`(?<![\w$.])${local}\s*\.\s*(?:${SPAWN_ALTERNATION})${CALL_OR_VALUE}`;
  return new RegExp(pattern, "g");
};

const NEWLINE = "\n";
const ESCAPE = "\\";
const QUOTES = "'\"`";
/** 前一个非空白字符是这些时，`/` 开始的是正则字面量而不是除号。 */
const REGEX_PRECEDERS = "(,=:[!&|?{};+-*%<>~^";
const KEYWORDS_BEFORE_REGEX = Object.freeze([
  "return",
  "typeof",
  "instanceof",
  "in",
  "of",
  "new",
  "delete",
  "void",
  "throw",
  "case",
  "do",
  "else",
  "yield",
  "await",
]);
const REGEX_KEYWORDS = new RegExp(String.raw`\b(?:${KEYWORDS_BEFORE_REGEX.join("|")})\s*$`);
/** 判断关键字时只回看这么多字符（最长关键字加空白），避免每个 `/` 都回扫整份文件。 */
const KEYWORD_LOOKBEHIND = 16;

export function isNodeTestFile(file) {
  return TEST_FILE_NAME.test(baseName(file)) || hasDirSegment(file, TEST_DIRS);
}

export function definesNodeFunction(code, name) {
  const local = escapeRegExp(name);
  const pattern = String.raw`\b(?:function\s*\*?\s*${local}\b|(?:const|let|var)\s+${local}\s*=)`;
  return new RegExp(pattern).test(code);
}

function regexStarts(source, i) {
  let k = i - 1;
  while (k >= 0 && /\s/.test(source[k])) k -= 1;
  if (k < 0) return true;
  const tail = source.slice(Math.max(0, k + 1 - KEYWORD_LOOKBEHIND), k + 1);
  return REGEX_PRECEDERS.includes(source[k]) || REGEX_KEYWORDS.test(tail);
}

function literalEnd(source, start, close, stopAtNewline) {
  let j = start + 1;
  let inClass = false;
  while (j < source.length) {
    const ch = source[j];
    if (ch === ESCAPE) {
      j += 2;
      continue;
    }
    if (stopAtNewline && ch === NEWLINE) return j;
    if (close === "/" && ch === "[") inClass = true;
    else if (close === "/" && ch === "]") inClass = false;
    else if (ch === close && !inClass) return j;
    j += 1;
  }
  return source.length;
}

/** 抹掉注释、字符串、模板字符串（连同 `${}`）与正则字面量的内容，长度与换行不变。 */
export function maskJs(source) {
  const chars = source.split("");
  let i = 0;
  while (i < source.length) {
    if (source.startsWith("//", i) || source.startsWith("/*", i)) {
      const line = source.startsWith("//", i);
      const end = line ? source.indexOf(NEWLINE, i) : source.indexOf("*/", i + 2);
      const stop = end < 0 ? source.length : line ? end : end + 2;
      blank(chars, i, stop);
      i = stop;
      continue;
    }
    const ch = source[i];
    const isRegex = ch === "/" && regexStarts(source, i);
    if (QUOTES.includes(ch) || isRegex) {
      const close = literalEnd(source, i, ch, ch !== "`");
      blank(chars, i + 1, close);
      i = close + 1;
      continue;
    }
    i += 1;
  }
  return chars.join("");
}

function namedItems(block) {
  return block
    .split(",")
    .map((item) => NAMED_ITEM.exec(item.trim()))
    .filter((item) => item !== null && SPAWN_FUNCTIONS.includes(item[1]))
    .map(([, name, alias]) => alias ?? name);
}

/** 导入绑定：`{ names, namespaces, ranges }`；ranges 是导入语句本身的区间（不算引用）。 */
function bindingsOf(source, code) {
  const names = new Set();
  const namespaces = new Set();
  const ranges = [];
  const inCode = (hit) => code[hit.index] === source[hit.index];
  for (const hit of source.matchAll(ESM_IMPORT)) {
    if (!inCode(hit)) continue;
    ranges.push([hit.index, hit.index + hit[0].length]);
    const clause = hit[1];
    const block = NAMED_BLOCK.exec(clause);
    if (block) {
      namedItems(block[1]).forEach((name) => names.add(name));
      const head = DEFAULT_BEFORE_BLOCK.exec(clause.slice(0, block.index));
      if (head) namespaces.add(head[1]);
    } else {
      const namespace = NAMESPACE.exec(clause);
      if (namespace) namespaces.add(namespace[1]);
    }
  }
  for (const hit of source.matchAll(REQUIRE_BIND)) {
    if (!inCode(hit)) continue;
    ranges.push([hit.index, hit.index + hit[0].length]);
    const block = NAMED_BLOCK.exec(hit[1]);
    if (block) namedItems(block[1]).forEach((name) => names.add(name));
    else namespaces.add(hit[1]);
  }
  return { names, namespaces, ranges };
}

/** `{ offset, open }` 调用点（open 为 null 表示当值引用）。 */
function references(code, bindings) {
  const blanked = code.split("");
  for (const [from, to] of bindings.ranges) blank(blanked, from, to);
  const text = blanked.join("");
  const out = [];
  const collect = (pattern) => {
    for (const hit of text.matchAll(pattern)) {
      const call = hit[0].endsWith("(");
      out.push({ offset: hit.index, open: call ? hit.index + hit[0].length - 1 : null });
    }
  };
  for (const name of bindings.names) collect(namedReference(escapeRegExp(name)));
  for (const namespace of bindings.namespaces) {
    collect(namespaceReference(escapeRegExp(namespace)));
  }
  return out.sort((a, b) => a.offset - b.offset);
}

function verifyHelper(files, file) {
  const owner = NODE_HELPER_MODULES.find((helper) => isUnder(file, helper.scope));
  const module = owner?.module ?? `${file} (no ${NODE_HELPER} module for this package)`;
  const code = owner ? files.get(owner.module) : undefined;
  const ok = code !== undefined && definesNodeFunction(code, NODE_HELPER);
  if (ok && WINDOWS_HIDE_TRUE.test(code)) return [];
  return [{ file: module, line: 0, rule: RULE.WRAPPER_UNVERIFIED, text: NODE_HELPER }];
}

/** `entries` 为 `{ file, source }`（JS / TS）；返回 `{ violations, scanned }`。 */
export function nodeViolations(entries, allowlist) {
  const masked = new Map(entries.map((entry) => [toPosix(entry.file), maskJs(entry.source)]));
  const violations = [];
  const scanned = new Map();
  const helperUsers = new Set();
  for (const entry of entries) {
    const file = toPosix(entry.file);
    if (!NODE_SCAN_ROOTS.some((root) => isUnder(file, root)) || isNodeTestFile(file)) continue;
    const code = masked.get(file);
    const lines = entry.source.split(LINE_BREAK);
    const sites = references(code, bindingsOf(entry.source, code)).map((site) => ({
      ...site,
      line: lineAt(code, site.offset),
    }));
    scanned.set(file, { lang: LANG.NODE, code, siteTexts: sites.map((s) => lines[s.line - 1]) });
    const allowed = entriesFor(allowlist, LANG.NODE, file);
    if (isFileExempt(allowed)) continue;
    for (const site of sites) {
      if (isSiteExempt(allowed, lines[site.line - 1])) continue;
      if (site.open === null) {
        violations.push(violationAt(file, entry.source, site.line, RULE.NODE_INDIRECT));
        continue;
      }
      const args = callArguments(code, site.open);
      if (HELPER_CALL.test(args)) helperUsers.add(file);
      else if (!WINDOWS_HIDE_TRUE.test(args)) {
        violations.push(violationAt(file, entry.source, site.line, RULE.NODE_SPAWN));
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
