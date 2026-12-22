#!/usr/bin/env node
/**
 * 构建 macOS 内置「电脑控制」插件的原生宿主 pc-host（Swift：CGEvent + AXUIElement + 截图）。
 *
 *   node scripts/build-pc-control-macos.mjs              # 源码未变则跳过；否则编译（链接器 ad-hoc 签名）
 *   node scripts/build-pc-control-macos.mjs --force      # 强制重编
 *   node scripts/build-pc-control-macos.mjs --sign <id>  # 编译后 Developer ID + hardened runtime 签名
 *   node scripts/build-pc-control-macos.mjs --test       # 编译并运行 host-tests（纯函数断言）
 *
 * 一次构建两个变体（保护清单 §39，见 pc-control-macos-variants.mjs）：
 *   macos14  -target <arch>-apple-macos14.0                     → plugin/com.stabledge.pc-control.macos/payload/worker/pc-host
 *   macos12  -target <arch>-apple-macos12.0 -D PC_HOST_MACOS12  → plugin/com.stabledge.pc-control.macos12/payload/worker/pc-host
 * 源码同一份（plugin/com.stabledge.pc-control.macos/host/）；12 版换 CoreGraphics 截图后端、不链接 ScreenCaptureKit。
 * --force / --sign / up-to-date 判断对两个产物都生效；编译后用 otool 核对部署目标与禁止链接的框架。
 *
 * 目标架构按 `STABLEDGE_MACOS_TARGET`（不设 = 本机，见 macos-target.mjs / 保护清单 §38）：只有产物 pc-host
 * 按目标架构编；`--test` 的 host-tests 要在本机运行，始终按本机架构编（14.0 与 12.0 两个部署目标各编一次并运行）。
 * 已有产物架构与目标不同（`lipo -archs`）或部署目标不对时视为过期、必须重编。
 *
 * 非 darwin 直接退出 0（Windows / Linux 的 tauri dev/build 不受影响）。
 * 产物 pc-host 走 .gitignore，不入库。签名身份只经命令行参数传入 codesign，本脚本不打印、不落盘。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { readLipoArchs, resolveMacosTargetOrExit } from "./macos-target.mjs";
import {
  PC_CONTROL_MACOS_SOURCE_DIR,
  PC_CONTROL_MACOS_VARIANTS,
  checkPcHostBinary,
  pcHostRel,
} from "./pc-control-macos-variants.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE_DIR = path.join(ROOT, PC_CONTROL_MACOS_SOURCE_DIR);
const HOST_SRC_DIR = path.join(SOURCE_DIR, "host");
const HOST_TESTS_DIR = path.join(SOURCE_DIR, "host-tests");
// 宿主纯函数（只依赖 Foundation / CoreGraphics），host-tests 与之一起编译。
const PURE_SOURCES = ["Geometry.swift", "TreeText.swift", "Silent.swift"];

const log = (msg) => process.stdout.write(`[pc-host] ${msg}\n`);
const die = (msg) => {
  process.stderr.write(`[pc-host] ERROR: ${msg}\n`);
  process.exit(1);
};

function parseArgs(argv) {
  const out = { force: false, test: false, sign: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--force") out.force = true;
    else if (a === "--test") out.test = true;
    else if (a === "--sign") {
      out.sign = argv[++i];
      if (!out.sign) die("--sign 需要签名身份参数");
    } else die(`未知参数：${a}`);
  }
  return out;
}

function swiftSources(dir) {
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".swift"))
    .sort()
    .map((f) => path.join(dir, f));
}

/** swiftc `-target`；`swiftArch` 为 `arm64` / `x86_64`（来自 macos-target.mjs）。 */
function targetTriple(swiftArch, variant) {
  return `${swiftArch}-apple-macos${variant.minMacos}`;
}

function hostBin(variant) {
  return path.join(ROOT, pcHostRel(variant));
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: "inherit", ...opts });
  if (r.error) die(`${cmd} 无法启动：${r.error.message}（需要 Xcode Command Line Tools）`);
  if (r.status !== 0) die(`${cmd} 失败（exit ${r.status}）`);
  return r;
}

function swiftc(sources, output, swiftArch, variant) {
  run("xcrun", [
    "swiftc",
    "-O",
    "-target",
    targetTriple(swiftArch, variant),
    "-swift-version",
    "5",
    ...variant.defines.flatMap((d) => ["-D", d]),
    ...sources,
    "-o",
    output,
  ]);
}

function upToDate(sources, swiftArch, variant) {
  const bin = hostBin(variant);
  if (!fs.existsSync(bin)) return false;
  const binTime = fs.statSync(bin).mtimeMs;
  if (!sources.every((f) => fs.statSync(f).mtimeMs < binTime)) return false;
  // 切换目标架构后源码没变、mtime 仍新，但产物是另一个架构：必须重编。
  const archs = readLipoArchs(bin);
  if (!archs || archs.length !== 1 || archs[0] !== swiftArch) {
    log(
      `${variant.id} · existing pc-host arch=${archs ? archs.join(" ") : "unknown"} ≠ target ${swiftArch}, rebuilding`,
    );
    return false;
  }
  const problems = checkPcHostBinary(bin, variant);
  if (problems.length > 0) {
    log(`${variant.id} · existing pc-host ${problems.join("；")}, rebuilding`);
    return false;
  }
  return true;
}

function sign(identity, bin, variant) {
  run("codesign", ["--force", "--options", "runtime", "--timestamp", "--sign", identity, bin]);
  const v = spawnSync("codesign", ["-dvv", bin], { encoding: "utf-8" });
  const out = `${v.stdout || ""}${v.stderr || ""}`;
  if (/Signature=adhoc/.test(out) || !/Authority=Developer ID Application/.test(out)) {
    die(`${variant.id} pc-host 签名校验未通过（仍是 adhoc 或非 Developer ID）`);
  }
  if (!/\(runtime\)/.test(out)) die(`${variant.id} pc-host 签名未启用 hardened runtime`);
  log(`${variant.id} · signed ✓ (Developer ID + runtime)`);
}

function runTests(swiftArch) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pc-host-tests-"));
  try {
    const sources = [
      ...PURE_SOURCES.map((f) => path.join(HOST_SRC_DIR, f)),
      ...swiftSources(HOST_TESTS_DIR),
    ];
    for (const variant of PC_CONTROL_MACOS_VARIANTS) {
      const exe = path.join(tmp, `host-tests-${variant.id}`);
      log(`compiling host-tests (${targetTriple(swiftArch, variant)})`);
      swiftc(sources, exe, swiftArch, variant);
      run(exe, []);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function buildVariant(variant, sources, swiftArch, args) {
  const bin = hostBin(variant);
  const rel = path.relative(ROOT, bin);
  if (!args.force && !args.sign && upToDate(sources, swiftArch, variant)) {
    log(`${variant.id} · up to date · ${rel} (${swiftArch})`);
    return;
  }
  log(
    `${variant.id} · compiling ${sources.length} files → ${rel} (${targetTriple(swiftArch, variant)}${variant.defines.map((d) => ` -D ${d}`).join("")})`,
  );
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  swiftc(sources, bin, swiftArch, variant);
  fs.chmodSync(bin, 0o755);
  const problems = checkPcHostBinary(bin, variant);
  if (problems.length > 0) die(`${variant.id} pc-host 产物不符：${problems.join("；")}`);
  if (args.sign) sign(args.sign, bin, variant);
  log(`${variant.id} · built · ${(fs.statSync(bin).size / 1024).toFixed(0)} KB`);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (process.platform !== "darwin") {
    log(`skip (platform=${process.platform})`);
    return;
  }
  const sources = swiftSources(HOST_SRC_DIR);
  if (sources.length === 0) die(`${path.relative(ROOT, HOST_SRC_DIR)} 下没有 Swift 源码`);

  const target = resolveMacosTargetOrExit("pc-host");
  // host-tests 要在本机跑：按本机架构编；产物 pc-host 按目标架构编。
  if (args.test) {
    if (!target.hostSwiftArch)
      die(`无法识别本机架构 process.arch=${process.arch}，host-tests 无法运行`);
    runTests(target.hostSwiftArch);
  }

  for (const variant of PC_CONTROL_MACOS_VARIANTS) {
    buildVariant(variant, sources, target.swiftArch, args);
  }
}

main();
