#!/usr/bin/env node
/**
 * StablEdge Me 打包（me 分支专有）：数据与团队版完全隔离（见 src-tauri/src/flavor.rs）。
 *
 * 用法：
 *   node scripts/build-me.mjs [--skip-sidecar] [--resources-from <checkout>] [--mh-from <dir>]
 *                             [--mh-release-base <url|dir>] [--no-sign] [--compress]
 *                             [--extra-config <file>]
 *
 *   --skip-sidecar    复用 src-tauri/binaries 下已有的 sidecar / connector，跳过 `python build.py`。
 *   --resources-from  src-tauri/resources 下的便携运行时（python/node/git）不进 git；
 *                     本 checkout 缺失时从另一个 checkout 复制。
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
import { syncMeBinaries } from "./me-binaries.mjs";
import { MH_BUNDLE_REL, MH_PACKAGE, verifyMhBundle } from "./me-mh-bundle.mjs";
import {
  buildMhFromSource,
  fetchMhBundle,
  installMhFrom,
  MH_RELEASE_BASE,
} from "./me-mh-fetch.mjs";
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
// sidecar 基础依赖的版本快照；MH 的 lock 对着它编，两边要一起改。
const SIDECAR_CONSTRAINTS = path.join(DESKTOP_ROOT, "scripts", "me-sidecar-constraints.txt");

const argv = process.argv.slice(2);
const skipSidecar = argv.includes("--skip-sidecar");
const noSign = argv.includes("--no-sign");
const compress = argv.includes("--compress");
const resourcesFromIndex = argv.indexOf("--resources-from");
const resourcesFrom = resourcesFromIndex >= 0 ? argv[resourcesFromIndex + 1] : null;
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

function prepareResources() {
  if (hasRuntime(DESKTOP_ROOT)) {
    info("resources: 本 checkout 已有便携运行时");
    return;
  }
  if (!resourcesFrom) {
    fail(`${RESOURCES_REL} 缺少便携运行时。用 --resources-from <已有运行时的 checkout> 复制一份`);
  }
  const sourceRoot = path.resolve(DESKTOP_ROOT, resourcesFrom);
  if (!hasRuntime(sourceRoot)) fail(`${sourceRoot} 下也没有便携运行时`);
  for (const dir of RUNTIME_DIRS) {
    const from = path.join(sourceRoot, RESOURCES_REL, dir);
    if (!fs.existsSync(from)) continue;
    info(`resources: 复制 ${dir}/`);
    fs.cpSync(from, path.join(DESKTOP_ROOT, RESOURCES_REL, dir), { recursive: true });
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
    [ENV_BASE_CONSTRAINTS]: SIDECAR_CONSTRAINTS,
  };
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
  if (process.platform !== "win32") fail("Me 目前只出 Windows NSIS 安装包");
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
