// 终端版多语言门禁（docs/tui/终端版多语言约定.md §5），接进 `npm run check:all`：
//
// 1. tui/src/**、src-tauri/src/tui_bridge/** 的 .rs 字符串字面量里不许出现中日韩字符
//    （含全角标点）。注释、*_tests.rs / tests.rs、tests/ 目录、#[cfg(test)] 条目、
//    tracing 日志宏里的不算。
// 2. 代码里用到的语言键必须在 zh-CN 和 en-US 都有：`t("…")` / `tf("…")` / `t!("…")` /
//    `render("…")` / `desc_text("…")` 的字面量参数，以及任何形如 `<命名空间>:<键>` 且命名空间
//    是现有语言包的字符串字面量（存键的常量、message_key 等）。复数键 `x` 认 `x_one` / `x_other`。
//    命名空间还得在 `tui/build.rs` 的 `NAMESPACES` 里（客户端只嵌入那几个）。
//
// 命令别名、斜杠命令说明同样走键，不设白名单。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { CJK, scanRust } from "./tui-i18n-scan.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const SCANNED_DIRS = ["tui/src", "src-tauri/src/tui_bridge"];
export const REQUIRED_LOCALES = ["zh-CN", "en-US"];
export const LOCALES_DIR = "src/i18n/locales";

const SOURCE_EXTENSION = ".rs";
const EXEMPT_FILE = /(^|_)tests\.rs$/;
const EXEMPT_DIR = "tests";
/** 完整键：`命名空间:键`，键是点分的 camelCase / 下划线段。 */
const FULL_KEY = /^([A-Za-z][\w-]*):([A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*)$/;
const PLURAL_SUFFIXES = ["_one", "_other"];
const SNIPPET_MAX = 60;
/** 嵌入清单：客户端只带这里列的命名空间，用了别的会在运行时回落成键名。 */
const BUILD_RS = "tui/build.rs";
const NAMESPACES_DECL = /const NAMESPACES:[^=]*=\s*\[([^\]]*)\]/;

export function isExemptPath(relative) {
  const parts = relative.split(/[\\/]/);
  return EXEMPT_FILE.test(parts[parts.length - 1]) || parts.slice(0, -1).includes(EXEMPT_DIR);
}

/** 读 `<locale>/<ns>.json`（扁平键）；返回 `{ [ns]: { [key]: text } }`。 */
export function loadLocale(root, locale) {
  const dir = path.join(root, LOCALES_DIR, locale);
  const out = {};
  if (!fs.existsSync(dir)) return out;
  for (const file of fs.readdirSync(dir)) {
    if (!file.endsWith(".json")) continue;
    out[file.replace(/\.json$/, "")] = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
  }
  return out;
}

/** 键在这一份语言包里有没有（含复数后缀）。 */
export function hasKey(bundle, ns, key) {
  const table = bundle[ns];
  if (!table) return false;
  if (typeof table[key] === "string") return true;
  return PLURAL_SUFFIXES.some((suffix) => typeof table[`${key}${suffix}`] === "string");
}

function snippet(value) {
  const flat = value.replace(/\s+/g, " ");
  return flat.length > SNIPPET_MAX ? `${flat.slice(0, SNIPPET_MAX)}…` : flat;
}

/**
 * 查一个文件的源码。`bundles` 为 `{ [locale]: { [ns]: table } }`；返回问题列表
 * `{ file, line, rule: "cjk" | "missing-key" | "bad-key", text }`。
 */
export function checkSource(source, file, bundles, embedded = null) {
  const { literals, keyCalls } = scanRust(source);
  const namespaces = new Set(Object.values(bundles).flatMap((b) => Object.keys(b)));
  const problems = [];
  const seenKeys = new Set();
  const checkKey = (value, line, strict) => {
    const match = FULL_KEY.exec(value);
    if (!match || !namespaces.has(match[1])) {
      if (strict) problems.push({ file, line, rule: "bad-key", text: value });
      return;
    }
    const id = `${line}:${value}`;
    if (seenKeys.has(id)) return;
    seenKeys.add(id);
    if (embedded && !embedded.includes(match[1])) {
      problems.push({ file, line, rule: "not-embedded", text: value });
      return;
    }
    const missing = REQUIRED_LOCALES.filter(
      (locale) => !hasKey(bundles[locale] ?? {}, match[1], match[2]),
    );
    if (missing.length > 0) {
      problems.push({ file, line, rule: "missing-key", text: `${value} (${missing.join(", ")})` });
    }
  };
  for (const literal of literals) {
    if (CJK.test(literal.value)) {
      problems.push({ file, line: literal.line, rule: "cjk", text: snippet(literal.value) });
    }
    // 只认「像键、且命名空间存在」的字面量；`agent:lite` 这类签名不受影响。
    if (FULL_KEY.test(literal.value) && literal.value.includes(".")) {
      checkKey(literal.value, literal.line, false);
    }
  }
  for (const call of keyCalls) checkKey(call.value, call.line, true);
  return problems;
}

function walk(dir, out) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (path.extname(entry.name) === SOURCE_EXTENSION) out.push(full);
  }
  return out;
}

export function scannedFiles(root = repo) {
  return SCANNED_DIRS.flatMap((dir) => walk(path.join(root, dir), [])).filter(
    (full) => !isExemptPath(path.relative(root, full)),
  );
}

/** `tui/build.rs` 里 `NAMESPACES` 列的命名空间（编译期嵌入的那几个）；读不到返回 null。 */
export function embeddedNamespaces(buildRs) {
  const match = NAMESPACES_DECL.exec(buildRs);
  if (!match) return null;
  return [...match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

export function checkRepo(root = repo) {
  const bundles = Object.fromEntries(REQUIRED_LOCALES.map((l) => [l, loadLocale(root, l)]));
  const buildRs = path.join(root, BUILD_RS);
  const embedded = fs.existsSync(buildRs)
    ? embeddedNamespaces(fs.readFileSync(buildRs, "utf8"))
    : null;
  return scannedFiles(root).flatMap((full) =>
    checkSource(
      fs.readFileSync(full, "utf8"),
      path.relative(root, full).replaceAll("\\", "/"),
      bundles,
      embedded,
    ),
  );
}

const RULE_TEXT = {
  cjk: "hard-coded CJK text; use t()/tf() with a tui.json key",
  "missing-key": "key missing in",
  "bad-key": "not a known <namespace>:<key>",
  "not-embedded": "namespace not listed in tui/build.rs NAMESPACES",
};

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const problems = checkRepo();
  if (problems.length > 0) {
    console.error(`check-tui-i18n: ${problems.length} problem(s)`);
    for (const p of problems) {
      console.error(`  ${p.file}:${p.line} [${p.rule}] ${RULE_TEXT[p.rule]}: ${p.text}`);
    }
    process.exit(1);
  }
  console.log(`check-tui-i18n: ${scannedFiles().length} files ok`);
}
