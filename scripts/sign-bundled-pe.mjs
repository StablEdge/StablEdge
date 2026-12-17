#!/usr/bin/env node
/**
 * 包内 PE 批量补签：给若干目录，递归找出 .exe / .dll / .pyd / .node，只签验签不是 Valid 的，
 * 已有有效签名的（Microsoft、PSF、Anaconda 等原签名）一律不碰。调用约定见
 * docs/release-signing.md §3.3.1「调用接口」，build.py、release.mjs、AI 运行时打包共用。
 *
 * 为什么要签：Windows「智能应用控制」（SAC）对每个被加载的 PE 都验签名。sidecar / connector
 * 是 PyInstaller onefile，运行时把里面的 .pyd / .dll 解到 %TEMP%\_MEIxxxx 再加载，外层 exe
 * 签了名也不管内层；pip / npm 装出来的二进制大多没签名，于是被拦。
 *
 * 用法：node scripts/sign-bundled-pe.mjs [--dry-run] <dir>...
 *   签名模式（windows-sign.mjs::resolveWindowsSigningMode，与 release.mjs 同一套）：
 *   - 没开（凭据 ENV 不齐、或 STABLEDGE_RELEASE_SIGNED=0）：什么都不做，退出 0；
 *   - STABLEDGE_RELEASE_SIGNED=1 而凭据不齐：退出 1（调用方要求必须签，不能静默放过）；
 *   - --dry-run：不管签名模式，只验签并列出会签的文件，不调 signtool sign，退出 0。
 *   git 入库的文件不自动签（会改坏入库内容和哈希记录），没签名的只警告，留给出包检查报红。
 *   退出码：0 成功 / 跳过 / dry-run；1 签不上、签后验签仍不过、目录不存在、凭据不齐；2 用法错。
 *   --if-signing 是旧写法，现在等同默认行为，仍接受。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import {
  invalidFiles,
  resolveWindowsSigningMode,
  signWindowsFiles,
  verifyWindowsFile,
} from "./windows-sign.mjs";

const LABEL = "sign-bundled-pe";
export const PE_EXTENSIONS = Object.freeze([".exe", ".dll", ".pyd", ".node"]);
const KNOWN_FLAGS = new Set(["--dry-run", "--if-signing"]);
const MZ = Buffer.from([0x4d, 0x5a]);
// PyInstaller 把归档追加在引导程序 exe 末尾再整体当 sidecar：引导程序先签了名，证书目录就落在
// 归档中间，tauri 签外层时 signtool 报 0x800700C1（坏 PE）。引导程序只当模板用，外层 exe 另签。
const UNSIGNABLE_DIR_SEGMENTS = Object.freeze([["pyinstaller", "bootloader"]]);

/** 目录是不是只当模板、不能预先签名的位置（按路径段比对，大小写不敏感）。 */
export function isUnsignableDir(dir) {
  const parts = path.resolve(dir).toLowerCase().split(path.sep);
  return UNSIGNABLE_DIR_SEGMENTS.some((segs) =>
    parts.some((_, i) => segs.every((seg, j) => parts[i + j] === seg)),
  );
}

export function isPeName(name) {
  return PE_EXTENSIONS.includes(path.extname(name).toLowerCase());
}

function hasMzHeader(file) {
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(MZ.length);
    return fs.readSync(fd, buf, 0, MZ.length, 0) === MZ.length && buf.equals(MZ);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * 递归列出目录下的 PE 文件（按扩展名筛，再看 MZ 头，免得把同名的非 PE 文件交给 signtool）。
 * 跟随联接 / 符号链接（resources 下的运行时常是联接），按真实路径去重防环。
 */
export function findPeFiles(dirs, { isPe = hasMzHeader } = {}) {
  const seen = new Set();
  const out = [];
  const walk = (dir) => {
    const real = fs.realpathSync(dir);
    if (seen.has(real)) return;
    seen.add(real);
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      const stat = entry.isSymbolicLink() ? fs.statSync(abs, { throwIfNoEntry: false }) : entry;
      if (!stat) continue;
      if (stat.isDirectory()) {
        if (!isUnsignableDir(abs)) walk(abs);
      } else if (stat.isFile() && isPeName(entry.name) && isPe(abs)) out.push(abs);
    }
  };
  for (const dir of dirs) walk(dir);
  return out.sort();
}

/** 目录下被 git 跟踪的文件（绝对路径，小写）；不在仓库里或 git 不可用时为空。 */
export function gitTrackedFiles(dirs, { spawn = spawnSync } = {}) {
  const tracked = new Set();
  for (const dir of dirs) {
    const res = spawn("git", ["ls-files", "-z"], {
      cwd: dir,
      encoding: "utf-8",
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
    });
    if (res.status !== 0 || typeof res.stdout !== "string") continue;
    for (const rel of res.stdout.split("\0").filter(Boolean)) {
      tracked.add(path.resolve(dir, rel).toLowerCase());
    }
  }
  return tracked;
}

/**
 * 纯流程（便于测试）：验签挑出非 Valid 的；dryRun 只返回清单；否则分批签，签完再验一遍。
 * verify 同 verifyWindowsFile（单个路径或路径数组）；sign 返回签失败的批。
 * @returns {{ total: number, pending: string[], failed: string[] }}
 */
export function signBundledPe(files, { dryRun, verify, sign }) {
  const pending = invalidFiles(files, verify);
  if (dryRun || pending.length === 0) return { total: files.length, pending, failed: [] };
  const failed = new Set(sign(pending).flat());
  const signed = pending.filter((file) => !failed.has(file));
  for (const file of invalidFiles(signed, verify)) failed.add(file);
  return { total: files.length, pending, failed: [...failed] };
}

/**
 * 供脚本调用的入口，返回退出码（含义同文件头）。依赖可注入，便于测试。
 * @param {string[]} dirs
 */
export function signBundledDirs(
  dirs,
  {
    dryRun = false,
    env = process.env,
    platform = process.platform,
    log = console.log,
    error = console.error,
    findPe = findPeFiles,
    tracked = gitTrackedFiles,
    verify = (files) => verifyWindowsFile(files, { env }),
    sign = (files) => signWindowsFiles(files, { env, label: LABEL }),
  } = {},
) {
  if (platform !== "win32") {
    log(`[${LABEL}] 非 Windows，跳过`);
    return 0;
  }
  const mode = resolveWindowsSigningMode(env);
  if (mode.missingCreds && !dryRun) {
    error(`[${LABEL}] STABLEDGE_RELEASE_SIGNED=1 但签名凭据 ENV 不齐`);
    return 1;
  }
  if (!mode.signed && !dryRun) {
    log(`[${LABEL}] 签名模式未开启（凭据不齐或 STABLEDGE_RELEASE_SIGNED=0），跳过`);
    return 0;
  }
  const abs = dirs.map((dir) => path.resolve(dir));
  const missing = abs.filter((dir) => !fs.existsSync(dir));
  if (missing.length > 0) {
    error(`[${LABEL}] 目录不存在：${missing.join(", ")}`);
    return 1;
  }
  const started = Date.now();
  const inGit = tracked(abs);
  const all = findPe(abs);
  const candidates = all.filter((file) => !inGit.has(file.toLowerCase()));
  const manual = invalidFiles(
    all.filter((file) => inGit.has(file.toLowerCase())),
    verify,
  );
  const result = signBundledPe(candidates, { dryRun, verify, sign });
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  log(
    `[${LABEL}] ${abs.join(", ")}：PE ${all.length} 个，待签 ${result.pending.length} 个` +
      `${dryRun ? "（dry-run，未签）" : ""}，${seconds}s`,
  );
  if (dryRun) for (const file of result.pending) log(`  ${file}`);
  if (manual.length > 0) {
    error(
      `[${LABEL}] 警告：${manual.length} 个 git 入库的 PE 没有有效签名，不自动签，需手工签并更新哈希记录：`,
    );
    for (const file of manual) error(`  ${file}`);
  }
  if (result.failed.length > 0) {
    error(`[${LABEL}] 签名失败或签后验签不过 ${result.failed.length} 个：`);
    for (const file of result.failed) error(`  ${file}`);
    return 1;
  }
  return 0;
}

export function parseArgs(argv) {
  const flags = new Set(argv.filter((a) => a.startsWith("--")));
  const unknown = [...flags].filter((f) => !KNOWN_FLAGS.has(f));
  const dirs = argv.filter((a) => !a.startsWith("--"));
  return { dryRun: flags.has("--dry-run"), dirs, unknown };
}

/**
 * release.mjs 要签的目录：整个 src-tauri/resources，加上 tauri.conf.json bundle.resources 里
 * 落在它外面的目录（node_modules 里的技能运行时、office-worker 依赖、内置插件等）。
 * 以后在 bundle.resources 新加的目录自动纳入，不在这里列白名单。返回相对 desktopRoot 的路径。
 */
export function bundleSignDirs(desktopRoot) {
  const tauriDir = path.join(desktopRoot, "src-tauri");
  const conf = JSON.parse(fs.readFileSync(path.join(tauriDir, "tauri.conf.json"), "utf-8"));
  const resources = conf.bundle?.resources ?? {};
  const sources = Array.isArray(resources) ? resources : Object.keys(resources);
  const resourcesDir = path.join(tauriDir, "resources");
  const dirs = [resourcesDir];
  for (const source of sources) {
    const abs = path.resolve(tauriDir, source);
    const inside = !path.relative(resourcesDir, abs).startsWith("..");
    if (!inside && fs.statSync(abs, { throwIfNoEntry: false })?.isDirectory()) dirs.push(abs);
  }
  return [...new Set(dirs)].map((dir) => path.relative(desktopRoot, dir));
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.unknown.length > 0 || args.dirs.length === 0) {
    console.error(`[${LABEL}] usage: sign-bundled-pe.mjs [--dry-run] <dir>...`);
    return 2;
  }
  return signBundledDirs(args.dirs, { dryRun: args.dryRun });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main());
}
