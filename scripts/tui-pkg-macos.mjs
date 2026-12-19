#!/usr/bin/env node
/**
 * mac 纯终端 PKG（mac 分支，保护清单 §63）：`stabledge-tui` + `stabledge-host` + 运行时平铺装进
 * `/usr/local/lib/stabledge-tui/`，命令入口 `/usr/local/bin/stabledge-tui`（包装脚本）与
 * `stabledge-tui-uninstall`。布局与随包脚本见 tui-pkg-macos-lib.mjs。
 *
 * 用法：node scripts/tui-pkg-macos.mjs [--skip-build] [--no-sign] [--no-notarize]
 *        [--target-dir <dir>] [--runtime-from <src-tauri>] [--out <dir>]
 *
 * - 目标架构同 GUI 发版：`STABLEDGE_MACOS_TARGET=aarch64|x86_64`（不设 = 本机）；交叉编译带 `--target`。
 * - 运行时（sidecar、python、node、git、ripgrep、ffmpeg、skill-runtime、office-worker 等）取自
 *   `--runtime-from`（默认 src-tauri），须事先按 GUI 发版流程备好；本脚本只核对齐全与架构，不准备。
 * - 资源清单 = tauri.conf.json 合并 tauri.macos.conf.json（RFC 7396），与 .app 里的同一份。
 * - 签名：Developer ID Application（`APPLE_DEVELOPER_ID_APPLICATION`）签所有 Mach-O（hardened runtime +
 *   时间戳；宿主、sidecar、connector、python 解释器带 entitlements.plist），已有 Developer ID + runtime
 *   签名的第三方二进制保留；Developer ID Installer（`APPLE_DEVELOPER_ID_INSTALLER`）签 PKG；
 *   `APPLE_NOTARYTOOL_PROFILE` 公证 + staple（notarize-macos.mjs）。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  applyMacosCrossHostLinker,
  applyMacosLinkerWorkaround,
} from "./macos-linker-workaround.mjs";
import { checkBinaryArch, describeMacosTarget, resolveMacosTargetOrExit } from "./macos-target.mjs";
import { restrictDistribution, verifyDistribution } from "./pkg-macos-distribution.mjs";
import {
  BIN_NAME,
  clientBuildArgs,
  clientBuildEnv,
  CLIENT_TARGET_SUBDIR,
  HOST_BIN_NAME,
  HOST_TARGET_SUBDIR,
  hostBuildArgs,
  PROFILE_DIR,
  sha256FileSync,
} from "./tui-dist-lib.mjs";
import {
  BIN_DIR,
  codesignArgs,
  DEFAULT_OUT,
  ENTITLED_EXECUTABLES,
  INSTALL_DIR,
  keepsExistingSignature,
  macTerminalEntries,
  mergePatch,
  OWN_EXECUTABLES,
  PKG_IDENTIFIER,
  pkgName,
  preinstallScript,
  README_NAME,
  readmeText,
  signingOrder,
  UNINSTALL_NAME,
  uninstallScript,
  wrapperScript,
} from "./tui-pkg-macos-lib.mjs";

const SCRIPTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPTS_DIR, "..");
const SRC_TAURI = path.join(ROOT, "src-tauri");
const ENTITLEMENTS = path.join(SRC_TAURI, "entitlements.plist");
const MACHO_MAGICS = new Set([
  "feedface",
  "cefaedfe",
  "feedfacf",
  "cffaedfe",
  "cafebabe",
  "bebafeca",
]);

const info = (msg) => console.log(`[tui-pkg-macos] ${msg}`);
function die(msg) {
  console.error(`[tui-pkg-macos] FAIL: ${msg}`);
  process.exit(1);
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: "inherit", ...opts });
  if (r.status !== 0) die(`${cmd} ${args.slice(0, 3).join(" ")} … 退出码 ${r.status}`);
}

function parseArgs(argv) {
  const options = {
    skipBuild: false,
    sign: true,
    notarize: true,
    targetDir: path.join(SRC_TAURI, "target"),
    runtimeFrom: SRC_TAURI,
    out: path.join(ROOT, DEFAULT_OUT),
  };
  const bools = {
    "--skip-build": ["skipBuild", true],
    "--no-sign": ["sign", false],
    "--no-notarize": ["notarize", false],
  };
  const values = { "--target-dir": "targetDir", "--runtime-from": "runtimeFrom", "--out": "out" };
  for (let i = 0; i < argv.length; i += 1) {
    if (bools[argv[i]]) {
      const [key, value] = bools[argv[i]];
      options[key] = value;
    } else if (values[argv[i]] && argv[i + 1] !== undefined) {
      options[values[argv[i]]] = path.resolve(argv[i + 1]);
      i += 1;
    } else die(`未知参数或缺值：${argv[i]}`);
  }
  if (!options.sign) options.notarize = false;
  return options;
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf-8"));

/** tauri.conf.json 合并 tauri.macos.conf.json：与 tauri build 在 mac 上看到的配置相同。 */
const macConf = () =>
  mergePatch(
    readJson(path.join(SRC_TAURI, "tauri.conf.json")),
    readJson(path.join(SRC_TAURI, "tauri.macos.conf.json")),
  );

/** cargo 产物路径：交叉编译时多一层 triple。 */
function builtBinary(subdirTarget, name, target) {
  const tripleDir = target.cross ? [target.rustTriple] : [];
  return path.join(subdirTarget, ...tripleDir, PROFILE_DIR, name);
}

function build(options, target, version, minOs) {
  const env = { ...process.env, MACOSX_DEPLOYMENT_TARGET: minOs };
  applyMacosLinkerWorkaround(env);
  applyMacosCrossHostLinker(env, target, SCRIPTS_DIR);
  const triple = target.cross ? ["--target", target.rustTriple] : [];
  const cargo = (args, extraEnv) =>
    run(process.execPath, [path.join(SCRIPTS_DIR, "run-cargo.mjs"), ...args, ...triple], {
      cwd: ROOT,
      env: extraEnv ?? env,
    });
  info("cargo build stabledge-tui");
  cargo(clientBuildArgs(options.targetDir), clientBuildEnv(version, env));
  info("cargo build stabledge-host");
  cargo(hostBuildArgs(options.targetDir));
}

function isMachO(file) {
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(4);
    return fs.readSync(fd, buf, 0, 4, 0) === 4 && MACHO_MAGICS.has(buf.toString("hex"));
  } finally {
    fs.closeSync(fd);
  }
}

/** 包内所有常规文件（相对 root，posix 分隔）；软链另行返回以便核对。 */
function walk(root) {
  const files = [];
  const links = [];
  const visit = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full).split(path.sep).join("/");
      if (entry.isSymbolicLink()) links.push(rel);
      else if (entry.isDirectory()) visit(full);
      else if (entry.isFile()) files.push(rel);
    }
  };
  visit(root);
  return { files, links };
}

/** 平铺：externalBin、资源、两个程序、说明。软链原样保留（git、node 靠它们），不许指到包外。 */
function stage(options, target, version, libDir, binDir) {
  const conf = macConf();
  const entries = macTerminalEntries(conf, options.runtimeFrom, target.rustTriple);
  const missing = entries.filter(({ from }) => !fs.existsSync(from));
  if (missing.length)
    die(`运行时缺 ${missing.length} 项：\n  ${missing.map((m) => m.from).join("\n  ")}`);
  for (const { from, to } of entries) {
    const dest = path.join(libDir, to);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.cpSync(from, dest, { recursive: true, verbatimSymlinks: true, force: true });
  }
  const binaries = [
    [builtBinary(path.join(options.targetDir, CLIENT_TARGET_SUBDIR), BIN_NAME, target), BIN_NAME],
    [
      builtBinary(path.join(options.targetDir, HOST_TARGET_SUBDIR), HOST_BIN_NAME, target),
      HOST_BIN_NAME,
    ],
  ];
  for (const [from, to] of binaries) {
    if (!fs.existsSync(from)) die(`没编出来：${from}（去掉 --skip-build 重跑）`);
    fs.copyFileSync(from, path.join(libDir, to));
  }
  for (const rel of OWN_EXECUTABLES) {
    const file = path.join(libDir, rel);
    if (!fs.existsSync(file)) die(`包里缺 ${rel}`);
    fs.chmodSync(file, 0o755);
    const problem = checkBinaryArch(file, target);
    if (problem) die(`${rel} 架构不对：${problem}`);
  }
  fs.writeFileSync(path.join(libDir, README_NAME), readmeText(version));
  fs.writeFileSync(path.join(binDir, BIN_NAME), wrapperScript(), { mode: 0o755 });
  fs.writeFileSync(path.join(binDir, UNINSTALL_NAME), uninstallScript(), { mode: 0o755 });
  const { links } = walk(libDir);
  for (const rel of links) {
    const full = path.join(libDir, rel);
    const link = fs.readlinkSync(full);
    const resolved = path.resolve(path.dirname(full), link);
    if (
      path.isAbsolute(link) ||
      !resolved.startsWith(libDir + path.sep) ||
      !fs.existsSync(resolved)
    ) {
      die(`软链指到包外或悬空：${rel} -> ${link}`);
    }
  }
  info(`staged ${entries.length} entries + 2 binaries, ${links.length} symlinks kept`);
}

function codesignDisplay(file) {
  const r = spawnSync("codesign", ["-dvv", file], { encoding: "utf-8" });
  return `${r.stdout ?? ""}${r.stderr ?? ""}`;
}

/** 签所有 Mach-O：自己的和带 entitlements 的一律重签；第三方已有 Developer ID + runtime 的保留。 */
function signAll(libDir, identity) {
  const machos = walk(libDir).files.filter((rel) => isMachO(path.join(libDir, rel)));
  let signed = 0;
  for (const rel of signingOrder(machos)) {
    const file = path.join(libDir, rel);
    const forced = OWN_EXECUTABLES.includes(rel) || ENTITLED_EXECUTABLES.includes(rel);
    if (!forced && keepsExistingSignature(codesignDisplay(file))) continue;
    run("codesign", [...codesignArgs(rel, ENTITLEMENTS), "--sign", identity, file]);
    signed += 1;
  }
  for (const rel of [...OWN_EXECUTABLES, "python/bin/python3.12"]) {
    const file = path.join(libDir, rel);
    run("codesign", ["--verify", "--strict", file]);
    if (!keepsExistingSignature(codesignDisplay(file)))
      die(`${rel} 签名不是 Developer ID + runtime`);
  }
  info(`signed ${signed} / ${machos.length} Mach-O (others keep Developer ID + runtime)`);
}

function productPkg(rootDir, scriptsDir, outPkg, version, target, minOs, installerIdentity) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "stabledge-tui-pkg-"));
  try {
    const component = path.join(work, "component.pkg");
    const distXml = path.join(work, "distribution.xml");
    run("pkgbuild", [
      "--root",
      rootDir,
      "--install-location",
      "/",
      "--scripts",
      scriptsDir,
      "--identifier",
      PKG_IDENTIFIER,
      "--version",
      version,
      "--ownership",
      "recommended",
      component,
    ]);
    run("productbuild", ["--synthesize", "--package", component, distXml]);
    const opts = { hostArchitectures: target.hostArchitectures, minOsVersion: minOs };
    fs.writeFileSync(distXml, restrictDistribution(fs.readFileSync(distXml, "utf-8"), opts));
    const problem = verifyDistribution(fs.readFileSync(distXml, "utf-8"), opts);
    if (problem) die(`distribution.xml 校验失败：${problem}`);
    fs.mkdirSync(path.dirname(outPkg), { recursive: true });
    fs.rmSync(outPkg, { force: true });
    run("productbuild", [
      "--distribution",
      distXml,
      "--package-path",
      work,
      ...(installerIdentity ? ["--sign", installerIdentity] : []),
      outPkg,
    ]);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

function main() {
  if (process.platform !== "darwin") die("只在 macOS 上运行");
  const options = parseArgs(process.argv.slice(2));
  const target = resolveMacosTargetOrExit("tui-pkg-macos");
  const version = readJson(path.join(SRC_TAURI, "tauri.conf.json")).version;
  const minOs = readJson(path.join(SRC_TAURI, "tauri.macos.conf.json")).bundle.macOS
    .minimumSystemVersion;
  const appIdentity = process.env.APPLE_DEVELOPER_ID_APPLICATION;
  const installerIdentity = process.env.APPLE_DEVELOPER_ID_INSTALLER;
  if (options.sign && (!appIdentity || !installerIdentity)) {
    die(
      "签名需要 APPLE_DEVELOPER_ID_APPLICATION 与 APPLE_DEVELOPER_ID_INSTALLER（或加 --no-sign）",
    );
  }
  if (options.notarize && !process.env.APPLE_NOTARYTOOL_PROFILE) {
    die("公证需要 APPLE_NOTARYTOOL_PROFILE（或加 --no-notarize）");
  }
  info(
    `version=${version} target=${describeMacosTarget(target)} min macOS=${minOs} sign=${options.sign}`,
  );
  if (!options.skipBuild) build(options, target, version, minOs);

  const work = fs.mkdtempSync(path.join(os.tmpdir(), "stabledge-tui-stage-"));
  try {
    const rootDir = path.join(work, "root");
    const libDir = path.join(rootDir, INSTALL_DIR);
    const binDir = path.join(rootDir, BIN_DIR);
    const scriptsDir = path.join(work, "scripts");
    for (const dir of [libDir, binDir, scriptsDir]) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(scriptsDir, "preinstall"), preinstallScript(), { mode: 0o755 });
    stage(options, target, version, libDir, binDir);
    if (options.sign) signAll(libDir, appIdentity);
    const outPkg = path.join(options.out, pkgName(version, target.swiftArch));
    productPkg(
      rootDir,
      scriptsDir,
      outPkg,
      version,
      target,
      minOs,
      options.sign ? installerIdentity : null,
    );
    if (options.notarize) {
      run(process.execPath, [path.join(SCRIPTS_DIR, "notarize-macos.mjs"), outPkg]);
      run("pkgutil", ["--check-signature", outPkg]);
      run("xcrun", ["stapler", "validate", outPkg]);
    }
    info(`PKG OK · ${outPkg}`);
    info(`sha256 ${sha256FileSync(outPkg)}`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

main();
