#!/usr/bin/env node
/**
 * mac 分支（保护清单 §65）：arm 本机交叉打 Intel 包时，把随包 skill-runtime（tsx / esbuild）换成目标架构。
 *
 * release step 3 的 `skill-runtime:install`（domode）是普通 `npm ci`，按**本机**架构装 `@esbuild/darwin-arm64`，
 * esbuild 的 postinstall 再把 `esbuild/bin/esbuild` 换成同一个 arm64 二进制；Intel 机器上 tsx 调 esbuild 会起不来。
 * 交叉时 release.mjs 在它之后调本脚本：
 *   1. `npm ci --ignore-scripts --cpu=<x64|arm64> --os=darwin` 重装，只装目标架构的 `@esbuild/darwin-*`；
 *      不跑 postinstall：它会按本机架构补装并执行二进制做校验；
 *   2. 照 postinstall 的做法把目标架构二进制复制到 `esbuild/bin/esbuild`（与本机安装的布局一致）；
 *   3. 用 `lipo` 核对 skill-runtime 里每个 Mach-O 都含目标架构，没有别的平台的 `@esbuild/*` 残留。
 * 非交叉不调本脚本；Windows 不经过。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { checkBinaryArch, resolveMacosTargetOrExit } from "./macos-target.mjs";

const DESKTOP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const SKILL_RUNTIME_REL = path.join("src-tauri", "resources", "skill-runtime");

/** 本模块架构名 → npm `--cpu` / esbuild 平台包后缀。 */
export const NPM_CPU = Object.freeze({ aarch64: "arm64", x86_64: "x64" });

/** `npm ci` 参数（cwd = skill-runtime）。 */
export function crossNpmCiArgs(arch) {
  const cpu = NPM_CPU[arch];
  if (!cpu) throw new Error(`不支持的目标架构：${arch}`);
  return ["ci", "--no-audit", "--no-fund", "--ignore-scripts", `--cpu=${cpu}`, "--os=darwin"];
}

/** 目标架构的 esbuild 平台包目录名（`@esbuild/darwin-x64`）。 */
export function esbuildPlatformPackage(arch) {
  return `@esbuild/darwin-${NPM_CPU[arch]}`;
}

/**
 * 找出 `node_modules/@esbuild` 下不是目标平台的包。
 * @param {string[]} entries `@esbuild` 目录下的条目
 * @param {string} arch
 */
export function foreignEsbuildPackages(entries, arch) {
  const want = esbuildPlatformPackage(arch).split("/")[1];
  return entries.filter((name) => name !== want);
}

/** 递归列出目录下的普通文件（不跟软链）。 */
function listFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(abs));
    else if (entry.isFile()) out.push(abs);
  }
  return out;
}

/** 文件头是不是 Mach-O（含 fat）。 */
export function isMachOHeader(buf) {
  if (buf.length < 4) return false;
  const magic = buf.readUInt32BE(0);
  return [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xbebafeca].includes(magic);
}

function readHead(file) {
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(4);
    const n = fs.readSync(fd, buf, 0, 4, 0);
    return buf.subarray(0, n);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * @param {{ root?: string; target: ReturnType<typeof resolveMacosTargetOrExit>; spawn?: typeof spawnSync; log?: (s: string) => void }} opts
 * @returns {string[]} 问题列表（空 = 通过）
 */
export function provisionCrossSkillRuntime({
  root = DESKTOP_ROOT,
  target,
  spawn = spawnSync,
  log = console.log,
}) {
  const dir = path.join(root, SKILL_RUNTIME_REL);
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const res = spawn(npm, crossNpmCiArgs(target.arch), { cwd: dir, stdio: "inherit" });
  if (res.error || res.status !== 0) {
    return [
      `npm ci（${target.arch}）失败：${res.error ? res.error.message : `exit=${res.status}`}`,
    ];
  }
  const problems = [];
  const nm = path.join(dir, "node_modules");
  const esbuildScope = path.join(nm, "@esbuild");
  const foreign = foreignEsbuildPackages(
    fs.existsSync(esbuildScope) ? fs.readdirSync(esbuildScope) : [],
    target.arch,
  );
  if (foreign.length) problems.push(`残留非目标平台的 esbuild 包：${foreign.join(", ")}`);
  const platformBin = path.join(nm, esbuildPlatformPackage(target.arch), "bin", "esbuild");
  if (!fs.existsSync(platformBin)) {
    problems.push(`缺 ${esbuildPlatformPackage(target.arch)}/bin/esbuild`);
    return problems;
  }
  const shim = path.join(nm, "esbuild", "bin", "esbuild");
  fs.copyFileSync(platformBin, shim);
  fs.chmodSync(shim, 0o755);
  let machos = 0;
  for (const file of listFiles(nm)) {
    if (!isMachOHeader(readHead(file))) continue;
    machos += 1;
    const err = checkBinaryArch(file, target, spawn);
    if (err) problems.push(`${path.relative(dir, file)}：${err}`);
  }
  log(`[skill-runtime-macos-cross] ${target.arch} · ${machos} 个 Mach-O 架构核对完毕`);
  return problems;
}

function main() {
  const target = resolveMacosTargetOrExit("skill-runtime-macos-cross");
  if (!target.cross) {
    console.log("[skill-runtime-macos-cross] 非交叉编译，跳过");
    return;
  }
  const problems = provisionCrossSkillRuntime({ target });
  if (problems.length) {
    for (const p of problems) console.error(`[skill-runtime-macos-cross] FAIL: ${p}`);
    process.exit(1);
  }
  console.log(`[skill-runtime-macos-cross] OK · ${esbuildPlatformPackage(target.arch)}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
