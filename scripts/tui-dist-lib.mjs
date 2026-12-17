/**
 * tui-dist.mjs 与 check-tui-dist.mjs 共用的纯逻辑：参数、命名、运行时清单、哪些 exe 算
 * 我们自己出的、归档参数、sha256。拆出来便于单测（tui-dist.test.mjs）。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const BIN_NAME = "stabledge-tui";
/** 纯终端宿主（方案 C 第 2 步）：终端版自己在后台拉起它，不链接 tauri / WebView。 */
export const HOST_BIN_NAME = "stabledge-host";
/**
 * 宿主用 `--no-default-features` 编，放在 `<target-dir>/no-gui` 下：与默认 feature 的产物分开，
 * 两边不会因为 feature 不同互相把对方的缓存冲掉。
 */
export const HOST_TARGET_SUBDIR = "no-gui";
/**
 * 宿主 bin 的 required-features（Q-296）：不开它 cargo 就不编 stabledge-host，图形版 tauri build
 * 因此不会把它打进安装包。与 src-tauri/Cargo.toml 的 `[[bin]] stabledge-host` 一致。
 */
export const HOST_FEATURE = "terminal-host";
/**
 * 终端版是纯客户端（0.4.6 瘦身）：从 tui/ 自己的 manifest 开 `client-bin` 编，不链宿主库。产物放在
 * `<target-dir>/tui-client` 下，安装包（release.mjs）与纯终端包用同一份。
 */
export const CLIENT_TARGET_SUBDIR = "tui-client";
export const CLIENT_MANIFEST = "tui/Cargo.toml";
export const CLIENT_FEATURE = "client-bin";
/** 编客户端时传应用版本（tauri.conf.json 的 version），`--version` 打印它（tui/src/bin/client.rs）。 */
export const APP_VERSION_ENV = "STABLEDGE_APP_VERSION";
export const DEFAULT_OUT = "dist-tui";
export const PROFILE_DIR = "release";
export const README_NAME = "使用说明.txt";
/**
 * 纯终端宿主开机自启项的值名（方案 C 支10b N22）：产品名 + `TerminalHost`，与宿主
 * `autostart::sides::terminal_host_run_value_name`、NSIS `${PRODUCTNAME}TerminalHost` 一致。只有 Windows 包的说明里写。
 */
export const TERMINAL_HOST_AUTOSTART_VALUE = "StablEdgeTerminalHost";
const AUTOSTART_RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
/**
 * 纯终端 zip 的标记文件，放在 exe 同级（解包目录里）。宿主见到它就认作「纯终端 zip 解压的」，
 * 不走应用内更新。名字与 src-tauri/src/install_source.rs 的 TERMINAL_ZIP_MARKER 一致（那边单测核对）。
 * 只有 Windows 包放：宿主也只在 Windows 上看它。
 */
export const TERMINAL_ZIP_MARKER = ".stabledge-terminal-zip";
const TERMINAL_ZIP_MARKER_TEXT = "StablEdge terminal-only zip. Update by downloading a new zip.\n";

/** 要写进解包目录根（exe 同级）的标记文件：`[{ name, text }]`。 */
export function markerFiles(platform = process.platform) {
  return platform === "win32"
    ? [{ name: TERMINAL_ZIP_MARKER, text: TERMINAL_ZIP_MARKER_TEXT }]
    : [];
}
const SHA_CHUNK_BYTES = 8 * 1024 * 1024;

/** zip 的压缩方式：内部测试包（含 `--release --store` 的签名测试包）只存不压，正式发版 deflate。 */
export const ZIP_STORE = "store";
export const ZIP_DEFLATE = "deflate";

/** bsdtar（Windows 自带 tar.exe）写 zip 的参数，分别对应上面两种压缩方式。 */
export const ZIP_STORE_ARGS = Object.freeze(["--options", "zip:compression=store", "-a"]);
export const ZIP_DEFLATE_ARGS = Object.freeze(["--options", "zip:compression=deflate", "-a"]);

const OS_NAMES = Object.freeze({ win32: "windows", darwin: "macos", linux: "linux" });

export const exeSuffix = (platform) => (platform === "win32" ? ".exe" : "");
export const archiveExt = (platform) => (platform === "win32" ? ".zip" : ".tar");

/** `stabledge-tui-<version>-windows-x64`：解包目录与归档同名（归档再加扩展名）。 */
export function distName(version, platform = process.platform, arch = process.arch) {
  return `${BIN_NAME}-${version}-${OS_NAMES[platform] ?? platform}-${arch}`;
}

const VALUE_FLAGS = Object.freeze({
  "--target-dir": "targetDir",
  "--runtime-from": "runtimeFrom",
  "--out": "out",
});
const BOOL_FLAGS = Object.freeze({
  "--release": "release",
  "--store": "store",
  "--no-sign": "noSign",
  "--skip-build": "skipBuild",
});
const STORE_NEEDS_RELEASE =
  "--store 只能和 --release 一起用（签名但只存不压的测试包）；不带 --release 的内部包本来就只存不压";

/**
 * 解析命令行。`--release` 隐含 `--skip-build`：正式包必须复用安装包那次 tauri build 的
 * 产物（同一次编译、bundler 已就地签名），不在这里另编一份。
 * `--store` 只改归档压缩方式（见 [`zipCompression`]），构建、签名与 `--release` 相同；
 * 单用报错，免得误以为它会签名。
 */
export function parseDistArgs(argv, defaults) {
  const options = { ...defaults, release: false, store: false, noSign: false, skipBuild: false };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (BOOL_FLAGS[flag]) {
      options[BOOL_FLAGS[flag]] = true;
      continue;
    }
    const key = VALUE_FLAGS[flag];
    if (!key || argv[i + 1] === undefined) throw new Error(`未知参数或缺值：${flag}`);
    options[key] = path.resolve(argv[i + 1]);
    i += 1;
  }
  if (options.store && !options.release) throw new Error(STORE_NEEDS_RELEASE);
  if (options.release) options.skipBuild = true;
  return options;
}

/** zip 压缩方式：只有不带 `--store` 的 `--release`（正式发版）用 deflate，其余都只存不压。 */
export const zipCompression = ({ release, store = false }) =>
  release && !store ? ZIP_DEFLATE : ZIP_STORE;

export const zipArgs = (options) =>
  zipCompression(options) === ZIP_DEFLATE ? ZIP_DEFLATE_ARGS : ZIP_STORE_ARGS;

/** 归档命令参数（`tar`）。Windows 出 zip，其他平台出不压缩的 tar。 */
export function archiveArgs({ platform, release, store = false, archivePath, parent, name }) {
  return platform === "win32"
    ? ["-c", ...zipArgs({ release, store }), "-f", archivePath, "-C", parent, name]
    : ["-cf", archivePath, "-C", parent, name];
}

/// externalBin：`binaries/agent-sidecar` → 源 `binaries/agent-sidecar-<triple>[.exe]`，
/// 装好后叫 `agent-sidecar[.exe]`（与 Tauri 打包一致）。
export function externalBins(conf, runtimeFrom, triple, platform = process.platform) {
  const suffix = exeSuffix(platform);
  return (conf.bundle?.externalBin ?? []).map((entry) => ({
    from: path.join(runtimeFrom, `${entry}-${triple}${suffix}`),
    to: `${path.basename(entry)}${suffix}`,
  }));
}

/** 宿主二进制的编译目录（cargo `--target-dir`）。 */
export const hostTargetDir = (targetDir) => path.join(targetDir, HOST_TARGET_SUBDIR);

/** 编好的宿主二进制：`<target-dir>/no-gui/release/stabledge-host[.exe]`。 */
export function hostBinaryPath(targetDir, platform = process.platform) {
  return path.join(hostTargetDir(targetDir), PROFILE_DIR, `${HOST_BIN_NAME}${exeSuffix(platform)}`);
}

/** 编宿主的 cargo 参数（交给 run-cargo.mjs）。 */
export function hostBuildArgs(targetDir) {
  return [
    "build",
    "--release",
    "--manifest-path",
    "src-tauri/Cargo.toml",
    "--no-default-features",
    "--features",
    HOST_FEATURE,
    "--bin",
    HOST_BIN_NAME,
    "--target-dir",
    hostTargetDir(targetDir),
  ];
}

/** 客户端的编译目录（cargo `--target-dir`）。 */
export const clientTargetDir = (targetDir) => path.join(targetDir, CLIENT_TARGET_SUBDIR);

/** 编好的客户端：`<target-dir>/tui-client/release/stabledge-tui[.exe]`。 */
export function clientBinaryPath(targetDir, platform = process.platform) {
  return path.join(clientTargetDir(targetDir), PROFILE_DIR, `${BIN_NAME}${exeSuffix(platform)}`);
}

/** 编客户端的 cargo 参数（交给 run-cargo.mjs，在仓库根跑）；环境变量见 [`clientBuildEnv`]。 */
export function clientBuildArgs(targetDir) {
  return [
    "build",
    "--release",
    "--manifest-path",
    CLIENT_MANIFEST,
    "--features",
    CLIENT_FEATURE,
    "--bin",
    BIN_NAME,
    "--target-dir",
    clientTargetDir(targetDir),
  ];
}

/** 编客户端的环境：在 `env` 上加应用版本。 */
export const clientBuildEnv = (version, env = process.env) => ({
  ...env,
  [APP_VERSION_ENV]: version,
});

// ── 图形包里的命令行小程序 se（Q-316/318；用户 12-16 定名）──────────────────────
// tui crate 开 `cli-bin` 编（控制台程序，只有无界面的 acp / exec 和 `__path`）。
// 和客户端共用编译目录：feature 不同，cargo 按指纹分开存，两个 bin 名字也不同，互不覆盖。
// cargo 的 bin 名不跟着改；安装后叫什么只看下面的 CLI_COMMAND / CLI_LEGACY_ALIASES。

/** cargo `[[bin]]` 名（tui/Cargo.toml），只用于编译和找产物，不是安装后的命令名。 */
export const CLI_BIN_NAME = "stabledge";
export const CLI_FEATURE = "cli-bin";
/**
 * 安装后的命令名和旧名别名，必须和 tui/src/flavor.rs 团队版的 CLI_NAME / CLI_LEGACY_ALIASES 一致
 * （check-bundle-tui.test.mjs 核对）。别名是同一个已签名 exe 的第二份：IDE 里配的 `"command": "stabledge"`
 * 不经 shell，只补 `.exe`，不能用 `.cmd` 垫片。别名 0.4.7、0.4.8 带，0.4.9 删（删时把旧文件加进
 * hooks.nsi 的 StablEdgeRemoveLegacyBins，覆盖安装不会自己删旧文件）。
 */
export const CLI_COMMAND = "se";
export const CLI_LEGACY_ALIASES = Object.freeze(["stabledge"]);

const cliStage = (name) =>
  Object.freeze({ source: `binaries/${name}.exe`, dest: `bin\\${name}.exe` });
/**
 * 每个名字一份：`source` 是 release.mjs 拷过去的位置（src-tauri 相对，已 gitignore），`dest` 是安装后的位置
 * （相对安装根）。第一项是主名。NSIS 正式版钩子把 `$INSTDIR\bin` 这个目录加进用户 PATH，两个名字一起生效。
 */
export const CLI_STAGED = Object.freeze([CLI_COMMAND, ...CLI_LEGACY_ALIASES].map(cliStage));
export const CLI_INSTALL_DEST = CLI_STAGED[0].dest;
export const CLI_INSTALL_DESTS = Object.freeze(CLI_STAGED.map((entry) => entry.dest));

/** 编好的小程序：`<target-dir>/tui-client/release/stabledge[.exe]`（cargo bin 名）。 */
export function cliBinaryPath(targetDir, platform = process.platform) {
  return path.join(
    clientTargetDir(targetDir),
    PROFILE_DIR,
    `${CLI_BIN_NAME}${exeSuffix(platform)}`,
  );
}

/** 编小程序的 cargo 参数（交给 run-cargo.mjs，在仓库根跑）；环境同 [`clientBuildEnv`]。 */
export function cliBuildArgs(targetDir) {
  return [
    "build",
    "--release",
    "--manifest-path",
    CLIENT_MANIFEST,
    "--features",
    CLI_FEATURE,
    "--bin",
    CLI_BIN_NAME,
    "--target-dir",
    clientTargetDir(targetDir),
  ];
}

/** tauri `bundle.resources` 映射里小程序的各项（源相对 src-tauri → 安装根下的目标）。 */
export const cliResources = () =>
  Object.fromEntries(CLI_STAGED.map(({ source, dest }) => [source, dest.replace("\\", "/")]));

/// resources：对象形式 `源 → 目标`（相对 src-tauri）；数组形式目标即源。
export function resourceEntries(conf, runtimeFrom) {
  const resources = conf.bundle?.resources ?? {};
  const pairs = Array.isArray(resources)
    ? resources.map((src) => [src, src])
    : Object.entries(resources);
  return pairs.map(([src, dest]) => ({ from: path.join(runtimeFrom, src), to: dest }));
}

/**
 * 纯终端包不带的资源（按包内目标路径前缀）：电脑操控插件要屏幕和窗口，纯终端宿主没有；
 * SE Office、邮箱助手是工作区插件，清单里 `ui.window` 是必需权限，纯终端宿主开不了插件窗口。
 */
export const TERMINAL_EXCLUDED_RESOURCE_PREFIXES = Object.freeze([
  "builtin-plugins/com.stabledge.pc-control/",
  "builtin-plugins/com.stabledge.se-office/",
  "builtin-plugins/com.stabledge.mail-assistant/",
]);

/**
 * 只进纯终端包、不进图形版安装包的资源（`源 → 目标`，源相对 src-tauri）：随包 Windows Terminal
 * 便携版。Q-296（0.4.6）起图形版不再带终端版，tauri.conf.json 里去掉了这一项，纯终端包在这里补上，
 * 包内布局不变。只有 Windows 的纯终端包带（见 [`TERMINAL_ONLY_RESOURCE_PLATFORMS`]）。
 * 源目录的合规校验见 check-release-wt.mjs。
 */
export const TERMINAL_ONLY_RESOURCES = Object.freeze({ "resources/wt/": "wt/" });

/** 带 [`TERMINAL_ONLY_RESOURCES`] 的平台：Windows Terminal 只有 Windows 版，其他平台不带也不要求有。 */
export const TERMINAL_ONLY_RESOURCE_PLATFORMS = Object.freeze(["win32"]);

/**
 * 进纯终端包的 resources：[`resourceEntries`] 加上 [`TERMINAL_ONLY_RESOURCES`]（只在
 * [`TERMINAL_ONLY_RESOURCE_PLATFORMS`] 上加；tauri.conf 已有同目标的不重复加），再去掉
 * [`TERMINAL_EXCLUDED_RESOURCE_PREFIXES`]。非 Windows 不加 wt/，`--release` 才不会因缺它失败。
 */
export function terminalResourceEntries(conf, runtimeFrom, platform = process.platform) {
  const base = resourceEntries(conf, runtimeFrom);
  const withExtra = TERMINAL_ONLY_RESOURCE_PLATFORMS.includes(platform);
  const extra = Object.entries(withExtra ? TERMINAL_ONLY_RESOURCES : {})
    .filter(([, dest]) => !base.some(({ to }) => to === dest))
    .map(([src, dest]) => ({ from: path.join(runtimeFrom, src), to: dest }));
  return [...base, ...extra].filter(
    ({ to }) => !TERMINAL_EXCLUDED_RESOURCE_PREFIXES.some((prefix) => to.startsWith(prefix)),
  );
}

/**
 * 包里我们自己出的 exe（相对包根）：终端版本身、纯终端宿主 + externalBin（sidecar、connector）。
 * 宿主不是 tauri build 的产物（单独用 `--no-default-features` 编），和终端版一样由脚本签。
 * python / node / git / ripgrep / ffmpeg / wt（Windows Terminal 便携版，Microsoft 签名）是第三方
 * 自带签名的运行时，不在此列。
 * `signedBy`：`script` = tui-dist 没签名时自己签；`bundler` = 只验，取 tauri build 就地签过的副本。
 */
export function ownExecutables(conf, platform = process.platform) {
  const suffix = exeSuffix(platform);
  return [
    { rel: `${BIN_NAME}${suffix}`, signedBy: "script" },
    { rel: `${HOST_BIN_NAME}${suffix}`, signedBy: "script" },
    ...(conf.bundle?.externalBin ?? []).map((entry) => ({
      rel: `${path.basename(entry)}${suffix}`,
      signedBy: "bundler",
    })),
  ];
}

/** 大文件分块算 sha256（zip 可能超过 2 GB，不能一次读进内存）。 */
export function sha256FileSync(file) {
  const hash = crypto.createHash("sha256");
  const buffer = Buffer.alloc(SHA_CHUNK_BYTES);
  const fd = fs.openSync(file, "r");
  try {
    let read;
    while ((read = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

/** 包里的「使用说明.txt」：11-29 定稿（终端版起草、桌面同意）。 */
export function readmeText(version, platform = process.platform) {
  const suffix = exeSuffix(platform);
  const tui = `${BIN_NAME}${suffix}`;
  const host = `${HOST_BIN_NAME}${suffix}`;
  return [
    `StablEdge 终端版 ${version}`,
    "",
    `运行：${tui}（在终端里启动）。`,
    `第一次运行 ${BIN_NAME} 时，会自动在后台启动 ${HOST_BIN_NAME}。之后它一直在后台运行，关掉终端或断开 SSH 都不会停，这样下次打开能马上连上，定时任务也照常执行。要停止它：运行 ${BIN_NAME} --stop-host；也可以在任务管理器里结束 ${host}，注销或关机时它也会停止。`,
    "多个终端窗口共用同一个宿主。",
    "本机开着 StablEdge 图形版时，终端版直接连图形版，账号和对话共用。后台宿主在运行时打开图形版，会提示先停掉它。",
    "第一次在这台机器登录：启动后在登录页直接输账号密码（服务器由安装包内置、自动选择，不用填地址）；之后用 /help 查看命令。",
    `检查这份包能不能用：${tui} --self-check（不弹窗口、不碰本机数据）。`,
    "",
    `覆盖升级或删除这个文件夹之前，先运行 ${BIN_NAME} --stop-host。否则 ${host} 还在运行，文件被占用，覆盖或删除会失败。`,
    ...autostartNote(platform, host),
    "",
  ].join("\n");
}

/** 开机自启与手动清理（支10b N22；按 Q-270 用户已定：默认关）。只有 Windows 有自启。 */
function autostartNote(platform, host) {
  if (platform !== "win32") return [];
  return [
    "",
    "开机自启后台宿主：默认关。在终端版里用 /settings autostart on 打开、/settings autostart off 关掉；和图形版的开机启动只能开一个，打开一边会关掉另一边。",
    `不再用这份包时，删文件夹之前先运行 ${host} --unregister（同时撤掉开机自启和通知登记）。文件夹已经删了的，在命令行里运行：reg delete "${AUTOSTART_RUN_KEY}" /v ${TERMINAL_HOST_AUTOSTART_VALUE} /f`,
  ];
}
