#!/usr/bin/env node
/**
 * 发版强校验：随包的 ffmpeg 必须是自编的 LGPL 精简版，并且和构建记录对得上。
 *
 *   1. src-tauri/resources/ffmpeg/ 下有 ffmpeg.exe、build-info.txt 和三份许可文件；
 *   2. ffmpeg.exe 的 SHA-256 等于 build-info.txt 里的 exe_sha256：换了二进制却没重跑
 *      scripts/ffmpeg/build-ffmpeg.sh 就会被拦下；
 *   3. build-info.txt（由编译脚本从 `ffmpeg -buildconf` 写入，本机工作目录换成 `<build-root>`）里不得出现
 *      --enable-gpl / --enable-nonfree / --enable-version3，且许可声明是 LGPL；
 *   4. tauri.conf.json 的 bundle.resources 把 resources/ffmpeg/ 映射到 ffmpeg/。
 *
 * 与构建渠道无关，任何渠道都执行；挂在 `npm run check:release` 链上。源码包上传到更新服务器
 * 是发版清单里的人工步骤，本脚本不管。
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_ROOT = path.resolve(__dirname, "..");

export const CHECK_NAME = "check:release-ffmpeg";
/** 相对仓库根的随包 ffmpeg 目录。 */
export const FFMPEG_RESOURCE_DIR = "src-tauri/resources/ffmpeg";
export const FFMPEG_EXE = "ffmpeg.exe";
export const BUILD_INFO_FILE = "build-info.txt";
export const LICENSE_FILES = Object.freeze([
  "COPYING.LGPLv2.1",
  "FFMPEG-LICENSE.md",
  "OPUS-COPYING",
]);
/** 出现任何一个都说明不再是 LGPL 版，不能分发。 */
export const FORBIDDEN_CONFIGURE_FLAGS = Object.freeze([
  "--enable-gpl",
  "--enable-nonfree",
  "--enable-version3",
]);
export const BUILD_INFO_SHA_KEY = "exe_sha256";
export const BUILD_INFO_LICENSE_KEY = "license";
export const LGPL_MARKER = "LGPL";
export const TAURI_CONFIG = "src-tauri/tauri.conf.json";
export const RESOURCE_SOURCE = "resources/ffmpeg/";
export const RESOURCE_TARGET = "ffmpeg/";

/**
 * macOS 布局（mac 分支专属，保护清单 §51）：通用二进制 `resources/ffmpeg-macos/ffmpeg` 由
 * scripts/ffmpeg/build-ffmpeg-macos.sh 生成；tauri.macos.conf.json 把 Windows 的 `resources/ffmpeg/` 置 null，
 * 改把 `resources/ffmpeg-macos/` 映射到 `ffmpeg/`（与 ripgrep-macos 同一做法）。
 */
export const MACOS_LAYOUT = Object.freeze({
  resourceDir: "src-tauri/resources/ffmpeg-macos",
  exe: "ffmpeg",
  overlayConfig: "src-tauri/tauri.macos.conf.json",
  source: "resources/ffmpeg-macos/",
});

const KEY_VALUE_SEPARATOR = "=";

/**
 * build-info.txt 开头的 `key=value` 行。
 * @param {string} text
 * @returns {Map<string, string>}
 */
export function parseBuildInfo(text) {
  const values = new Map();
  for (const line of text.split(/\r?\n/)) {
    const at = line.indexOf(KEY_VALUE_SEPARATOR);
    // 跳过分节标题和 `-buildconf` 里的 `--opt=value`。
    if (at <= 0 || line.trimStart().startsWith("-")) continue;
    const key = line.slice(0, at).trim();
    if (!values.has(key)) values.set(key, line.slice(at + 1).trim());
  }
  return values;
}

/**
 * 构建记录本身的问题（许可、SHA 字段）。
 * @param {string} text build-info.txt 全文
 * @returns {string[]}
 */
export function buildInfoIssues(text) {
  const issues = [];
  for (const flag of FORBIDDEN_CONFIGURE_FLAGS) {
    if (text.includes(flag)) issues.push(`构建配置里有 ${flag}，不能分发`);
  }
  const info = parseBuildInfo(text);
  if (!(info.get(BUILD_INFO_LICENSE_KEY) ?? "").includes(LGPL_MARKER)) {
    issues.push(`${BUILD_INFO_FILE} 没有声明 LGPL 许可`);
  }
  if (!/^[0-9a-f]{64}$/.test(info.get(BUILD_INFO_SHA_KEY) ?? "")) {
    issues.push(`${BUILD_INFO_FILE} 缺少 ${BUILD_INFO_SHA_KEY}`);
  }
  return issues;
}

/** tauri.conf.json 是否带了 ffmpeg 目录映射。 */
export function hasResourceMapping(config) {
  const resources = config?.bundle?.resources;
  if (!resources || Array.isArray(resources) || typeof resources !== "object") return false;
  return resources[RESOURCE_SOURCE] === RESOURCE_TARGET;
}

function sha256(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

/** tauri.macos.conf.json 是否去掉了 Windows 目录、改映射 mac 目录。 */
export function hasMacosResourceMapping(config) {
  const resources = config?.bundle?.resources;
  if (!resources || Array.isArray(resources) || typeof resources !== "object") return false;
  return resources[RESOURCE_SOURCE] === null && resources[MACOS_LAYOUT.source] === RESOURCE_TARGET;
}

/**
 * 执行检查；不直接退出进程，便于测试。
 * `platform` 缺省按 Windows 布局（domode 的用例不传）；命令行入口传 `process.platform`。
 * @param {{ desktopRoot?: string; platform?: string }} [opts]
 * @returns {{ exitCode: number; lines: string[] }}
 */
export function runReleaseFfmpegCheck({ desktopRoot = DESKTOP_ROOT, platform = "win32" } = {}) {
  const mac = platform === "darwin";
  const resourceDir = mac ? MACOS_LAYOUT.resourceDir : FFMPEG_RESOURCE_DIR;
  const exeName = mac ? MACOS_LAYOUT.exe : FFMPEG_EXE;
  const dir = path.join(desktopRoot, resourceDir);
  const issues = [];
  const exe = path.join(dir, exeName);
  const buildInfo = path.join(dir, BUILD_INFO_FILE);
  for (const name of [exeName, BUILD_INFO_FILE, ...LICENSE_FILES]) {
    if (!fs.existsSync(path.join(dir, name))) issues.push(`缺少 ${resourceDir}/${name}`);
  }
  if (fs.existsSync(buildInfo)) {
    const text = fs.readFileSync(buildInfo, "utf-8");
    issues.push(...buildInfoIssues(text));
    const expected = parseBuildInfo(text).get(BUILD_INFO_SHA_KEY);
    if (fs.existsSync(exe) && expected && sha256(exe) !== expected) {
      issues.push(
        `${exeName} 和 ${BUILD_INFO_FILE} 的 ${BUILD_INFO_SHA_KEY} 不一致，请用编译脚本重新生成`,
      );
    }
  }
  try {
    const config = JSON.parse(fs.readFileSync(path.join(desktopRoot, TAURI_CONFIG), "utf-8"));
    if (!hasResourceMapping(config)) {
      issues.push(`${TAURI_CONFIG} 缺少 "${RESOURCE_SOURCE}": "${RESOURCE_TARGET}" 映射`);
    }
  } catch (e) {
    issues.push(`读不了 ${TAURI_CONFIG}：${e instanceof Error ? e.message : String(e)}`);
  }
  if (mac) {
    try {
      const overlay = JSON.parse(
        fs.readFileSync(path.join(desktopRoot, MACOS_LAYOUT.overlayConfig), "utf-8"),
      );
      if (!hasMacosResourceMapping(overlay)) {
        issues.push(
          `${MACOS_LAYOUT.overlayConfig} 须把 "${RESOURCE_SOURCE}" 置 null、"${MACOS_LAYOUT.source}" 映射到 "${RESOURCE_TARGET}"`,
        );
      }
    } catch (e) {
      issues.push(
        `读不了 ${MACOS_LAYOUT.overlayConfig}：${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
  if (issues.length === 0) {
    return { exitCode: 0, lines: [`[${CHECK_NAME}] OK（LGPL 版，SHA 与构建记录一致）`] };
  }
  return {
    exitCode: 1,
    lines: [`[${CHECK_NAME}] 随包 ffmpeg 不合规：`, ...issues.map((s) => `  - ${s}`)],
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { exitCode, lines } = runReleaseFfmpegCheck({ platform: process.platform });
  for (const line of lines) (exitCode === 0 ? console.log : console.error)(line);
  process.exit(exitCode);
}
