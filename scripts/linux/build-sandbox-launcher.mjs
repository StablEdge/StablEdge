#!/usr/bin/env node
/**
 * 编沙箱启动器（src-tauri/sandbox-launcher，独立的 crate，不在主程序的构建里），放到打包配置取它的
 * 位置 src-tauri/binaries/stabledge-sandbox。打包后它在 /usr/bin/stabledge-sandbox：deb、rpm 都带；
 * deb 的 AppArmor 配置按这个路径登记。
 *
 * 启动器必须静态链接：动态链接的程序启动时经过动态加载器，LD_PRELOAD 在它的 main 之前就能把别的库
 * 塞进去（见 sandbox-launcher/src/outer.rs 文件头）。所以编完当场查两样，不合格就不往打包位置放：
 * 程序是静态链接的；在这台机器上起得来，打出的版本和 crate 写的一致。
 *
 * 用法（在仓库根执行，只在 Linux x86_64 上）：node scripts/linux/build-sandbox-launcher.mjs
 * 要求：cargo；glibc 的静态库 libc.a（Ubuntu 的 libc6-dev 自带，Fedora 要另装 glibc-static）。
 * 退出码：0 成功，1 失败，3 平台或架构不支持。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { CURRENT_LAYOUT } from "./linux-product.mjs";
import { isDynamicallyLinked } from "./package-elf.mjs";
import { PROBE_TIMEOUT_MS, SUPPORTED_PLATFORM } from "./runtimes-constants.mjs";

/**
 * cargo 产物名，也是 `--version` 那一行和报错前缀里的名字（启动器契约的一部分，各产品形态都一样）。
 * 装进系统时的名字另按包名取（LAUNCHER_INSTALL_NAME，Me 是 stabledge-me-sandbox）。
 */
export const LAUNCHER_NAME = "stabledge-sandbox";
export const LAUNCHER_INSTALL_NAME = CURRENT_LAYOUT.sandboxName;
/** 启动器 crate 的目录和打包工具的工作目录，相对仓库根。 */
export const LAUNCHER_CRATE = "src-tauri/sandbox-launcher";
export const TAURI_DIR = "src-tauri";
/** 打包配置（tauri.linux-release.conf.json 的 files）从这里取启动器，相对 src-tauri。 */
export const LAUNCHER_BUNDLE_SOURCE = `binaries/${LAUNCHER_INSTALL_NAME}`;
export const TARGET_TRIPLE = "x86_64-unknown-linux-gnu";
export const STATIC_RUSTFLAG = "-C target-feature=+crt-static";
export const VERSION_FLAG = "--version";
export const EXIT = { OK: 0, FAILED: 1, UNSUPPORTED_PLATFORM: 3 };
/**
 * 接口代数写在哪（相对仓库根）：启动器自检报的数，和宿主要求它至少是几。启动器报的比宿主要求的低时，
 * 宿主把沙箱判成不可用（src-tauri/src/security/sandbox/NOTES.md「启动器契约代数」），包装得上、
 * 版本号也对，沙箱却用不了。两个数有单测对着。
 */
export const LAUNCHER_PROTO_SOURCE = {
  file: `${LAUNCHER_CRATE}/src/probe.rs`,
  name: "LAUNCHER_PROTO",
};
export const REQUIRED_PROTO_SOURCE = {
  file: "src-tauri/src/security/sandbox/linux_probe.rs",
  name: "REQUIRED_LAUNCHER_PROTO",
};

const LOG_PREFIX = "[build-sandbox-launcher]";
const SUPPORTED_ARCH = "x64";
const CARGO_COMMAND = "cargo";
const CARGO_MANIFEST = "Cargo.toml";
const TARGET_DIR_NAME = "target";
const RELEASE_PROFILE_DIR = "release";
const EXEC_MODE = 0o755;
/** crate 清单里 [package] 一节在最前面，第一处 version 就是它的。 */
const MANIFEST_VERSION_PATTERN = /^version\s*=\s*"([^"]+)"/m;

class BuildError extends Error {}

/** 构建命令、产物位置、放到哪。env 是当前环境变量。 */
export function buildPlan(repoRoot, env) {
  const crateDir = path.join(repoRoot, ...LAUNCHER_CRATE.split("/"));
  const targetDir = path.join(crateDir, TARGET_DIR_NAME);
  return {
    command: CARGO_COMMAND,
    // 目标目录写明：环境里设了 CARGO_TARGET_DIR 时产物会落到别处，下面就找不到了。
    // --locked：依赖版本以提交进仓库的锁文件为准，对不上就失败，不悄悄换版本。
    args: ["build", "--release", "--locked", "--target", TARGET_TRIPLE, "--target-dir", targetDir],
    cwd: crateDir,
    // 这个环境变量会整个盖掉 cargo 配置里的同名设置，所以环境里已有的要接上，不能丢。
    env: { ...env, RUSTFLAGS: [env.RUSTFLAGS, STATIC_RUSTFLAG].filter(Boolean).join(" ") },
    manifest: path.join(crateDir, CARGO_MANIFEST),
    product: path.join(targetDir, TARGET_TRIPLE, RELEASE_PROFILE_DIR, LAUNCHER_NAME),
    destination: path.join(repoRoot, TAURI_DIR, ...LAUNCHER_BUNDLE_SOURCE.split("/")),
  };
}

/** 启动器 `--version` 应该打出的那一行（和 sandbox-launcher/src/main.rs 的 VERSION_LINE 同口径）。 */
export function expectedVersionLine(manifestText) {
  const version = MANIFEST_VERSION_PATTERN.exec(manifestText)?.[1];
  if (!version) throw new BuildError(`${LAUNCHER_CRATE}/${CARGO_MANIFEST} 里读不出版本号`);
  return `${LAUNCHER_NAME} ${version}`;
}

/**
 * 从 Rust 源码里读一个写成整数的 u32 常量。正好一处才算读到：常量挪了地方、改了名字、改成了算式，
 * 都要报错让人来改这里，不能当成没问题。注释里提到名字的行不算。
 */
export function rustU32Constant(sourceText, name) {
  const pattern = new RegExp(
    `^\\s*(?:pub(?:\\([^)]*\\))?\\s+)?const\\s+${name}\\s*:\\s*u32\\s*=\\s*(\\d+)\\s*;`,
    "gm",
  );
  const found = [...sourceText.matchAll(pattern)];
  if (found.length !== 1) {
    throw new BuildError(
      `源码里应当正好有一处「const ${name}: u32 = <整数>;」，找到 ${found.length} 处`,
    );
  }
  return Number(found[0][1]);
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

function verify(plan) {
  const bytes = fs.readFileSync(plan.product);
  if (isDynamicallyLinked((offset, length) => bytes.subarray(offset, offset + length))) {
    throw new BuildError(`${plan.product} 是动态链接的：静态链接的编译选项没有生效`);
  }
  const expected = expectedVersionLine(fs.readFileSync(plan.manifest, "utf-8"));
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
  return { expected, bytes: bytes.length };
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
  build(plan);
  const { expected, bytes } = verify(plan);
  fs.mkdirSync(path.dirname(plan.destination), { recursive: true });
  fs.copyFileSync(plan.product, plan.destination);
  // 权限写死：打包工具原样照搬，不能跟着当时的 umask 带上同组可写位。
  fs.chmodSync(plan.destination, EXEC_MODE);
  log(`${expected}，静态链接，${bytes} 字节 → ${plan.destination}`);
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
