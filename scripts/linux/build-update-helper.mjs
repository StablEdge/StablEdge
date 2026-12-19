#!/usr/bin/env node
/**
 * 编更新安装小程序（src-tauri/update-helper，独立的 crate，不在主程序的构建里），连同 pkexec 认它的授权文件
 * 一起放到打包配置取它们的位置 src-tauri/binaries/。装好以后小程序在 /usr/libexec/stabledge/，授权文件在
 * /usr/share/polkit-1/actions/。
 *
 * 只有带应用内更新的包才带这两个文件：build-packages 只在带更新时跑这个脚本，并把 bundleFilesOverride()
 * 这一段配置传给打包工具。不带更新的包不该多带一个以 root 身份运行的程序。
 *
 * 小程序以 root 身份运行，编完当场查几样，不合格就不往打包位置放：
 *   - 静态链接（不能让动态库的搜索路径影响它）；
 *   - 内置的更新公钥就是这次出包给主程序的那一把（环境变量 STABLEDGE_UPDATER_PUBKEY），程序里也只有这一把；
 *   - 在这台机器上起得来：不带参数跑一次，应当拒绝并打出约定的那一行。
 * 公钥没给、或者不是更新公钥的写法，直接失败，不等 cargo 来报。
 *
 * 用法（在仓库根执行，只在 Linux x86_64 上）：
 *   STABLEDGE_UPDATER_PUBKEY=<公钥> node scripts/linux/build-update-helper.mjs
 * 要求：cargo；glibc 的静态库 libc.a（Ubuntu 的 libc6-dev 自带，Fedora 要另装 glibc-static）。
 * 退出码：0 成功，1 失败，3 平台或架构不支持。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { UPDATER_ENV } from "../release-updater.mjs";
import { EXIT, STATIC_RUSTFLAG, TARGET_TRIPLE, TAURI_DIR } from "./build-sandbox-launcher.mjs";
import { CURRENT_PRODUCT } from "./linux-product.mjs";
import {
  PKG_KIND,
  UPDATE_HELPER_CRATE,
  UPDATE_HELPER_NAME,
  UPDATE_HELPER_PROGRAM,
  UPDATE_POLICY_FILE,
  UPDATE_POLICY_NAME,
  UPDATE_POLICY_SOURCE,
} from "./package-constants.mjs";
import { isDynamicallyLinked } from "./package-elf.mjs";
import {
  HELPER_REFUSAL_ARGS,
  HELPER_REFUSAL_EXIT,
  HELPER_REFUSAL_LINE,
  UPDATE_HELPER_MODE,
  UPDATE_POLICY_MODE,
  helperRefused,
  pubkeyKeyLine,
  pubkeysIn,
} from "./package-update-helper.mjs";
import { PROBE_TIMEOUT_MS, SUPPORTED_PLATFORM } from "./runtimes-constants.mjs";

/** 打包工具从这两处取小程序和授权文件，相对 src-tauri。授权文件也拷一份过来，是为了把权限写死。 */
export const HELPER_BUNDLE_SOURCE = `binaries/${UPDATE_HELPER_NAME}`;
export const POLICY_BUNDLE_SOURCE = `binaries/${UPDATE_POLICY_NAME}`;
/**
 * cargo 编出来的程序名（src-tauri/update-helper/Cargo.toml 的 [[bin]]）。各形态都是这一个，拷到打包位置时才按
 * 包名改名（UPDATE_HELPER_NAME，Me 是 stabledge-me-update-helper）。
 */
export const HELPER_CARGO_BIN = "stabledge-update-helper";
/** 小程序只读这一个环境变量（发起人的 uid，pkexec 设的）；试跑时不带。 */
export const PKEXEC_UID_ENV = "PKEXEC_UID";

const LOG_PREFIX = "[build-update-helper]";
const SUPPORTED_ARCH = "x64";
const CARGO_COMMAND = "cargo";
const TARGET_DIR_NAME = "target";
const RELEASE_PROFILE_DIR = "release";
/** 一个字节对一个字符：公钥原文只有 ASCII，这样在程序里搜的就是它的每一个字节。 */
const BYTE_ENCODING = "latin1";

class BuildError extends Error {}

/**
 * 带应用内更新时要并进打包配置的那一段：两种包各多装两个文件。files 是「包里的路径 → 源文件」的表，
 * 打包工具按键合并，原有的几条不受影响。
 */
export function bundleFilesOverride() {
  const files = {
    [UPDATE_HELPER_PROGRAM]: HELPER_BUNDLE_SOURCE,
    [UPDATE_POLICY_FILE]: POLICY_BUNDLE_SOURCE,
  };
  return { bundle: { linux: { [PKG_KIND.DEB]: { files }, [PKG_KIND.RPM]: { files } } } };
}

/**
 * 构建命令、产物位置、编完往哪放。env 是当前环境变量。
 * 产品形态带 feature 时（Me）一并开：小程序里写死的包名、缓存目录、锁文件按形态换（src/constants.rs）。
 */
export function buildPlan(repoRoot, env, productSpec = CURRENT_PRODUCT) {
  const crateDir = path.join(repoRoot, ...UPDATE_HELPER_CRATE.split("/"));
  const targetDir = path.join(crateDir, TARGET_DIR_NAME);
  const product = path.join(targetDir, TARGET_TRIPLE, RELEASE_PROFILE_DIR, HELPER_CARGO_BIN);
  const features = productSpec.cargoFeatures;
  const bundled = (source) => path.join(repoRoot, TAURI_DIR, ...source.split("/"));
  return {
    command: CARGO_COMMAND,
    // 目标目录写明：环境里设了 CARGO_TARGET_DIR 时产物会落到别处，下面就找不到了。
    // --locked：依赖版本以提交进仓库的锁文件为准，对不上就失败，不悄悄换版本。
    args: [
      "build",
      "--release",
      "--locked",
      "--target",
      TARGET_TRIPLE,
      "--target-dir",
      targetDir,
      ...(features.length > 0 ? ["--features", features.join(",")] : []),
    ],
    cwd: crateDir,
    // 这个环境变量会整个盖掉 cargo 配置里的同名设置，所以环境里已有的要接上，不能丢。
    env: { ...env, RUSTFLAGS: [env.RUSTFLAGS, STATIC_RUSTFLAG].filter(Boolean).join(" ") },
    pubkey: env[UPDATER_ENV.PUBKEY] ?? "",
    product,
    // 权限写死：打包工具原样照搬，不能跟着检出代码、编译时的 umask 带上同组可写位。
    copies: [
      { from: product, to: bundled(HELPER_BUNDLE_SOURCE), mode: UPDATE_HELPER_MODE },
      {
        from: path.join(repoRoot, ...UPDATE_POLICY_SOURCE.split("/")),
        to: bundled(POLICY_BUNDLE_SOURCE),
        mode: UPDATE_POLICY_MODE,
      },
    ],
  };
}

/** 这次给的公钥能不能用；能用返回 null，不能用返回原因。 */
export function pubkeyProblem(pubkey) {
  if (!pubkey) {
    return `没有 ${UPDATER_ENV.PUBKEY}：小程序要内置和主程序同一把更新公钥，没有公钥的小程序拒绝一切请求`;
  }
  if (pubkeyKeyLine(pubkey) === null) {
    return `${UPDATER_ENV.PUBKEY} 不是更新公钥的写法（minisign 公钥文件整个再做一次 base64）：包检查会认不出它`;
  }
  return null;
}

/** 编出来的程序（bytes 是整个文件）合不合格；返回问题清单。pubkey 是这次给的、已经过了 pubkeyProblem 的公钥。 */
export function productProblems(bytes, pubkey) {
  const problems = [];
  try {
    if (isDynamicallyLinked((offset, length) => bytes.subarray(offset, offset + length))) {
      problems.push("是动态链接的：静态链接的编译选项没有生效");
    }
  } catch (err) {
    problems.push(`读不出链接方式：${err instanceof Error ? err.message : err}`);
  }
  if (!bytes.includes(Buffer.from(pubkey, BYTE_ENCODING))) {
    problems.push(
      `里面搜不到这次给的 ${UPDATER_ENV.PUBKEY} 原文：编进去的不是这一把，或者没编进去`,
    );
  }
  const others = pubkeysIn(bytes).filter((key) => key !== pubkeyKeyLine(pubkey));
  if (others.length > 0) problems.push(`里面还有别的更新公钥：${others.join("、")}`);
  return problems;
}

function log(message) {
  console.log(`${LOG_PREFIX} ${message}`);
}

function build(plan) {
  log(`${plan.command} ${plan.args.join(" ")}（RUSTFLAGS=${plan.env.RUSTFLAGS}）`);
  const result = spawnSync(plan.command, plan.args, {
    cwd: plan.cwd,
    env: plan.env,
    stdio: "inherit",
  });
  if (result.error || result.status !== 0) {
    const reason = result.error ? result.error.message : `exit=${result.status}`;
    throw new BuildError(
      `构建失败（${reason}）。静态链接要求这台机器有 glibc 的静态库 libc.a，见脚本顶部说明`,
    );
  }
}

function tryRun(plan) {
  const env = { ...plan.env };
  delete env[PKEXEC_UID_ENV];
  const probe = spawnSync(plan.product, HELPER_REFUSAL_ARGS, {
    encoding: "utf-8",
    env,
    timeout: PROBE_TIMEOUT_MS,
  });
  if (probe.error || probe.status !== HELPER_REFUSAL_EXIT || !helperRefused(probe.stdout)) {
    const reason = probe.error ? probe.error.message : `exit=${probe.status}`;
    throw new BuildError(
      `${plan.product} 不带参数跑一次，应以 ${HELPER_REFUSAL_EXIT} 退出并打出 ${HELPER_REFUSAL_LINE}，` +
        `实际 ${JSON.stringify(String(probe.stdout ?? "").trim())}（${reason}）`,
    );
  }
}

function main() {
  if (process.platform !== SUPPORTED_PLATFORM || process.arch !== SUPPORTED_ARCH) {
    console.error(
      `${LOG_PREFIX} 只能在 ${SUPPORTED_PLATFORM} ${SUPPORTED_ARCH} 上运行，当前 ${process.platform} ${process.arch}`,
    );
    return EXIT.UNSUPPORTED_PLATFORM;
  }
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  const plan = buildPlan(repoRoot, process.env);
  const unusable = pubkeyProblem(plan.pubkey);
  if (unusable) throw new BuildError(unusable);
  build(plan);
  const bytes = fs.readFileSync(plan.product);
  const problems = productProblems(bytes, plan.pubkey);
  if (problems.length > 0) throw new BuildError(`${plan.product} ${problems.join("；")}`);
  tryRun(plan);
  for (const { from, to, mode } of plan.copies) {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
    fs.chmodSync(to, mode);
    log(`${from} → ${to}`);
  }
  log(`静态链接，${bytes.length} 字节，内置公钥 ${pubkeyKeyLine(plan.pubkey)}`);
  return EXIT.OK;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main();
  } catch (err) {
    if (!(err instanceof BuildError)) throw err;
    console.error(`${LOG_PREFIX} 失败：${err.message}`);
    process.exitCode = EXIT.FAILED;
  }
}
