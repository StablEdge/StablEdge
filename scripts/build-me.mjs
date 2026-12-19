#!/usr/bin/env node
/**
 * StablEdge Me 打包（me 分支专有）：数据与团队版完全隔离（见 src-tauri/src/flavor.rs）。
 *
 * 用法：
 *   node scripts/build-me.mjs [--skip-sidecar] [--resources-from <checkout>] [--mh-from <dir>]
 *                             [--mh-release-base <url|dir>] [--no-sign] [--compress]
 *                             [--extra-config <file>] [--sidecar-from <dir>]
 *
 *   --skip-sidecar    复用 src-tauri/binaries 下已有的 sidecar / connector，跳过 `python build.py`。
 *   --resources-from  src-tauri/resources 下的便携运行时（python/node/git）不进 git；
 *                     本 checkout 缺失时从另一个 checkout 复制。
 *   --sidecar-from    （macOS 交叉编译）从该目录复制目标 triple 的 agent-sidecar / channel-connector（团队版名字）。
 *   --mh-from         先把 MH 的 dist/stabledge-mh/ 整个拷到 src-tauri/resources/stabledge-mh/（不进 git）。
 *                     不给且该目录不存在时，用仓库里的 mh/ 源码 `pip wheel` 编出组件，按 scripts/me-mh-pin.json 核
 *                     内容指纹和清单（用户 12-17 定：MH wheel 不挂 Release）。没有 mh/ 时（内部仓库）用 --mh-from。
 *   --mh-release-base 改为按 pin 从镜像地址（<base>/<tag>/<文件名>）或本地目录（<dir>/<文件名>）取现成的 wheel。
 *   --no-sign         测试包不签名。不带时按 domode release.mjs 的签法在打包过程中签：sidecar 内层、包内资源 PE、
 *                     主程序（beforeBundleCommand）、sidecar/connector、卸载程序和安装包（signCommand），
 *                     并用 Me 更新私钥生成 .sig。需要 STABLEDGE_RELEASE_SIGNED=1 + 证书指纹 + 时间戳地址，
 *                     TAURI_SIGNING_PRIVATE_KEY 指向 Me 私钥（公钥必须和 tauri.me.conf.json 一致），
 *                     口令走 TAURI_SIGNING_PRIVATE_KEY_PASSWORD（只经环境变量注入，不进参数和日志）。
 *   --compress        按 tauri.conf.json 的设置压缩安装包。默认不压缩：工作区规定测试包不压缩（同 build-internal.mjs）。
 *   --extra-config    在 Me 配置之后再叠一份 tauri 配置。只给测试用（如升级测试换一次性公钥和本机清单地址），
 *                     这样打出的包不对外。版本号必须带 -test，不能和 --compress 同用；更新策略地址
 *                     改成清单同目录的 update-policy.json（不给就用官方地址）。
 *
 * 应用内更新（Q-531）：公钥和清单地址写在 tauri.me.conf.json，前端开关恒为 1。签名包打包时由 tauri 用
 * Me 私钥生成 setup.exe.sig，和安装包一起复制到 dist-me/，再写进 Release 的 latest.json。
 *
 * 本地模型核心：组件化以后（对齐稿 v0.1 §9）不再有独立的 me-core.exe，MH 作为 Python 包随 sidecar 一起打：
 * 出包前按 me-mh-bundle.mjs 校验（release 包、依赖清单齐、me-data 与 wheel 一致），再经 build.py 的可选额外组件
 * （STABLEDGE_SIDECAR_EXTRA_*）把 wheel 和依赖装进 sidecar；me-data 由 tauri.me.conf.json 的 resources 进包。
 *
 * 产物：<target>/release/bundle/nsis/StablEdge Me_<version>_x64-setup.exe，复制一份到 dist-me/。
 * cargo 产物默认写 src-tauri/target-me，可用 STABLEDGE_ME_TARGET_DIR 改到别的盘。
 *
 * macOS（me-mac 分支，保护清单 §98）：与团队版 / 内部版 mac 同一套流程，配置再叠 tauri.me.macos.conf.json
 * （原生交通灯窗口、只出 .app、合盖助手换 Me 的名字），再由 pkg-macos.mjs 封 PKG：
 *   - 产物：<target>/[<triple>/]release/bundle/pkg/StablEdge Me_<version>_<arch>.pkg（安装到 /Applications），
 *     以及应用内更新包 StablEdge Me_<version>_<arch>.app.tar.gz（不签：Me 的更新私钥在 Windows 发版机上，
 *     拷过去 `tauri signer sign` 出 .sig 再写进 latest.json）。都复制到 dist-me/。
 *   - 钥匙串里有 Developer ID Application / Installer 证书时签名（可用 APPLE_DEVELOPER_ID_APPLICATION /
 *     APPLE_DEVELOPER_ID_INSTALLER 指定），并公证 + staple PKG（keychain profile 取 APPLE_NOTARYTOOL_PROFILE，
 *     默认 stabledge-notary）；`--no-sign` 出未签名的本机自测包。
 *   - 目标架构 `STABLEDGE_MACOS_TARGET=aarch64|x86_64`（不设 = 本机）。交叉编译（arm 本机打 Intel）照 release.mjs
 *     的做法（§53/§64/§65）：必须 --skip-sidecar，用 `--sidecar-from <目录>` 放入 Intel 机器上打好的团队版名字
 *     sidecar / connector；`--resources-from` 给含目标架构便携运行时的 checkout（现有运行时架构不对时整份换掉）；
 *     skill-runtime 换目标架构 esbuild；本机门禁（check:me 等）挤到 check-bundle --pre 之后，期间临时放本机
 *     triple 的 sidecar 占位并把随包 Node 换成本机 Node，跑完还原。别的 triple 的 sidecar 副本先挪到
 *     <target>/parked-binaries/（check-bundle --pre 把它们当过期产物），反过来再打本机包也一样。
 *   - sidecar 约束按平台取 me-sidecar-constraints.<macos-arm64|macos-x86_64>.txt（MH 的对应平台锁对着它编）。
 *   - 解释器：`python build.py` 用 STABLEDGE_PYTHON（不设则 python3），须是 CPython 3.12。
 *
 * 与 release.mjs 的差别：
 *   - Rust 以 `--features me` 编译（独立 identifier / 数据目录 / 凭据服务名 / deep-link）；
 *   - 配置叠加 src-tauri/tauri.me.conf.json，只出 NSIS，安装钩子不按进程名杀团队版；
 *   - 不打包 stabledge-wfp-helper（系统级服务与团队版共用同一服务名，不能互相覆盖）；
 *   - 主程序 / sidecar / connector 换成 Me 名字；构建渠道 `STABLEDGE_BUILD_CHANNEL=me`；
 *   - 先跑 `check-me-flavor.mjs --full`（隔离不变量 + me 形态编译），不过不打包。
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  applyMacosCrossHostLinker,
  applyMacosLinkerWorkaround,
} from "./macos-linker-workaround.mjs";
import {
  assertBundledMacosPython,
  buildMacosLidHelper,
  buildMacosPcControlHost,
  ensureMacosTrackedExecutables,
  LID_HELPER_NAME,
  MACOS_GUARD_TESTS,
  signBundledMacosPython,
} from "./macos-bundle-signing.mjs";
import {
  checkBinaryArch,
  describeMacosTarget,
  EXTERNAL_BIN_SIDECARS,
  hostSidecarPlaceholderNames,
  resolveMacosTargetOrExit,
} from "./macos-target.mjs";
import { tarCreateArgs } from "./macos-updater-archive.mjs";
import { syncMeBinaries } from "./me-binaries.mjs";
import { MH_BUNDLE_REL, MH_PACKAGE, verifyMhBundle } from "./me-mh-bundle.mjs";
import {
  buildMhFromSource,
  currentLockPlatform,
  fetchMhBundle,
  installMhFrom,
  MH_RELEASE_BASE,
} from "./me-mh-fetch.mjs";
import {
  BUNDLE_TARGET as LICENSES_BUNDLE_DIR,
  LICENSE_FILES,
} from "./gen-third-party-licenses.mjs";
import { bundleSignDirs } from "./sign-bundled-pe.mjs";
import { resolveWindowsSigningMode, signtoolArgs, verifyWindowsFile } from "./windows-sign.mjs";

const DESKTOP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PYTHON_DIR = path.join(DESKTOP_ROOT, "python");
const RESOURCES_REL = path.join("src-tauri", "resources");
const RUNTIME_DIRS = ["python", "node", "git", "ripgrep", "terminal"];
const TARGET_DIR_ENV = "STABLEDGE_ME_TARGET_DIR";
const TARGET_DIR = process.env[TARGET_DIR_ENV] || path.join(DESKTOP_ROOT, "src-tauri", "target-me");
const ME_CONFIG = path.join(DESKTOP_ROOT, "src-tauri", "tauri.me.conf.json");
// 随包许可（许可 P0-1）：生成到 resources/me-licenses/，叠加这份配置打进包的 licenses/。
// 工具版本和 Linux 出包一致；cargo-about 由出包机自己装：
// `cargo install --locked cargo-about --version 0.9.3 --features cli`。
const LICENSES_CONFIG = path.join(DESKTOP_ROOT, "src-tauri", "tauri.me.licenses.conf.json");
const PIP_LICENSES_SPEC = "pip-licenses==6.0.2";
const BUILD_VENV_PYTHON =
  process.platform === "win32"
    ? path.join(PYTHON_DIR, "build_venv", "Scripts", "python.exe")
    : path.join(PYTHON_DIR, "build_venv", "bin", "python");
const OUTPUT_DIR = path.join(DESKTOP_ROOT, "dist-me");
const BUILD_STALE_TOLERANCE_MS = 5000;
const NSIS_NO_COMPRESSION_CONFIG = { bundle: { windows: { nsis: { compression: "none" } } } };
const NO_COMPRESSION_CONFIG_NAME = "nsis-no-compression.conf.json";
const ENV_EXTRA_WHEELS = "STABLEDGE_SIDECAR_EXTRA_WHEELS";
const ENV_EXTRA_REQUIREMENTS = "STABLEDGE_SIDECAR_EXTRA_REQUIREMENTS";
const ENV_COLLECT = "STABLEDGE_SIDECAR_COLLECT";
const ENV_COLLECT_NO_SOURCE = "STABLEDGE_SIDECAR_COLLECT_NO_SOURCE";
const ENV_BASE_CONSTRAINTS = "STABLEDGE_SIDECAR_BASE_CONSTRAINTS";
// sidecar 基础依赖的版本快照；MH 的 lock 对着它编，两边要一起改。Windows 用不带平台后缀的那份，
// macOS 各架构自己冻一份（mac 分支，保护清单 §98）。
const WINDOWS_LOCK_PLATFORM = "win_amd64";
/** 约束按目标架构取：mac 交叉编译时 `STABLEDGE_MACOS_TARGET` 优先于本机架构。 */
function targetLockPlatform() {
  const macosArch = { aarch64: "arm64", x86_64: "x64" }[process.env.STABLEDGE_MACOS_TARGET ?? ""];
  return process.platform === "darwin" && macosArch
    ? currentLockPlatform("darwin", macosArch)
    : currentLockPlatform();
}

function sidecarConstraints(lockPlatform = targetLockPlatform()) {
  const suffix = lockPlatform && lockPlatform !== WINDOWS_LOCK_PLATFORM ? `.${lockPlatform}` : "";
  return path.join(DESKTOP_ROOT, "scripts", `me-sidecar-constraints${suffix}.txt`);
}
// macOS
const ME_MACOS_CONFIG = path.join(DESKTOP_ROOT, "src-tauri", "tauri.me.macos.conf.json");
const SIGN_CONFIG = path.join(DESKTOP_ROOT, "src-tauri", ".tauri-me-sign.json");
const PRODUCT_NAME = "StablEdge Me";
const DEFAULT_NOTARY_PROFILE = "stabledge-notary";
// 让 tauri bundler 自动公证 .app 的 ENV：只公证最终的 PKG（pkg-macos 会加固并 re-seal .app）。
const NOTARIZE_ENV_KEYS = [
  "APPLE_ID",
  "APPLE_PASSWORD",
  "APPLE_TEAM_ID",
  "APPLE_API_KEY",
  "APPLE_API_ISSUER",
  "APPLE_API_KEY_PATH",
];

const argv = process.argv.slice(2);
const skipSidecar = argv.includes("--skip-sidecar");
const noSign = argv.includes("--no-sign");
const compress = argv.includes("--compress");
const resourcesFromIndex = argv.indexOf("--resources-from");
const resourcesFrom = resourcesFromIndex >= 0 ? argv[resourcesFromIndex + 1] : null;
const sidecarFromIndex = argv.indexOf("--sidecar-from");
const sidecarFrom = sidecarFromIndex >= 0 ? argv[sidecarFromIndex + 1] : null;
const mhFromIndex = argv.indexOf("--mh-from");
const mhFrom = mhFromIndex >= 0 ? argv[mhFromIndex + 1] : null;
const mhBaseIndex = argv.indexOf("--mh-release-base");
const mhReleaseBase = mhBaseIndex >= 0 ? argv[mhBaseIndex + 1] : MH_RELEASE_BASE;
const extraConfigIndex = argv.indexOf("--extra-config");
const extraConfig = extraConfigIndex >= 0 ? path.resolve(argv[extraConfigIndex + 1]) : null;
const ME_MAIN_EXE = "stabledge-me.exe";
const SIGN_CONFIG_NAME = "me-sign.conf.json";

function info(message) {
  console.log(`[build-me] ${message}`);
}

function fail(message) {
  console.error(`[build-me] FAIL: ${message}`);
  process.exit(1);
}

function run(label, cmd, args, opts = {}) {
  info(`${label}: ${cmd} ${args.join(" ")}`);
  const result = spawnSync(cmd, args, {
    cwd: opts.cwd ?? DESKTOP_ROOT,
    env: opts.env ?? process.env,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (result.status !== 0) fail(`${label} 退出 ${result.status}`);
}

/** 测试包的策略地址：和 --extra-config 里第一个更新清单同目录的 update-policy.json。 */
const ENV_POLICY_URL = "VITE_STABLEDGE_ME_UPDATE_POLICY_URL";
const TEST_VERSION_MARK = "-test";

/**
 * 读 --extra-config：版本号必须带 -test，且不能和 --compress（正式包）一起用，免得测试公钥、
 * 测试地址混进正式包。返回按清单地址推出的策略地址；没写清单地址时为 null（沿用官方地址）。
 */
function testUpdatePolicyUrl(file) {
  if (!fs.existsSync(file)) fail(`--extra-config 不存在：${file}`);
  if (compress) fail("--extra-config 只给测试包用，不能和 --compress 一起出正式包");
  let config;
  try {
    config = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    fail(`--extra-config 不是合法 JSON：${error.message}`);
  }
  if (typeof config.version !== "string" || !config.version.includes(TEST_VERSION_MARK)) {
    fail(
      `--extra-config 必须写版本号且带 ${TEST_VERSION_MARK}（如 0.4.6-test），当前：${config.version}`,
    );
  }
  const endpoint = config.plugins?.updater?.endpoints?.[0];
  if (typeof endpoint !== "string") return null;
  if (!endpoint.endsWith("/latest.json")) fail(`测试清单地址要以 /latest.json 结尾：${endpoint}`);
  return `${endpoint.slice(0, -"latest.json".length)}update-policy.json`;
}

/**
 * 签名包的前置检查，在花时间编译之前失败：证书凭据齐（与 release.mjs 同一套三态判断）、
 * 只出正式包（--compress、不叠测试配置）、更新私钥存在且公钥和 tauri.me.conf.json 一致。
 */
function checkSigningSetup() {
  const mode = resolveWindowsSigningMode();
  if (process.env.STABLEDGE_RELEASE_SIGNED !== "1" || !mode.signed) {
    fail("签名包要 STABLEDGE_RELEASE_SIGNED=1 且证书指纹、时间戳地址齐；测试包请带 --no-sign");
  }
  if (!compress) fail("签名包是正式包，要带 --compress");
  if (extraConfig) fail("签名包不能叠 --extra-config");
  const key = process.env.TAURI_SIGNING_PRIVATE_KEY;
  if (!key) fail("签名包要 TAURI_SIGNING_PRIVATE_KEY 指向 Me 更新私钥");
  const pubFile = `${key}.pub`;
  if (!fs.existsSync(key) || !fs.existsSync(pubFile)) {
    fail("TAURI_SIGNING_PRIVATE_KEY 要写私钥文件路径，且同目录有 .pub");
  }
  const expected = JSON.parse(fs.readFileSync(ME_CONFIG, "utf8")).plugins?.updater?.pubkey;
  if (fs.readFileSync(pubFile, "utf8").trim() !== expected) {
    fail("更新私钥的公钥和 tauri.me.conf.json 里的不一致：不是 Me 的私钥");
  }
  info(`signing: signed=true credsPresent=${mode.credsPresent} updaterKey=${path.basename(key)}`);
}

/** 签名覆盖层：主程序在打包前签，其余 PE 和安装包由 bundler 回调 signtool 签，并生成更新 .sig。 */
function signingConfigArgs() {
  const config = {
    build: {
      beforeBundleCommand: {
        script: `node scripts/sign-main-before-bundle.mjs ${ME_MAIN_EXE}`,
        cwd: DESKTOP_ROOT,
      },
    },
    bundle: {
      createUpdaterArtifacts: true,
      windows: {
        signCommand: {
          cmd: process.env.WINDOWS_SIGNTOOL_PATH || "signtool",
          args: signtoolArgs("%1"),
        },
      },
    },
  };
  fs.mkdirSync(TARGET_DIR, { recursive: true });
  const file = path.join(TARGET_DIR, SIGN_CONFIG_NAME);
  // 只含公开值（证书指纹、时间戳地址），私钥和口令只在环境变量里。
  fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
  return ["--config", file];
}

function hasRuntime(root) {
  const exe = process.platform === "win32" ? "python.exe" : path.join("bin", "python3");
  return fs.existsSync(path.join(root, RESOURCES_REL, "python", exe));
}

/** 这份便携运行时的 python / node 不含目标架构时返回原因（只在 macOS 传 target）。 */
function runtimeArchProblem(root, target) {
  if (!target) return null;
  for (const rel of ["python/bin/python3.12", "node/bin/node"]) {
    const file = path.join(root, RESOURCES_REL, rel);
    if (!fs.existsSync(file)) return `缺 ${rel}`;
    const problem = checkBinaryArch(file, target);
    if (problem) return `${rel} ${problem}`;
  }
  return null;
}

function prepareResources(target = null) {
  if (hasRuntime(DESKTOP_ROOT)) {
    const problem = runtimeArchProblem(DESKTOP_ROOT, target);
    if (!problem) {
      info("resources: 本 checkout 已有便携运行时");
      return;
    }
    if (!resourcesFrom) {
      fail(
        `现有便携运行时不含 ${target.swiftArch}（${problem}）：用 --resources-from 指向含该架构运行时的 checkout`,
      );
    }
    // python / node / git 不进 git（只有 README），整份换成目标架构；源 checkout 里同样有 README。
    info(`resources: 现有运行时架构不对（${problem}），换成 ${resourcesFrom} 的`);
    for (const dir of ["python", "node", "git"]) {
      fs.rmSync(path.join(DESKTOP_ROOT, RESOURCES_REL, dir), { recursive: true, force: true });
    }
  }
  if (!resourcesFrom) {
    fail(`${RESOURCES_REL} 缺少便携运行时。用 --resources-from <已有运行时的 checkout> 复制一份`);
  }
  const sourceRoot = path.resolve(DESKTOP_ROOT, resourcesFrom);
  if (!hasRuntime(sourceRoot)) fail(`${sourceRoot} 下也没有便携运行时`);
  const sourceProblem = runtimeArchProblem(sourceRoot, target);
  if (sourceProblem) fail(`${sourceRoot} 的便携运行时不含目标架构：${sourceProblem}`);
  for (const dir of RUNTIME_DIRS) {
    const from = path.join(sourceRoot, RESOURCES_REL, dir);
    if (!fs.existsSync(from)) continue;
    info(`resources: 复制 ${dir}/`);
    // verbatimSymlinks：原样保留相对软链（mac 的 npm / python3 / git-core 等），否则会改写成指向源 checkout
    // 的绝对路径，pkg-macos 封包时拒绝。
    fs.cpSync(from, path.join(DESKTOP_ROOT, RESOURCES_REL, dir), {
      recursive: true,
      verbatimSymlinks: true,
    });
  }
  const tap = path.join(sourceRoot, RESOURCES_REL, "tap.json");
  if (fs.existsSync(tap)) fs.copyFileSync(tap, path.join(DESKTOP_ROOT, RESOURCES_REL, "tap.json"));
}

/**
 * 组件目录：可选先整份替换成 MH 的产出；没有时按 pin 从 Release 下载。再校验，不过不出包。
 * 返回给 build.py 的环境变量。
 */
async function prepareMhBundle() {
  const dir = path.join(DESKTOP_ROOT, MH_BUNDLE_REL);
  if (mhFrom) {
    const source = path.resolve(DESKTOP_ROOT, mhFrom);
    if (!fs.existsSync(source)) fail(`--mh-from 目录不存在：${source}`);
    try {
      info(`mh: ${installMhFrom(DESKTOP_ROOT, source)}`);
    } catch (error) {
      fail(`mh: --mh-from 处理失败：${error.message}`);
    }
  } else if (!fs.existsSync(dir) && mhBaseIndex < 0) {
    try {
      const got = buildMhFromSource(DESKTOP_ROOT);
      const bytes = got.sameBytes ? "整文件也一致" : "整文件只差 zip 平台元数据";
      info(
        `mh: 从 mh/ 源码编出组件（${got.version}，${got.commit}，内容指纹和 pin 一致，${bytes}）`,
      );
    } catch (error) {
      fail(`mh: 从 mh/ 源码编组件失败：${error.message}`);
    }
  } else if (!fs.existsSync(dir)) {
    try {
      const got = await fetchMhBundle(DESKTOP_ROOT, { base: mhReleaseBase });
      info(`mh: 已下载 ${got.source}（${got.version}，${got.commit}）`);
    } catch (error) {
      fail(`mh: 自动下载失败：${error.message}`);
    }
  }
  const bundle = verifyMhBundle(DESKTOP_ROOT, {
    requireRelease: true,
    requireLock: true,
    requirePureWheel: true,
  });
  if (!bundle.present) fail(`缺 ${MH_BUNDLE_REL}。用 --mh-from <MH 的 dist/stabledge-mh> 拷一份`);
  if (bundle.failures.length > 0) fail(`组件校验不过：\n  ${bundle.failures.join("\n  ")}`);
  // P-044：MH 自己的包不能用 --collect-all（会把 .py 源码当数据文件打进 sidecar），第三方包照旧。
  const isMh = (name) => name === MH_PACKAGE || name.startsWith(`${MH_PACKAGE}.`);
  const thirdParty = bundle.collect.filter((name) => !isMh(name));
  info(
    `mh: ${bundle.manifest.mh_version}（${bundle.manifest.mh_commit}），不带源码收集：${MH_PACKAGE}；整包收集：${thirdParty.join(" ") || "无"}`,
  );
  return {
    [ENV_EXTRA_WHEELS]: bundle.wheelPath,
    [ENV_EXTRA_REQUIREMENTS]: bundle.requirementsPath,
    [ENV_COLLECT]: thirdParty.join(","),
    [ENV_COLLECT_NO_SOURCE]: MH_PACKAGE,
    [ENV_BASE_CONSTRAINTS]: requireConstraints(),
  };
}

function requireConstraints() {
  const file = sidecarConstraints();
  if (!fs.existsSync(file))
    fail(`缺 ${path.relative(DESKTOP_ROOT, file)}：本平台要先在干净 build venv 里冻一份约束快照`);
  info(`sidecar: 约束 ${path.relative(DESKTOP_ROOT, file)}`);
  return file;
}

/** 形态配置之后再叠一个 --config：tauri 按传入顺序合并，后者覆盖前者。 */
function compressionConfigArgs() {
  if (compress) {
    info("nsis: 按 tauri.conf.json 压缩");
    return [];
  }
  fs.mkdirSync(TARGET_DIR, { recursive: true });
  const file = path.join(TARGET_DIR, NO_COMPRESSION_CONFIG_NAME);
  fs.writeFileSync(file, `${JSON.stringify(NSIS_NO_COMPRESSION_CONFIG, null, 2)}\n`);
  info("nsis: 测试包不压缩（compression=none）");
  return ["--config", file];
}

function collectInstallers(startedAt) {
  const bundleDir = path.join(TARGET_DIR, "release", "bundle", "nsis");
  if (!fs.existsSync(bundleDir)) return { bundleDir, installers: [] };
  const installers = fs
    .readdirSync(bundleDir)
    .filter(
      (name) =>
        name.endsWith(".exe") &&
        fs.statSync(path.join(bundleDir, name)).mtimeMs >= startedAt - BUILD_STALE_TOLERANCE_MS,
    );
  return { bundleDir, installers };
}

/** 钥匙串里第一张匹配的证书 CN；ENV 显式指定时以 ENV 为准。 */
function findIdentity(envKey, policy, prefix) {
  if (process.env[envKey]) return process.env[envKey];
  const r = spawnSync("security", ["find-identity", "-v", "-p", policy], { encoding: "utf-8" });
  const match = (r.stdout || "").match(new RegExp(`"(${prefix}[^"]+)"`));
  return match ? match[1] : null;
}

function compareVersions(a, b) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** 保护清单 §38：随包原生运行时 / sidecar 必须含目标架构，最低系统不高于 tauri.macos.conf.json。 */
function assertMacosTargetArch(target) {
  const bin = path.join(DESKTOP_ROOT, "src-tauri", "binaries");
  const files = [
    path.join(DESKTOP_ROOT, RESOURCES_REL, "python", "bin", "python3.12"),
    path.join(DESKTOP_ROOT, RESOURCES_REL, "node", "bin", "node"),
    path.join(DESKTOP_ROOT, RESOURCES_REL, "git", "bin", "git"),
    path.join(bin, `agent-sidecar-me-${target.rustTriple}`),
    path.join(bin, `channel-connector-me-${target.rustTriple}`),
    path.join(bin, LID_HELPER_NAME.me),
  ];
  // 合盖助手用 SMAppService，部署目标就是 macOS 13（build-lid-helper-macos.mjs）；macOS 12 上 App 不注册它、
  // 合盖功能显示「需要 macOS 13」，所以只核架构不核最低系统（与团队版一致）。
  const minOsExempt = new Set([path.join(bin, LID_HELPER_NAME.me)]);
  const minOs = JSON.parse(
    fs.readFileSync(path.join(DESKTOP_ROOT, "src-tauri", "tauri.macos.conf.json"), "utf-8"),
  ).bundle?.macOS?.minimumSystemVersion;
  for (const file of files) {
    const rel = path.relative(DESKTOP_ROOT, file);
    if (!fs.existsSync(file)) fail(`缺少 ${target.rustTriple} 产物：${rel}`);
    const problem = checkBinaryArch(file, target);
    if (problem) fail(`${rel} 架构不符：${problem}`);
    if (!minOs || minOsExempt.has(file)) continue;
    const r = spawnSync("vtool", ["-arch", target.swiftArch, "-show-build", file], {
      encoding: "utf-8",
    });
    const minos = (r.stdout || "").match(/minos (\d+(?:\.\d+)*)/)?.[1];
    if (minos && compareVersions(minos, minOs) > 0) {
      const message = `${rel} 的 ${target.swiftArch} 切片要求 macOS ${minos}，高于最低系统 ${minOs}`;
      if (target.explicit) fail(message);
      console.warn(`[build-me] WARN ${message}`);
    }
  }
  info(`arch: ${files.length} 个原生产物均含 ${target.swiftArch}，最低系统 ≤ ${minOs ?? "?"}`);
}

const BINARIES_DIR = path.join(DESKTOP_ROOT, "src-tauri", "binaries");
const PARKED_BINARIES_DIR = path.join(TARGET_DIR, "parked-binaries");
/** agent-sidecar / channel-connector（含 -me / -internal 改名副本）后面的 triple。 */
const SIDECAR_TRIPLE_RE = new RegExp(
  `^(?:${EXTERNAL_BIN_SIDECARS.join("|")})(?:-me|-internal)?-((?:aarch64|x86_64)-apple-darwin)$`,
);

/** 别的 triple 的 sidecar 副本挪到 parked-binaries/（check-bundle --pre 把它们当过期产物）；返回挪走的文件名。 */
function parkOtherTripleSidecars(target) {
  if (!fs.existsSync(BINARIES_DIR)) return [];
  const parked = [];
  for (const name of fs.readdirSync(BINARIES_DIR)) {
    const triple = name.match(SIDECAR_TRIPLE_RE)?.[1];
    if (!triple || triple === target.rustTriple) continue;
    const abs = path.join(BINARIES_DIR, name);
    // 上次交叉编译被强杀时留下的本机 triple 空占位：直接删，别把 parked 里的真产物覆盖掉。
    if (fs.statSync(abs).size === 0) {
      fs.rmSync(abs, { force: true });
      continue;
    }
    fs.mkdirSync(PARKED_BINARIES_DIR, { recursive: true });
    fs.renameSync(path.join(BINARIES_DIR, name), path.join(PARKED_BINARIES_DIR, name));
    parked.push(name);
  }
  return parked;
}

/** `--sidecar-from`：复制目标 triple 的团队版名字 sidecar / connector（syncMeBinaries 再复制成 -me 名字）。 */
function installSidecarFrom(target) {
  const source = path.resolve(DESKTOP_ROOT, sidecarFrom);
  for (const stem of EXTERNAL_BIN_SIDECARS) {
    const name = `${stem}-${target.rustTriple}`;
    const from = path.join(source, name);
    if (!fs.existsSync(from)) fail(`--sidecar-from 里缺 ${name}`);
    const problem = checkBinaryArch(from, target);
    if (problem) fail(`--sidecar-from 的 ${name} 架构不符：${problem}`);
    const to = path.join(BINARIES_DIR, name);
    fs.copyFileSync(from, to);
    fs.chmodSync(to, 0o755);
    // 拷来的文件 mtime 比本次构建早；更新时间戳，check-bundle 才不会当成 stale。
    const now = new Date();
    fs.utimesSync(to, now, now);
    info(`sidecar: 放入 ${name}（来自 ${source}）`);
  }
}

/** 随包 Node（交叉编译时本机门禁期间临时换成本机 Node，见 release.mjs §53）。 */
const BUNDLED_NODE_BIN = path.join(DESKTOP_ROOT, RESOURCES_REL, "node", "bin", "node");
const BUNDLED_NODE_ASIDE = `${BUNDLED_NODE_BIN}.cross-target-aside`;

function restoreBundledNodeIfLeftAside() {
  if (!fs.existsSync(BUNDLED_NODE_ASIDE)) return false;
  fs.rmSync(BUNDLED_NODE_BIN, { force: true });
  fs.renameSync(BUNDLED_NODE_ASIDE, BUNDLED_NODE_BIN);
  return true;
}

/**
 * 保护清单 §53（照 release.mjs::createCrossHostShims）：交叉编译时本机 cargo 构建 / 测试要本机 triple 的
 * externalBin（放空占位）和能在本机执行的随包 Node（临时放本机 Node 副本）。返回还原函数；非交叉什么都不做。
 */
function createCrossHostShims(target) {
  const names = hostSidecarPlaceholderNames(target);
  if (names.length === 0) return () => {};
  const created = [];
  for (const name of names) {
    const abs = path.join(BINARIES_DIR, name);
    if (fs.existsSync(abs)) continue;
    fs.writeFileSync(abs, "", { mode: 0o755 });
    created.push(abs);
  }
  let nodeSwapped = false;
  if (fs.existsSync(BUNDLED_NODE_BIN)) {
    fs.renameSync(BUNDLED_NODE_BIN, BUNDLED_NODE_ASIDE);
    fs.copyFileSync(process.execPath, BUNDLED_NODE_BIN);
    fs.chmodSync(BUNDLED_NODE_BIN, 0o755);
    nodeSwapped = true;
  }
  const cleanup = () => {
    for (const abs of created.splice(0)) fs.rmSync(abs, { force: true });
    if (nodeSwapped) {
      nodeSwapped = false;
      restoreBundledNodeIfLeftAside();
    }
  };
  process.on("exit", cleanup);
  info(
    `cross build: 本机门禁占位 [${created.map((p) => path.basename(p)).join(", ")}]` +
      (nodeSwapped ? ` · resources/node/bin/node → 本机 node ${process.version}` : ""),
  );
  return cleanup;
}

/**
 * 随包许可（同 Windows 分支 main() 的许可 P0-1 那几步）：生成到 resources/me-licenses/，叠加
 * tauri.me.licenses.conf.json 打进 .app 的 Contents/Resources/licenses/。Python 段读本机 sidecar 构建 venv；
 * 交叉编 Intel 时 sidecar 是 Intel 机打的，包集合与本机 venv 相同、个别版本号不同（如 cryptography），许可文本不变。
 */
function generateMacosLicenses() {
  if (!fs.existsSync(BUILD_VENV_PYTHON))
    fail(
      `许可汇总要读 sidecar 构建 venv：${path.relative(DESKTOP_ROOT, BUILD_VENV_PYTHON)} 不在，` +
        "先在本机跑一次不带 --skip-sidecar 的构建（或 python build.py）",
    );
  const licVenv = path.join(TARGET_DIR, "pip-licenses-venv");
  const licPython = path.join(licVenv, "bin", "python");
  if (!fs.existsSync(licPython))
    run("pip-licenses venv", BUILD_VENV_PYTHON, ["-m", "venv", licVenv]);
  run("pip-licenses", licPython, [
    "-m",
    "pip",
    "install",
    "--disable-pip-version-check",
    "-q",
    PIP_LICENSES_SPEC,
  ]);
  for (const manifest of ["src-tauri/Cargo.toml", "tui/Cargo.toml"])
    run(`cargo fetch (${manifest})`, "cargo", ["fetch", "--locked", "--manifest-path", manifest]);
  run("licenses", "node", [
    "scripts/gen-third-party-licenses.mjs",
    "--python",
    BUILD_VENV_PYTHON,
    "--pip-licenses-python",
    licPython,
  ]);
  run("check:licenses", "node", ["scripts/check-release-me-licenses.mjs", "--require-files"]);
}

/** 叠加配置和 mac 配置合并后 .app 里确实有 licenses/ 四个文件且不空（check-bundle 不核这一项）。 */
function assertMacosLicensesBundled(appPath) {
  const dir = path.join(appPath, "Contents", "Resources", LICENSES_BUNDLE_DIR);
  const missing = LICENSE_FILES.filter((name) => {
    const file = path.join(dir, name);
    return !fs.existsSync(file) || fs.statSync(file).size === 0;
  });
  if (missing.length > 0) fail(`.app 里缺许可文件（${dir}）：${missing.join("、")}`);
  info(`licenses: .app 内 ${LICENSES_BUNDLE_DIR} ${LICENSE_FILES.length} 个文件 ✓`);
}

/** 本机门禁：Me 形态检查（含 cargo）、mac 防回退测试、pc-host 测试。 */
function runMacosGates() {
  run("check:me (full)", "node", ["scripts/check-me-flavor.mjs", "--full"]);
  run("test:macos-guards", "npx", ["vitest", "run", ...MACOS_GUARD_TESTS]);
  run("test:pc-host", "node", ["scripts/build-pc-control-macos.mjs", "--test"]);
}

/**
 * macOS（保护清单 §98）：静态门禁 → 运行时与组件 → sidecar → 随包 node_modules、不签名先编 pc-host / 合盖助手 →
 * 本机门禁 → 随包许可 → 预签名随包原生程序 →
 * tauri build（.app，核 licenses/）→ pkg-macos 封 PKG → 签名时公证 → 用封包后的 .app 打应用内更新包 →
 * check-bundle --post。
 */
async function buildMacos() {
  const linkerFix = applyMacosLinkerWorkaround(process.env);
  if (linkerFix) info(`macOS linker workaround: ${linkerFix}=${process.env[linkerFix]}`);
  // §98：公开导出树经 Windows 后丢了可执行位，随包 rg / ffmpeg 与交叉链接包装要补回来。
  for (const rel of ensureMacosTrackedExecutables(DESKTOP_ROOT)) info(`chmod +x ${rel}`);
  const startedAt = Date.now();
  const target = resolveMacosTargetOrExit("build-me");
  info(`macOS target: ${describeMacosTarget(target)}`);
  if (target.cross && !skipSidecar) {
    fail(
      `交叉编译 ${target.rustTriple} 必须带 --skip-sidecar：PyInstaller 只出本机架构，` +
        "先在目标架构机器上打好 sidecar / connector，用 --sidecar-from 放进来。",
    );
  }
  if (sidecarFrom && !skipSidecar) fail("--sidecar-from 要与 --skip-sidecar 同用");
  // 保护清单 §53：交叉编译时 RUSTFLAGS 不到本机 proc-macro，改用本机 triple 的 linker 包装补 -no_fixup_chains。
  const hostLinker = applyMacosCrossHostLinker(
    process.env,
    target,
    path.dirname(fileURLToPath(import.meta.url)),
  );
  if (hostLinker) info(`macOS cross host linker: ${hostLinker}=${process.env[hostLinker]}`);
  if (restoreBundledNodeIfLeftAside()) info("cross build: 还原了上次遗留的目标架构 Node");
  const appIdentity = noSign
    ? null
    : findIdentity("APPLE_DEVELOPER_ID_APPLICATION", "codesigning", "Developer ID Application: ");
  const installerIdentity = noSign
    ? null
    : findIdentity("APPLE_DEVELOPER_ID_INSTALLER", "basic", "Developer ID Installer: ");
  const signed = Boolean(appIdentity && installerIdentity);
  if (extraConfig && signed) fail("--extra-config 的测试包请带 --no-sign，不签名、不公证");
  info(
    signed
      ? `signing: Developer ID + 公证 · ${appIdentity}`
      : noSign
        ? "signing: --no-sign，出未签名包"
        : "signing: 钥匙串缺 Developer ID Application / Installer 证书，出未签名包",
  );

  // 同 Windows 分支：先只跑静态检查和发版门禁；含 cargo 的 --full 要等 sidecar 就位（见下）。
  run("check:me", "node", ["scripts/check-me-flavor.mjs"]);
  run("check:release:me", "npm", ["run", "check:release:me"]);
  prepareResources(target);
  const sidecarEnv = { ...process.env, ...(await prepareMhBundle()), STABLEDGE_FLAVOR: "me" };
  const parked = parkOtherTripleSidecars(target);
  if (parked.length > 0)
    info(`binaries: 其它 triple 的副本挪到 parked-binaries/：${parked.join(", ")}`);
  if (skipSidecar) {
    if (sidecarFrom) installSidecarFrom(target);
    info("sidecar: 复用 src-tauri/binaries 现有产物（须是用同一份组件打的）");
  } else {
    const python = process.env.STABLEDGE_PYTHON || "python3";
    run("python build.py", python, ["build.py"], { cwd: PYTHON_DIR, env: sidecarEnv });
  }
  for (const name of syncMeBinaries(DESKTOP_ROOT)) info(`binaries: ${name}`);
  // office-worker 与 skill-runtime 的 node_modules 不入 git 却随包分发，按 lockfile 重装；
  // 本机门禁的 cargo check 要它们在（tauri 配置列为资源），所以放在门禁之前（§98：干净导出树里先前缺这一步）。
  run("office-worker:install", "npm", ["run", "office-worker:install"]);
  run("skill-runtime:install", "npm", ["run", "skill-runtime:install"]);
  // 保护清单 §65：交叉编 Intel 时 npm ci 装的是本机架构的 esbuild，换成目标架构。
  if (target.cross)
    run("skill-runtime-macos-cross", "node", ["scripts/skill-runtime-macos-cross.mjs"]);
  // pc-host 与合盖助手是 gitignore 的本机产物，tauri.macos 配置按单文件列出，cargo check 缺了就失败；
  // 门禁前先不签名编一份，下面预签名步骤会 --force 重编并签名（§98）。
  buildMacosPcControlHost(DESKTOP_ROOT, null);
  buildMacosLidHelper(DESKTOP_ROOT, null, LID_HELPER_NAME.me);
  // 交叉编译时本机门禁要等 check-bundle --pre 之后加占位再跑（见下）。
  if (!target.cross) runMacosGates();
  // 内置技能的 Python 依赖钉版本装进 resources/python（交叉时按目标平台取 wheel，§64），必须早于下面的预签名。
  run("python-skill-deps:install", "npm", ["run", "python-skill-deps:install"]);
  run("check-bundle --pre", "node", ["scripts/check-bundle.mjs", "--pre", "darwin"]);
  if (target.cross) {
    const removeHostShims = createCrossHostShims(target);
    try {
      runMacosGates();
    } finally {
      removeHostShims();
    }
  }
  generateMacosLicenses();

  try {
    info(`bundled CPython ✓ (${assertBundledMacosPython(DESKTOP_ROOT)})`);
    if (signed)
      info(
        `bundled CPython 预签名 ${signBundledMacosPython(DESKTOP_ROOT, appIdentity)} 个 Mach-O ✓`,
      );
    buildMacosPcControlHost(DESKTOP_ROOT, signed ? appIdentity : null);
    buildMacosLidHelper(DESKTOP_ROOT, signed ? appIdentity : null, LID_HELPER_NAME.me);
  } catch (e) {
    fail(e.message);
  }
  assertMacosTargetArch(target);

  const env = {
    ...process.env,
    CARGO_TARGET_DIR: TARGET_DIR,
    STABLEDGE_BUILD_CHANNEL: "me",
    VITE_STABLEDGE_FLAVOR: "me",
    VITE_STABLEDGE_UPDATER_ENABLED: "1",
  };
  delete env[ENV_POLICY_URL];
  for (const key of NOTARIZE_ENV_KEYS) delete env[key];
  const tauriArgs = ["run", "tauri", "build", "--", "--ci", "--features", "me"];
  tauriArgs.push("--config", ME_CONFIG, "--config", ME_MACOS_CONFIG, "--config", LICENSES_CONFIG);
  if (signed) {
    // 证书 CN 是公开值；私钥留在钥匙串，不经过参数或文件。
    fs.writeFileSync(
      SIGN_CONFIG,
      JSON.stringify({ bundle: { macOS: { signingIdentity: appIdentity } } }),
    );
    tauriArgs.push("--config", SIGN_CONFIG);
  } else tauriArgs.push("--no-sign");
  if (extraConfig) {
    const policyUrl = testUpdatePolicyUrl(extraConfig);
    if (policyUrl) env[ENV_POLICY_URL] = policyUrl;
    info(`config: 叠加 ${extraConfig}（测试用，这个包不对外）；策略地址 ${policyUrl ?? "官方"}`);
    tauriArgs.push("--config", extraConfig);
  }
  if (target.explicit) tauriArgs.push("--target", target.rustTriple);
  try {
    run("tauri build", "npm", tauriArgs, { env });
  } finally {
    fs.rmSync(SIGN_CONFIG, { force: true });
  }

  const version = JSON.parse(
    fs.readFileSync(path.join(DESKTOP_ROOT, "package.json"), "utf-8"),
  ).version;
  const bundleDir = path.join(
    TARGET_DIR,
    ...(target.explicit ? [target.rustTriple] : []),
    "release",
    "bundle",
  );
  const appPath = path.join(bundleDir, "macos", `${PRODUCT_NAME}.app`);
  assertMacosLicensesBundled(appPath);
  const pkgName = `${PRODUCT_NAME}_${version}_${target.pkgArch}.pkg`;
  const pkgPath = path.join(bundleDir, "pkg", pkgName);
  const signEnv = signed
    ? {
        ...process.env,
        STABLEDGE_RELEASE_SIGNED: "1",
        APPLE_DEVELOPER_ID_APPLICATION: appIdentity,
        APPLE_DEVELOPER_ID_INSTALLER: installerIdentity,
      }
    : { ...process.env, STABLEDGE_RELEASE_SIGNED: "0" };
  // 关组件重定位：本机已登记同 identifier 的 .app（哪怕在构建目录里）时，Installer 会原地覆盖它而不装进 /Applications。
  run("pkg-macos", "node", ["scripts/pkg-macos.mjs", "--no-relocate", appPath, pkgPath], {
    env: signEnv,
  });
  if (signed) {
    const profile = process.env.APPLE_NOTARYTOOL_PROFILE || DEFAULT_NOTARY_PROFILE;
    run("notarize-macos", "node", ["scripts/notarize-macos.mjs", pkgPath], {
      env: { ...signEnv, APPLE_NOTARYTOOL_PROFILE: profile },
    });
  }
  // 应用内更新包：用 pkg-macos 修好软链、re-seal 之后的同一份 .app 打（§46）；不签，带到 Windows 发版机签。
  const archiveName = `${PRODUCT_NAME}_${version}_${target.pkgArch}.app.tar.gz`;
  const archivePath = path.join(bundleDir, "macos", archiveName);
  fs.rmSync(archivePath, { force: true });
  run("updater archive", "tar", tarCreateArgs(appPath, archivePath));
  run("check-bundle --post", "node", ["scripts/check-bundle.mjs", "--post", "darwin"], {
    env: {
      ...signEnv,
      CARGO_TARGET_DIR: TARGET_DIR,
      STABLEDGE_BUNDLE_FLAVOR: "me",
      STABLEDGE_BUILD_START_MS: String(startedAt),
      STABLEDGE_UPDATER_REQUIRED: "0",
    },
  });

  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  for (const file of [pkgPath, archivePath]) {
    fs.copyFileSync(file, path.join(OUTPUT_DIR, path.basename(file)));
    info(`OK · ${path.join(OUTPUT_DIR, path.basename(file))}`);
  }
  info(`耗时 ${Math.round((Date.now() - startedAt) / 1000)}s`);
}

/**
 * 随包分发、但不入 git 的依赖按各自 lockfile 重装（同 release.mjs 第 3 步）：office-worker、
 * skill-runtime（tsx/esbuild，缺了正式包启动即报 RESOURCE_BUNDLED_TSX_MISSING）、内置技能的 Python 依赖。
 * 不依赖构建机上碰巧残留的 node_modules；工作树里只有占位时也能出完整的包。
 */
function installBundledDeps() {
  for (const script of [
    "office-worker:install",
    "skill-runtime:install",
    "python-skill-deps:install",
  ]) {
    run(script, "npm", ["run", script]);
  }
}

async function main() {
  if (process.platform === "darwin") return buildMacos();
  if (process.platform !== "win32") fail("Me 只出 Windows NSIS 安装包与 macOS PKG");
  const signed = !noSign;
  if (signed) checkSigningSetup();

  const startedAt = Date.now();
  // 先只跑静态检查：新克隆的仓库里 src-tauri/binaries/ 是空的，--full 里的 cargo 要等 sidecar 打出来
  // 才过得了 tauri-build 的 externalBin 检查（可编性审查 F）。
  run("check:me", "node", ["scripts/check-me-flavor.mjs"]);
  run("check:release:me", "npm", ["run", "check:release:me"]);
  prepareResources();
  installBundledDeps();
  // STABLEDGE_FLAVOR=me：build.py 据此不打团队版路由模块，也不跑团队路由自检（python/app/flavor.py）。
  const sidecarEnv = { ...process.env, ...(await prepareMhBundle()), STABLEDGE_FLAVOR: "me" };

  if (skipSidecar) info("sidecar: 复用 src-tauri/binaries 现有产物（须是用同一份组件打的）");
  else run("python build.py", "python", ["build.py"], { cwd: PYTHON_DIR, env: sidecarEnv });
  for (const name of syncMeBinaries(DESKTOP_ROOT)) info(`binaries: ${name}`);
  run("check:me (full)", "node", ["scripts/check-me-flavor.mjs", "--full"]);
  // 许可汇总要读 sidecar 构建 venv 里的包，所以放在 build.py 之后。pip-licenses 装在 cargo 产物目录下
  // 单独的 venv 里，不往构建 venv（会打进 sidecar）里装；cargo about 走 --offline，先把两个 crate 的依赖 fetch 好。
  const licVenv = path.join(TARGET_DIR, "pip-licenses-venv");
  const licPython =
    process.platform === "win32"
      ? path.join(licVenv, "Scripts", "python.exe")
      : path.join(licVenv, "bin", "python");
  if (!fs.existsSync(licPython))
    run("pip-licenses venv", BUILD_VENV_PYTHON, ["-m", "venv", licVenv]);
  run("pip-licenses", licPython, [
    "-m",
    "pip",
    "install",
    "--disable-pip-version-check",
    "-q",
    PIP_LICENSES_SPEC,
  ]);
  for (const manifest of ["src-tauri/Cargo.toml", "tui/Cargo.toml"])
    run(`cargo fetch (${manifest})`, "cargo", ["fetch", "--locked", "--manifest-path", manifest]);
  run("licenses", "node", [
    "scripts/gen-third-party-licenses.mjs",
    "--python",
    BUILD_VENV_PYTHON,
    "--pip-licenses-python",
    licPython,
  ]);
  run("check:licenses", "node", ["scripts/check-release-me-licenses.mjs", "--require-files"]);

  const env = {
    ...process.env,
    CARGO_TARGET_DIR: TARGET_DIR,
    STABLEDGE_BUILD_CHANNEL: "me",
    VITE_STABLEDGE_FLAVOR: "me",
    VITE_STABLEDGE_UPDATER_ENABLED: "1",
  };
  // 正式包只用代码里的官方策略地址，不吃外面带进来的测试地址。
  delete env[ENV_POLICY_URL];
  const tauriArgs = ["run", "tauri", "build", "--", "--ci", "--features", "me"];
  if (!signed) tauriArgs.push("--no-sign");
  tauriArgs.push("--bundles", "nsis", "--config", ME_CONFIG, "--config", LICENSES_CONFIG);
  tauriArgs.push(...compressionConfigArgs());
  if (signed) {
    // 未加密私钥也要显式给空口令，否则 tauri 会停下来等键盘输入。
    env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD = process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? "";
    // 智能应用控制对每个被加载的 PE 验签：包内资源里没签名的在 bundler 之前补签（同 release.mjs）。
    run("sign-bundled-pe", "node", [
      "scripts/sign-bundled-pe.mjs",
      ...bundleSignDirs(DESKTOP_ROOT),
    ]);
    tauriArgs.push(...signingConfigArgs());
  }
  if (extraConfig) {
    const policyUrl = testUpdatePolicyUrl(extraConfig);
    if (policyUrl) env[ENV_POLICY_URL] = policyUrl;
    info(`config: 叠加 ${extraConfig}（测试用，这个包不对外）；策略地址 ${policyUrl ?? "官方"}`);
    tauriArgs.push("--config", extraConfig);
  }
  run("tauri build", "npm", tauriArgs, { env });

  const { bundleDir, installers } = collectInstallers(startedAt);
  if (installers.length === 0) fail(`没有找到本次构建的 NSIS 安装包：${bundleDir}`);
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  for (const name of installers) {
    const built = path.join(bundleDir, name);
    if (signed) {
      if (verifyWindowsFile(built) !== 0) fail(`安装包验签不过：${built}`);
      if (!fs.existsSync(`${built}.sig`)) fail(`没有生成更新签名：${built}.sig`);
      fs.copyFileSync(`${built}.sig`, path.join(OUTPUT_DIR, `${name}.sig`));
    }
    fs.copyFileSync(built, path.join(OUTPUT_DIR, name));
    info(`OK · ${path.join(OUTPUT_DIR, name)}${signed ? "（已签名，带 .sig）" : ""}`);
  }
  info(`耗时 ${Math.round((Date.now() - startedAt) / 1000)}s`);
}

await main();
