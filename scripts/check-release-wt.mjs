#!/usr/bin/env node
/**
 * 发版强校验：随包的 Windows Terminal 便携版必须是官方 zip 的原件，并且和构建记录对得上。
 * Q-296（0.4.6）起它只进纯终端 zip，不进图形版安装包。
 *
 *   1. src-tauri/resources/wt/ 下有 build-info.txt、SHA256SUMS、LICENSE、CASCADIA-LICENSE 和
 *      空的便携标记 .portable（WindowsTerminal.exe 同目录有它才进便携模式，否则会读写用户
 *      自己的 WT 配置）；
 *   2. SHA256SUMS 里每个文件都在、SHA-256 一致，且至少列了 wt.exe、WindowsTerminal.exe、
 *      OpenConsole.exe 和 zip 自带的第三方声明 NOTICE.html：换了文件却没更新清单会被拦下；
 *   3. 目录里没有清单和上面几份自带文件以外的东西：在仓库里直接运行过 WT 会留下 settings\，
 *      目录映射会把它原样打进安装包；
 *   4. build-info.txt 的版本对得上：source_url 指向 wt_version 那个 release，
 *      WindowsTerminal.exe 的版本资源里有 wt_binary_version；zip_sha256 是 64 位十六进制；
 *   5. tauri.conf.json 的 bundle.resources **不带** resources/wt/（图形版不带终端版），纯终端包的
 *      TERMINAL_ONLY_RESOURCES（tui-dist-lib.mjs）把它映射到 wt/；卸载钩子 uninstall-purge.nsh
 *      里删除用的目录名 STABLEDGE_BUNDLED_TERMINAL_DIR 仍与 wt/ 一致（卸载时清掉旧版本装的 wt\）。
 *
 * 这些 exe / dll 上是 Microsoft 的 Authenticode 签名，不重签：逐文件 SHA-256 等于官方 zip 里的
 * 原件就说明签名没被动过（bundler 只给验签不过的 exe / dll 补签，补签会改字节，这里会拦下）。
 * 与构建渠道无关，任何渠道都执行；挂在 `npm run check:release` 链上。
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { listFiles } from "./release-literals.mjs";
import { TERMINAL_ONLY_RESOURCES } from "./tui-dist-lib.mjs";
import { readDefines } from "./uninstall-purge-nsis.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_ROOT = path.resolve(__dirname, "..");

export const CHECK_NAME = "check:release-wt";
/** 相对仓库根的随包 WT 目录。 */
export const WT_RESOURCE_DIR = "src-tauri/resources/wt";
export const BUILD_INFO_FILE = "build-info.txt";
export const MANIFEST_FILE = "SHA256SUMS";
export const PORTABLE_MARKER = ".portable";
export const LICENSE_FILE = "LICENSE";
export const FONTS_LICENSE_FILE = "CASCADIA-LICENSE";
/** 不在官方 zip 里、由我们放进目录的文件（不进清单）。 */
export const OWN_FILES = Object.freeze([
  BUILD_INFO_FILE,
  MANIFEST_FILE,
  PORTABLE_MARKER,
  LICENSE_FILE,
  FONTS_LICENSE_FILE,
]);
/** 清单里必须有的官方文件。 */
export const REQUIRED_UPSTREAM_FILES = Object.freeze([
  "wt.exe",
  "WindowsTerminal.exe",
  "OpenConsole.exe",
  "NOTICE.html",
]);
/** 带版本资源、用来核对 wt_binary_version 的那个 exe。 */
export const VERSIONED_EXE = "WindowsTerminal.exe";
export const KEY_VERSION = "wt_version";
export const KEY_BINARY_VERSION = "wt_binary_version";
export const KEY_SOURCE_URL = "source_url";
export const KEY_ZIP_SHA = "zip_sha256";
export const TAURI_CONFIG = "src-tauri/tauri.conf.json";
export const RESOURCE_SOURCE = "resources/wt/";
export const RESOURCE_TARGET = "wt/";
export const UNINSTALL_NSH = "src-tauri/windows/uninstall-purge.nsh";
export const UNINSTALL_DIR_DEFINE = "STABLEDGE_BUNDLED_TERMINAL_DIR";

const KEY_VALUE_SEPARATOR = "=";
const COMMENT_PREFIX = "#";
const SHA256_RE = /^[0-9a-f]{64}$/;
/** sha256sum 的文本模式行：`<64 位十六进制><两个空格><相对路径>`。 */
const MANIFEST_LINE_RE = /^([0-9a-f]{64}) {2}(.+)$/;
/** 版本资源（VS_VERSIONINFO）里的字符串是 UTF-16LE。 */
const VERSION_RESOURCE_ENCODING = "utf16le";

/**
 * build-info.txt 的 `key=value` 行（`#` 开头是注释）。
 * @param {string} text
 * @returns {Map<string, string>}
 */
export function parseBuildInfo(text) {
  const values = new Map();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const at = line.indexOf(KEY_VALUE_SEPARATOR);
    if (line.startsWith(COMMENT_PREFIX) || at <= 0) continue;
    const key = line.slice(0, at).trim();
    if (!values.has(key)) values.set(key, line.slice(at + 1).trim());
  }
  return values;
}

/**
 * 解析 SHA256SUMS。返回清单与格式问题（重复路径、坏行、越出目录的路径都算问题）。
 * @param {string} text
 * @returns {{ entries: Map<string, string>; issues: string[] }}
 */
export function parseManifest(text) {
  const entries = new Map();
  const issues = [];
  text.split(/\r?\n/).forEach((line, index) => {
    if (line.trim() === "") return;
    const match = MANIFEST_LINE_RE.exec(line);
    if (!match) {
      issues.push(`${MANIFEST_FILE} 第 ${index + 1} 行格式不对`);
      return;
    }
    const [, sha, rel] = match;
    const normalized = path.posix.normalize(rel);
    if (normalized !== rel || rel.startsWith("../") || path.posix.isAbsolute(rel)) {
      issues.push(`${MANIFEST_FILE} 第 ${index + 1} 行路径不规范：${rel}`);
    } else if (entries.has(rel)) {
      issues.push(`${MANIFEST_FILE} 重复列了 ${rel}`);
    } else if (OWN_FILES.includes(rel)) {
      issues.push(`${MANIFEST_FILE} 不该列我们自己放的 ${rel}`);
    } else {
      entries.set(rel, sha);
    }
  });
  return { entries, issues };
}

/**
 * build-info.txt 自身的问题（不看磁盘）。
 * @param {Map<string, string>} info
 * @returns {string[]}
 */
export function buildInfoIssues(info) {
  const issues = [];
  const version = info.get(KEY_VERSION) ?? "";
  if (!version) issues.push(`${BUILD_INFO_FILE} 缺少 ${KEY_VERSION}`);
  if (!info.get(KEY_BINARY_VERSION)) issues.push(`${BUILD_INFO_FILE} 缺少 ${KEY_BINARY_VERSION}`);
  const url = info.get(KEY_SOURCE_URL) ?? "";
  if (version && !(url.includes(`/v${version}/`) && url.includes(`_${version}_`))) {
    issues.push(`${BUILD_INFO_FILE} 的 ${KEY_SOURCE_URL} 不是 ${KEY_VERSION}=${version} 的发布包`);
  }
  if (!SHA256_RE.test(info.get(KEY_ZIP_SHA) ?? "")) {
    issues.push(`${BUILD_INFO_FILE} 缺少 ${KEY_ZIP_SHA}`);
  }
  return issues;
}

/** exe 的版本资源里有没有这个版本字符串。 */
export function exeHasVersion(buf, version) {
  return version !== "" && buf.includes(Buffer.from(version, VERSION_RESOURCE_ENCODING));
}

/** tauri.conf.json 是否带了 wt 目录映射（Q-296 起应当不带）。 */
export function hasResourceMapping(config) {
  const resources = config?.bundle?.resources;
  if (!resources || Array.isArray(resources) || typeof resources !== "object") return false;
  return resources[RESOURCE_SOURCE] === RESOURCE_TARGET;
}

/** 卸载钩子删的目录名与包内目录名一致（`wt/` 去掉末尾斜杠）。 */
export function uninstallDirMatches(nshText) {
  return readDefines(nshText)[UNINSTALL_DIR_DEFINE] === RESOURCE_TARGET.replace(/\/+$/, "");
}

function sha256(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function manifestIssues(dir, entries) {
  const issues = [];
  for (const name of REQUIRED_UPSTREAM_FILES) {
    if (!entries.has(name)) issues.push(`${MANIFEST_FILE} 没列 ${name}`);
  }
  for (const [rel, expected] of entries) {
    const file = path.join(dir, rel);
    if (!fs.existsSync(file)) issues.push(`缺少 ${WT_RESOURCE_DIR}/${rel}`);
    else if (sha256(file) !== expected) issues.push(`${rel} 与 ${MANIFEST_FILE} 的 SHA-256 不一致`);
  }
  const known = new Set([...entries.keys(), ...OWN_FILES]);
  for (const rel of listFiles(dir)) {
    if (!known.has(rel))
      issues.push(`${WT_RESOURCE_DIR}/${rel} 不在 ${MANIFEST_FILE} 里（会被打进包）`);
  }
  return issues;
}

function versionIssues(dir, info) {
  const issues = buildInfoIssues(info);
  const exe = path.join(dir, VERSIONED_EXE);
  const binaryVersion = info.get(KEY_BINARY_VERSION) ?? "";
  if (binaryVersion && fs.existsSync(exe) && !exeHasVersion(fs.readFileSync(exe), binaryVersion)) {
    issues.push(`${VERSIONED_EXE} 的版本不是 ${KEY_BINARY_VERSION}=${binaryVersion}`);
  }
  return issues;
}

function configIssues(desktopRoot, terminalOnly) {
  const issues = [];
  try {
    const config = JSON.parse(fs.readFileSync(path.join(desktopRoot, TAURI_CONFIG), "utf-8"));
    if (hasResourceMapping(config)) {
      issues.push(
        `${TAURI_CONFIG} 不该带 "${RESOURCE_SOURCE}": "${RESOURCE_TARGET}" 映射（Q-296：图形版不带终端版）`,
      );
    }
  } catch (e) {
    issues.push(`读不了 ${TAURI_CONFIG}：${e instanceof Error ? e.message : String(e)}`);
  }
  if (terminalOnly[RESOURCE_SOURCE] !== RESOURCE_TARGET) {
    issues.push(
      `tui-dist-lib.mjs 的 TERMINAL_ONLY_RESOURCES 没把 "${RESOURCE_SOURCE}" 映射到 "${RESOURCE_TARGET}"（纯终端包会缺 WT）`,
    );
  }
  const nsh = path.join(desktopRoot, UNINSTALL_NSH);
  if (!fs.existsSync(nsh) || !uninstallDirMatches(fs.readFileSync(nsh, "utf-8"))) {
    issues.push(`${UNINSTALL_NSH} 的 ${UNINSTALL_DIR_DEFINE} 与包内目录 ${RESOURCE_TARGET} 不一致`);
  }
  return issues;
}

/**
 * 执行检查；不直接退出进程，便于测试。
 * @param {{ desktopRoot?: string, terminalOnly?: Record<string, string> }} [opts]
 * @returns {{ exitCode: number; lines: string[] }}
 */
export function runReleaseWtCheck({
  desktopRoot = DESKTOP_ROOT,
  terminalOnly = TERMINAL_ONLY_RESOURCES,
} = {}) {
  const dir = path.join(desktopRoot, WT_RESOURCE_DIR);
  const issues = [];
  for (const name of OWN_FILES) {
    if (!fs.existsSync(path.join(dir, name))) issues.push(`缺少 ${WT_RESOURCE_DIR}/${name}`);
  }
  const manifestPath = path.join(dir, MANIFEST_FILE);
  if (fs.existsSync(manifestPath)) {
    const { entries, issues: formatIssues } = parseManifest(fs.readFileSync(manifestPath, "utf-8"));
    issues.push(...formatIssues, ...manifestIssues(dir, entries));
  }
  const buildInfoPath = path.join(dir, BUILD_INFO_FILE);
  if (fs.existsSync(buildInfoPath)) {
    issues.push(...versionIssues(dir, parseBuildInfo(fs.readFileSync(buildInfoPath, "utf-8"))));
  }
  issues.push(...configIssues(desktopRoot, terminalOnly));
  if (issues.length === 0) {
    return { exitCode: 0, lines: [`[${CHECK_NAME}] OK（官方便携版原件，SHA 与清单一致）`] };
  }
  return {
    exitCode: 1,
    lines: [`[${CHECK_NAME}] 随包 Windows Terminal 不合规：`, ...issues.map((s) => `  - ${s}`)],
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { exitCode, lines } = runReleaseWtCheck();
  for (const line of lines) (exitCode === 0 ? console.log : console.error)(line);
  process.exit(exitCode);
}
