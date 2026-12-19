/**
 * 保护清单 §40：随包 CPython（`src-tauri/resources/python`，仅 macOS）必须带 macOS 12 兼容版 pypdfium2。
 *
 * 主版本 pypdfium2（site-packages，当前 5.14.0）的 libpdfium.dylib 要求 macOS 13；兼容版装在
 * `lib/python3.x/stabledge-compat/macos12/`，由 `site-packages/stabledge_compat.pth` →
 * `_stabledge_compat.py`（`python/app/tools/pdfium_compat.py` 的原样复制）在 macOS < 13 时接管导入。
 * provision：`python3 python/pdfium_compat_build.py provision-bundled-python --python-dir src-tauri/resources/python`。
 *
 * 版本号、目录名、模块名都从 `pdfium_compat.py` 里读，不在这里再写一份。
 *
 * 调用方：`scripts/check-bundle.mjs --pre`（仅 darwin）。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { checkBinaryArch } from "./macos-target.mjs";

/** 运行期模块源文件（相对仓库根）。 */
export const COMPAT_MODULE_SRC_REL = path.join("python", "app", "tools", "pdfium_compat.py");
/** 与 pdfium_compat.FORCE_ENV 同值：仅测试 / 校验用的强制兼容开关。 */
export const FORCE_ENV = "STABLEDGE_FORCE_MACOS12_COMPAT";
/** 兼容版 dylib 的最低系统上限：两个 mac 包最低都是 macOS 12（§38）。 */
export const MAX_COMPAT_MINOS = "12.0";
export const PROBE_TIMEOUT_MS = 60 * 1000;

/** 用随包解释器在强制兼容分支下 import 并让 pdfium 建一个文档。 */
const PROBE = [
  "import json, pypdfium2, pypdfium2_raw",
  "doc = pypdfium2.PdfDocument.new(); doc.new_page(200, 200); doc.close()",
  "print(json.dumps({'version': pypdfium2.PYPDFIUM_INFO.version, 'raw': pypdfium2_raw.__file__}))",
].join("\n");

const PY_STR = String.raw`"([^"]+)"`;

/** 从 pdfium_compat.py 源码读常量；缺任何一个返回 null。 */
export function readCompatConstants(source) {
  const str = (name) => source.match(new RegExp(`^${name}\\s*=\\s*${PY_STR}`, "m"))?.[1] ?? null;
  const tuple = source.match(/^BUNDLED_COMPAT_SUBDIR\s*=\s*\(([^)]*)\)/m)?.[1];
  const subdir = tuple ? [...tuple.matchAll(/"([^"]+)"/g)].map((m) => m[1]) : [];
  const constants = {
    version: str("COMPAT_PYPDFIUM2_VERSION"),
    moduleName: str("BUNDLED_MODULE_NAME"),
    pthName: str("BUNDLED_PTH_NAME"),
    subdir,
  };
  return constants.version && constants.moduleName && constants.pthName && subdir.length > 0
    ? constants
    : null;
}

/** pypdfium2 的 version.json → `major.minor.patch`；读不懂返回 null。 */
export function parseVersionJson(text) {
  try {
    const v = JSON.parse(text);
    return [v.major, v.minor, v.patch].every(Number.isInteger)
      ? `${v.major}.${v.minor}.${v.patch}`
      : null;
  } catch {
    return null;
  }
}

/** `otool -l` 输出里的最低系统版本（LC_BUILD_VERSION minos 或旧的 LC_VERSION_MIN_MACOSX version）。 */
export function parseMinos(otoolOutput) {
  const text = String(otoolOutput ?? "");
  const build = text.match(/cmd LC_BUILD_VERSION[\s\S]*?\n\s*minos\s+(\d+(?:\.\d+)*)/);
  if (build) return build[1];
  return text.match(/cmd LC_VERSION_MIN_MACOSX[\s\S]*?\n\s*version\s+(\d+(?:\.\d+)*)/)?.[1] ?? null;
}

/** 点分版本比较：a < b 为负，相等为 0。 */
export function compareVersions(a, b) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** 解析软链后 file 是否在 dir 下（解释器报告的路径可能是 /private/tmp 这类真实路径）。 */
function isWithin(file, dir) {
  try {
    return fs.realpathSync(String(file)).startsWith(fs.realpathSync(dir) + path.sep);
  } catch {
    return false;
  }
}

/** 探测输出的最后一行 JSON；解析不了返回 null。 */
function parseProbe(stdout) {
  try {
    return JSON.parse(String(stdout).trim().split("\n").pop());
  } catch {
    return null;
  }
}

export function provisionHint(target) {
  return (
    "python3 python/pdfium_compat_build.py provision-bundled-python " +
    `--python-dir src-tauri/resources/python --arch ${target.arch}`
  );
}

/**
 * 静态 + （非交叉时）实测校验。返回 `{ problems, infos }`，由调用方决定怎么报。
 * @param {{ root: string; target: { arch: string; swiftArch: string }; cross: boolean;
 *   spawn?: typeof spawnSync }} opts
 */
export function checkMacosPythonCompat({ root, target, cross, spawn = spawnSync }) {
  const problems = [];
  const infos = [];
  const hint = `（修复：${provisionHint(target)}）`;
  const rel = (abs) => path.relative(root, abs);

  const srcPath = path.join(root, COMPAT_MODULE_SRC_REL);
  const source = fs.existsSync(srcPath) ? fs.readFileSync(srcPath) : null;
  const constants = source ? readCompatConstants(source.toString("utf-8")) : null;
  if (!constants) {
    problems.push(`读不到 ${COMPAT_MODULE_SRC_REL} 里的兼容版常量`);
    return { problems, infos };
  }

  const pythonDir = path.join(root, "src-tauri", "resources", "python");
  const libDir = path.join(pythonDir, "lib");
  const stdlibDirs = (fs.existsSync(libDir) ? fs.readdirSync(libDir) : [])
    .filter((n) => /^python3\.\d+$/.test(n))
    .map((n) => path.join(libDir, n))
    .filter((p) => fs.existsSync(path.join(p, "site-packages")));
  if (stdlibDirs.length !== 1) {
    problems.push(
      `内置 Python 应恰有一个 lib/python3.*/site-packages，实际 ${stdlibDirs.length} 个`,
    );
    return { problems, infos };
  }
  const stdlib = stdlibDirs[0];
  const sitePackages = path.join(stdlib, "site-packages");

  const module = path.join(sitePackages, `${constants.moduleName}.py`);
  if (!fs.existsSync(module)) {
    problems.push(`缺少 ${rel(module)}${hint}`);
  } else if (!fs.readFileSync(module).equals(source)) {
    problems.push(`${rel(module)} 与 ${COMPAT_MODULE_SRC_REL} 不一致（过期）${hint}`);
  }
  const pth = path.join(sitePackages, constants.pthName);
  if (
    !fs.existsSync(pth) ||
    !fs.readFileSync(pth, "utf-8").startsWith(`import ${constants.moduleName}`)
  ) {
    problems.push(`缺少或内容不对：${rel(pth)}${hint}`);
  }

  const compatDir = path.join(stdlib, ...constants.subdir);
  const versionJson = path.join(compatDir, "pypdfium2", "version.json");
  const version = fs.existsSync(versionJson)
    ? parseVersionJson(fs.readFileSync(versionJson, "utf-8"))
    : null;
  if (version !== constants.version) {
    problems.push(
      `${rel(compatDir)} 里 pypdfium2 版本为 ${version ?? "<缺失>"}，期望 ${constants.version}${hint}`,
    );
  }
  if (!fs.existsSync(path.join(compatDir, `pypdfium2-${constants.version}.dist-info`))) {
    problems.push(`${rel(compatDir)} 缺少 pypdfium2-${constants.version}.dist-info${hint}`);
  }

  const dylib = path.join(compatDir, "pypdfium2_raw", "libpdfium.dylib");
  if (!fs.existsSync(dylib)) {
    problems.push(`缺少 ${rel(dylib)}${hint}`);
  } else {
    const archProblem = checkBinaryArch(dylib, target, spawn);
    if (archProblem) problems.push(`${rel(dylib)} ${archProblem}${hint}`);
    const otool = spawn("otool", ["-l", dylib], { encoding: "utf-8" });
    const minos = otool.status === 0 ? parseMinos(otool.stdout) : null;
    if (!minos) {
      problems.push(`读不到 ${rel(dylib)} 的最低系统版本（otool -l 失败）`);
    } else if (compareVersions(minos, MAX_COMPAT_MINOS) > 0) {
      problems.push(`${rel(dylib)} 要求 macOS ${minos}，兼容版必须 ≤ ${MAX_COMPAT_MINOS}`);
    }
  }

  if (problems.length > 0) return { problems, infos };
  infos.push(
    `pypdfium2 ${constants.version} 兼容版 · ${rel(compatDir)} · ${target.swiftArch} · .pth 与模块一致`,
  );

  if (cross) {
    infos.push(
      "交叉编译：未用随包解释器实测兼容分支（需在目标架构机器上补跑 verify-bundled-python）",
    );
    return { problems, infos };
  }
  const python = path.join(pythonDir, "bin", "python3");
  const r = spawn(python, ["-c", PROBE], {
    encoding: "utf-8",
    timeout: PROBE_TIMEOUT_MS,
    env: { ...process.env, [FORCE_ENV]: "1" },
  });
  const probed = r.status === 0 ? parseProbe(r.stdout) : null;
  if (!probed || probed.version !== constants.version || !isWithin(probed.raw, compatDir)) {
    const detail = probed
      ? JSON.stringify(probed)
      : `${r.stderr || r.error?.message || ""}`.trim().split("\n").slice(-3).join(" | ");
    problems.push(`随包 Python 在 ${FORCE_ENV}=1 下没有加载兼容版：${detail}${hint}`);
  } else {
    infos.push(`${FORCE_ENV}=1 实测加载 pypdfium2 ${probed.version} OK`);
  }
  return { problems, infos };
}
