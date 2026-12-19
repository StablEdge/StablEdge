#!/usr/bin/env node
/**
 * 构建 macOS「合盖继续工作」后台助手（Swift，LaunchDaemon，保护清单 §47）。
 *
 *   node scripts/build-lid-helper-macos.mjs                  # 源码未变则跳过；否则编译（链接器 ad-hoc 签名）
 *   node scripts/build-lid-helper-macos.mjs --force          # 强制重编
 *   node scripts/build-lid-helper-macos.mjs --sign <id>      # 编译后 Developer ID + hardened runtime 签名
 *   node scripts/build-lid-helper-macos.mjs --name <文件名>  # 产物文件名（内部版传 stabledge-lid-helper-internal）
 *
 * 产物：src-tauri/binaries/<文件名>（默认 stabledge-lid-helper，走 .gitignore），由 tauri.macos.conf.json 的
 * bundle.macOS.files 拷到 .app/Contents/MacOS/。bundler 不会签 files 里的可执行文件、pkg-macos 的补签也只管
 * Contents/Resources，所以正式包必须在 tauri build 之前用 --sign 签好（release.mjs 里与 pc-host 一起做）。
 * 助手只接受与自己同一团队签名的 App 连接：ad-hoc 签名的产物能打进包、但不会让 Mac 合盖不睡。
 *
 * 目标架构按 `STABLEDGE_MACOS_TARGET`（不设 = 本机，见 macos-target.mjs）；部署目标 macOS 13（SMAppService）。
 * 非 darwin 直接退出 0。签名身份只经命令行参数传给 codesign，本脚本不打印、不落盘。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { readLipoArchs, resolveMacosTargetOrExit } from "./macos-target.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE_DIR = path.join(ROOT, "src-tauri", "lid-helper");
const BRIDGING_HEADER = path.join(SOURCE_DIR, "IOPMPrivate.h");
const MIN_MACOS = "13.0";
export const LID_HELPER_DEFAULT_NAME = "stabledge-lid-helper";

const log = (msg) => process.stdout.write(`[lid-helper] ${msg}\n`);
const die = (msg) => {
  process.stderr.write(`[lid-helper] ERROR: ${msg}\n`);
  process.exit(1);
};

function parseArgs(argv) {
  const out = { force: false, sign: null, name: LID_HELPER_DEFAULT_NAME };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--force") out.force = true;
    else if (a === "--sign") {
      out.sign = argv[++i];
      if (!out.sign) die("--sign 需要签名身份参数");
    } else if (a === "--name") {
      out.name = argv[++i];
      if (!out.name || out.name.includes("/")) die("--name 需要不含路径的文件名");
    } else die(`未知参数：${a}`);
  }
  return out;
}

function run(cmd, args) {
  const r = spawnSync(cmd, args, { stdio: "inherit" });
  if (r.error) die(`${cmd} 无法启动：${r.error.message}（需要 Xcode Command Line Tools）`);
  if (r.status !== 0) die(`${cmd} 失败（exit ${r.status}）`);
}

function sources() {
  return fs
    .readdirSync(SOURCE_DIR)
    .filter((f) => f.endsWith(".swift"))
    .sort()
    .map((f) => path.join(SOURCE_DIR, f));
}

function upToDate(bin, inputs, swiftArch) {
  if (!fs.existsSync(bin)) return false;
  const binTime = fs.statSync(bin).mtimeMs;
  if (!inputs.every((f) => fs.statSync(f).mtimeMs < binTime)) return false;
  const archs = readLipoArchs(bin);
  return Boolean(archs && archs.length === 1 && archs[0] === swiftArch);
}

function sign(identity, bin) {
  run("codesign", [
    "--force",
    "--options",
    "runtime",
    "--timestamp",
    "--identifier",
    "com.stabledge.lidhelper",
    "--sign",
    identity,
    bin,
  ]);
  const v = spawnSync("codesign", ["-dvv", bin], { encoding: "utf-8" });
  const out = `${v.stdout || ""}${v.stderr || ""}`;
  if (/Signature=adhoc/.test(out) || !/Authority=Developer ID Application/.test(out)) {
    die("签名校验未通过（仍是 adhoc 或非 Developer ID）");
  }
  if (!/\(runtime\)/.test(out)) die("签名未启用 hardened runtime");
  log("signed ✓ (Developer ID + runtime)");
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (process.platform !== "darwin") {
    log(`skip (platform=${process.platform})`);
    return;
  }
  const swiftSources = sources();
  if (swiftSources.length === 0) die("src-tauri/lid-helper 下没有 Swift 源码");
  const target = resolveMacosTargetOrExit("lid-helper");
  const bin = path.join(ROOT, "src-tauri", "binaries", args.name);
  const rel = path.relative(ROOT, bin);
  const inputs = [...swiftSources, BRIDGING_HEADER];

  if (!args.force && !args.sign && upToDate(bin, inputs, target.swiftArch)) {
    log(`up to date · ${rel} (${target.swiftArch})`);
    return;
  }
  log(`compiling → ${rel} (${target.swiftArch}-apple-macos${MIN_MACOS})`);
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  run("xcrun", [
    "swiftc",
    "-O",
    "-target",
    `${target.swiftArch}-apple-macos${MIN_MACOS}`,
    "-swift-version",
    "5",
    "-import-objc-header",
    BRIDGING_HEADER,
    ...swiftSources,
    "-o",
    bin,
  ]);
  fs.chmodSync(bin, 0o755);
  if (args.sign) sign(args.sign, bin);
  log(`built · ${(fs.statSync(bin).size / 1024).toFixed(0)} KB`);
}

main();
