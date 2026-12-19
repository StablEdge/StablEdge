#!/usr/bin/env node
/**
 * 出 Linux 正式安装包（deb、rpm）。相当于 scripts/release.mjs 的 Linux 那一支：那个脚本里
 * Windows、macOS 的签名和安装器占了大半，Linux 的步骤和它几乎不重合，所以单独成一个脚本，
 * 共用的是构建渠道（release-channel.mjs）、更新配置的规则（release-updater.mjs）、i18n 门禁
 * （i18n-release-gates.mjs）和产物目录（target-dir.mjs）。
 *
 * 用法（在仓库根执行）：
 *   STABLEDGE_BUILD_CHANNEL=release node scripts/linux/build-packages.mjs [--cache-dir <目录>]
 *   --cache-dir  内置运行时的下载缓存，原样传给 prepare-runtimes.mjs
 *
 * 在哪跑、跑之前要有什么：
 *   - 构建镜像里（scripts/linux/builder/Containerfile，Ubuntu 22.04）。glibc 比支持的最老系统新的机器上
 *     直接拒绝：编出来的程序装到老系统上起不来。
 *   - 普通用户（容器加 --userns=keep-id，命令见 Containerfile 的文件头）。root 直接拒绝：
 *     有几个 Rust 测试验的是「没权限就做不了」，root 下必然不过。
 *   - 一份干净的源码：prepare-runtimes.mjs 不覆盖已有的运行时，目标目录不空就失败。源码要在 umask 022
 *     下取出来：仓库里有些文件原样进包，取出时带上「同组可写」的话，到最后一步包检查才会报。
 *   - 不需要先装 node_modules：第一步就按锁文件重装（本脚本自己只用 Node 自带的模块）。
 *   - 和 Windows 发版一样，服务器表等已换成正式配置（docs/打包说明-windows11.md 第 2 节），
 *     否则 check:release 过不了；构建渠道必须显式给，不给就失败。
 *   - 镜像站：prepare-runtimes.mjs 认的环境变量、pip 和 npm 自己的环境变量照常起作用。
 *   - 应用内更新：给了 STABLEDGE_UPDATER_PUBKEY 和 STABLEDGE_UPDATER_ENDPOINT 就带，都不给就不带，只给一个报错。
 *     更新私钥不上 Linux 构建机：环境里有 TAURI_SIGNING_PRIVATE_KEY 或它的口令就拒绝出包（规则见 release-updater.mjs）。
 *   - 提前开放插件（只给内部试用的包）：设 STABLEDGE_BUILD_PLUGINS_PREVIEW=1。正式渠道设了就拒绝出包；不设就是
 *     首版的样子（Linux 上不开放）。规则见 build-packages-core.mjs 的 resolvePluginsPreview。
 *   - 辅助程序的 Python 依赖按 scripts/linux/sidecar-build.constraints.txt 钉的版本装。约束只给跑 python/build.py 的
 *     那一个子进程；调用方的环境里带着 PIP_CONSTRAINT 就拒绝出包（它会连装随包 Python 库的那一步一起管）。
 *     冻结之后把实际装的和约束逐项对一遍：版本不同就中止，约束外的只在日志里列出来。
 *     STABLEDGE_LINUX_SIDECAR_DEPS=float 是放开（不带约束装，差异只列不拦；每个版本开头做一次，
 *     见 docs/更新服务器上传说明-Linux.md 第 3 节），别的值当没给。
 *   - 纯终端包（包名 <包名>-tui：stabledge-tui、Me 是 stabledge-me-tui，给没有桌面的机器）：设 STABLEDGE_LINUX_TERMINAL_PACKAGES=deb、rpm 或 deb,rpm，
 *     这时另编终端版客户端和纯终端宿主（build-tui-client.mjs），打完图形包以后用图形包的其余文件加上这两个程序
 *     改出来（repack-terminal.mjs），放在 bundle/terminal/ 下，按纯终端包的期望值再过一遍包检查。不设、空、none
 *     都是不出；别的值拒绝出包。改 rpm 要 rpmbuild（构建镜像里有）。图形包不带客户端和宿主（Q-296）。
 *   - 产品形态：STABLEDGE_LINUX_PRODUCT=me 出个人版（包名 stabledge-me，和官方包同机并存），不设是官方版。
 *     包检查、真装检查要在同一个变量下跑。规则见 linux-product.mjs 和 build-packages-core.mjs 的 productProblems。
 *
 * 步骤和顺序见 build-packages-core.mjs 的 buildSteps。任何一步失败就中止，不留「看着像成功」的半成品：
 * 两个包必须是这一次构建打出来的（按修改时间核对），最后过一遍包检查。
 *
 * 这个脚本不做的：
 *   - 把包真装进各个系统再检查（verify-install.sh）：它自己要起容器，得在构建镜像外面跑。出包后必做，
 *     Ubuntu 22.04 和其余承诺支持的系统各一遍。
 *   - GPG 签名、更新签名、校验清单、上传和登记。
 *   - 更新安装小程序还没进包；进包以后同一个公钥要传给它的构建，带更新而它拿不到公钥时这里要失败。
 *
 * 退出码：0 成功，1 某一步失败，2 参数错误，3 这台机器不能出正式包。
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { BuildChannelError, resolvePackagingChannel } from "../release-channel.mjs";
import {
  UpdaterConfigError,
  resolveUpdaterConfig,
  updaterConfigOverride,
} from "../release-updater.mjs";
import { resolveReleaseDir } from "../target-dir.mjs";
import { applyDebRevision, requiredRelease, rpmReleaseConfig } from "./apply-revision.mjs";
import {
  HELPER_CONFIG,
  PRODUCT_TAURI_CONFIGS,
  PluginsPreviewError,
  TASK,
  artifactPaths,
  buildSteps,
  frozenRenames,
  helperCopies,
  preflightProblems,
  productProblems,
  resolvePluginsPreview,
} from "./build-packages-core.mjs";
import { CURRENT_PRODUCT, LINUX_PRODUCT_ENV } from "./linux-product.mjs";
import { resolveMhSidecarEnv } from "./me-mh-linux.mjs";
import { CHECK_EXIT } from "./package-constants.mjs";
import { CheckError } from "./package-io.mjs";
import { BYTES_PER_MIB, CLI_OPTION } from "./runtimes-constants.mjs";
import {
  DEPS_MODE_ENV,
  FLOAT_NOTICE,
  depsPreflightProblems,
  driftSummaryLine,
  resolveDepsMode,
} from "./sidecar-constraints-core.mjs";
import { ConstraintsError, checkSidecarDeps } from "./sidecar-constraints.mjs";
import { TerminalPackagesError, resolveTerminalPackages } from "./terminal-packages.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const LOG_PREFIX = "[build-packages]";
const USAGE = `用法：STABLEDGE_BUILD_CHANNEL=release node scripts/linux/build-packages.mjs [--${CLI_OPTION.CACHE_DIR} <目录>]`;
const EXIT = { ...CHECK_EXIT };
/**
 * 构建时新建的文件一律不带「同组可写、其他人可写」：打包工具原样照搬权限，包检查不放行。
 * 有的系统默认是 002（每个用户一个同名的组），所以不靠调用方，自己设。
 */
const BUILD_UMASK = 0o022;
const EXEC_MODE = 0o755;
const HASH_CHUNK_BYTES = BYTES_PER_MIB;
const MS_PER_SECOND = 1000;

class BuildError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function log(message) {
  console.log(`${LOG_PREFIX} ${message}`);
}

function parseCli(argv) {
  try {
    const { values } = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        [CLI_OPTION.CACHE_DIR]: { type: "string" },
        [CLI_OPTION.HELP]: { type: "boolean", default: false },
      },
    });
    const cacheDir = values[CLI_OPTION.CACHE_DIR];
    return { help: values[CLI_OPTION.HELP], cacheDir: cacheDir ? path.resolve(cacheDir) : null };
  } catch (err) {
    throw new BuildError(EXIT.USAGE, err.message);
  }
}

function readJson(relative) {
  return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, relative), "utf-8"));
}

function runTask(task) {
  const env = { ...process.env, ...task.env };
  for (const name of task.reportEnv ?? []) {
    const found = env[name] ? `${name}=${env[name]}` : `没有 ${name}`;
    log(`${task.label} 这个子进程的环境：${found}`);
  }
  log(`${task.label}: ${task.command} ${task.args.join(" ")}`);
  const result = spawnSync(task.command, task.args, {
    cwd: path.join(REPO_ROOT, task.cwd ?? ""),
    env,
    stdio: "inherit",
  });
  if (result.error || result.status !== 0) {
    const reason = result.error ? result.error.message : `退出码 ${result.status}`;
    throw new BuildError(EXIT.FAILED, `${task.label} 失败（${reason}）`);
  }
}

function prefixHelpers() {
  for (const { from, to } of [...frozenRenames(), ...helperCopies(readJson(HELPER_CONFIG))]) {
    const source = path.join(REPO_ROOT, from);
    if (!fs.existsSync(source)) throw new BuildError(EXIT.FAILED, `冻结之后没有 ${from}`);
    fs.copyFileSync(source, path.join(REPO_ROOT, to));
    fs.chmodSync(path.join(REPO_ROOT, to), EXEC_MODE);
    log(`${from} → ${to}`);
  }
}

/**
 * 冻结用的虚拟环境里实际装的和约束清单对一遍，结果打在出包日志里；算失败的差异就中止。
 * 返回分三类的差异：不算失败的那两类，出包最后还要再报一句个数。
 */
function checkHelperDeps(float) {
  let result;
  try {
    result = checkSidecarDeps({ repoRoot: REPO_ROOT, float, log });
  } catch (err) {
    if (!(err instanceof ConstraintsError)) throw err;
    throw new BuildError(EXIT.FAILED, `辅助程序依赖对不了：${err.message}`);
  }
  if (result.failed) throw new BuildError(EXIT.FAILED, "辅助程序依赖的版本和约束不同");
  return result.diff;
}

/** 目录里留着上一次的包时，名字一样也不能当成这一次的：只认这一步开始以后写出来的文件。 */
function requireFresh(file, notBeforeMs) {
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat) throw new BuildError(EXIT.FAILED, `打包工具没有打出 ${file}`);
  if (stat.mtimeMs < notBeforeMs) {
    throw new BuildError(EXIT.FAILED, `${file} 是以前留下的，不是这一次构建打出来的`);
  }
}

function applyRevision(artifacts, version, revision, bundleStartMs) {
  requireFresh(artifacts.debBuilt, bundleStartMs);
  requireFresh(artifacts.rpm, bundleStartMs);
  try {
    const done = applyDebRevision(artifacts.debBuilt, version, revision);
    if (done.file !== artifacts.deb) {
      throw new BuildError(EXIT.FAILED, `补修订号以后的文件是 ${done.file}，应为 ${artifacts.deb}`);
    }
    log(`deb 版本 ${done.version}`);
  } catch (err) {
    if (err instanceof BuildError) throw err;
    throw new BuildError(EXIT.FAILED, `给 deb 补修订号失败：${err.message}`);
  }
}

function sha256(file) {
  const hash = createHash("sha256");
  const buffer = Buffer.alloc(HASH_CHUNK_BYTES);
  const fd = fs.openSync(file, "r");
  try {
    for (let read = fs.readSync(fd, buffer); read > 0; read = fs.readSync(fd, buffer)) {
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

function main() {
  const cli = parseCli(process.argv.slice(2));
  if (cli.help) {
    console.log(USAGE);
    return;
  }
  const problems = preflightProblems({
    platform: process.platform,
    arch: process.arch,
    glibc: process.report?.getReport().header.glibcVersionRuntime,
    uid: process.getuid?.(),
  });
  if (problems.length > 0) throw new BuildError(EXIT.UNSUPPORTED_PLATFORM, problems.join("；"));
  const depsProblems = depsPreflightProblems({
    env: process.env,
    repoRoot: REPO_ROOT,
    file: CURRENT_PRODUCT.sidecarConstraints,
  });
  if (depsProblems.length > 0) throw new BuildError(EXIT.USAGE, depsProblems.join("；"));
  const deps = resolveDepsMode(process.env);
  let channel;
  let updater;
  let pluginsPreview;
  let terminalPackages;
  try {
    channel = resolvePackagingChannel(process.env, { dryRun: false });
    updater = resolveUpdaterConfig(process.platform, process.env, {
      linuxEndpointVariables: CURRENT_PRODUCT.updaterEndpointVariables,
    });
    pluginsPreview = resolvePluginsPreview(process.env, channel);
    terminalPackages = resolveTerminalPackages(process.env);
  } catch (err) {
    const usage = [
      BuildChannelError,
      UpdaterConfigError,
      PluginsPreviewError,
      TerminalPackagesError,
    ];
    if (!usage.some((kind) => err instanceof kind)) throw err;
    throw new BuildError(EXIT.USAGE, err.message);
  }
  const missingConfigs = PRODUCT_TAURI_CONFIGS.filter(
    (config) => !fs.existsSync(path.join(REPO_ROOT, config)),
  );
  const productIssues = [
    ...missingConfigs.map(
      (config) => `缺打包配置 ${config}（${CURRENT_PRODUCT.pkgName} 要先合进它的代码）`,
    ),
    ...productProblems({ channel, updater, terminalPackages }),
  ];
  // 组件不对就在这里停：别等冻结到一半才装不上。
  const mh = resolveMhSidecarEnv(REPO_ROOT, CURRENT_PRODUCT);
  productIssues.push(...mh.problems);
  if (productIssues.length > 0) throw new BuildError(EXIT.USAGE, productIssues.join("；"));
  process.umask(BUILD_UMASK);

  // 版本号、修订号不合规则就在这里停，别等编译一个多小时以后才被包检查拦下。
  let version;
  let revision;
  try {
    ({ version, revision } = requiredRelease(REPO_ROOT));
  } catch (err) {
    if (!(err instanceof CheckError)) throw err;
    throw new BuildError(EXIT.FAILED, err.message);
  }
  const artifacts = artifactPaths(resolveReleaseDir(REPO_ROOT), version, revision);
  const updaterNote = updater.enabled ? "带（更新签名出包后另做）" : "不带";
  log(
    `产品形态 ${CURRENT_PRODUCT.product}（包名 ${CURRENT_PRODUCT.pkgName}，${LINUX_PRODUCT_ENV}）`,
  );
  log(`版本 ${version}，修订号 ${revision}，构建渠道 ${channel}，应用内更新：${updaterNote}`);
  if (pluginsPreview) log("这次出的是提前开放插件的包：只给内部试用，不是首版的样子。");
  const terminalNote = terminalPackages.length > 0 ? terminalPackages.join("、") : "不出";
  log(`纯终端包：${terminalNote}`);
  if (mh.summary) log(mh.summary);
  if (deps.note) log(deps.note);
  if (deps.float) log(`${FLOAT_NOTICE}（${DEPS_MODE_ENV}=${process.env[DEPS_MODE_ENV]}）`);

  const steps = buildSteps({
    repoRoot: REPO_ROOT,
    node: process.execPath,
    cacheDir: cli.cacheDir,
    version,
    rpmRelease: rpmReleaseConfig(revision),
    updater,
    updaterOverride: updaterConfigOverride(updater),
    artifacts,
    env: process.env,
    pluginsPreview,
    terminalPackages,
    mhSidecarEnv: mh.env,
  });
  let depsDiff = null;
  for (const [index, step] of steps.entries()) {
    const startMs = Date.now();
    console.log(
      `\n${LOG_PREFIX} ===== ${index + 1}/${steps.length} ${step.id}：${step.title} =====`,
    );
    for (const task of step.tasks) {
      if (task.kind === TASK.RUN) runTask(task);
      else if (task.kind === TASK.PREFIX_HELPERS) prefixHelpers();
      else if (task.kind === TASK.CHECK_HELPER_DEPS) depsDiff = checkHelperDeps(deps.float);
      else if (task.kind === TASK.APPLY_REVISION) {
        applyRevision(artifacts, version, revision, startMs);
      } else throw new Error(`不认识的步骤类型 ${task.kind}`);
    }
    log(`${step.id} 完成，用时 ${Math.round((Date.now() - startMs) / MS_PER_SECOND)} 秒`);
  }

  console.log(`\n${LOG_PREFIX} 出包完成（没有签名）：`);
  const terminalFiles = terminalPackages.map((kind) => artifacts.terminal[kind]);
  for (const file of [artifacts.deb, artifacts.rpm, ...terminalFiles]) {
    const mib = (fs.statSync(file).size / BYTES_PER_MIB).toFixed(1);
    console.log(`  ${sha256(file)}  ${mib} MiB  ${file}`);
  }
  const depsDrift = depsDiff ? driftSummaryLine(depsDiff) : null;
  if (depsDrift) log(depsDrift);
  if (deps.float) log(`${FLOAT_NOTICE}，装的版本以上面「辅助程序依赖」几行为准`);
  log("还没完：在构建镜像外面对每个承诺支持的系统跑 scripts/linux/verify-install.sh，再签名。");
}

try {
  main();
} catch (err) {
  if (!(err instanceof BuildError)) throw err;
  console.error(`${LOG_PREFIX} 失败：${err.message}`);
  if (err.code === EXIT.USAGE) console.error(USAGE);
  process.exitCode = err.code;
}
