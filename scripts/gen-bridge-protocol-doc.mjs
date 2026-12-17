#!/usr/bin/env node
/**
 * 桥协议公开文档 `docs/桥协议.md` 里能从代码得出的部分：版本行、方法表、事件表、错误码表、帧表、
 * 最小客户端示例。
 *
 * 来源（只读源码文本，不编译）：
 *   - `src-tauri/src/tui_bridge/protocol.rs`：`PROTOCOL_VERSION`、`MIN_CLIENT_PROTOCOL_VERSION`、
 *     `MAX_LINE_BYTES`，以及 `mod methods` / `mod events` / `mod codes` 里的常量和它们的 `///` 注释；
 *     错误码注释里以「处理：」开头的一行进「客户端怎么处理」一栏。这三个模块在 `protocol.rs` 里必须非空。
 *   - 同目录的 `protocol_<名>.rs`（不含 `*_tests.rs`）：按文件名排序，各自的 `mod methods` / `mod events` /
 *     `mod codes` 接在 `protocol.rs` 的条目后面；某个文件没有某个模块或模块是空的就跳过。线上名重复报错。
 *   - `src-tauri/src/tui_bridge/mod.rs`：`BRIDGE_FILE_VERSION`（桥文件格式版本）。
 *   - `tui/src/protocol.rs`：`mod frames`（参考客户端处理的 `stream` 帧类型）。
 *   - `docs/examples/bridge_minimal_client.py`：最小客户端示例，原样嵌进文档（两边不会走样）。
 *
 * 生成结果写进文档里成对的标记之间：`<!-- generated:<段名>:begin -->` … `<!-- generated:<段名>:end -->`，
 * 标记外的手写内容不动。
 *
 * 用法：
 *   node scripts/gen-bridge-protocol-doc.mjs           重新生成并写回文档
 *   node scripts/gen-bridge-protocol-doc.mjs --check   只核对：文档与代码对不上就打印差异并以 1 退出
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const DOC_PATH = "docs/桥协议.md";
export const SOURCE_PATHS = {
  protocol: "src-tauri/src/tui_bridge/protocol.rs",
  protocolDir: "src-tauri/src/tui_bridge",
  bridgeMod: "src-tauri/src/tui_bridge/mod.rs",
  clientProtocol: "tui/src/protocol.rs",
  example: "docs/examples/bridge_minimal_client.py",
};
/** 分文件的协议常量：`protocol_<名>.rs`，测试文件除外。 */
export const PROTOCOL_EXTRA_FILE = /^protocol_[a-z0-9_]+\.rs$/;
const TESTS_FILE_SUFFIX = "_tests.rs";
/** 文档来源注释里写的通配名。 */
const PROTOCOL_SOURCE_LABEL = "src-tauri/src/tui_bridge/protocol*.rs";
const PROTOCOL_MODULES = ["methods", "events", "codes"];
const CHECK_FLAG = "--check";
const DOC_COMMENT = "///";
const HANDLING_PREFIX = "处理：";
const BYTES_PER_MIB = 1024 * 1024;
const EXIT_OK = 0;
const EXIT_FAILED = 1;

/** 段名 → 生成函数；顺序即文档里出现的顺序。 */
export const SECTION_NAMES = [
  "bridge-version",
  "bridge-methods",
  "bridge-events",
  "bridge-errors",
  "bridge-frames",
  "bridge-example",
];

export const beginMarker = (name) => `<!-- generated:${name}:begin -->`;
export const endMarker = (name) => `<!-- generated:${name}:end -->`;

/** `mod <name> {` 的花括号内文；找不到返回 null。 */
export function rustModule(source, name) {
  const head = new RegExp(`\\bmod\\s+${name}\\s*\\{`).exec(source);
  if (!head) return null;
  let depth = 1;
  const start = head.index + head[0].length;
  for (let i = start; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    if (source[i] === "}") depth -= 1;
    if (depth === 0) return source.slice(start, i);
  }
  return null;
}

const STRING_CONST = /^pub(?:\([^)]*\))?\s+const\s+([A-Z0-9_]+)\s*:\s*&str\s*=\s*"([^"]*)"\s*;/;

/** 模块内文里的字符串常量：`[{name, value, doc: [注释行]}]`，注释是紧挨在常量上面的 `///` 行。 */
export function rustConsts(body) {
  const items = [];
  let doc = [];
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith(DOC_COMMENT)) {
      doc.push(line.slice(DOC_COMMENT.length).trim());
      continue;
    }
    if (line.startsWith("#[")) continue;
    const hit = STRING_CONST.exec(line);
    if (hit) items.push({ name: hit[1], value: hit[2], doc });
    doc = [];
  }
  return items;
}

/** 顶层 `const NAME: 类型 = 表达式;` 的表达式原文；找不到返回 null。 */
export function rustScalar(source, name) {
  const hit = new RegExp(`\\bconst\\s+${name}\\s*:[^=]+=\\s*([^;]+);`).exec(source);
  return hit ? hit[1].trim() : null;
}

/** `"1.0.0"` → `1.0.0`；`4 * 1024 * 1024` → 4194304；其余原样（数字转数字）。 */
export function scalarValue(raw) {
  if (raw === null) return null;
  const quoted = /^"([^"]*)"$/.exec(raw);
  if (quoted) return quoted[1];
  if (/^[\d_\s*]+$/.test(raw)) {
    return raw
      .split("*")
      .map((part) => Number(part.replace(/[_\s]/g, "")))
      .reduce((product, factor) => product * factor, 1);
  }
  return raw;
}

function required(value, what) {
  if (value === null || value === undefined || (Array.isArray(value) && value.length === 0)) {
    throw new Error(`没能从源码里解析出 ${what}`);
  }
  return value;
}

/** `protocol.rs` 的某个模块（必须非空）接上各分文件里的同名模块（可缺、可空）；线上名重复报错。 */
function mergedConsts(protocol, extras, mod, consts) {
  const items = [...consts(protocol, mod, SOURCE_PATHS.protocol)];
  const owner = new Map(items.map((item) => [item.value, SOURCE_PATHS.protocol]));
  for (const { file, source } of extras) {
    const body = rustModule(source, mod);
    if (body === null) continue;
    for (const item of rustConsts(body)) {
      if (owner.has(item.value)) {
        throw new Error(
          `mod ${mod} 的 "${item.value}" 在 ${owner.get(item.value)} 和 ${file} 里重复`,
        );
      }
      owner.set(item.value, file);
      items.push(item);
    }
  }
  return items;
}

/** 源码文本 → 生成文档要的数据。`protocolExtras`：`[{file, source}]`，已按文件名排好。 */
export function collect({ protocol, protocolExtras = [], bridgeMod, clientProtocol, example }) {
  const consts = (source, mod, file) =>
    required(
      rustConsts(required(rustModule(source, mod), `${file} 的 mod ${mod}`)),
      `${file} 的 mod ${mod} 常量`,
    );
  const scalar = (source, name, file) =>
    required(scalarValue(rustScalar(source, name)), `${file} 的 ${name}`);
  const [methods, events, codes] = PROTOCOL_MODULES.map((mod) =>
    mergedConsts(protocol, protocolExtras, mod, consts),
  );
  return {
    protocolVersion: scalar(protocol, "PROTOCOL_VERSION", SOURCE_PATHS.protocol),
    minClientVersion: scalar(protocol, "MIN_CLIENT_PROTOCOL_VERSION", SOURCE_PATHS.protocol),
    maxLineBytes: scalar(protocol, "MAX_LINE_BYTES", SOURCE_PATHS.protocol),
    bridgeFileVersion: scalar(bridgeMod, "BRIDGE_FILE_VERSION", SOURCE_PATHS.bridgeMod),
    methods,
    events,
    codes,
    frames: consts(clientProtocol, "frames", SOURCE_PATHS.clientProtocol),
    example: required(example?.replace(/\r\n/g, "\n").trimEnd() || null, SOURCE_PATHS.example),
  };
}

const cell = (text) => text.replace(/\|/g, "\\|");
const joinDoc = (lines) => cell(lines.join(""));

function table(header, rows) {
  const head = `| ${header.join(" | ")} |`;
  const rule = `|${header.map(() => "---").join("|")}|`;
  return [head, rule, ...rows.map((row) => `| ${row.join(" | ")} |`)];
}

function sourceNote(file) {
  return `<!-- 本段由 scripts/gen-bridge-protocol-doc.mjs 从 ${file} 生成，勿手改；改代码后运行该脚本 -->`;
}

/** 版本行格式固定：宿主单测 `tui_bridge/version_tests.rs` 按前缀读这两行。 */
export const VERSION_LINE_PREFIX = "- 当前协议版本（protocol_version）：";
export const MIN_VERSION_LINE_PREFIX = "- 最低客户端协议版本（min_client_protocol_version）：";

function renderVersion(model) {
  const mib = model.maxLineBytes / BYTES_PER_MIB;
  return [
    sourceNote(`${SOURCE_PATHS.protocol}、${SOURCE_PATHS.bridgeMod}`),
    `${VERSION_LINE_PREFIX}\`${model.protocolVersion}\``,
    `${MIN_VERSION_LINE_PREFIX}\`${model.minClientVersion}\``,
    `- 桥文件格式版本（\`tui-bridge.json\` 的 \`version\`，与协议版本无关）：\`${model.bridgeFileVersion}\``,
    `- 单行上限（\`MAX_LINE_BYTES\`）：\`${model.maxLineBytes}\` 字节（${mib} MiB）`,
  ];
}

function renderMethods(model) {
  const rows = model.methods.map((m) => [`\`${m.value}\``, joinDoc(m.doc)]);
  return [sourceNote(PROTOCOL_SOURCE_LABEL), "", ...table(["方法", "说明"], rows)];
}

function renderEvents(model) {
  const rows = model.events.map((e) => [`\`${e.value}\``, joinDoc(e.doc)]);
  return [sourceNote(PROTOCOL_SOURCE_LABEL), "", ...table(["事件", "说明"], rows)];
}

function renderErrors(model) {
  const rows = model.codes.map((c) => {
    const handling = c.doc.filter((line) => line.startsWith(HANDLING_PREFIX));
    const meaning = c.doc.filter((line) => !line.startsWith(HANDLING_PREFIX));
    const how = handling.map((line) => line.slice(HANDLING_PREFIX.length));
    return [`\`${c.value}\``, joinDoc(meaning), joinDoc(how)];
  });
  return [
    sourceNote(PROTOCOL_SOURCE_LABEL),
    "",
    ...table(["错误码", "含义", "客户端怎么处理"], rows),
  ];
}

function renderFrames(model) {
  const rows = model.frames.map((f) => [`\`${f.value}\``, joinDoc(f.doc)]);
  return [sourceNote(SOURCE_PATHS.clientProtocol), "", ...table(["`type`", "字段与含义"], rows)];
}

function renderExample(model) {
  return [sourceNote(SOURCE_PATHS.example), "", "```python", model.example, "```"];
}

const RENDERERS = {
  "bridge-version": renderVersion,
  "bridge-methods": renderMethods,
  "bridge-events": renderEvents,
  "bridge-errors": renderErrors,
  "bridge-frames": renderFrames,
  "bridge-example": renderExample,
};

/** 段名 → 生成的文本（不含标记）。 */
export function renderSections(model) {
  return Object.fromEntries(SECTION_NAMES.map((name) => [name, RENDERERS[name](model).join("\n")]));
}

/** 把各段换进文档；返回 `{text, missing, current}`，`current` 是文档里原来各段的内容。 */
export function applySections(doc, sections) {
  const eol = doc.includes("\r\n") ? "\r\n" : "\n";
  const normalized = doc.replace(/\r\n/g, "\n");
  const missing = [];
  const current = {};
  let text = normalized;
  for (const [name, body] of Object.entries(sections)) {
    const begin = beginMarker(name);
    const end = endMarker(name);
    const from = text.indexOf(begin);
    const to = text.indexOf(end);
    if (from < 0 || to < from) {
      missing.push(name);
      continue;
    }
    current[name] = text.slice(from + begin.length, to).replace(/^\n|\n$/g, "");
    text = `${text.slice(0, from + begin.length)}\n${body}\n${text.slice(to)}`;
  }
  return { text: text.replace(/\n/g, eol), missing, current };
}

/** 简单的行级差异：只在一边出现的行，`-` 是文档里现有的，`+` 是代码要求的。 */
export function diffLines(actual, expected) {
  const have = actual.split("\n");
  const want = expected.split("\n");
  const removed = have.filter((line) => !want.includes(line)).map((line) => `- ${line}`);
  const added = want.filter((line) => !have.includes(line)).map((line) => `+ ${line}`);
  const changed = [...removed, ...added];
  return changed.length > 0 ? changed : ["（行内容相同，顺序或空行不同）"];
}

/** 目录里的分文件协议源（相对路径，按文件名排序）。 */
export function protocolExtraFiles(root = repo) {
  const dir = path.join(root, SOURCE_PATHS.protocolDir);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => PROTOCOL_EXTRA_FILE.test(name) && !name.endsWith(TESTS_FILE_SUFFIX))
    .sort()
    .map((name) => `${SOURCE_PATHS.protocolDir}/${name}`);
}

export function readSources(root = repo) {
  const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
  return {
    protocol: read(SOURCE_PATHS.protocol),
    protocolExtras: protocolExtraFiles(root).map((file) => ({ file, source: read(file) })),
    bridgeMod: read(SOURCE_PATHS.bridgeMod),
    clientProtocol: read(SOURCE_PATHS.clientProtocol),
    example: read(SOURCE_PATHS.example),
  };
}

/** 跑一次；返回进程退出码。`log` / `error` 便于测试截获输出。 */
export function run({ root = repo, check = false, log = console.log, error = console.error } = {}) {
  let sections;
  try {
    sections = renderSections(collect(readSources(root)));
  } catch (failure) {
    error(`[bridge-doc] ${failure.message}`);
    return EXIT_FAILED;
  }
  const docPath = path.join(root, DOC_PATH);
  if (!fs.existsSync(docPath)) {
    error(`[bridge-doc] 找不到 ${DOC_PATH}`);
    return EXIT_FAILED;
  }
  const doc = fs.readFileSync(docPath, "utf8");
  const { text, missing, current } = applySections(doc, sections);
  if (missing.length > 0) {
    error(`[bridge-doc] ${DOC_PATH} 缺少生成标记：${missing.map(beginMarker).join("、")}`);
    return EXIT_FAILED;
  }
  if (!check) {
    if (text !== doc) fs.writeFileSync(docPath, text, "utf8");
    log(`[bridge-doc] 已更新 ${DOC_PATH}（${SECTION_NAMES.length} 段）`);
    return EXIT_OK;
  }
  const stale = SECTION_NAMES.filter((name) => current[name] !== sections[name]);
  if (stale.length === 0) {
    log(`[bridge-doc] ${DOC_PATH} 与代码一致`);
    return EXIT_OK;
  }
  for (const name of stale) {
    error(`[bridge-doc] ${DOC_PATH} 的 ${name} 段与代码不一致：`);
    for (const line of diffLines(current[name], sections[name])) error(`  ${line}`);
  }
  error("[bridge-doc] 运行 node scripts/gen-bridge-protocol-doc.mjs 重新生成");
  return EXIT_FAILED;
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  process.exit(run({ check: process.argv.slice(2).includes(CHECK_FLAG) }));
}
