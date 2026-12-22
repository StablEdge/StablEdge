#!/usr/bin/env node
/**
 * 发版强校验：安装包资源（`bundle.resources`）不得带 office-worker 的探针与测试文件（Q-16），
 * 随包的 ripgrep、便携 git、Node.js、Python 必须带齐许可文件。
 *
 * Tauri 2 的 resources 没有排除写法：目录映射把整个目录原样打包，glob 也不支持否定。所以
 * tauri.conf.json 对 office-worker 逐个列出运行时模块，只有 node_modules 整目录映射。本脚本用
 * tauri-resources.mjs 把每份配置的 resources 解析成「源文件 → 包内路径」，任一命中即失败：
 *   1. 源文件或包内路径落在 office-worker/probes/ 下，或 resources 的键本身指向 probes；
 *   2. 文件名以 .test.mjs / .test-helper.mjs 结尾，或是 office-worker 自己的
 *      test-fixtures.mjs、__snapshots__/ 下的文件（office-worker/node_modules 内部不按这条判）；
 *   3. 主配置 tauri.conf.json 没覆盖 worker.mjs 的静态 import 闭包（相对路径模块），或没把
 *      office-worker/node_modules/ 整目录映射到 office-worker/node_modules/。逐个列文件时新增
 *      模块漏列，装机后 worker 启动即 ERR_MODULE_NOT_FOUND，所以在这里一并拦。
 *   4. 某份配置把 src-tauri/resources/ripgrep/ 下的任何文件打进包，却没把 RIPGREP_LICENSE_FILES 列的
 *      许可文件一起打进去。ripgrep 按 MIT / Unlicense 双许可，MIT 要求分发时附带版权与许可声明；
 *      rg.exe 静态编入的 PCRE2 按 BSD 许可，同样要求随二进制附带声明。文件在磁盘上但没进包同样
 *      算缺。没带 ripgrep 的配置不要求。
 *   5. 便携 git、Node.js、Python 三个随包运行时同理（规则表 BUNDLED_LICENSE_RULES）。这三个目录不入库，
 *      打包前人工放入，许可文件是上游发行包自带的，这里防的是放入时漏掉或被删。目录里只有入库的
 *      占位说明 README.md 时不算带了运行时，不要求。
 * 扫描 src-tauri/ 与 scripts/ 下的 tauri.conf.json、tauri.*.conf.json（*.example 除外）。
 * 与构建渠道无关，任何渠道都执行；挂在 `npm run check:release` 链上。
 *
 * mac 分支专属（保护清单 §55）：在 darwin 上另把主配置与 tauri.macos.conf.json 按 tauri 的 JSON merge patch
 * 合并成 mac 实际打包的资源集，再按 BUNDLED_LICENSE_RULES 加 MACOS_BUNDLED_LICENSE_RULES 查一遍许可文件。
 * 其它平台（含 domode 的用例，不传 platform）行为不变。
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  GLOB_MARKER,
  findTauriConfigs,
  readResourceEntries,
  resolveResourceEntry,
  toPosix,
  trimSlashes,
} from "./tauri-resources.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_ROOT = path.resolve(__dirname, "..");

/** 检查名（日志前缀）。 */
export const CHECK_NAME = "check:release-resources";

export const TAURI_DIR_NAME = "src-tauri";
export const SCRIPTS_DIR_NAME = "scripts";
export const TAURI_MAIN_CONFIG_FILE_NAME = "tauri.conf.json";

export const OFFICE_WORKER_DIR_NAME = "office-worker";
export const OFFICE_WORKER_ENTRY = "worker.mjs";
export const NODE_MODULES_DIR_NAME = "node_modules";
/** 探针目录（相对仓库根，正斜杠）。 */
export const PROBES_DIR = `${OFFICE_WORKER_DIR_NAME}/probes`;
/** 测试文件后缀：任何资源都不得带。 */
export const TEST_FILE_SUFFIXES = Object.freeze([".test.mjs", ".test-helper.mjs"]);
/** office-worker 自有（node_modules 以外）的测试专用文件名与目录名。 */
export const OFFICE_WORKER_TEST_ONLY_NAMES = Object.freeze(["test-fixtures.mjs"]);
export const OFFICE_WORKER_TEST_ONLY_DIRS = Object.freeze(["__snapshots__"]);

/** 随包 ripgrep 的资源目录（相对仓库根，正斜杠）。 */
export const RIPGREP_RESOURCE_DIR = `${TAURI_DIR_NAME}/resources/ripgrep`;
/**
 * 随包 ripgrep 必须一起分发的许可文件。前三份是 ripgrep 上游仓库根目录的原文，文件名与上游一致；
 * LICENCE-PCRE2 是 rg.exe 静态编入的 PCRE2 的许可原文（上游文件名是 LICENCE，加后缀以免和
 * ripgrep 自己的许可文件混在一起）。
 */
export const RIPGREP_LICENSE_FILES = Object.freeze([
  "COPYING",
  "LICENSE-MIT",
  "UNLICENSE",
  "LICENCE-PCRE2",
]);

/** 随包运行时的资源目录（相对仓库根，正斜杠）。目录内容不入库，打包前人工放入上游发行包。 */
export const GIT_RESOURCE_DIR = `${TAURI_DIR_NAME}/resources/git`;
export const NODE_RESOURCE_DIR = `${TAURI_DIR_NAME}/resources/node`;
export const PYTHON_RESOURCE_DIR = `${TAURI_DIR_NAME}/resources/python`;
/** 各运行时上游发行包根目录自带的许可文件（Windows 版：MinGit zip、Node.js 官方 zip、CPython 安装器）。 */
export const GIT_LICENSE_FILES = Object.freeze(["LICENSE.txt"]);
export const NODE_LICENSE_FILES = Object.freeze(["LICENSE"]);
export const PYTHON_LICENSE_FILES = Object.freeze(["LICENSE.txt"]);
/** 运行时目录里入库的占位说明：只有它进包，说明运行时本身没放进来，不要求许可文件。 */
export const RUNTIME_PLACEHOLDER_FILES = Object.freeze(["README.md"]);

/**
 * 随包第三方内容的许可规则：某份配置把 dir 下除 placeholders 以外的任何文件打进包，就必须把
 * files 列的许可文件（相对 dir）一起打进包。name 写进报错。
 */
export const BUNDLED_LICENSE_RULES = Object.freeze([
  { name: "ripgrep", dir: RIPGREP_RESOURCE_DIR, files: RIPGREP_LICENSE_FILES, placeholders: [] },
  {
    name: "便携 git",
    dir: GIT_RESOURCE_DIR,
    files: GIT_LICENSE_FILES,
    placeholders: RUNTIME_PLACEHOLDER_FILES,
  },
  {
    name: "Node.js",
    dir: NODE_RESOURCE_DIR,
    files: NODE_LICENSE_FILES,
    placeholders: RUNTIME_PLACEHOLDER_FILES,
  },
  {
    name: "Python",
    dir: PYTHON_RESOURCE_DIR,
    files: PYTHON_LICENSE_FILES,
    placeholders: RUNTIME_PLACEHOLDER_FILES,
  },
]);

/**
 * macOS 布局（mac 分支专属，保护清单 §14 / §55）：tauri.macos.conf.json 把 Windows 的 `resources/ripgrep/` 置 null，
 * 改把 `resources/ripgrep-macos/`（官方 ripgrep 通用二进制，同样静态编入 PCRE2，`rg --version` 有 `+pcre2`）映射到
 * `ripgrep/`，所以 mac 包须带齐同一组许可文件。mac 的便携 git / Node.js / Python 仍用上面三个目录（覆盖配置
 * 没改它们的映射），沿用原规则；`resources/git-macos/` 只有本项目自写的 gitconfig，不是第三方内容，不设规则；
 * `resources/ffmpeg-macos/` 由 check-release-ffmpeg 的 darwin 分支查。
 */
export const MACOS_PLATFORM = "darwin";
export const TAURI_MACOS_CONFIG_FILE_NAME = "tauri.macos.conf.json";
export const MACOS_RIPGREP_RESOURCE_DIR = `${TAURI_DIR_NAME}/resources/ripgrep-macos`;
export const MACOS_BUNDLED_LICENSE_RULES = Object.freeze([
  {
    name: "ripgrep（macOS）",
    dir: MACOS_RIPGREP_RESOURCE_DIR,
    files: RIPGREP_LICENSE_FILES,
    placeholders: [],
  },
]);

/**
 * tauri 合并平台配置的方式（RFC 7396 JSON merge patch）：对象逐键递归，值为 null 删除该键，其它值直接替换。
 * @param {unknown} target
 * @param {unknown} patch
 * @returns {unknown}
 */
export function mergeTauriConfig(target, patch) {
  const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  if (!isObject(patch)) return patch;
  const out = isObject(target) ? { ...target } : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete out[key];
    else out[key] = mergeTauriConfig(out[key], value);
  }
  return out;
}

/** 违规类别（写进报错）。 */
export const REASON_PROBE = "探针（office-worker/probes）";
export const REASON_TEST = "测试文件";

/** 每条违规在报错里列出的样例文件数。 */
const SAMPLE_LIMIT = 3;
/** worker 模块里的相对路径 import / export from / 动态 import。 */
const RELATIVE_IMPORT_RE =
  /(?:import|export)\s[^;]*?from\s*["'](\.[^"']+)["']|import\s*\(\s*["'](\.[^"']+)["']|import\s+["'](\.[^"']+)["']/g;

const isUnder = (rel, dir) => rel === dir || rel.startsWith(`${dir}/`);
const endsWithTestSuffix = (name) => TEST_FILE_SUFFIXES.some((suffix) => name.endsWith(suffix));

/**
 * 单个已解析文件的违规类别；合规返回 null。
 * @param {string} sourceRel 源文件相对仓库根的路径（正斜杠）
 * @param {string} target 包内路径
 * @returns {string | null}
 */
export function forbiddenReason(sourceRel, target) {
  if (isUnder(sourceRel, PROBES_DIR) || `/${target}/`.includes(`/${PROBES_DIR}/`)) {
    return REASON_PROBE;
  }
  if (endsWithTestSuffix(path.posix.basename(sourceRel)) || endsWithTestSuffix(target)) {
    return REASON_TEST;
  }
  if (!isUnder(sourceRel, OFFICE_WORKER_DIR_NAME)) return null;
  const inner = sourceRel.slice(OFFICE_WORKER_DIR_NAME.length + 1);
  if (isUnder(inner, NODE_MODULES_DIR_NAME)) return null;
  const segments = inner.split("/");
  const testOnly =
    OFFICE_WORKER_TEST_ONLY_NAMES.includes(segments[segments.length - 1]) ||
    segments.some((seg) => OFFICE_WORKER_TEST_ONLY_DIRS.includes(seg));
  return testOnly ? REASON_TEST : null;
}

/** resources 的键本身就指向探针或测试文件（不依赖磁盘上有没有这些文件）。 */
function staticEntryReason(entry, desktopRoot, tauriDir) {
  const rel = toPosix(path.relative(desktopRoot, path.resolve(tauriDir, entry.source)));
  if (isUnder(rel, PROBES_DIR)) return REASON_PROBE;
  return endsWithTestSuffix(entry.source) ? REASON_TEST : null;
}

/**
 * worker.mjs 的静态 import 闭包（相对 office-worker 的正斜杠路径，只含磁盘上存在的模块）。
 * @param {string} workerDir
 * @returns {string[]}
 */
export function workerImportClosure(workerDir, entry = OFFICE_WORKER_ENTRY) {
  const seen = new Set();
  const queue = [entry];
  while (queue.length > 0) {
    const rel = queue.pop();
    const file = path.join(workerDir, rel);
    if (seen.has(rel) || !fs.existsSync(file)) continue;
    seen.add(rel);
    for (const match of fs.readFileSync(file, "utf-8").matchAll(RELATIVE_IMPORT_RE)) {
      const spec = match[1] ?? match[2] ?? match[3];
      queue.push(path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec)));
    }
  }
  return [...seen].sort();
}

/** 主配置的覆盖检查：worker 运行时模块一个不漏，node_modules 整目录映射。 */
function coverageIssues(entries, resolved, desktopRoot, tauriDir) {
  const issues = [];
  const targets = new Set(resolved.map((r) => r.target));
  const workerDir = path.join(desktopRoot, OFFICE_WORKER_DIR_NAME);
  const missing = workerImportClosure(workerDir).filter(
    (rel) => !targets.has(`${OFFICE_WORKER_DIR_NAME}/${rel}`),
  );
  if (missing.length > 0) {
    issues.push(`worker 运行时模块没列进 resources：${missing.join("、")}`);
  }
  const nodeModulesAbs = path.join(workerDir, NODE_MODULES_DIR_NAME);
  const nodeModulesTarget = `${OFFICE_WORKER_DIR_NAME}/${NODE_MODULES_DIR_NAME}`;
  const mapsNodeModules = entries.some(
    (e) =>
      e.target !== null &&
      !e.source.includes(GLOB_MARKER) &&
      path.resolve(tauriDir, e.source) === nodeModulesAbs &&
      trimSlashes(e.target) === nodeModulesTarget,
  );
  if (!mapsNodeModules) {
    issues.push(`缺少 "../${nodeModulesTarget}/": "${nodeModulesTarget}/" 映射`);
  }
  return issues;
}

/**
 * 一份配置带了某条规则的目录里的内容时，这条规则的全部许可文件必须一起进包；没带则不要求。
 * 只带了占位文件不算带了内容。
 */
function bundledLicenseIssues(resolved, desktopRoot, rules = BUNDLED_LICENSE_RULES) {
  const sources = new Set(resolved.map((r) => toPosix(path.relative(desktopRoot, r.source))));
  const issues = [];
  for (const rule of rules) {
    const placeholders = new Set(rule.placeholders.map((name) => `${rule.dir}/${name}`));
    const bundled = [...sources].some((rel) => isUnder(rel, rule.dir) && !placeholders.has(rel));
    if (!bundled) continue;
    const required = rule.files.map((name) => `${rule.dir}/${name}`);
    const missing = required.filter((rel) => !sources.has(rel));
    if (missing.length > 0) {
      issues.push(`带了 ${rule.name} 却没带它的许可文件：${missing.join("、")}`);
    }
  }
  return issues;
}

/** 一条 resources 解析出的违规，按类别汇总成报错行。 */
function resolvedIssues(label, entry, resolved, desktopRoot) {
  const byReason = new Map();
  for (const r of resolved) {
    const reason = forbiddenReason(toPosix(path.relative(desktopRoot, r.source)), r.target);
    if (reason !== null) byReason.set(reason, [...(byReason.get(reason) ?? []), r.target]);
  }
  return [...byReason].map(([reason, hits]) => {
    const sample = hits.slice(0, SAMPLE_LIMIT).join("、");
    return `${label} resources["${entry.source}"] 带进 ${hits.length} 个${reason}，如 ${sample}`;
  });
}

/** 一份配置的全部问题。 */
function configIssues(configPath, desktopRoot, tauriDir) {
  const label = toPosix(path.relative(desktopRoot, configPath));
  let config;
  try {
    config = JSON.parse(fs.readFileSync(configPath, "utf-8"));
  } catch (e) {
    return [`${label} 不是合法 JSON：${e instanceof Error ? e.message : String(e)}`];
  }
  const entries = readResourceEntries(config);
  const issues = [];
  const allResolved = [];
  for (const entry of entries) {
    const staticReason = staticEntryReason(entry, desktopRoot, tauriDir);
    if (staticReason !== null) {
      issues.push(`${label} resources["${entry.source}"] 指向${staticReason}`);
    }
    const resolved = resolveResourceEntry(entry, tauriDir);
    for (const r of resolved) allResolved.push(r);
    issues.push(...resolvedIssues(label, entry, resolved, desktopRoot));
  }
  for (const issue of bundledLicenseIssues(allResolved, desktopRoot)) {
    issues.push(`${label} ${issue}`);
  }
  if (path.resolve(configPath) === path.join(tauriDir, TAURI_MAIN_CONFIG_FILE_NAME)) {
    for (const issue of coverageIssues(entries, allResolved, desktopRoot, tauriDir)) {
      issues.push(`${label} ${issue}`);
    }
  }
  return issues;
}

/**
 * mac 分支专属：主配置合并 tauri.macos.conf.json 后（= mac 实际打包的资源）的许可文件问题。
 * 没有覆盖配置或读不了时返回空（主配置本身的问题已由逐份检查报出）。
 */
function macosMergedLicenseIssues(desktopRoot, tauriDir) {
  const mainPath = path.join(tauriDir, TAURI_MAIN_CONFIG_FILE_NAME);
  const overlayPath = path.join(tauriDir, TAURI_MACOS_CONFIG_FILE_NAME);
  if (!fs.existsSync(mainPath) || !fs.existsSync(overlayPath)) return [];
  let merged;
  try {
    merged = mergeTauriConfig(
      JSON.parse(fs.readFileSync(mainPath, "utf-8")),
      JSON.parse(fs.readFileSync(overlayPath, "utf-8")),
    );
  } catch {
    return [];
  }
  const resolved = readResourceEntries(merged).flatMap((entry) =>
    resolveResourceEntry(entry, tauriDir),
  );
  const label = `${TAURI_DIR_NAME}/${TAURI_MAIN_CONFIG_FILE_NAME} + ${TAURI_MACOS_CONFIG_FILE_NAME}（macOS 合并后）`;
  const rules = [...BUNDLED_LICENSE_RULES, ...MACOS_BUNDLED_LICENSE_RULES];
  return bundledLicenseIssues(resolved, desktopRoot, rules).map((issue) => `${label} ${issue}`);
}

/**
 * 执行检查；不直接退出进程，便于测试。
 * `platform` 缺省按 Windows（domode 的用例不传）；命令行入口传 `process.platform`，darwin 上加查 mac 合并配置。
 * @param {{ desktopRoot?: string; configDirs?: string[]; platform?: string }} [opts]
 * @returns {{ exitCode: number; lines: string[] }}
 */
export function runReleaseResourcesCheck({
  desktopRoot = DESKTOP_ROOT,
  configDirs,
  platform = "win32",
} = {}) {
  const tauriDir = path.join(desktopRoot, TAURI_DIR_NAME);
  const configs = findTauriConfigs(
    configDirs ?? [tauriDir, path.join(desktopRoot, SCRIPTS_DIR_NAME)],
  );
  const issues = [];
  if (!configs.includes(path.join(tauriDir, TAURI_MAIN_CONFIG_FILE_NAME))) {
    issues.push(`找不到主配置 ${TAURI_DIR_NAME}/${TAURI_MAIN_CONFIG_FILE_NAME}`);
  }
  for (const configPath of configs) issues.push(...configIssues(configPath, desktopRoot, tauriDir));
  if (platform === MACOS_PLATFORM) issues.push(...macosMergedLicenseIssues(desktopRoot, tauriDir));
  if (issues.length === 0) {
    return {
      exitCode: 0,
      lines: [
        `[${CHECK_NAME}] OK（${configs.length} 份配置，无探针与测试文件，worker 模块齐全，随包第三方许可文件齐全）`,
      ],
    };
  }
  return {
    exitCode: 1,
    lines: [
      `[${CHECK_NAME}] 安装包不得带 office-worker 探针与测试文件（Q-16），且须带齐 worker 运行时和随包第三方许可文件：`,
      ...issues.map((s) => `  - ${s}`),
    ],
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { exitCode, lines } = runReleaseResourcesCheck({ platform: process.platform });
  for (const line of lines) (exitCode === 0 ? console.log : console.error)(line);
  process.exit(exitCode);
}
