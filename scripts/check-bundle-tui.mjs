/**
 * check-bundle --post（Windows）里「图形版安装包不带终端版」的检查（Q-296，0.4.6 起只出两种包：
 * 纯图形安装包、纯终端 zip）。拆成可单测的函数：
 *   1. 渲染后的 NSIS 内核 installer.nsi 里没有 stabledge-tui.exe、stabledge-host.exe，也没有
 *      随包 Windows Terminal（`wt\` 目录）；
 *   2. 本次没出 NSIS 时跳过并记一条说明；找不到或解析不了 installer.nsi 算失败。
 *   3. 反过来，命令行小程序 `bin\se.exe` 和旧名别名 `bin\stabledge.exe`（Q-316/318；见
 *      tui-dist-lib 的 CLI_INSTALL_DESTS）都必须在，而且都是控制台子系统
 *      （IDE 和终端靠它的 stdin / stdout；按 GUI 子系统编会拿不到控制台）。
 * 终端版的 `--version` 核对（versionIssue）留给纯终端 zip 的 check-tui-dist.mjs 用。
 * 这里只产出 issues / notes，由 check-bundle 决定 fail / info。
 */
import fs from "node:fs";
import path from "node:path";

import { parseInstalledFiles } from "./installer-shell-release.mjs";
import { CLI_INSTALL_DESTS } from "./tui-dist-lib.mjs";

export const TUI_EXE_NAME = "stabledge-tui.exe";
export const HOST_EXE_NAME = "stabledge-host.exe";
/** 随包 Windows Terminal 在安装目录里的子目录（与 tui-dist-lib 的 TERMINAL_ONLY_RESOURCES 目标一致）。 */
export const WT_DIR_PREFIX = "wt\\";
/** 图形版安装包里不该出现的终端版文件（安装后的相对路径，小写比较）。 */
export const TERMINAL_ONLY_EXES = Object.freeze([TUI_EXE_NAME, HOST_EXE_NAME]);
const VERSION_LINE = /^stabledge-tui (\S+)\s*$/m;
const BYTES_PER_MB = 1024 * 1024;
/** 问题里最多列出几项 wt 文件，免得几百行刷屏。 */
const MAX_LISTED = 5;

export function readTauriConfVersion(desktopRoot) {
  const conf = path.join(desktopRoot, "src-tauri", "tauri.conf.json");
  return JSON.parse(fs.readFileSync(conf, "utf8")).version;
}

/** `stabledge-tui X` → `X`；认不出返回 null。 */
export function parseTuiVersion(stdout) {
  return VERSION_LINE.exec(stdout ?? "")?.[1] ?? null;
}

/** `--version` 的运行结果（spawnSync 形状）有问题时返回原因，没问题返回 null。 */
export function versionIssue(result, expected) {
  if (result.error) return `运行 --version 失败：${result.error.message}`;
  if (result.status !== 0) return `--version 退出码 ${result.status}（应为 0）`;
  const got = parseTuiVersion(result.stdout);
  if (got === null) return `--version 输出认不出：${String(result.stdout).trim().slice(0, 80)}`;
  if (got !== expected) return `--version 是 ${got}，tauri.conf.json 是 ${expected}`;
  return null;
}

export function formatBytes(bytes) {
  return `${(bytes / BYTES_PER_MB).toFixed(1)} MB`;
}

/**
 * 安装清单（parseInstalledFiles 的结果）里的终端版文件：返回问题列表，没有就是空数组。
 * @param {{ dest: string, source: string }[]} files
 * @returns {string[]}
 */
export function terminalEntryIssues(files) {
  const dests = files.map((file) => file.dest.replaceAll("/", "\\").toLowerCase());
  const issues = TERMINAL_ONLY_EXES.filter((name) => dests.includes(name)).map(
    (name) => `图形版安装包不该带 ${name}（Q-296：终端版单独出 zip）`,
  );
  const wt = dests.filter((dest) => dest.startsWith(WT_DIR_PREFIX));
  if (wt.length > 0) {
    const shown = wt.slice(0, MAX_LISTED).join("、");
    const more = wt.length > MAX_LISTED ? ` 等 ${wt.length} 个` : "";
    issues.push(`图形版安装包不该带随包 Windows Terminal：${shown}${more}`);
  }
  return issues;
}

const MZ_MAGIC = 0x5a4d;
const PE_MAGIC = 0x00004550;
const PE_POINTER_OFFSET = 0x3c;
/** PE 签名 4 字节 + COFF 头 20 字节之后是可选头；Subsystem 在可选头第 68 字节（PE32 / PE32+ 相同）。 */
const OPTIONAL_HEADER_SKIP = 24;
const SUBSYSTEM_OFFSET = 68;
/** IMAGE_SUBSYSTEM_WINDOWS_CUI。 */
export const PE_SUBSYSTEM_CONSOLE = 3;
/** 读取 PE 头用的字节数（DOS 桩 + PE 头都在前几百字节）。 */
const PE_HEAD_BYTES = 4096;

/** PE 文件头里的 Subsystem；不是 PE 或头不完整时返回 null。 */
export function peSubsystem(buffer) {
  if (buffer.length < PE_POINTER_OFFSET + 4 || buffer.readUInt16LE(0) !== MZ_MAGIC) return null;
  const pe = buffer.readUInt32LE(PE_POINTER_OFFSET);
  const at = pe + OPTIONAL_HEADER_SKIP + SUBSYSTEM_OFFSET;
  if (at + 2 > buffer.length || buffer.readUInt32LE(pe) !== PE_MAGIC) return null;
  return buffer.readUInt16LE(at);
}

/**
 * 安装清单里的命令行小程序（主名和旧名别名逐个查）：缺了、读不了、不是控制台子系统都算问题。
 * @param {{ dest: string, source: string }[]} files
 * @param {(file: string) => Buffer} readHead 读源文件开头的若干字节
 * @param {readonly string[]} [dests] 要查的安装位置，默认 CLI_INSTALL_DESTS
 * @returns {string[]}
 */
export function cliEntryIssues(files, readHead, dests = CLI_INSTALL_DESTS) {
  return dests.flatMap((dest) => oneCliEntryIssues(files, readHead, dest));
}

function oneCliEntryIssues(files, readHead, dest) {
  const want = dest.toLowerCase();
  const entry = files.find((file) => file.dest.replaceAll("/", "\\").toLowerCase() === want);
  if (!entry) return [`图形版安装包缺 ${dest}（Q-316/318 命令行小程序）`];
  let head;
  try {
    head = readHead(entry.source);
  } catch (error) {
    return [`读不了 ${dest} 的源文件 ${entry.source}：${error.message}`];
  }
  const subsystem = peSubsystem(head);
  if (subsystem === PE_SUBSYSTEM_CONSOLE) return [];
  const got = subsystem === null ? "认不出的 PE 头" : `Subsystem=${subsystem}`;
  return [`${dest} 不是控制台程序（${got}，应为 ${PE_SUBSYSTEM_CONSOLE}）`];
}

function readPeHead(file) {
  const fd = fs.openSync(file, "r");
  try {
    const buffer = Buffer.alloc(PE_HEAD_BYTES);
    const read = fs.readSync(fd, buffer, 0, PE_HEAD_BYTES, 0);
    return buffer.subarray(0, read);
  } finally {
    fs.closeSync(fd);
  }
}

const DEFAULT_DEPS = Object.freeze({
  readFile: (file, encoding) => fs.readFileSync(file, encoding),
  exists: (file) => fs.existsSync(file),
  readHead: readPeHead,
});

/**
 * 核对 NSIS 内核不带终端版。`nsiPath` 为 null 时不查（本次没出 NSIS）。
 * @returns {{ issues: string[], notes: string[] }}
 */
export function checkNoTerminalInInstaller({ nsiPath }, deps = {}) {
  const { readFile, exists } = { ...DEFAULT_DEPS, ...deps };
  if (nsiPath === null) return { issues: [], notes: ["本次没出 NSIS，跳过终端版缺席核对"] };
  if (!exists(nsiPath)) {
    return { issues: [`没找到渲染后的 installer.nsi，无法核对终端版缺席：${nsiPath}`], notes: [] };
  }
  let files;
  try {
    files = parseInstalledFiles(readFile(nsiPath, "utf8"));
  } catch (error) {
    return { issues: [`解析 installer.nsi 失败：${error.message}`], notes: [] };
  }
  const issues = terminalEntryIssues(files);
  const notes =
    issues.length === 0
      ? [`NSIS 内核共 ${files.length} 个文件，没有 ${TERMINAL_ONLY_EXES.join(" / ")} 和 wt\\`]
      : [];
  return { issues, notes };
}

/**
 * 核对 NSIS 内核带了控制台子系统的 `bin\se.exe` 和旧名别名（Q-316/318）。`nsiPath` 为 null 时不查。
 * @returns {{ issues: string[], notes: string[] }}
 */
export function checkCliInInstaller({ nsiPath }, deps = {}) {
  const { readFile, exists, readHead } = { ...DEFAULT_DEPS, ...deps };
  if (nsiPath === null) return { issues: [], notes: ["本次没出 NSIS，跳过命令行小程序核对"] };
  if (!exists(nsiPath)) {
    return {
      issues: [`没找到渲染后的 installer.nsi，无法核对命令行小程序：${nsiPath}`],
      notes: [],
    };
  }
  let files;
  try {
    files = parseInstalledFiles(readFile(nsiPath, "utf8"));
  } catch (error) {
    return { issues: [`解析 installer.nsi 失败：${error.message}`], notes: [] };
  }
  const issues = cliEntryIssues(files, readHead);
  const notes = issues.length === 0 ? [`${CLI_INSTALL_DESTS.join("、")} 在包里，控制台子系统`] : [];
  return { issues, notes };
}
