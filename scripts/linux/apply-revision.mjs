#!/usr/bin/env node
/**
 * 把修订号（src-tauri/linux/package-revision）落到两种包上。同一个版本要重新出包时只加修订号，
 * deb、rpm 必须带同一个。
 *
 *   node scripts/linux/apply-revision.mjs --tauri-config
 *     打印一段配置，出包时接在 tauri build 的 --config 后面：rpm 的 release 就是修订号。
 *
 *   node scripts/linux/apply-revision.mjs --deb <文件>
 *     打包工具对 deb 没有修订号配置，出包后用这一条补：只把控制信息里的 Version 改成
 *     「版本-修订号」，要装的文件不动；写成 <包名>_<版本>-<修订号>_<架构>.deb，去掉原来那个文件，
 *     最后一行打印新文件的路径。已经带着这个修订号的包再跑一遍不出错。
 *     必须排在 GPG 签名和更新签名之前：签名是对整个文件算的。
 *
 * 版本取 package.json，修订号只认文件，不接受命令行另给（和 check-package.mjs 同一个道理）。
 * 两样都得合 version-rule.mjs 的规则，不合就不出包、不检查、不登记（requiredRelease）。
 * package.json 的版本还得和版本号文件（src-tauri/linux/package-version）登记的一样，同样在
 * requiredRelease 里拦：合并主分支带进来的升号不会不声不响地变成包上的版本。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { debWithRevision } from "./deb-archive.mjs";
import {
  CHECK_EXIT,
  PACKAGE_REVISION_FILE,
  PACKAGE_VERSION_FILE,
  VERSION_SOURCE_FILE,
} from "./package-constants.mjs";
import { CheckError, readPackageVersionFile, readRevisionFile } from "./package-io.mjs";
import { PARTIAL_SUFFIX } from "./runtimes-constants.mjs";
import { REVISION_MAX, revisionProblem, versionProblem } from "./version-rule.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
// 官方版是 package.json，Me 是它自己的 tauri 配置（产品表的 versionFile）。
const VERSION_FILE = VERSION_SOURCE_FILE;
/** 版本号对不上时两种处理写在哪，报错里指过去；单测核这份文件真在仓库里。 */
export const VERSION_GATE_DOC = "docs/更新服务器上传说明-Linux.md";
const LOG_PREFIX = "[apply-revision]";
const OPTION = { DEB: "deb", TAURI_CONFIG: "tauri-config", HELP: "help" };
const USAGE = `用法：apply-revision.mjs --${OPTION.TAURI_CONFIG}
      apply-revision.mjs --${OPTION.DEB} <文件>`;

/** 仓库里登记的修订号；文件不在或内容不合规则都不能出包。 */
export function requiredRevision(repoRoot) {
  const revision = readRevisionFile(repoRoot);
  if (revision === null) {
    throw new CheckError(CHECK_EXIT.FAILED, `没有修订号文件 ${PACKAGE_REVISION_FILE}`);
  }
  if (revisionProblem(revision) !== null) {
    const wanted = `应为一个正整数（1～${REVISION_MAX}，不带前导 0）`;
    const problem = `${PACKAGE_REVISION_FILE} 的内容是 "${revision}"，${wanted}`;
    throw new CheckError(CHECK_EXIT.FAILED, problem);
  }
  return revision;
}

/**
 * 版本号的闸：package.json 的版本（repoVersion）必须和版本号文件登记的一样，不一样就不往下走。
 * 文件不在、内容不是三段数字，同样不往下走。
 */
function requireLockedVersion(repoRoot, repoVersion) {
  const locked = readPackageVersionFile(repoRoot);
  if (locked === null) {
    const what = `没有版本号文件 ${PACKAGE_VERSION_FILE}`;
    const wanted = `里面写一行 Linux 包要出的版本号（三段数字），和 ${VERSION_FILE} 的版本一致才能出包`;
    throw new CheckError(CHECK_EXIT.FAILED, `${what}：${wanted}`);
  }
  if (versionProblem(locked) !== null) {
    const wanted = "应为一行三段数字的版本号（如 0.4.5，每段不带前导 0）";
    const problem = `${PACKAGE_VERSION_FILE} 的内容是 ${JSON.stringify(locked)}，${wanted}`;
    throw new CheckError(CHECK_EXIT.FAILED, problem);
  }
  if (locked !== repoVersion) {
    const both = `${VERSION_FILE} 里的版本号是 ${JSON.stringify(repoVersion)}，${PACKAGE_VERSION_FILE} 登记的是 ${locked}，两个不一致`;
    const cause = `多半是合并主分支带进了升版本号的那一笔，这时在 Linux 分支上把那一笔提交撤回（git revert），不要手改 ${VERSION_FILE} 里的版本号`;
    const change = `Linux 包确实要换到新版本就改 ${PACKAGE_VERSION_FILE}，并把修订号（${PACKAGE_REVISION_FILE}）归 1`;
    const more = `两种处理的说明在 ${VERSION_GATE_DOC} 第 1 节`;
    throw new CheckError(CHECK_EXIT.FAILED, `${both}：${cause}；${change}。${more}`);
  }
}

/**
 * 这次要出、要查、要登记的 { version, revision }。版本默认取 package.json，包检查可以另给一个
 * （versionOverride）；不管哪来的都得合规则。出包、包检查、登记三处都从这里拿，拦的是同一条。
 * 版本号的闸看的是仓库本身（package.json 对版本号文件），另给了版本也照样过闸。
 */
export function requiredRelease(repoRoot, versionOverride = null) {
  const versionFile = path.join(repoRoot, VERSION_FILE);
  const repoVersion = JSON.parse(fs.readFileSync(versionFile, "utf-8")).version;
  const version = versionOverride ?? repoVersion;
  const problem = versionProblem(version);
  if (problem !== null) {
    const source = versionOverride === null ? `${VERSION_FILE} 里的` : "给的";
    const hint = `同一个版本重新出包只加修订号（${PACKAGE_REVISION_FILE}）`;
    throw new CheckError(CHECK_EXIT.FAILED, `${source}${problem}；${hint}`);
  }
  requireLockedVersion(repoRoot, repoVersion);
  return { version, revision: requiredRevision(repoRoot) };
}

/** 接在 tauri build --config 后面的配置：rpm 的 release 用修订号。 */
export function rpmReleaseConfig(revision) {
  return { bundle: { linux: { rpm: { release: revision } } } };
}

function writeAll(fd, buffer) {
  // 一次系统调用不保证写完（内核对单次写入有上限），没写完的接着写。
  let written = 0;
  while (written < buffer.length) written += fs.writeSync(fd, buffer, written);
}

/** 给 file 这个 deb 补上修订号，返回 { file: 新文件路径, version, changed }。 */
export function applyDebRevision(file, expectedVersion, revision) {
  const source = path.resolve(file);
  const result = debWithRevision(fs.readFileSync(source), expectedVersion, revision);
  const target = path.join(path.dirname(source), result.fileName);
  if (result.changed) {
    // 先写到旁边再改名：写到一半断掉，不会留下一个名字对、内容不全的包。
    const partial = `${target}${PARTIAL_SUFFIX}`;
    const fd = fs.openSync(partial, "w");
    try {
      for (const part of result.parts) writeAll(fd, part);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(partial, target);
  } else if (target !== source) {
    fs.renameSync(source, target);
  }
  // 没有修订号的那个文件留着的话，后面按 *.deb 找包会找到两个。
  if (result.changed && target !== source) fs.rmSync(source);
  return { file: target, version: result.version, changed: result.changed };
}

function parseCli(argv) {
  try {
    const { values } = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        [OPTION.DEB]: { type: "string" },
        [OPTION.TAURI_CONFIG]: { type: "boolean", default: false },
        [OPTION.HELP]: { type: "boolean", default: false },
      },
    });
    const chosen = [values[OPTION.DEB] !== undefined, values[OPTION.TAURI_CONFIG]];
    if (!values[OPTION.HELP] && chosen.filter(Boolean).length !== 1) {
      throw new Error(`--${OPTION.DEB} 和 --${OPTION.TAURI_CONFIG} 二选一`);
    }
    return values;
  } catch (err) {
    throw new CheckError(CHECK_EXIT.USAGE, err.message);
  }
}

function main() {
  const cli = parseCli(process.argv.slice(2));
  if (cli[OPTION.HELP]) {
    console.log(USAGE);
    return;
  }
  const { version, revision } = requiredRelease(REPO_ROOT);
  if (cli[OPTION.TAURI_CONFIG]) {
    console.log(JSON.stringify(rpmReleaseConfig(revision)));
    return;
  }
  let done;
  try {
    done = applyDebRevision(cli[OPTION.DEB], version, revision);
  } catch (err) {
    if (err instanceof CheckError) throw err;
    throw new CheckError(CHECK_EXIT.FAILED, `${cli[OPTION.DEB]}：${err.message}`);
  }
  const note = done.changed ? "已补上" : "本来就带着";
  console.error(`${LOG_PREFIX} 版本 ${done.version}（修订号 ${revision}，${note}）`);
  console.log(done.file);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (err) {
    if (!(err instanceof CheckError)) throw err;
    console.error(`${LOG_PREFIX} ${err.message}`);
    if (err.code === CHECK_EXIT.USAGE) console.error(USAGE);
    process.exitCode = err.code;
  }
}
