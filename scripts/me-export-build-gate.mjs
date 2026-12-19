/**
 * Me 公开导出树编译门禁（导出树编译 P0，维护者 12-17）：对**导出树本身**跑下面六项，任何一项不过就不许转公开。
 *
 *   1. tsc --noEmit（VITE_STABLEDGE_FLAVOR=me）
 *   2. vite build（me 档）
 *   3. cargo check --features me（叠 src-tauri/tauri.me.conf.json，与 build:me 同一份配置）
 *   4. python -c "import app.main"（sidecar 入口能导入），再静态扫一遍 app.* import 有没有指向已剥文件
 *      （scripts/check-py-imports.py）
 *   5. scopes：check-scope-token-coverage --release（出包门禁同一项，剥掉的命令不能还在豁免表里）
 *   6. version：check-structure --only=version（版本号处处一致，Q-612 要求在导出树上核）
 *
 * 另有一项只在 --only 点名时跑（不在默认里，要跑一小时上下）：
 *   build  干净环境出包：不链接任何依赖，导出树里 npm ci，再 `build-me.mjs --no-sign`（MH 由导出树的 mh/ 源码
 *          编出）。便携运行时（python / node / git，上游原件，导出树里只有 README）用 --resources-from 给。
 *          不能和 --deps-from 同用。装包启动仍由人在临时目录静默安装后实测。
 *
 * 用法：
 *   node scripts/me-export-build-gate.mjs <导出树> --deps-from <装好依赖的仓库> [--python <解释器>] [--only tsc,vite,cargo,python,scopes,version] [--keep-links]
 *   node scripts/me-export-build-gate.mjs <导出树> --only build --resources-from <有便携运行时的 checkout>
 *
 * 跑完默认拆掉建的链接（导出树要原样交给公开仓）；签名出包要接着在导出树里编时加 --keep-links。
 *
 * 导出树里没有 node_modules、office-worker/node_modules、src-tauri/resources 下的运行时和 src-tauri/binaries 时，
 * 从 --deps-from 指向的仓库按目录链接过去（Windows 用 junction，其他平台用符号链接）；链接只建不删源。
 * 编译产物放 CARGO_TARGET_DIR（不设时用 <导出树>/src-tauri/target）和系统临时目录。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const STEPS = Object.freeze(["tsc", "vite", "cargo", "python", "scopes", "version"]);
/** 只在 --only 点名时跑的项。 */
export const OPT_IN_STEPS = Object.freeze(["build"]);

/** 导出树里要从依赖仓库链接过去的目录（相对仓库根）；资源目录只链接导出树里缺的那几个。 */
export const DEP_DIRS = Object.freeze([
  "node_modules",
  "office-worker/node_modules",
  // tauri.me.conf.json 把它列为资源，build script 没有就失败
  "src-tauri/resources/skill-runtime/node_modules",
]);
const RESOURCE_DIR = "src-tauri/resources";
const BINARIES_DIR = "src-tauri/binaries";
/**
 * macOS（保护清单 §98）：tauri.macos.conf.json 按单个文件列出的本机编译产物（gitignore，导出树里没有），
 * build script 缺了就失败；只在 darwin 上从依赖仓库拷过来，跑完连同为它建的空目录一起删掉。
 */
export const MACOS_DEP_FILES = Object.freeze([
  "plugin/com.stabledge.pc-control.macos/payload/worker/pc-host",
  "plugin/com.stabledge.pc-control.macos12/payload/worker/pc-host",
]);

export function parseArgs(argv) {
  const opts = { root: null, depsFrom: null, python: null, only: [...STEPS] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--deps-from") opts.depsFrom = argv[++i];
    else if (a === "--python") opts.python = argv[++i];
    else if (a === "--resources-from") opts.resourcesFrom = argv[++i];
    else if (a === "--keep-links") opts.keepLinks = true;
    else if (a === "--only")
      opts.only = argv[++i]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    else if (!opts.root) opts.root = a;
    else throw new Error(`多余的参数：${a}`);
  }
  if (!opts.root) throw new Error("缺少导出树目录");
  const known = [...STEPS, ...OPT_IN_STEPS];
  const unknown = opts.only.filter((s) => !known.includes(s));
  if (unknown.length)
    throw new Error(`未知检查项：${unknown.join(",")}（可选 ${known.join(",")}）`);
  if (opts.only.includes("build") && opts.depsFrom)
    throw new Error("build 要在干净环境里跑，不能和 --deps-from 同用");
  return opts;
}

function link(target, source) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.symlinkSync(source, target, process.platform === "win32" ? "junction" : "dir");
}

/** 把导出树缺的依赖目录链接到依赖仓库；返回建了哪些链接。 */
export function linkDeps(root, depsFrom, platform = process.platform) {
  const made = [];
  const want = [...DEP_DIRS];
  const resSrc = path.join(depsFrom, RESOURCE_DIR);
  if (fs.existsSync(resSrc)) {
    for (const entry of fs.readdirSync(resSrc, { withFileTypes: true })) {
      if (entry.isDirectory()) want.push(`${RESOURCE_DIR}/${entry.name}`);
    }
  }
  for (const rel of want) {
    const target = path.join(root, rel);
    const source = path.join(depsFrom, rel);
    if (fs.existsSync(target) || !fs.existsSync(source)) continue;
    link(target, source);
    made.push(rel);
  }
  const binSrc = path.join(depsFrom, BINARIES_DIR);
  const binDst = path.join(root, BINARIES_DIR);
  if (fs.existsSync(binSrc)) {
    fs.mkdirSync(binDst, { recursive: true });
    for (const name of fs.readdirSync(binSrc)) {
      const dst = path.join(binDst, name);
      if (!fs.existsSync(dst)) {
        fs.copyFileSync(path.join(binSrc, name), dst);
        made.push(`${BINARIES_DIR}/${name}`);
      }
    }
  }
  if (platform === "darwin") {
    for (const rel of MACOS_DEP_FILES) {
      const target = path.join(root, rel);
      const source = path.join(depsFrom, rel);
      if (fs.existsSync(target) || !fs.existsSync(source)) continue;
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(source, target);
      made.push(rel);
    }
  }
  return made;
}

/** 删掉 rel 所在的、已经变空的上级目录（不越过导出树根），导出树恢复原样、哈希不变。 */
function pruneEmptyParents(root, rel) {
  let dir = path.dirname(path.join(root, rel));
  const stop = path.resolve(root);
  while (path.resolve(dir) !== stop && fs.existsSync(dir) && fs.readdirSync(dir).length === 0) {
    fs.rmdirSync(dir);
    dir = path.dirname(dir);
  }
}

/** 拆掉 linkDeps 建的链接和拷贝：链接只删链接本身（不递归、不碰源），导出树恢复成不带依赖的样子。 */
export function unlinkDeps(root, made) {
  for (const rel of [...made].reverse()) {
    const target = path.join(root, rel);
    const st = fs.lstatSync(target, { throwIfNoEntry: false });
    if (!st) continue;
    if (st.isSymbolicLink()) fs.unlinkSync(target);
    else if (st.isFile()) fs.rmSync(target);
    if (MACOS_DEP_FILES.includes(rel)) pruneEmptyParents(root, rel);
  }
  const binDst = path.join(root, BINARIES_DIR);
  if (fs.existsSync(binDst) && fs.readdirSync(binDst).length === 0) fs.rmdirSync(binDst);
}

function run(label, cmd, args, { cwd, env }) {
  console.log(`[me-export-build-gate] ${label}: ${cmd} ${args.join(" ")}`);
  // 只有 npm / npx 在 Windows 上是 .cmd，要走 shell；其余直接起进程，参数里的空格不会被拆开。
  const r = spawnSync(cmd, args, {
    cwd,
    env: { ...process.env, ...env },
    stdio: "inherit",
    shell: process.platform === "win32" && (cmd === "npx" || cmd === "npm"),
  });
  return r.status === 0;
}

function defaultPython(depsFrom) {
  const venv = path.join(depsFrom ?? "", "python", "build_venv");
  const exe =
    process.platform === "win32"
      ? path.join(venv, "Scripts", "python.exe")
      : path.join(venv, "bin", "python");
  return depsFrom && fs.existsSync(exe) ? exe : "python";
}

/** 依次跑选中的检查项，返回 `{ step: true|false }`。 */
export function runGate(opts) {
  const root = path.resolve(opts.root);
  const meEnv = { VITE_STABLEDGE_FLAVOR: "me", STABLEDGE_FLAVOR: "me" };
  const results = {};
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "me-export-vite-"));
  try {
    for (const step of opts.only) {
      if (step === "tsc") {
        results.tsc = run("tsc", "npx", ["tsc", "--noEmit", "-p", "."], { cwd: root, env: meEnv });
      } else if (step === "vite") {
        results.vite = run("vite", "npx", ["vite", "build", "--outDir", outDir, "--emptyOutDir"], {
          cwd: root,
          env: meEnv,
        });
      } else if (step === "cargo") {
        const conf = fs.readFileSync(path.join(root, "src-tauri", "tauri.me.conf.json"), "utf8");
        results.cargo = run(
          "cargo",
          "cargo",
          ["check", "--manifest-path", "src-tauri/Cargo.toml", "--features", "me", "--all-targets"],
          { cwd: root, env: { ...meEnv, TAURI_CONFIG: conf } },
        );
      } else if (step === "python") {
        const py = opts.python ?? defaultPython(opts.depsFrom);
        const imported = run("python", py, ["-c", "import app.main"], {
          cwd: path.join(root, "python"),
          env: meEnv,
        });
        // import app.main 只覆盖启动就加载的模块；剥掉了还被路由/工具 import 的文件要静态扫出来。
        const scanned = run("py-imports", py, ["scripts/check-py-imports.py", root], {
          cwd: root,
          env: meEnv,
        });
        results.python = imported && scanned;
      } else if (step === "scopes") {
        // 出包门禁里的 check:scope-tokens --release：剥掉的命令不能还挂在豁免表里。
        results.scopes = run(
          "scope-tokens",
          process.execPath,
          ["scripts/check-scope-token-coverage.mjs", "--release"],
          { cwd: root, env: meEnv },
        );
      } else if (step === "version") {
        // 版本号处处一致要在导出树上核（Q-612），不能只在内部树核。
        results.version = run(
          "version",
          "npx",
          ["tsx", "scripts/check-structure.ts", "--only=version"],
          {
            cwd: root,
            env: meEnv,
          },
        );
      } else if (step === "build") {
        results.build = cleanBuild(root, opts);
      }
    }
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
  return results;
}

/**
 * 干净环境出包：导出树里 npm ci，再 build-me --no-sign。导出树里不许已有 node_modules（比如上一轮留下的链接）。
 * 编译产物放 STABLEDGE_ME_TARGET_DIR（build-me 的约定）。
 */
function cleanBuild(root, opts) {
  if (fs.existsSync(path.join(root, "node_modules"))) {
    console.error("[me-export-build-gate] build：导出树里已有 node_modules，不是干净环境");
    return false;
  }
  if (!run("npm ci", "npm", ["ci", "--no-audit", "--no-fund"], { cwd: root, env: {} }))
    return false;
  const args = ["scripts/build-me.mjs", "--no-sign"];
  if (opts.resourcesFrom) args.push("--resources-from", path.resolve(opts.resourcesFrom));
  return run("build-me", process.execPath, args, { cwd: root, env: {} });
}

/** 链接依赖 → 跑门禁 → 拆链接；返回没过的检查项（export-me --public 也调它）。 */
export function gateExportTree(opts) {
  const root = path.resolve(opts.root);
  const made = opts.depsFrom ? linkDeps(root, path.resolve(opts.depsFrom)) : [];
  if (made.length) console.log(`[me-export-build-gate] 已链接依赖：${made.join(", ")}`);
  let results;
  try {
    results = runGate(opts);
  } finally {
    if (!opts.keepLinks) unlinkDeps(root, made);
  }
  console.log(`[me-export-build-gate] ${JSON.stringify(results)}`);
  return Object.entries(results)
    .filter(([, ok]) => !ok)
    .map(([k]) => k);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const failed = gateExportTree(opts);
  if (failed.length) {
    console.error(`[me-export-build-gate] FAIL：${failed.join(", ")}。导出树编不过，不许转公开。`);
    process.exit(1);
  }
  console.log(`[me-export-build-gate] 通过：${opts.only.join(", ")}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(`[me-export-build-gate] ${error.message}`);
    process.exit(2);
  }
}
