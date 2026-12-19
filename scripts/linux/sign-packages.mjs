#!/usr/bin/env node
/**
 * 给打好的 deb、rpm 做 GPG 签名，并出校验清单。默认由保管私钥的人本人在这台机器的桌面终端里运行，
 * 不经远程登录、不由别的程序代跑（用发布密钥时脚本自己会查）。
 * 带 --remote-passphrase-stdin - 是远程模式（用户 12-10 放开）：可以经 ssh 跑，口令从标准输入读一行，
 * 读完就关掉标准输入，预置进临时签名代理，全程不弹框；必须同时给 --confirm-remove-work-dir。见 sign-packages-remote.mjs。
 *
 * 用法：
 *   node scripts/linux/sign-packages.mjs --deb <deb> --rpm <rpm>
 *        [--terminal-deb <纯终端 deb> --terminal-rpm <纯终端 rpm>]
 *        --private-key <导出的私钥文件> --out-dir <新目录> [--public-key <公钥文件>]
 *        [--remote-passphrase-stdin - --confirm-remove-work-dir]
 *   node scripts/linux/sign-packages.mjs --remove-work-dir <临时目录> [--confirm-remove-work-dir]
 *                  上一次没删掉临时目录时，回来删
 *
 *   --deb/--rpm    图形包。之后要出应用内更新的签名
 *   --terminal-deb/--terminal-rpm  纯终端包，两个一起给或都不给。只签 GPG，不出应用内更新的签名
 *                  （后端不收）。四个包按文件名认位置，放错了不签
 *   --private-key  GPG 私钥。从保管介质（U 盘）上直接读，不要先拷到硬盘上
 *   --out-dir      还不存在的目录。包先拷进去再签，原来的文件不动
 *   --public-key   默认是仓库里的发布公钥。给别的公钥就是演练：产物目录里会多一个说明文件，不能发布
 *
 * 做的事，按顺序：
 *   1. 在内存文件系统（XDG_RUNTIME_DIR）里建临时目录，把私钥导进去。不碰 ~/.gnupg，私钥不放进家目录
 *      和普通的磁盘目录（内存紧时内存文件系统可能被换到交换分区，换出去的是带口令保护的私钥文件）。
 *      导进去的必须正好是公钥对应的那一把，否则不签。签名代理设成不缓存口令。
 *      「不碰 ~/.gnupg」在虚拟机里逐条验过（2026-11-21，Ubuntu 24.04，GnuPG 2.4.4，rpm 4.18.2，登录会话
 *      里 GnuPG 的三个后台服务都处在「有人连就自动起」的状态）：每条 gpg、gpgconf、rpmsign、rpmkeys
 *      之后，~/.gnupg 和那三个服务都没有变化。只在这一种系统上验过。
 *   2. rpm：签名写进包里。deb：出同名的 .asc。SHA256SUMS（所有包，rpm 取签名之后的）和
 *      SHA256SUMS.asc。公钥拷一份到产物目录（公钥和安装包放同一个目录发布）。
 *      签名代理不缓存口令：只签图形包时输 3 次（rpm、deb、校验清单），加上纯终端包是 5 次。
 *   3. 只用公钥，在另一个空的钥匙环里把每个签名各验一遍。
 *   4. 停掉签名代理，列出临时目录里的东西，本人输入确认后才删；删完查三件事（目录没了、没有还在用
 *      它的进程、~/.gnupg 里每一项的名字和开始时一样）。中途出错、被 Ctrl-C 打断也走这一步。
 *      关掉终端窗口、被别的信号结束时走不到：临时目录（连同导进去的私钥）留在内存目录里，
 *      用 --remove-work-dir 回来删。忘了删的话，下一次签名一开始就会查到它，不删掉不往下签。
 *
 * 默认模式下口令只在 GnuPG 自己弹出的输入框里输，本脚本不读、不传、不存。远程模式下本脚本读一次、
 * 只放在内存里交给 gpg-preset-passphrase，用完清零；不进命令行、环境变量、文件和日志。
 * 签完以后还要做的（不在这里）：只对最终的两个图形包出应用内更新的签名（在保管更新私钥的机器上，
 * 更新私钥口令输 2 次）、上传。纯终端包不出更新签名，登记脚本见到它们旁边有 .sig 会拒绝。
 * rpm 签名会改文件内容，所以更新签名必须在这之后做。
 *
 * 退出码：0 成功且临时目录已删干净，1 失败，2 参数错误，3 这台机器或这个会话不能签
 * （包括内存目录里还有上一次留下的临时目录）。
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import tty from "node:tty";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { CHECK_EXIT, CHECK_OPTION } from "./package-constants.mjs";
import { SUPPORTED_PLATFORM } from "./runtimes-constants.mjs";
import {
  CONFIRM_REMOVE_OPTION,
  KEYRING_DIRS,
  LOG_PREFIX,
  REMOVE_OPTION,
  removeWorkDir,
  userKeyringEntries,
} from "./sign-packages-cleanup.mjs";
import * as core from "./sign-packages-core.mjs";
import { STDIN_FD, presetPassphrase, readPassphraseLine } from "./sign-packages-remote.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const EXIT = { ...CHECK_EXIT };
const OPTION = {
  DEB: CHECK_OPTION.DEB,
  RPM: CHECK_OPTION.RPM,
  TERMINAL_DEB: "terminal-deb",
  TERMINAL_RPM: "terminal-rpm",
  PRIVATE_KEY: "private-key",
  PUBLIC_KEY: "public-key",
  OUT_DIR: "out-dir",
  REMOVE_WORK_DIR: REMOVE_OPTION,
  REMOTE_PASSPHRASE: "remote-passphrase-stdin",
};
const FLAG = { CONFIRM_REMOVE: CONFIRM_REMOVE_OPTION };
/** 远程模式里断开 ssh 或被结束时会收到的信号：不能直接退，要走到收尾把私钥删掉。 */
const REMOTE_STOP_SIGNALS = ["SIGHUP", "SIGTERM"];
const SIGN_OPTIONS = [OPTION.DEB, OPTION.RPM, OPTION.PRIVATE_KEY, OPTION.OUT_DIR];
const TOOL = { GPG: "gpg", GPGCONF: "gpgconf", RPMSIGN: "rpmsign", RPMKEYS: "rpmkeys" };
const RUNTIME_DIR_ENV = "XDG_RUNTIME_DIR";
const MOUNTS_FILE = "/proc/mounts";
const RPM_DB_DIR = "rpmdb";
const AGENT_CONF_NAME = "gpg-agent.conf";
const PRIVATE_DIR_MODE = 0o700;
const PUBLIC_FILE_MODE = 0o644;

class SignError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const log = (message) => console.log(`${LOG_PREFIX} ${message}`);

function parseCli(argv) {
  let values;
  try {
    const options = Object.fromEntries([
      ...Object.values(OPTION).map((name) => [name, { type: "string" }]),
      ...Object.values(FLAG).map((name) => [name, { type: "boolean" }]),
    ]);
    ({ values } = parseArgs({ args: argv, strict: true, allowPositionals: false, options }));
  } catch (err) {
    throw new SignError(EXIT.USAGE, err.message);
  }
  // 补全出来的目录名结尾带斜杠，先规范化，免得被当成「不是本脚本建的目录」。
  const confirmRemove = values[FLAG.CONFIRM_REMOVE] === true;
  if (values[OPTION.REMOVE_WORK_DIR]) {
    return { removeWorkDir: path.resolve(values[OPTION.REMOVE_WORK_DIR]), confirmRemove };
  }
  const remote = values[OPTION.REMOTE_PASSPHRASE];
  if (remote !== undefined && remote !== core.PASSPHRASE_FROM_STDIN) {
    const why = `--${OPTION.REMOTE_PASSPHRASE} 只认 ${core.PASSPHRASE_FROM_STDIN}（从标准输入读），口令不能写在命令行上`;
    throw new SignError(EXIT.USAGE, why);
  }
  const missing = SIGN_OPTIONS.filter((name) => !values[name]);
  if (missing.length > 0) {
    throw new SignError(EXIT.USAGE, `缺参数：${missing.map((name) => `--${name}`).join("、")}`);
  }
  const publicKey = values[OPTION.PUBLIC_KEY] ?? path.join(REPO_ROOT, core.RELEASE_PUBLIC_KEY);
  const resolved = (name) => (values[name] ? path.resolve(values[name]) : null);
  const files = {
    deb: resolved(OPTION.DEB),
    rpm: resolved(OPTION.RPM),
    terminalDeb: resolved(OPTION.TERMINAL_DEB),
    terminalRpm: resolved(OPTION.TERMINAL_RPM),
  };
  const nameProblems = core.packageNameProblems(files);
  if (nameProblems.length > 0) throw new SignError(EXIT.USAGE, nameProblems.join("；"));
  return {
    deb: files.deb,
    rpm: files.rpm,
    terminal: files.terminalDeb ? { deb: files.terminalDeb, rpm: files.terminalRpm } : null,
    privateKey: path.resolve(values[OPTION.PRIVATE_KEY]),
    publicKey: path.resolve(publicKey),
    outDir: path.resolve(values[OPTION.OUT_DIR]),
    remotePassphrase: remote !== undefined,
    confirmRemove,
  };
}

/** 远程模式读完口令后标准输入已经关了，之后起的工具一律不接标准输入。 */
let stdinClosed = false;

const toolPaths = new Map();

/** 工具的完整路径（找一次记住）：整个流程用的是同一个 gpg，也要把它的路径告诉 rpmsign。 */
function tool(name) {
  if (!toolPaths.has(name)) {
    const isExecutable = (file) => {
      try {
        fs.accessSync(file, fs.constants.X_OK);
        return fs.statSync(file).isFile();
      } catch {
        return false;
      }
    };
    const found = core.findOnPath(name, process.env.PATH, isExecutable);
    if (!found) throw new SignError(EXIT.UNSUPPORTED_PLATFORM, `这台机器上没有 ${name}`);
    toolPaths.set(name, found);
  }
  return toolPaths.get(name);
}

/**
 * 起一个工具。capture 为真时收下它的标准输出（给程序判读），否则直接接到终端：口令框和进度要人看。
 */
function run(command, args, { env = {}, capture = false, allowFailure = false } = {}) {
  const input = stdinClosed ? "ignore" : "inherit";
  const result = spawnSync(tool(command), args, {
    env: { ...process.env, ...env },
    stdio: capture ? ["ignore", "pipe", "inherit"] : [input, "inherit", "inherit"],
    encoding: "utf-8",
  });
  if (result.error) throw new SignError(EXIT.FAILED, `起不来 ${command}：${result.error.message}`);
  if (result.status !== 0 && !allowFailure) {
    const how = result.signal ? `被信号 ${result.signal} 打断` : `退出码 ${result.status}`;
    throw new SignError(EXIT.FAILED, `${command} ${args.join(" ")} 失败（${how}）`);
  }
  return result.stdout ?? "";
}

const gpg = (home, args, options) => run(TOOL.GPG, ["--homedir", home, ...args], options);

function sha256(file) {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function memoryDir() {
  const dir = process.env[RUNTIME_DIR_ENV];
  if (!dir) {
    const why = `没有 ${RUNTIME_DIR_ENV}：找不到放私钥的内存目录`;
    throw new SignError(EXIT.UNSUPPORTED_PLATFORM, why);
  }
  const type = core.filesystemOf(fs.readFileSync(MOUNTS_FILE, "utf-8"), dir);
  if (!core.MEMORY_FILESYSTEMS.includes(type)) {
    const why = `${dir} 在 ${type} 上，不是内存文件系统，私钥不能放`;
    throw new SignError(EXIT.UNSUPPORTED_PLATFORM, why);
  }
  return dir;
}

/** 内存目录里已经有本脚本的临时目录就不签：关了终端忘了回来删的，在这里拦住。 */
function refuseLeftovers(base) {
  const leftovers = core.leftoverWorkDirs(fs.readdirSync(base));
  if (leftovers.length === 0) return;
  const dirs = leftovers.map((name) => path.join(base, name)).join("、");
  const why =
    `内存目录里已经有签名用的临时目录：${dirs}。是上一次没收尾留下的（里面可能还有私钥），` +
    `或者另一次签名正在跑。确认没有别的签名在跑以后，逐个用 --${OPTION.REMOVE_WORK_DIR} <目录> 删掉再签`;
  throw new SignError(EXIT.UNSUPPORTED_PLATFORM, why);
}

function createWorkDir(base, remotePassphrase) {
  const workDir = fs.mkdtempSync(path.join(base, core.WORK_DIR_PREFIX));
  fs.writeFileSync(path.join(workDir, core.MARKER_NAME), core.markerText(workDir));
  const dirs = {
    workDir,
    home: path.join(workDir, KEYRING_DIRS.SIGN),
    verifyHome: path.join(workDir, KEYRING_DIRS.VERIFY),
    rpmDb: path.join(workDir, RPM_DB_DIR),
  };
  for (const dir of [dirs.home, dirs.verifyHome, dirs.rpmDb]) {
    fs.mkdirSync(dir, { mode: PRIVATE_DIR_MODE });
  }
  const agentConf = remotePassphrase ? core.REMOTE_AGENT_CONF_TEXT : core.AGENT_CONF_TEXT;
  fs.writeFileSync(path.join(dirs.home, AGENT_CONF_NAME), agentConf);
  return dirs;
}

/** 远程模式：私钥导进来、核对过指纹以后，把口令预置进签名代理并试签一次。 */
function presetForRemote(dirs, fingerprint, passphrase) {
  const listing = gpg(
    dirs.home,
    ["--batch", "--with-colons", "--with-keygrip", "--list-secret-keys"],
    {
      capture: true,
    },
  );
  try {
    presetPassphrase({
      home: dirs.home,
      workDir: dirs.workDir,
      keygrips: core.secretKeygrips(listing),
      fingerprint,
      passphrase,
      gpgconf: tool(TOOL.GPGCONF),
      gpg: tool(TOOL.GPG),
    });
  } catch (err) {
    throw new SignError(EXIT.FAILED, err.message);
  }
  log("口令已预置进临时签名代理，试签通过；下面不弹框。");
}

function sign(cli, dirs, fingerprint, releaseKey, passphrase) {
  // 带 --batch 导入时不问口令：私钥原样（仍受口令保护）进临时钥匙环，到真正签名时才要口令。
  gpg(dirs.home, ["--batch", "--import", cli.privateKey]);
  const imported = core.secretKeyFingerprints(
    gpg(dirs.home, ["--batch", "--with-colons", "--list-secret-keys"], { capture: true }),
  );
  if (imported.length !== 1 || imported[0] !== fingerprint) {
    const got = imported.map(core.formatFingerprint).join("；") || "没有私钥";
    throw new SignError(EXIT.FAILED, `导入的私钥不是公钥对应的那一把（导入的：${got}）`);
  }
  if (passphrase) presetForRemote(dirs, fingerprint, passphrase);
  fs.mkdirSync(cli.outDir);
  const out = core.outputPaths(cli.outDir, cli.deb, cli.rpm, cli.terminal);
  fs.copyFileSync(cli.deb, out.deb);
  fs.copyFileSync(cli.rpm, out.rpm);
  if (cli.terminal) {
    fs.copyFileSync(cli.terminal.deb, out.terminal.deb);
    fs.copyFileSync(cli.terminal.rpm, out.terminal.rpm);
  }
  fs.copyFileSync(cli.publicKey, out.publicKey);
  if (!releaseKey) {
    const note = `这个目录是演练的产物，签名用的不是发布密钥（用的是 ${fingerprint}），不能发布。\n`;
    fs.writeFileSync(out.rehearsalNote, note);
  }

  const rpms = packageFiles(out).filter(({ kind }) => kind === "rpm");
  const debs = packageFiles(out).filter(({ kind }) => kind === "deb");
  const prompt = passphrase ? "口令已预置，不弹框。" : "每签一个都要输口令，会弹框。";
  log(`签 ${rpms.length} 个 rpm（签名写进包里）。${prompt}`);
  const defines = core.rpmSignDefines(fingerprint, tool(TOOL.GPG), dirs.home);
  const defineArgs = defines.flatMap((define) => ["--define", define]);
  const rpmFiles = rpms.map(({ file }) => file);
  run(TOOL.RPMSIGN, [...defineArgs, "--addsign", ...rpmFiles], { env: { GNUPGHOME: dirs.home } });
  const detach = (file, signature) =>
    gpg(dirs.home, [
      ...["--local-user", fingerprint, "--digest-algo", core.SIGN_DIGEST, "--armor"],
      ...["--output", signature, "--detach-sign", file],
    ]);
  for (const { file, signature } of debs) {
    log(`签 ${path.basename(file)}（出同名的 .asc）。`);
    detach(file, signature);
  }
  const sums = packageFiles(out).map(({ file }) => ({
    name: path.basename(file),
    sha256: sha256(file),
  }));
  fs.writeFileSync(out.checksums, core.checksumsText(sums));
  log("签校验清单。");
  detach(out.checksums, out.checksumsSignature);
  // 拷来的文件带着原来的权限，gpg 按运行者的 umask 建文件；产物是要公开发布的，权限统一。
  for (const name of fs.readdirSync(cli.outDir)) {
    fs.chmodSync(path.join(cli.outDir, name), PUBLIC_FILE_MODE);
  }
  return out;
}

/**
 * 产物目录里要签的包：[{ kind, file, signature }]，图形包在前。signature 是 deb 的 .asc，rpm 没有（签在包里）。
 */
function packageFiles(out) {
  const groups = [out, ...(out.terminal ? [out.terminal] : [])];
  return groups.flatMap((group) => [
    { kind: "deb", file: group.deb, signature: group.debSignature },
    { kind: "rpm", file: group.rpm, signature: null },
  ]);
}

/** 只用公钥、在另一个空钥匙环里验：证明拿到公钥的人验得过，而不是签名的那个钥匙环自己认自己。 */
function verify(cli, dirs, out, fingerprint) {
  gpg(dirs.verifyHome, ["--batch", "--import", cli.publicKey]);
  const problems = [];
  const report = (file, found) => {
    log(`验 ${path.basename(file)}：${found.length === 0 ? "通过" : found.join("；")}`);
    problems.push(...found.map((problem) => `${path.basename(file)}：${problem}`));
  };
  const detached = packageFiles(out)
    .filter(({ kind }) => kind === "deb")
    .map(({ file, signature }) => [file, signature]);
  for (const [file, signature] of [...detached, [out.checksums, out.checksumsSignature]]) {
    const args = ["--batch", "--status-fd", "1", "--verify", signature, file];
    const status = gpg(dirs.verifyHome, args, { capture: true, allowFailure: true });
    report(signature, core.detachedSignatureProblems(status, fingerprint));
  }
  const rpmDb = ["--dbpath", dirs.rpmDb];
  run(TOOL.RPMKEYS, [...rpmDb, "--import", cli.publicKey]);
  for (const { file } of packageFiles(out).filter(({ kind }) => kind === "rpm")) {
    const checked = run(TOOL.RPMKEYS, [...rpmDb, "--checksig", "-v", file], {
      capture: true,
      allowFailure: true,
    });
    report(file, core.rpmSignatureProblems(checked, fingerprint));
  }
  if (problems.length > 0) {
    throw new SignError(EXIT.FAILED, `签完验证没过：${problems.join("；")}`);
  }
}

function requireInputs(cli) {
  const terminal = cli.terminal ? [cli.terminal.deb, cli.terminal.rpm] : [];
  for (const file of [cli.deb, cli.rpm, ...terminal, cli.privateKey, cli.publicKey]) {
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
      throw new SignError(EXIT.USAGE, `没有这个文件：${file}`);
    }
  }
  if (fs.existsSync(cli.outDir)) {
    throw new SignError(EXIT.USAGE, `产物目录已经存在，换一个新的：${cli.outDir}`);
  }
  try {
    return core.armoredKeyFingerprint(fs.readFileSync(cli.publicKey, "utf-8"));
  } catch (err) {
    throw new SignError(EXIT.USAGE, `${cli.publicKey}：${err.message}`);
  }
}

async function removeOrFail(workDir, base, keyringBefore, confirmed) {
  try {
    return await removeWorkDir(workDir, base, keyringBefore, { confirmed });
  } catch (err) {
    throw new SignError(EXIT.FAILED, err.message);
  }
}

async function main() {
  const cli = parseCli(process.argv.slice(2));
  if (process.platform !== SUPPORTED_PLATFORM) {
    throw new SignError(EXIT.UNSUPPORTED_PLATFORM, `只能在 ${SUPPORTED_PLATFORM} 上签`);
  }
  const base = memoryDir();
  if (cli.removeWorkDir) {
    const removed = await removeOrFail(cli.removeWorkDir, base, null, cli.confirmRemove);
    if (!removed) process.exitCode = EXIT.FAILED;
    return;
  }
  refuseLeftovers(base);
  const fingerprint = requireInputs(cli);
  const releaseKey = fingerprint === core.RELEASE_KEY_FINGERPRINT;
  const interactive = tty.isatty(STDIN_FD);
  const session = [
    ...core.sessionProblems({
      releaseKey,
      env: process.env,
      interactive,
      remotePassphrase: cli.remotePassphrase,
    }),
    ...(cli.remotePassphrase
      ? core.remoteModeProblems({ interactive, confirmRemove: cli.confirmRemove })
      : []),
  ];
  if (session.length > 0) throw new SignError(EXIT.UNSUPPORTED_PLATFORM, session.join("；"));
  for (const name of Object.values(TOOL)) run(name, ["--version"], { capture: true });
  const which = releaseKey ? "发布密钥" : "不是发布密钥，这次是演练，产物不能发布";
  log(`公钥指纹 ${core.formatFingerprint(fingerprint)}：${which}`);

  let passphrase = null;
  if (cli.remotePassphrase) {
    try {
      passphrase = readPassphraseLine(STDIN_FD);
    } catch (err) {
      throw new SignError(EXIT.USAGE, err.message);
    } finally {
      stdinClosed = true;
    }
    log("远程模式：口令已从标准输入读到，标准输入已关闭。");
    for (const signal of REMOTE_STOP_SIGNALS) {
      process.on(signal, () => log(`收到 ${signal}，停下来清理。`));
    }
    // ssh 断了以后再往输出写会报错；不能因此中断，收尾还得做完。
    for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {});
  }

  // 被 Ctrl-C 打断时不能直接结束：私钥还在临时目录里，要走到下面的清理。
  process.on("SIGINT", () => log("收到中断，停下来清理。"));
  const keyringBefore = userKeyringEntries();
  let dirs;
  let failure = null;
  try {
    dirs = createWorkDir(base, cli.remotePassphrase);
    verify(cli, dirs, sign(cli, dirs, fingerprint, releaseKey, passphrase), fingerprint);
  } catch (err) {
    failure = err;
  } finally {
    passphrase?.fill(0);
  }
  if (!dirs) throw failure;
  const removed = await removeOrFail(dirs.workDir, base, keyringBefore, cli.confirmRemove);
  if (failure) {
    if (fs.existsSync(cli.outDir)) log(`产物目录 ${cli.outDir} 是半成品，不能用。`);
    throw failure;
  }
  if (!removed) throw new SignError(EXIT.FAILED, "签名和验证都过了，但收尾没有做完，见上面");
  console.log(`\n${LOG_PREFIX} 签好了，产物在 ${cli.outDir}：`);
  for (const name of fs.readdirSync(cli.outDir).sort()) {
    console.log(`  ${sha256(path.join(cli.outDir, name))}  ${name}`);
  }
  const desktop = [cli.deb, cli.rpm].map((file) => path.basename(file)).join("、");
  log(`接下来：只对 ${desktop} 出应用内更新的签名（在保管更新私钥的机器上），再上传。`);
  if (cli.terminal) {
    log("纯终端两个包不出应用内更新的签名：后端不收，登记脚本见到它们旁边有 .sig 会拒绝。");
  }
}

main().catch((err) => {
  if (!(err instanceof SignError)) throw err;
  console.error(`${LOG_PREFIX} 失败：${err.message}`);
  process.exitCode = err.code;
});
