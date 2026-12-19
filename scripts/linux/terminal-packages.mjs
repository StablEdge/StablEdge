/**
 * 纯终端包怎么出的纯逻辑：这一次出不出、出哪几种、放在哪、叫什么，改包和包检查各带什么参数；
 * 还有两种改法（terminal-deb.mjs、terminal-rpm.mjs）共用的「改出来的和该留的逐项对一遍」。
 *
 * 纯终端包从刚打出来的图形包改出来：去掉只有桌面才用的那几处和图形主程序，加上另编的纯终端宿主和终端版客户端，
 * 换掉包名和依赖；辅助程序和内置运行时两种包是同一份。包型的期望值在 package-flavor.mjs。不碰文件系统、不起子进程。
 */
import path from "node:path";

import { CHECK_OPTION, PKG_KIND } from "./package-constants.mjs";
import { PKG_FLAVOR, flavorSpec, packageFileName } from "./package-flavor.mjs";

/**
 * 调用方用它点名这一次要出哪几种纯终端包：none（不出，不设、空也是它）、deb、rpm，或者 deb,rpm。
 * 别的值报错，不猜。图形包的两个包每次都出，不归它管。
 */
export const TERMINAL_PACKAGES_ENV = "STABLEDGE_LINUX_TERMINAL_PACKAGES";
export const TERMINAL_PACKAGES_NONE = "none";
const KIND_SEPARATOR = ",";
/** 纯终端包放在打包工具的 bundle 目录下的这个子目录里，不和图形包混在一起。 */
export const TERMINAL_BUNDLE_DIR = "terminal";
export const REPACK_SCRIPT = "scripts/linux/repack-terminal.mjs";
export const REPACK_OPTION = {
  DEB: "deb",
  RPM: "rpm",
  OUT_DIR: "out-dir",
  HOST: "host",
  TUI: "tui",
  HELP: "help",
};
const REPACK_KIND_OPTION = { [PKG_KIND.DEB]: REPACK_OPTION.DEB, [PKG_KIND.RPM]: REPACK_OPTION.RPM };
const CHECK_KIND_OPTION = { [PKG_KIND.DEB]: CHECK_OPTION.DEB, [PKG_KIND.RPM]: CHECK_OPTION.RPM };
const DIFFERENCE_LIMIT = 10;

export class TerminalPackagesError extends Error {
  constructor(message) {
    super(message);
    this.name = "TerminalPackagesError";
  }
}

/** 这一次要出的纯终端包的种类，按 deb、rpm 的顺序；不出就是空的。写得不对抛 TerminalPackagesError。 */
export function resolveTerminalPackages(env) {
  const raw = env[TERMINAL_PACKAGES_ENV];
  if (raw === undefined || raw === "" || raw === TERMINAL_PACKAGES_NONE) return [];
  const asked = raw.split(KIND_SEPARATOR);
  const known = Object.values(PKG_KIND);
  const valid = asked.every((kind) => known.includes(kind)) && new Set(asked).size === asked.length;
  if (!valid) {
    const choices = [TERMINAL_PACKAGES_NONE, ...known, known.join(KIND_SEPARATOR)].join("、");
    throw new TerminalPackagesError(
      `${TERMINAL_PACKAGES_ENV}=${JSON.stringify(raw)} 不认识；只认 ${choices}`,
    );
  }
  return known.filter((kind) => asked.includes(kind));
}

/** 纯终端包的位置：{ dir, deb, rpm }。bundleDir 是打包工具的 bundle 目录。 */
export function terminalArtifactPaths(bundleDir, version, revision) {
  const dir = path.join(bundleDir, TERMINAL_BUNDLE_DIR);
  const spec = flavorSpec(PKG_FLAVOR.TERMINAL);
  const file = (kind) => path.join(dir, packageFileName(spec, kind, version, revision));
  return { dir, [PKG_KIND.DEB]: file(PKG_KIND.DEB), [PKG_KIND.RPM]: file(PKG_KIND.RPM) };
}

/**
 * 改包脚本的参数。main 是图形包的位置 { deb, rpm }，terminal 是 terminalArtifactPaths 的结果，
 * programs 是另编的两个程序在磁盘上的位置 { host, tui }。
 */
export function repackArgs(kinds, main, terminal, programs) {
  return [
    REPACK_SCRIPT,
    `--${REPACK_OPTION.OUT_DIR}`,
    terminal.dir,
    `--${REPACK_OPTION.HOST}`,
    programs.host,
    `--${REPACK_OPTION.TUI}`,
    programs.tui,
    ...kinds.flatMap((kind) => [`--${REPACK_KIND_OPTION[kind]}`, main[kind]]),
  ];
}

/** 包检查按纯终端包的期望值查这几个包时的参数（接在 check-package.mjs 后面）。 */
export function terminalCheckArgs(kinds, terminal) {
  return [
    `--${CHECK_OPTION.FLAVOR}`,
    PKG_FLAVOR.TERMINAL,
    ...kinds.flatMap((kind) => [`--${CHECK_KIND_OPTION[kind]}`, terminal[kind]]),
  ];
}

/**
 * 改出来的包里的安装脚本和主包的是不是同一套（rpm 用；deb 的脚本在控制信息里，原样照抄）。expected、actual 是
 * { 标签: { body } }；正文结尾的空白不比（rpmbuild 会收掉）。返回不一致的说明。
 */
export function scriptDifferences(expected, actual) {
  const differences = [];
  for (const [tag, script] of Object.entries(expected)) {
    if ((actual[tag]?.body ?? "").trimEnd() !== script.body.trimEnd()) {
      differences.push(`脚本 ${tag} 的正文和主包的不一样`);
    }
  }
  for (const tag of Object.keys(actual)) {
    if (!Object.hasOwn(expected, tag)) differences.push(`多了脚本 ${tag}`);
  }
  return differences;
}

/**
 * 改出来的包里的条目是不是正好是该留的那些、一项不差。expected、actual 是带 path 的条目，describe(条目)
 * 把要比的各项（权限、属主、大小、内容的摘要）写成一句话。返回不一致的说明，最多 limit 条，再多只报总数。
 */
export function listingDifferences(expected, actual, describe, limit = DIFFERENCE_LIMIT) {
  const want = new Map(expected.map((entry) => [entry.path, describe(entry)]));
  const got = new Map(actual.map((entry) => [entry.path, describe(entry)]));
  const differences = [];
  for (const [entryPath, value] of want) {
    if (!got.has(entryPath)) differences.push(`少了 ${entryPath}`);
    else if (got.get(entryPath) !== value) {
      differences.push(`${entryPath}：应为 ${value}，实际 ${got.get(entryPath)}`);
    }
  }
  for (const entryPath of got.keys()) {
    if (!want.has(entryPath)) differences.push(`多了 ${entryPath}`);
  }
  if (actual.length !== got.size) differences.push("同一个路径出现了不止一次");
  const more = differences.length > limit ? [`……共 ${differences.length} 处`] : [];
  return [...differences.slice(0, limit), ...more];
}
