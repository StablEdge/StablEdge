#!/usr/bin/env node
/**
 * 编 Linux 包里另编的三个程序（都不在主程序的构建里），按名字给，放到出包时取它们的位置 src-tauri/binaries/<程序名>：
 *   - cli：命令行小程序 stabledge（tui/ 这个独立的 crate 开 feature cli-bin），图形包里是 /usr/bin/stabledge（Q-321 甲），
 *     打包配置 tauri.linux-release.conf.json 的 files 从这里取；
 *   - tui：终端版客户端（同一个 crate 开 feature client-bin，cargo 的 bin 名 stabledge-tui），只进纯终端包；
 *   - host：纯终端宿主（主 crate 关掉默认 feature、只开 terminal-host，bin 名 stabledge-host），只进纯终端包。
 *   这两个在包里和 binaries/ 下按包名改名：<包名>-tui、<包名>-host（官方版名字不变，Me 是 stabledge-me-tui、-host）。
 * 后两个由改纯终端包的那一步（repack-terminal.mjs）从这里取；图形包不带它们（Q-296）。
 *
 * 编完当场查，不合格就不往出包的位置放：
 *   - 小程序和客户端是纯客户端：没链图形界面的库、大小在纯客户端的上限以内；宿主也不许链图形界面的库
 *    （规则在 package-tui.mjs，包检查用的是同一套）。主 crate 里另有带内嵌宿主的同名程序，防的是编成了那一个；
 *   - 在这台机器上起得来，`--version` 打出的就是这次出包的版本。
 * 小程序和客户端的版本是编译时经环境变量 STABLEDGE_APP_VERSION 给的（tui/src/bin/*.rs；没给时退回客户端库自己的
 * 版本号，和包的版本不是一回事）；宿主打的是主 crate 的版本号，四个版本文件一致时就是包的版本，对不上照样失败。
 * 没给版本、或者不是三段数字，这里直接失败。
 * 产品形态（STABLEDGE_LINUX_PRODUCT）要多开的 feature 只从产品表的 cargoFeatures 取，三个程序都开（Me 是 me：
 * 宿主 crate 和 tui/ 都叫这个名字，编出来的数据根、标识、互斥锁才是 Me 的）。不许从命令行另给：编成别的形态、
 * 装进这个形态的包里，包检查未必看得出来。
 *
 * 用法（在仓库根执行，只在 Linux x86_64 上）：
 *   STABLEDGE_APP_VERSION=<版本> node scripts/linux/build-tui-client.mjs <cli|tui|host>...
 * 要求：cargo。都按提交进仓库的锁文件编（--locked）；产物目录在 src-tauri/target/ 下面（已经被 git 忽略），
 * 不在 tui/ 里留东西。
 * 退出码：0 成功，1 失败，2 用法不对，3 平台或架构不支持。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  APP_VERSION_ENV,
  BIN_NAME,
  CLIENT_FEATURE,
  CLIENT_MANIFEST,
  CLIENT_TARGET_SUBDIR,
  CLI_BIN_NAME,
  CLI_FEATURE,
  HOST_BIN_NAME,
  HOST_FEATURE,
  HOST_TARGET_SUBDIR,
  PROFILE_DIR,
} from "../tui-dist-lib.mjs";
import { EXIT, TAURI_DIR, VERSION_FLAG } from "./build-sandbox-launcher.mjs";
import { CURRENT_PRODUCT } from "./linux-product.mjs";
import { CLI_PROGRAM, HOST_PROGRAM, TUI_PROGRAM } from "./package-constants.mjs";
import { neededLibraries } from "./package-elf.mjs";
import { hostProblems, tuiClientProblems } from "./package-tui.mjs";
import { PROBE_TIMEOUT_MS, SUPPORTED_PLATFORM } from "./runtimes-constants.mjs";
import { versionProblem } from "./version-rule.mjs";

export { APP_VERSION_ENV };

/** 能编的三个程序的名字（命令行上给的就是这几个）。 */
export const PROGRAM = { CLI: "cli", TUI: "tui", HOST: "host" };
/** 编完查哪一套：纯客户端（链的库和大小）还是宿主（只查链的库）。 */
const CHECK = { CLIENT: "client", HOST: "host" };
/** 产物目录都放在主程序的产物目录下面：那里已经被 git 忽略，tui/ 下面的 target 没有。 */
const TARGET_ROOT = `${TAURI_DIR}/target`;
const HOST_MANIFEST = `${TAURI_DIR}/Cargo.toml`;

/**
 * 每个程序怎么编：crate 清单（相对仓库根）、关不关默认 feature、开哪个 feature、可执行文件名、产物目录（相对仓库根）、
 * 包里的位置、编完查哪一套。客户端和小程序共用编译目录：feature 不同，cargo 按指纹分开存，名字也不同，互不覆盖。
 * 宿主用和 scripts/tui-dist.mjs 同一个目录（no-gui），不和主程序带图形的那一份抢产物。
 */
export const PROGRAM_BUILDS = {
  [PROGRAM.CLI]: {
    manifest: CLIENT_MANIFEST,
    noDefaultFeatures: false,
    feature: CLI_FEATURE,
    bin: CLI_BIN_NAME,
    targetDir: `${TARGET_ROOT}/${CLIENT_TARGET_SUBDIR}`,
    installed: CLI_PROGRAM,
    check: CHECK.CLIENT,
  },
  [PROGRAM.TUI]: {
    manifest: CLIENT_MANIFEST,
    noDefaultFeatures: false,
    feature: CLIENT_FEATURE,
    bin: BIN_NAME,
    targetDir: `${TARGET_ROOT}/${CLIENT_TARGET_SUBDIR}`,
    installed: TUI_PROGRAM,
    check: CHECK.CLIENT,
  },
  [PROGRAM.HOST]: {
    manifest: HOST_MANIFEST,
    noDefaultFeatures: true,
    feature: HOST_FEATURE,
    bin: HOST_BIN_NAME,
    targetDir: `${TARGET_ROOT}/${HOST_TARGET_SUBDIR}`,
    installed: HOST_PROGRAM,
    check: CHECK.HOST,
  },
};

const LOG_PREFIX = "[build-tui-client]";
const SUPPORTED_ARCH = "x64";
const CARGO_COMMAND = "cargo";
const BINARIES_DIR = "binaries";
const EXEC_MODE = 0o755;
/** 启动器那边的退出码没有「用法不对」，这里另定，和别的脚本一样用 2。 */
export const USAGE_EXIT = 2;
const USAGE = `用法：${APP_VERSION_ENV}=<版本> node scripts/linux/build-tui-client.mjs <${Object.values(PROGRAM).join("|")}>...`;

class BuildError extends Error {}
class UsageError extends Error {}

/** 编好的程序放在哪、出包时从哪取：相对 src-tauri 的写法（打包配置的 files 用的就是它）。 */
export function bundleSource(program) {
  return `${BINARIES_DIR}/${PROGRAM_BUILDS[program].bin}`;
}

/** 编好的程序在磁盘上的位置（出包那一步把它交给改纯终端包的脚本）。 */
export function stagedProgram(repoRoot, program) {
  return path.join(repoRoot, TAURI_DIR, ...bundleSource(program).split("/"));
}

/** 打包配置让图形包多装的这一个文件：包里的路径 → 源文件（相对 src-tauri）。 */
export function bundledFile() {
  return { [CLI_PROGRAM]: bundleSource(PROGRAM.CLI) };
}

/** 命令行上给的名字：至少一个，都得认识，不许重复。 */
export function parsePrograms(argv) {
  if (argv.length === 0) throw new UsageError(`没说编哪个。${USAGE}`);
  const unknown = argv.filter((name) => !Object.hasOwn(PROGRAM_BUILDS, name));
  if (unknown.length > 0) throw new UsageError(`不认识：${unknown.join("、")}。${USAGE}`);
  if (new Set(argv).size !== argv.length) throw new UsageError(`给重了：${argv.join(" ")}`);
  return argv;
}

/** 这个程序要开的 feature：它自己的那一个加上产品形态的（逗号连，cargo 的写法）。 */
export function featuresOf(program, product = CURRENT_PRODUCT) {
  return [PROGRAM_BUILDS[program].feature, ...product.cargoFeatures].join(",");
}

/** 一个程序的构建命令、产物位置、放到哪。env 是当前环境变量。 */
export function buildPlan(repoRoot, env, program, product = CURRENT_PRODUCT) {
  const spec = PROGRAM_BUILDS[program];
  const manifest = path.join(repoRoot, ...spec.manifest.split("/"));
  const targetDir = path.join(repoRoot, ...spec.targetDir.split("/"));
  return {
    program,
    installed: spec.installed,
    check: spec.check,
    command: CARGO_COMMAND,
    args: [
      "build",
      "--release",
      // 依赖版本以提交进仓库的锁文件为准，对不上就失败，不悄悄换版本。
      "--locked",
      "--manifest-path",
      manifest,
      ...(spec.noDefaultFeatures ? ["--no-default-features"] : []),
      "--features",
      featuresOf(program, product),
      "--bin",
      spec.bin,
      // 目标目录写明：环境里设了 CARGO_TARGET_DIR 时产物会落到别处，下面就找不到了。
      "--target-dir",
      targetDir,
    ],
    cwd: repoRoot,
    env,
    manifest,
    version: env[APP_VERSION_ENV] ?? "",
    product: path.join(targetDir, PROFILE_DIR, spec.bin),
    destination: stagedProgram(repoRoot, program),
  };
}

/** 这次给的版本能不能用；能用返回 null，不能用返回原因。 */
export function appVersionProblem(version) {
  if (!version) {
    return `没有 ${APP_VERSION_ENV}：客户端的版本是编译时给的，没给它会报自己那个库的版本号，和包对不上`;
  }
  const problem = versionProblem(version);
  return problem ? `${APP_VERSION_ENV} 不能用：${problem}` : null;
}

/**
 * `--version` 应该打出的那一行：程序名加这次出包的版本（客户端和 tui/src/lib.rs 的 version_line 同口径，
 * 小程序见 tui/src/bin/cli.rs，宿主见 src-tauri/src/host_bin/stabledge_host.rs）。
 */
export function expectedVersionLine(program, version) {
  return `${PROGRAM_BUILDS[program].bin} ${version}`;
}

/** 编完当场查的那一套：返回不合格项。 */
export function builtProblems(plan, { bytes, libraries }) {
  return plan.check === CHECK.HOST
    ? hostProblems(plan.installed, { libraries })
    : tuiClientProblems(plan.installed, { bytes, libraries });
}

function log(message) {
  console.log(`${LOG_PREFIX} ${message}`);
}

function build(plan) {
  log(`${plan.command} ${plan.args.join(" ")}（${APP_VERSION_ENV}=${plan.version}）`);
  const result = spawnSync(plan.command, plan.args, {
    cwd: plan.cwd,
    env: plan.env,
    stdio: "inherit",
  });
  if (result.error || result.status !== 0) {
    const reason = result.error ? result.error.message : `exit=${result.status}`;
    throw new BuildError(`${plan.program} 构建失败（${reason}）`);
  }
}

function verify(plan) {
  const bytes = fs.readFileSync(plan.product);
  let libraries;
  try {
    libraries = neededLibraries((offset, length) => bytes.subarray(offset, offset + length));
  } catch (err) {
    throw new BuildError(
      `读不出 ${plan.product} 要哪些库：${err instanceof Error ? err.message : err}`,
    );
  }
  const problems = builtProblems(plan, { bytes: bytes.length, libraries });
  if (problems.length > 0) throw new BuildError(problems.join("；"));
  const expected = expectedVersionLine(plan.program, plan.version);
  const probe = spawnSync(plan.product, [VERSION_FLAG], {
    encoding: "utf-8",
    timeout: PROBE_TIMEOUT_MS,
  });
  const actual = String(probe.stdout ?? "").trim();
  if (probe.error || probe.status !== 0 || actual !== expected) {
    const reason = probe.error ? probe.error.message : `exit=${probe.status}`;
    throw new BuildError(
      `${plan.product} ${VERSION_FLAG} 应打出 "${expected}"，实际 "${actual}"（${reason}）`,
    );
  }
  return { expected, bytes: bytes.length, libraries };
}

function main(argv) {
  if (process.platform !== SUPPORTED_PLATFORM || process.arch !== SUPPORTED_ARCH) {
    console.error(
      `${LOG_PREFIX} 只能在 ${SUPPORTED_PLATFORM} ${SUPPORTED_ARCH} 上运行，当前 ${process.platform} ${process.arch}`,
    );
    return EXIT.UNSUPPORTED_PLATFORM;
  }
  const programs = parsePrograms(argv);
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  const plans = programs.map((program) => buildPlan(repoRoot, process.env, program));
  const unusable = appVersionProblem(plans[0].version);
  if (unusable) throw new BuildError(unusable);
  const absent = plans.filter((plan) => !fs.existsSync(plan.manifest));
  if (absent.length > 0) {
    throw new BuildError(
      `这份源码里没有 ${absent.map((plan) => path.relative(repoRoot, plan.manifest)).join("、")}，编不了 ${absent.map((plan) => plan.program).join("、")}`,
    );
  }
  for (const plan of plans) {
    build(plan);
    const { expected, bytes, libraries } = verify(plan);
    fs.mkdirSync(path.dirname(plan.destination), { recursive: true });
    fs.copyFileSync(plan.product, plan.destination);
    // 权限写死：打包工具原样照搬，不能跟着当时的 umask 带上同组可写位。
    fs.chmodSync(plan.destination, EXEC_MODE);
    log(
      `${expected}，${bytes} 字节，要的库：${libraries.join("、") || "没有"} → ${plan.destination}`,
    );
  }
  return EXIT.OK;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    if (err instanceof UsageError) {
      console.error(`${LOG_PREFIX} ${err.message}`);
      process.exitCode = USAGE_EXIT;
    } else if (err instanceof BuildError) {
      console.error(`${LOG_PREFIX} 失败：${err.message}`);
      process.exitCode = EXIT.FAILED;
    } else {
      throw err;
    }
  }
}
