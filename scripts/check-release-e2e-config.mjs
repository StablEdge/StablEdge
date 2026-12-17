#!/usr/bin/env node
/**
 * 发版强校验：e2e 专用 Tauri 配置（放通内网测试服务器）不得进入正式包。
 *
 * 背景：e2e 构建（e2e/wdio.conf.mjs onPrepare）用
 * `tauri build --debug --no-bundle --config src-tauri/tauri.e2e.conf.json`
 * 给 CSP connect-src 与一条内联 capability 放通测试服务器 origin
 * （模板见 scripts/tauri.e2e.conf.json.example，真实文件已 gitignore）。
 * 这份配置只允许出现在 dev 渠道的 debug 构建里。本脚本是 `check:release` 的
 * 追加项，只做收紧，不替代 dev.json 存在即拦截等已有检查。
 *
 * 判定（任一命中即失败）：
 *   1. 静态引用：src-tauri/ 与 scripts/ 下的 tauri.conf.json、tauri.*.conf.json
 *      （*.example 与 e2e 配置文件本身除外）出现 e2e 配置文件名或 e2e capability 标识；
 *   2. 构建参数带了 e2e 配置，且满足下列任一。「带了」的识别信号（任一即算）：
 *      - process.argv 含 e2e 配置文件名（直接调用本脚本时）；
 *      - `TAURI_CONFIG`：tauri CLI 把合并后的 `--config` JSON 写入该变量并继承给
 *        beforeBuildCommand（内容是 JSON 而非文件名，靠 e2e capability 标识识别）；
 *      - `STABLEDGE_E2E_TAURI_CONFIG`：e2e/wdio.conf.mjs 带 e2e 配置构建时设置的标记。
 *      - 构建渠道（STABLEDGE_BUILD_CHANNEL）不是 dev（release / internal 都拦）；
 *      - 渠道值非法（拿不到可信渠道信号，按更严格处理）；
 *      - 不是 debug 构建（tauri 对 `--debug` 设置 TAURI_ENV_DEBUG=true；
 *        缺失即视为可分发的正式构建）。
 *   3. 构建环境带了 e2e 数据根覆盖变量 `STABLEDGE_E2E_DATA_DIR`（宿主见
 *      src-tauri/src/storage/data_root.rs），且渠道不是 dev / 渠道非法 / 不是 debug 构建。
 *      宿主在 release 构建里本就忽略该变量，这里再拦一道：从 e2e 环境里打正式包即失败。
 *   e2e 的 dev 渠道 debug 构建（未设渠道 + `--debug`）通过。
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { BUILD_CHANNEL, BuildChannelError, resolveBuildChannel } from "./release-channel.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_ROOT = path.resolve(__dirname, "..");

/** 检查名（日志前缀）。 */
export const CHECK_NAME = "check:release-e2e-config";

/** e2e 专用配置文件名、提交进仓库的模板名与目录。 */
export const E2E_TAURI_CONFIG_FILE_NAME = "tauri.e2e.conf.json";
export const E2E_TAURI_CONFIG_EXAMPLE_FILE_NAME = `${E2E_TAURI_CONFIG_FILE_NAME}.example`;
export const TAURI_DIR_NAME = "src-tauri";
export const SCRIPTS_DIR_NAME = "scripts";
/** e2e 配置相对仓库根的路径（正斜杠，供 `--config` 参数直接使用）。 */
export const E2E_TAURI_CONFIG_REL_PATH = `${TAURI_DIR_NAME}/${E2E_TAURI_CONFIG_FILE_NAME}`;

/** 引用识别用的文件名片段（不带扩展名，兼容 .json / .json5 写法）。 */
export const E2E_CONFIG_REFERENCE_MARKER = "tauri.e2e.conf";
/** e2e 内联 capability 的标识（与模板一致）。 */
export const E2E_CAPABILITY_IDENTIFIER = "e2e-test-server";
/** 模板中测试服务器主机的占位符。 */
export const TEST_SERVER_HOST_PLACEHOLDER = "<TEST_SERVER_HOST>";

/** tauri CLI 写入合并后 `--config` JSON 并继承给 beforeBuildCommand 的环境变量。 */
export const TAURI_CONFIG_ENV = "TAURI_CONFIG";
/** e2e/wdio.conf.mjs 带 e2e 配置构建时设置的标记变量（值为配置相对路径）。 */
export const E2E_TAURI_CONFIG_MARKER_ENV = "STABLEDGE_E2E_TAURI_CONFIG";
/** e2e 数据根覆盖变量（与宿主 `storage::data_root::E2E_DATA_DIR_ENV` 同名）。 */
export const E2E_DATA_DIR_ENV = "STABLEDGE_E2E_DATA_DIR";
/** tauri CLI 在 `--debug` 构建时为 hook 设置的环境变量及取值。 */
export const TAURI_DEBUG_ENV = "TAURI_ENV_DEBUG";
export const TAURI_DEBUG_ENV_TRUE = "true";

/** 主配置名与 tauri.*.conf.json 形态（.json / .json5）。 */
export const TAURI_MAIN_CONFIG_FILE_NAME = "tauri.conf.json";
const TAURI_EXTRA_CONFIG_RE = /^tauri\.[^.]+(\.[^.]+)*\.conf\.json5?$/;
const EXAMPLE_SUFFIX = ".example";

/** 文本是否引用了 e2e 配置（文件名片段或 capability 标识）。 */
export function referencesE2eConfig(text) {
  if (typeof text !== "string" || text === "") return false;
  return text.includes(E2E_CONFIG_REFERENCE_MARKER) || text.includes(E2E_CAPABILITY_IDENTIFIER);
}

/** 文件名是否为需要扫描的 tauri 配置（排除 example 与 e2e 配置本身）。 */
export function isScannedTauriConfigName(name) {
  if (name.endsWith(EXAMPLE_SUFFIX)) return false;
  if (name === E2E_TAURI_CONFIG_FILE_NAME) return false;
  return name === TAURI_MAIN_CONFIG_FILE_NAME || TAURI_EXTRA_CONFIG_RE.test(name);
}

/**
 * 在给定目录中找出引用了 e2e 配置的 tauri 配置文件。
 * @param {string[]} dirs
 * @returns {string[]} 命中的文件绝对路径
 */
export function findStaticE2eReferences(dirs) {
  const hits = [];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !isScannedTauriConfigName(entry.name)) continue;
      const file = path.join(dir, entry.name);
      if (referencesE2eConfig(fs.readFileSync(file, "utf-8"))) hits.push(file);
    }
  }
  return hits;
}

/**
 * 当前构建参数是否带了 e2e 配置。
 * @param {{ argv: string[]; env: Record<string, string | undefined> }} opts
 */
export function buildUsesE2eConfig({ argv, env }) {
  if (argv.some((arg) => referencesE2eConfig(arg))) return true;
  const marker = env[E2E_TAURI_CONFIG_MARKER_ENV];
  if (marker !== undefined && marker.trim() !== "") return true;
  return referencesE2eConfig(env[TAURI_CONFIG_ENV]);
}

/** 构建环境是否带了 e2e 数据根覆盖变量（空串不算）。 */
export function buildCarriesE2eDataDir(env) {
  const value = env[E2E_DATA_DIR_ENV];
  return value !== undefined && value.trim() !== "";
}

/**
 * 带 e2e 专用信号的构建只允许是 dev 渠道的 debug 构建；返回违反项。
 * @param {Record<string, string | undefined>} env
 * @param {string} what 信号描述（写进报错）
 */
function devDebugOnlyIssues(env, what) {
  const issues = [];
  let channel = null;
  try {
    channel = resolveBuildChannel(env);
  } catch (e) {
    if (!(e instanceof BuildChannelError)) throw e;
    issues.push(`构建带了${what}且渠道无法识别：${e.message}`);
  }
  if (channel !== null && channel !== BUILD_CHANNEL.DEV) {
    issues.push(`构建带了${what}，但构建渠道为 ${channel}；只允许用于 dev 渠道。`);
  }
  if (env[TAURI_DEBUG_ENV] !== TAURI_DEBUG_ENV_TRUE) {
    issues.push(
      `构建带了${what}，但不是 debug 构建（${TAURI_DEBUG_ENV} 未置为 ${TAURI_DEBUG_ENV_TRUE}）；只允许用于 \`tauri build --debug\`。`,
    );
  }
  return issues;
}

/**
 * 执行检查；不直接退出进程，便于测试。
 * @param {{ argv: string[]; env: Record<string, string | undefined>; configDirs?: string[] }} opts
 * @returns {{ exitCode: number; lines: string[] }}
 */
export function runReleaseE2eConfigCheck({
  argv,
  env,
  configDirs = [path.join(DESKTOP_ROOT, TAURI_DIR_NAME), path.join(DESKTOP_ROOT, SCRIPTS_DIR_NAME)],
}) {
  const issues = findStaticE2eReferences(configDirs).map(
    (file) =>
      `${path.relative(DESKTOP_ROOT, file)} 引用了 e2e 专用配置（${E2E_CONFIG_REFERENCE_MARKER} / ${E2E_CAPABILITY_IDENTIFIER}），正式配置不得引用。`,
  );

  if (buildUsesE2eConfig({ argv, env })) {
    issues.push(...devDebugOnlyIssues(env, " e2e 配置"));
  }
  if (buildCarriesE2eDataDir(env)) {
    issues.push(...devDebugOnlyIssues(env, ` e2e 数据根覆盖变量 ${E2E_DATA_DIR_ENV}`));
  }

  if (issues.length === 0) {
    return { exitCode: 0, lines: [`[${CHECK_NAME}] OK（未发现 e2e 配置进入正式构建）`] };
  }
  return {
    exitCode: 1,
    lines: [
      `[${CHECK_NAME}] e2e 专用配置（放通测试服务器）不得进入正式包：`,
      ...issues.map((s) => `  - ${s}`),
    ],
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { exitCode, lines } = runReleaseE2eConfigCheck({ argv: process.argv, env: process.env });
  for (const line of lines) (exitCode === 0 ? console.log : console.error)(line);
  process.exit(exitCode);
}
