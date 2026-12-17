#!/usr/bin/env node
/**
 * 发版检查：仓库里随包的 Linux 版 ffmpeg（src-tauri/resources/linux/ffmpeg/）必须是
 * scripts/ffmpeg/build-ffmpeg-linux.sh 现在这一版编出来的 LGPL 精简版。
 *
 *   1. 目录下有 ffmpeg、build-info.txt 和三份许可文件；
 *   2. ffmpeg 的 SHA-256 等于 build-info.txt 里的 exe_sha256：换了二进制却没重跑编译脚本会被拦下；
 *   3. build-info.txt 里没有改变许可的开关，许可声明是 LGPL（判定和 Windows 那份共用）；
 *   4. build-info.txt 记的版本、源码校验值、组件清单和编译脚本现在写的一样：只改了脚本、
 *      没重新编，包里带的就还是旧的；
 *   5. ffmpeg 要求的 glibc 不高于包检查的上限（直接读文件，不信构建记录里写的）；
 *   6. tauri.linux.conf.json 把这个目录映射到 ffmpeg/。
 *
 * 只读仓库里的文件、不执行 ffmpeg，在哪个系统上都能跑。Windows 版的同类检查是
 * scripts/check-release-ffmpeg.mjs，这里复用它对构建记录的判定，不改它。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  BUILD_INFO_SHA_KEY,
  RESOURCE_TARGET,
  buildInfoIssues,
  parseBuildInfo,
} from "../check-release-ffmpeg.mjs";
import {
  CHECK_EXIT,
  FFMPEG_BUILD_INFO_FILE,
  FFMPEG_LICENSE_FILES,
  MAX_GLIBC_VERSION,
} from "./package-constants.mjs";
import { glibcFailure, neededSymbolVersions } from "./package-elf.mjs";

const DESKTOP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export const CHECK_NAME = "check:release-ffmpeg-linux";
/** 以下路径都相对仓库根。 */
export const LINUX_FFMPEG_DIR = "src-tauri/resources/linux/ffmpeg";
export const LINUX_FFMPEG_EXE = "ffmpeg";
export const BUILD_SCRIPT = "scripts/ffmpeg/build-ffmpeg-linux.sh";
export const TAURI_LINUX_CONFIG = "src-tauri/tauri.linux.conf.json";
/** 配置里的写法相对 src-tauri。 */
export const LINUX_RESOURCE_SOURCE = "resources/linux/ffmpeg/";

/** 构建记录里的字段 → 编译脚本里对应的常量。 */
const RECORDED_CONSTANTS = {
  ffmpeg_version: "FFMPEG_VERSION",
  ffmpeg_source_sha256: "FFMPEG_SHA256",
  opus_version: "OPUS_VERSION",
  opus_source_sha256: "OPUS_SHA256",
};
/** 编译脚本里决定「编进去什么」的清单；它们的值会原样出现在构建记录的 configure 行里。 */
const COMPONENT_LISTS = [
  "DEMUXERS",
  "PARSERS",
  "DECODERS",
  "ENCODERS",
  "MUXERS",
  "FILTERS",
  "PROTOCOLS",
];
const READONLY_LINE = /^readonly ([A-Z0-9_]+)="(.*)"$/;
const SHA256_ALGORITHM = "sha256";

/** 编译脚本里 `readonly 名字="值"` 这样的常量（名字 → 值）。 */
export function readonlyConstants(script) {
  const values = new Map();
  for (const line of script.split(/\r?\n/)) {
    const match = READONLY_LINE.exec(line);
    if (match) values.set(match[1], match[2]);
  }
  return values;
}

/** 构建记录和编译脚本对不上的地方。 */
export function staleBuildIssues(buildInfoText, scriptText) {
  const info = parseBuildInfo(buildInfoText);
  const constants = readonlyConstants(scriptText);
  const issues = [];
  for (const [key, name] of Object.entries(RECORDED_CONSTANTS)) {
    const wanted = constants.get(name);
    if (wanted === undefined) issues.push(`${BUILD_SCRIPT} 里找不到 ${name}`);
    else if (info.get(key) !== wanted) {
      const recorded = info.get(key) ?? "空";
      issues.push(`构建记录的 ${key} 是 ${recorded}，编译脚本里是 ${wanted}，要重新编`);
    }
  }
  for (const name of COMPONENT_LISTS) {
    const wanted = constants.get(name);
    if (wanted === undefined) issues.push(`${BUILD_SCRIPT} 里找不到 ${name}`);
    else if (!buildInfoText.includes(wanted)) {
      issues.push(`构建记录里的组件和编译脚本的 ${name} 不一样，要重新编`);
    }
  }
  return issues;
}

/** tauri.linux.conf.json 是否把 Linux 版的目录装到主程序找 ffmpeg 的位置。 */
export function hasLinuxResourceMapping(config) {
  return config?.bundle?.resources?.[LINUX_RESOURCE_SOURCE] === RESOURCE_TARGET;
}

function binaryIssues(exe, buildInfoText) {
  const data = fs.readFileSync(exe);
  const issues = [];
  const recorded = parseBuildInfo(buildInfoText).get(BUILD_INFO_SHA_KEY);
  const actual = crypto.createHash(SHA256_ALGORITHM).update(data).digest("hex");
  if (recorded && actual !== recorded) {
    const where = `${FFMPEG_BUILD_INFO_FILE} 的 ${BUILD_INFO_SHA_KEY}`;
    issues.push(`${LINUX_FFMPEG_EXE} 和 ${where} 不一致，请用编译脚本重新生成`);
  }
  try {
    const readAt = (offset, length) => data.subarray(offset, offset + length);
    const versions = neededSymbolVersions(readAt);
    const failure = glibcFailure(LINUX_FFMPEG_EXE, versions, MAX_GLIBC_VERSION);
    if (failure) issues.push(failure);
  } catch (err) {
    issues.push(`${LINUX_FFMPEG_EXE} 读不出要求的 glibc 版本：${err.message}`);
  }
  return issues;
}

function configIssues(desktopRoot) {
  try {
    const config = JSON.parse(fs.readFileSync(path.join(desktopRoot, TAURI_LINUX_CONFIG), "utf-8"));
    if (hasLinuxResourceMapping(config)) return [];
    return [`${TAURI_LINUX_CONFIG} 缺少 "${LINUX_RESOURCE_SOURCE}": "${RESOURCE_TARGET}" 映射`];
  } catch (err) {
    return [`读不了 ${TAURI_LINUX_CONFIG}：${err.message}`];
  }
}

/** 执行检查；不直接退出进程，便于测试。返回 { exitCode, lines }。 */
export function runLinuxFfmpegCheck({ desktopRoot = DESKTOP_ROOT } = {}) {
  const dir = path.join(desktopRoot, LINUX_FFMPEG_DIR);
  const exe = path.join(dir, LINUX_FFMPEG_EXE);
  const buildInfo = path.join(dir, FFMPEG_BUILD_INFO_FILE);
  const issues = [LINUX_FFMPEG_EXE, FFMPEG_BUILD_INFO_FILE, ...FFMPEG_LICENSE_FILES]
    .filter((name) => !fs.existsSync(path.join(dir, name)))
    .map((name) => `缺少 ${LINUX_FFMPEG_DIR}/${name}`);
  if (fs.existsSync(buildInfo)) {
    const text = fs.readFileSync(buildInfo, "utf-8");
    const script = fs.readFileSync(path.join(desktopRoot, BUILD_SCRIPT), "utf-8");
    issues.push(...buildInfoIssues(text), ...staleBuildIssues(text, script));
    if (fs.existsSync(exe)) issues.push(...binaryIssues(exe, text));
  }
  issues.push(...configIssues(desktopRoot));
  if (issues.length === 0) {
    const summary = `LGPL 版，和构建记录、编译脚本一致，glibc 不高于 ${MAX_GLIBC_VERSION}`;
    return { exitCode: CHECK_EXIT.OK, lines: [`[${CHECK_NAME}] OK（${summary}）`] };
  }
  const lines = issues.map((item) => `  - ${item}`);
  lines.unshift(`[${CHECK_NAME}] 随包的 Linux 版 ffmpeg 不合格：`);
  return { exitCode: CHECK_EXIT.FAILED, lines };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { exitCode, lines } = runLinuxFfmpegCheck();
  for (const line of lines) (exitCode === CHECK_EXIT.OK ? console.log : console.error)(line);
  process.exit(exitCode);
}
