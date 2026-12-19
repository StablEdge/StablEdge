/**
 * mac 纯终端 PKG（mac 分支，保护清单 §63）的纯逻辑：安装布局、包内清单、随包脚本文本、签名分工。
 * 拆出来便于单测（tui-pkg-macos.test.mjs）；流程编排在 tui-pkg-macos.mjs。
 *
 * 布局（12-03 用户定）：
 * - 程序与运行时**平铺**装进 [`INSTALL_DIR`]：纯终端宿主只从自己所在目录找资源
 *   （`host::headless::paths`），客户端也只在自己目录找 `stabledge-host`（`tui/src/bridge/spawn.rs`）；
 * - 命令入口只有 `/usr/local/bin/stabledge-tui`：两行包装脚本 `exec` 真实程序，**不用软链**——macOS 上
 *   `current_exe()` 可能返回软链路径，客户端就找不到同目录的宿主；
 * - 另带 `/usr/local/bin/stabledge-tui-uninstall`；preinstall 先停掉正在跑的旧宿主再清旧文件。
 */
import path from "node:path";

import { BIN_NAME, externalBins, HOST_BIN_NAME, terminalResourceEntries } from "./tui-dist-lib.mjs";

export const INSTALL_DIR = "/usr/local/lib/stabledge-tui";
export const BIN_DIR = "/usr/local/bin";
export const UNINSTALL_NAME = "stabledge-tui-uninstall";
/** pkgutil 登记的包标识（与图形版 `com.agent-desktop.app` 分开，卸载时只注销它）。 */
export const PKG_IDENTIFIER = "com.agent-desktop.tui";
export const DEFAULT_OUT = "dist-tui";
export const README_NAME = "使用说明.txt";

/**
 * mac 上额外不进纯终端包的资源前缀：电脑控制插件的 macOS 12 变体（图形版才有屏幕与窗口）。
 * tui-dist-lib 的 `TERMINAL_EXCLUDED_RESOURCE_PREFIXES` 只认 Windows 版的插件目录名。
 */
export const MAC_TERMINAL_EXCLUDED_PREFIXES = Object.freeze([
  "builtin-plugins/com.stabledge.pc-control.macos12/",
]);

/** 要带 entitlements.plist 签名的包内可执行文件（相对包根）：其余 Mach-O 只开 hardened runtime。 */
export const ENTITLED_EXECUTABLES = Object.freeze([
  HOST_BIN_NAME,
  "agent-sidecar",
  "channel-connector",
  "python/bin/python3.12",
]);
/** 我们自己出的可执行文件：一律 `--force` 重签（其余第三方的已有 Developer ID + runtime 签名就保留）。 */
export const OWN_EXECUTABLES = Object.freeze([
  BIN_NAME,
  HOST_BIN_NAME,
  "agent-sidecar",
  "channel-connector",
]);

/** RFC 7396 JSON merge patch（tauri 合并 `tauri.macos.conf.json` 的规则）：`null` 删键，对象递归合并。 */
export function mergePatch(target, patch) {
  if (patch === null || typeof patch !== "object" || Array.isArray(patch)) return patch;
  const base = target && typeof target === "object" && !Array.isArray(target) ? target : {};
  const out = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete out[key];
    else out[key] = mergePatch(out[key], value);
  }
  return out;
}

/** 纯终端包的清单（`[{ from, to }]`）：externalBin + 合并 mac 配置后的 resources，去掉 mac 额外排除项。 */
export function macTerminalEntries(conf, runtimeFrom, triple) {
  return [
    ...externalBins(conf, runtimeFrom, triple, "darwin"),
    ...terminalResourceEntries(conf, runtimeFrom, "darwin"),
  ].filter(({ to }) => !MAC_TERMINAL_EXCLUDED_PREFIXES.some((prefix) => to.startsWith(prefix)));
}

/** `stabledge-tui-0.4.6-macos-arm64.pkg`（与 Windows `…-windows-x64.zip` 同一命名规则）。 */
export function pkgName(version, swiftArch) {
  const arch = swiftArch === "x86_64" ? "x64" : swiftArch;
  return `${BIN_NAME}-${version}-macos-${arch}.pkg`;
}

/** 命令入口：`exec` 安装目录里的真实程序（不用软链，理由见模块注释）。 */
export function wrapperScript() {
  return `#!/bin/sh\nexec "${INSTALL_DIR}/${BIN_NAME}" "$@"\n`;
}

/**
 * 以某个用户身份停后台宿主的 sh 片段（root 下执行；`-H` 让客户端按该用户的 HOME 找桥文件）。
 * `user` 可以是用户名，也可以是 `#<uid>`。
 */
const stopAsUser = (user) =>
  `sudo -u "${user}" -H "${INSTALL_DIR}/${BIN_NAME}" --stop-host >/dev/null 2>&1 || true`;

/**
 * preinstall（root）：对每个正在跑本目录 `stabledge-host` 的用户以其身份 `--stop-host`（最多等 15 秒），
 * 再删旧目录，免得旧版本残留文件。任何一步失败都不阻断安装。
 */
export function preinstallScript() {
  return [
    "#!/bin/sh",
    "# StablEdge 终端版：升级前停掉旧版后台宿主并清掉旧文件（mac 分支 §63）。失败不阻断安装。",
    `DIR="${INSTALL_DIR}"`,
    `if [ -x "$DIR/${BIN_NAME}" ]; then`,
    `  for uid in $(ps -axo uid=,comm= | awk -v exe="$DIR/${HOST_BIN_NAME}" '$2 == exe {print $1}' | sort -u); do`,
    `    ${stopAsUser("#$uid")}`,
    "  done",
    "fi",
    'rm -rf "$DIR"',
    "exit 0",
    "",
  ].join("\n");
}

/** 卸载命令：停宿主、删程序与两个入口、注销 pkgutil 记录；不碰用户数据（与图形版共用）。 */
export function uninstallScript() {
  return [
    "#!/bin/sh",
    "# StablEdge 终端版卸载：停后台宿主，删程序和命令入口，注销安装记录。",
    "# 不删你的数据（账号、对话、设置与图形版共用）。",
    "set -u",
    `DIR="${INSTALL_DIR}"`,
    'if [ "$(id -u)" -ne 0 ]; then',
    `  if [ -x "$DIR/${BIN_NAME}" ]; then "$DIR/${BIN_NAME}" --stop-host || true; fi`,
    '  exec sudo "$0" "$@"',
    "fi",
    `if [ -n "\${SUDO_USER:-}" ] && [ -x "$DIR/${BIN_NAME}" ]; then`,
    `  ${stopAsUser("$SUDO_USER")}`,
    "fi",
    'rm -rf "$DIR"',
    `rm -f "${BIN_DIR}/${BIN_NAME}" "${BIN_DIR}/${UNINSTALL_NAME}"`,
    `pkgutil --forget ${PKG_IDENTIFIER} >/dev/null 2>&1 || true`,
    'echo "已卸载 StablEdge 终端版。账号、对话和设置仍保留（与图形版共用）。"',
    "",
  ].join("\n");
}

/** 装在 [`INSTALL_DIR`] 里的使用说明（mac 版：没有任务管理器、开机自启与 Windows Terminal 的内容）。 */
export function readmeText(version) {
  return [
    `StablEdge 终端版 ${version}（macOS）`,
    "",
    `运行：在终端里输入 ${BIN_NAME}。程序装在 ${INSTALL_DIR}，命令入口是 ${BIN_DIR}/${BIN_NAME}。`,
    `第一次运行 ${BIN_NAME} 时，会自动在后台启动 ${HOST_BIN_NAME}。之后它一直在后台运行，关掉终端或断开 SSH 都不会停，这样下次打开能马上连上，定时任务也照常执行。要停止它：运行 ${BIN_NAME} --stop-host；注销或关机时它也会停止。`,
    "多个终端窗口共用同一个宿主。",
    "本机开着 StablEdge 图形版时，终端版直接连图形版，账号和对话共用。后台宿主在运行时打开图形版，会提示先停掉它。",
    "第一次在这台机器登录：/login <用户服务地址> <智能体服务地址>；之后用 /help 查看命令。",
    `检查安装是否完好：${BIN_NAME} --self-check（不碰本机数据）。`,
    "",
    "升级：直接安装新版 PKG，安装程序会先停掉正在运行的后台宿主。",
    `卸载：运行 ${UNINSTALL_NAME}（需要管理员密码）。账号、对话和设置不会删除。`,
    "",
  ].join("\n");
}

/** 包内相对路径 → 签名参数（不含 `--sign <identity> <file>`）。 */
export function codesignArgs(rel, entitlementsPath) {
  const args = ["--force", "--options", "runtime", "--timestamp"];
  if (ENTITLED_EXECUTABLES.includes(rel)) args.push("--entitlements", entitlementsPath);
  return args;
}

/** 已有签名可保留：hardened runtime + Developer ID Application（`codesign -dvv` 的输出）。 */
export function keepsExistingSignature(codesignDisplay) {
  const runtime = /flags=\S*runtime/.test(codesignDisplay) || /\(runtime\)/.test(codesignDisplay);
  return runtime && /Authority=Developer ID Application/.test(codesignDisplay);
}

/** 签名顺序：同目录树里库先签、可执行后签（python 解释器最后）；按路径深度从深到浅。 */
export function signingOrder(rels) {
  const rank = (rel) => (ENTITLED_EXECUTABLES.includes(rel) ? 1 : 0);
  const depth = (rel) => rel.split(path.posix.sep).length;
  return [...rels].sort((a, b) => rank(a) - rank(b) || depth(b) - depth(a) || a.localeCompare(b));
}
