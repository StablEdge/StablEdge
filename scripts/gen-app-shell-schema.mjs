#!/usr/bin/env node
/**
 * GUI 壳协议（docs/GUI壳协议.md）的 schema 生成与检查。
 *
 * 真相源是手写的 `docs/app-shell/app-shell-v1.source.json`；本脚本由它生成
 * `docs/app-shell/schema/app-shell-v1.schema.json`（转发器 `--print-schema` 用 `include_str!` 嵌入的就是它）
 * 和 `docs/GUI壳协议.md` 里 `generated:` 标记夹住的各段（示例壳源码也嵌进去）。
 *
 * - `node scripts/gen-app-shell-schema.mjs`：先自检真相源（关键字、例子），再写生成产物。
 * - `node scripts/gen-app-shell-schema.mjs --check`：自检 + 对代码核对 + 生成产物没有漂移，不写文件。
 *   对代码核对的内容见 `scripts/app-shell/consistency.mjs`。
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { checkAgainstCode, checkSource } from "./app-shell/consistency.mjs";
import { SECTION_NAMES, renderSections, schemaText } from "./app-shell/render.mjs";
import {
  SOURCE_PATHS as BRIDGE_SOURCE_PATHS,
  applySections,
  beginMarker,
  collect,
  diffLines,
  readSources,
} from "./gen-bridge-protocol-doc.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const PATHS = {
  source: "docs/app-shell/app-shell-v1.source.json",
  schema: "docs/app-shell/schema/app-shell-v1.schema.json",
  doc: "docs/GUI壳协议.md",
  example: "docs/examples/app_shell_min.py",
};
const RUST_SUFFIX = ".rs";
const TESTS_FILE_SUFFIX = "_tests.rs";
const CHECK_FLAG = "--check";
const TAG = "[app-shell]";
const EXIT_OK = 0;
const EXIT_FAILED = 1;

/** 宿主桥目录下（含子目录）所有非测试 Rust 源码里，有没有 `"<capability>"` 字面量。 */
export function capabilityDeclared(root, capability) {
  const needle = `"${capability}"`;
  const walk = (dir) =>
    fs.readdirSync(dir, { withFileTypes: true }).some((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return walk(full);
      const isSource = entry.name.endsWith(RUST_SUFFIX) && !entry.name.endsWith(TESTS_FILE_SUFFIX);
      if (!isSource) return false;
      return fs.readFileSync(full, "utf8").includes(needle);
    });
  const dir = path.join(root, BRIDGE_SOURCE_PATHS.protocolDir);
  return fs.existsSync(dir) && walk(dir);
}

/** 对代码核对要用的事实（见 `checkAgainstCode`）。 */
export function codeFacts(root, source) {
  const model = collect(readSources(root));
  const names = (items) => new Set(items.map((item) => item.value));
  const forwarderPath = path.join(root, source.forwarder.constants_file);
  return {
    limitsText: readText(root, source.limits.constants_file),
    methods: names(model.methods),
    events: names(model.events),
    codes: names(model.codes),
    frames: names(model.frames),
    protocolVersion: model.protocolVersion,
    capabilityDeclared: capabilityDeclared(root, source.capability),
    forwarderText: fs.existsSync(forwarderPath) ? fs.readFileSync(forwarderPath, "utf8") : null,
  };
}

function readText(root, rel) {
  const full = path.join(root, rel);
  return fs.existsSync(full) ? fs.readFileSync(full, "utf8") : null;
}

/** 生成产物的期望内容：`{schema, doc, missing, current, sections}`；文档不在时 `doc` 为 null。 */
export function expectedOutputs(root, source) {
  const example = readText(root, PATHS.example);
  if (example === null) throw new Error(`找不到示例壳 ${PATHS.example}`);
  const sections = renderSections(source, example);
  const doc = readText(root, PATHS.doc);
  if (doc === null) throw new Error(`找不到 ${PATHS.doc}`);
  return { schema: schemaText(source), doc, sections, ...applySections(doc, sections) };
}

function report(error, title, lines) {
  error(`${TAG} ${title}`);
  for (const line of lines) error(`  ${line}`);
}

/** 跑一次；返回进程退出码。`log` / `error` 便于测试截获输出。 */
export function run({ root = repo, check = false, log = console.log, error = console.error } = {}) {
  let source;
  let outputs;
  try {
    source = JSON.parse(fs.readFileSync(path.join(root, PATHS.source), "utf8"));
    outputs = expectedOutputs(root, source);
  } catch (failure) {
    error(`${TAG} ${failure.message}`);
    return EXIT_FAILED;
  }
  const problems = checkSource(source);
  if (outputs.missing.length > 0) {
    problems.push(`${PATHS.doc} 缺少生成标记：${outputs.missing.map(beginMarker).join("、")}`);
  }
  if (problems.length > 0) {
    report(error, `${PATHS.source} 有问题：`, problems);
    return EXIT_FAILED;
  }
  if (!check) {
    const schemaPath = path.join(root, PATHS.schema);
    fs.mkdirSync(path.dirname(schemaPath), { recursive: true });
    if (readText(root, PATHS.schema) !== outputs.schema) {
      fs.writeFileSync(schemaPath, outputs.schema, "utf8");
    }
    if (outputs.text !== outputs.doc) {
      fs.writeFileSync(path.join(root, PATHS.doc), outputs.text, "utf8");
    }
    log(`${TAG} 已更新 ${PATHS.schema} 和 ${PATHS.doc}（${SECTION_NAMES.length} 段）`);
    return EXIT_OK;
  }
  let failed = false;
  let codeProblems;
  try {
    codeProblems = checkAgainstCode(source, codeFacts(root, source));
  } catch (failure) {
    codeProblems = [failure.message];
  }
  if (codeProblems.length > 0) {
    report(error, "真相源与代码对不上：", codeProblems);
    failed = true;
  }
  if (readText(root, PATHS.schema) !== outputs.schema) {
    error(`${TAG} ${PATHS.schema} 不存在或与真相源不一致`);
    failed = true;
  }
  const stale = SECTION_NAMES.filter((name) => outputs.current[name] !== outputs.sections[name]);
  for (const name of stale) {
    const lines = diffLines(outputs.current[name], outputs.sections[name]);
    report(error, `${PATHS.doc} 的 ${name} 段与真相源不一致：`, lines);
    failed = true;
  }
  if (failed) {
    error(`${TAG} 运行 npm run codegen:app-shell 重新生成；对不上代码的改真相源或代码`);
    return EXIT_FAILED;
  }
  log(`${TAG} 真相源、生成产物与代码一致`);
  return EXIT_OK;
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  process.exit(run({ check: process.argv.slice(2).includes(CHECK_FLAG) }));
}
