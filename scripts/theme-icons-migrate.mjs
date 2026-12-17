#!/usr/bin/env node
/**
 * 主题图标迁移脚本（方案 2.10，可反复跑）：
 *   1. 统计 src 下（src/shared/ui/icons/ 以外）所有从 "lucide-react" 导入的图标名，与
 *      src/shared/ui/icons/registered/*.ts 里已登记的名字合并，按首字母分段重写登记表；
 *   2. 把这些文件里的 "lucide-react" 模块名换成到 src/shared/ui/icons 的相对路径，组件名、
 *      别名（X as Y）、import type、vi.mock / importOriginal / 动态 import 的写法都不变。
 *
 * 换路径后单行 import 超过 prettier 的 printWidth 时，按 prettier 的写法拆成一行一个名字；
 * 已经是多行的 import 只换模块名（路径只会变长，prettier 不会把它合回一行）。
 *
 * 用法：node scripts/theme-icons-migrate.mjs [--check]
 *   --check：只报告还有哪些文件直连 lucide-react / 哪些图标没登记，不写文件，有问题时退出码 1。
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC_DIR = "src";
export const ICONS_DIR = "src/shared/ui/icons";
const REGISTERED_DIR = `${ICONS_DIR}/registered`;
const LUCIDE_MODULE = "lucide-react";
const PRINT_WIDTH = 100;
const INDENT = "  ";
const SOURCE_EXTS = [".ts", ".tsx"];
const SKIP_DIRS = new Set(["node_modules", "dist", "target", "generated"]);
/** 不是图标组件、但会从 lucide-react 导入的类型名；登记表只收组件。 */
const TYPE_ONLY_NAMES = new Set(["LucideIcon", "LucideProps", "IconNode"]);
/** 登记表按首字母分段，每段一个文件，保证单文件远低于 350 行。 */
export const REGISTRY_SEGMENTS = [
  { file: "iconsAC.ts", from: "A", to: "C" },
  { file: "iconsDL.ts", from: "D", to: "L" },
  { file: "iconsMR.ts", from: "M", to: "R" },
  { file: "iconsSZ.ts", from: "S", to: "Z" },
];
/** 自绘图标的登记表：手工维护，名字参与 codegen 与校验，但不进分段重写。 */
export const CUSTOM_REGISTRY_FILE = "iconsCustom.ts";
const REGISTRY_LINE_LIMIT = 350;
const REGISTERED_NAME_RE = /themedIcon\(\s*"([A-Za-z0-9]+)"/g;
const LUCIDE_LITERAL_RE = /(["'])lucide-react\1/g;
const IMPORT_DECL_RE = /import\s+(type\s+)?\{([^}]*)\}\s+from\s+(["'])lucide-react\3;?/g;
const SINGLE_LINE_IMPORT_RE = /^import (type )?\{ ([^}\n]*) \} from (["'])([^"'\n]+)\3;$/;

function walk(dir, out = []) {
  const abs = path.join(ROOT, dir);
  if (!fs.existsSync(abs)) return out;
  for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
    const relPath = `${dir}/${ent.name}`;
    if (ent.isDirectory()) {
      if (!SKIP_DIRS.has(ent.name)) walk(relPath, out);
    } else if (SOURCE_EXTS.some((ext) => ent.name.endsWith(ext))) {
      out.push(relPath);
    }
  }
  return out;
}

function isInsideIconsDir(relPath) {
  return relPath === ICONS_DIR || relPath.startsWith(`${ICONS_DIR}/`);
}

/**
 * 剥掉注释后再找导入，注释里提到 `lucide-react` 不算。按顺序扫一遍、认字符串，
 * 不能先删块注释：行注释里出现的 `api/*` 会被当成块注释开头，把后面的 import 一起吃掉。
 */
export function stripComments(text) {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      const end = text.indexOf("*/", i + 2);
      const stop = end === -1 ? text.length : end + 2;
      out += text.slice(i, stop).replace(/[^\n]/g, " ");
      i = stop;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      let j = i + 1;
      while (j < text.length && text[j] !== ch && !(ch !== "`" && text[j] === "\n")) {
        j += text[j] === "\\" ? 2 : 1;
      }
      out += text.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

export function importedIconNames(text) {
  const names = new Set();
  const code = stripComments(text);
  for (const match of code.matchAll(IMPORT_DECL_RE)) {
    const isTypeImport = Boolean(match[1]);
    for (const raw of match[2].split(",")) {
      const spec = raw.trim();
      if (!spec || isTypeImport || spec.startsWith("type ")) continue;
      const name = spec.split(/\s+as\s+/)[0].trim();
      if (!TYPE_ONLY_NAMES.has(name)) names.add(name);
    }
  }
  return names;
}

export function iconsModuleSpecifier(fromFile) {
  const relative = path.posix.relative(path.posix.dirname(fromFile), ICONS_DIR);
  return relative.startsWith(".") ? relative : `./${relative}`;
}

/** 单行 import 超宽时按 prettier 的形态拆开；其他行原样返回。 */
export function formatImportLine(line) {
  if (line.length <= PRINT_WIDTH) return line;
  const match = SINGLE_LINE_IMPORT_RE.exec(line);
  if (!match) return line;
  const [, typeKeyword = "", specs, quote, specifier] = match;
  const items = specs
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const body = items.map((item) => `${INDENT}${item},`).join("\n");
  return `import ${typeKeyword}{\n${body}\n} from ${quote}${specifier}${quote};`;
}

export function rewriteLucideImports(text, fromFile) {
  const specifier = iconsModuleSpecifier(fromFile);
  const replaced = text.replace(LUCIDE_LITERAL_RE, (_all, quote) => `${quote}${specifier}${quote}`);
  if (replaced === text) return text;
  return replaced
    .split("\n")
    .map((line) => (line.includes(specifier) ? formatImportLine(line) : line))
    .join("\n");
}

function hasLucideReference(text) {
  LUCIDE_LITERAL_RE.lastIndex = 0;
  return LUCIDE_LITERAL_RE.test(stripComments(text));
}

function readNamesFrom(files) {
  const names = new Set();
  for (const file of files) {
    const abs = path.join(ROOT, REGISTERED_DIR, file);
    if (!fs.existsSync(abs)) continue;
    for (const m of fs.readFileSync(abs, "utf-8").matchAll(REGISTERED_NAME_RE)) names.add(m[1]);
  }
  return names;
}

/** 全部已登记的图标名；`includeCustom: false` 时只算 lucide 分段登记表。 */
export function readRegisteredNames({ includeCustom = true } = {}) {
  const files = REGISTRY_SEGMENTS.map((seg) => seg.file);
  return readNamesFrom(includeCustom ? [...files, CUSTOM_REGISTRY_FILE] : files);
}

export function readCustomNames() {
  return readNamesFrom([CUSTOM_REGISTRY_FILE]);
}

function segmentOf(name) {
  const initial = name[0].toUpperCase();
  const seg = REGISTRY_SEGMENTS.find((s) => initial >= s.from && initial <= s.to);
  if (!seg) throw new Error(`图标名 ${name} 不落在任何登记分段里`);
  return seg;
}

function registryEntry(name) {
  const line = `export const ${name} = themedIcon("${name}", L.${name});`;
  if (line.length <= PRINT_WIDTH) return line;
  return `export const ${name} = themedIcon(\n${INDENT}"${name}",\n${INDENT}L.${name},\n);`;
}

export function renderRegistrySegment(seg, names) {
  const header = [
    `/**`,
    ` * 主题图标登记表（${seg.from}–${seg.to}）。每个 lucide 图标包一层 themedIcon 后同名导出，`,
    ` * 导出名即主题 manifest \`icons.byName\` 的键。新增图标先在这里登记（按字母序），`,
    ` * 或跑 \`node scripts/theme-icons-migrate.mjs\` 自动补登，再跑 \`npm run codegen:theme-icons\`。`,
    ` */`,
    `import * as L from "${LUCIDE_MODULE}";`,
    `import { themedIcon } from "../themedIcon";`,
    ``,
  ];
  return `${[...header, ...names.map(registryEntry)].join("\n")}\n`;
}

export function compareIconNames(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function writeRegistry(names) {
  const sorted = [...names].sort(compareIconNames);
  for (const seg of REGISTRY_SEGMENTS) {
    const segNames = sorted.filter((n) => segmentOf(n) === seg);
    const content = renderRegistrySegment(seg, segNames);
    const lines = content.split("\n").length;
    if (lines > REGISTRY_LINE_LIMIT) {
      throw new Error(
        `${seg.file} 将有 ${lines} 行，超过 ${REGISTRY_LINE_LIMIT}；调整 REGISTRY_SEGMENTS`,
      );
    }
    const abs = path.join(ROOT, REGISTERED_DIR, seg.file);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
}

function main() {
  const check = process.argv.includes("--check");
  const files = walk(SRC_DIR).filter((f) => !isInsideIconsDir(f));
  const registered = readRegisteredNames();
  const used = new Set(registered);
  const pending = [];
  for (const file of files) {
    const text = fs.readFileSync(path.join(ROOT, file), "utf-8");
    if (!hasLucideReference(text)) continue;
    for (const name of importedIconNames(text)) used.add(name);
    pending.push({ file, text });
  }
  const unregistered = [...used].filter((n) => !registered.has(n)).sort(compareIconNames);
  if (check) {
    for (const { file } of pending) console.error(`[theme-icons] 直连 lucide-react：${file}`);
    if (unregistered.length > 0) console.error(`[theme-icons] 未登记：${unregistered.join(", ")}`);
    process.exit(pending.length > 0 || unregistered.length > 0 ? 1 : 0);
  }
  const custom = readCustomNames();
  writeRegistry([...used].filter((n) => !custom.has(n)));
  for (const { file, text } of pending) {
    fs.writeFileSync(path.join(ROOT, file), rewriteLucideImports(text, file));
  }
  console.log(
    `[theme-icons] 登记 ${used.size} 个图标（新增 ${unregistered.length}），改写 ${pending.length} 个文件`,
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
