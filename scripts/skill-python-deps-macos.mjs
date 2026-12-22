/**
 * mac 分支（保护清单 §64）：内置技能 Python 依赖预装（`install-skill-python-deps.mjs`）在 macOS 上的两处差异。
 * domode 的脚本只在 `platform === "darwin"` 时调 [`planMacosSkillPipInstall`]，Windows / Linux 不经过这里。
 *
 * 1. **x86_64 目标改钉 cryptography**：cryptography 49 起不再发 macOS x86_64 wheel（与 §38 的 sidecar 构建依赖同一原因），
 *    共用约束文件钉的版本在 Intel 上无轮子可装。x86_64 目标时把约束里的这一行换成 48.0.1（universal2 wheel，最低 10.9），
 *    另写一份临时约束文件，原文件不动。
 * 2. **交叉编译（arm 本机打 Intel 包）**：随包 CPython 是 x86_64，在没装 Rosetta 的 arm 上跑不起来（`Bad CPU type`）。
 *    改用本机 Python 的 pip，`--platform macosx_13_0_x86_64 --implementation cp --python-version 3.12 --abi cp312`
 *    只取目标架构的二进制 wheel，`--target` 解进随包 `site-packages`。13.0：pypdfium2 主版本 wheel 最低 13.0，
 *    macOS 12 走 §40 的兼容版；其余 wheel 都 ≤ 12.0。`--target` 会在目标目录建 `bin/`（入口脚本，shebang 指向本机 Python），
 *    装完删掉：随包解释器装的入口脚本本来就在 `python/bin`，技能不靠它们。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { resolveMacosTarget } from "./macos-target.mjs";

/** 按目标架构改钉的约束（包名按 PEP 503 规范化后比较）。 */
export const MACOS_CONSTRAINT_OVERRIDES = Object.freeze({
  x86_64: Object.freeze({ cryptography: "48.0.1" }),
});

/** 交叉安装用的本机解释器（需带 pip）；不设用 PATH 里的 `python3`（release 时是 build_venv）。 */
export const CROSS_PIP_PYTHON_ENV = "STABLEDGE_CROSS_PIP_PYTHON";

/** 随包 CPython 的版本（`src-tauri/resources/python/lib/python3.12`）。 */
export const BUNDLED_PYTHON_VERSION = "3.12";

/** 交叉安装时 wheel 的平台上限（见文件头第 2 条）。 */
export const CROSS_WHEEL_MACOS = "13_0";

/** PEP 503 规范化包名。 */
export function normalizePackageName(name) {
  return name
    .trim()
    .toLowerCase()
    .replace(/[-_.]+/g, "-");
}

/**
 * 把约束文本里被改钉的包换成新版本；原文件没有的追加在末尾。注释、空行与其它行原样保留。
 * @param {string} text
 * @param {Record<string, string>} overrides 规范化包名 → 版本
 * @returns {string}
 */
export function applyConstraintOverrides(text, overrides) {
  const pending = new Map(
    Object.entries(overrides).map(([name, version]) => [normalizePackageName(name), version]),
  );
  const lines = text.split("\n").map((line) => {
    const m = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*==/.exec(line);
    if (!m) return line;
    const key = normalizePackageName(m[1]);
    if (!pending.has(key)) return line;
    const version = pending.get(key);
    pending.delete(key);
    return `${m[1]}==${version}  # mac 分支 §64：macOS x86_64 改钉`;
  });
  for (const [name, version] of pending)
    lines.push(`${name}==${version}  # mac 分支 §64：macOS x86_64 改钉`);
  return lines.join("\n");
}

/**
 * 交叉安装的 pip 参数：在 `install` 后插入平台 / ABI / 目标目录选项，并去掉 `--break-system-packages`
 * （`--target` 不经过解释器自己的 site-packages，PEP 668 标记管不到）。
 * @param {string[]} args 原参数（以 `-m pip install` 开头）
 * @param {{ swiftArch: string; arch: string }} target
 * @param {string} sitePackages
 */
export function crossPipArgs(args, target, sitePackages) {
  const rest = args.filter((a) => a !== "--break-system-packages");
  const at = rest.indexOf("install") + 1;
  return [
    ...rest.slice(0, at),
    "--platform",
    `macosx_${CROSS_WHEEL_MACOS}_${target.arch}`,
    "--implementation",
    "cp",
    "--python-version",
    BUNDLED_PYTHON_VERSION,
    "--abi",
    `cp${BUNDLED_PYTHON_VERSION.replace(".", "")}`,
    "--target",
    sitePackages,
    "--upgrade",
    ...rest.slice(at),
  ];
}

/**
 * `--target --upgrade` 只替换同名目录，旧版本的 `*.dist-info` 会留下。返回同一个包出现多份 dist-info 的包名。
 * @param {string[]} entries site-packages 下的条目名
 */
export function duplicateDistInfos(entries) {
  const seen = new Map();
  for (const entry of entries) {
    const m = /^(.+)-[^-]+\.dist-info$/.exec(entry);
    if (!m) continue;
    const key = normalizePackageName(m[1]);
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  return [...seen].filter(([, n]) => n > 1).map(([name]) => name);
}

/**
 * 交叉安装后的收尾：删 `--target` 建的 `bin/`，检查有没有残留的旧 dist-info。返回问题描述，没有问题返回 null。
 * @param {string} cleanupBin
 * @param {{ rm?: (p: string) => void; readdir?: (p: string) => string[] }} [io]
 */
export function finishMacosCrossInstall(cleanupBin, io = {}) {
  const rm = io.rm ?? ((p) => fs.rmSync(p, { recursive: true, force: true }));
  const readdir = io.readdir ?? ((p) => fs.readdirSync(p));
  rm(cleanupBin);
  const dups = duplicateDistInfos(readdir(path.dirname(cleanupBin)));
  return dups.length
    ? `随包 site-packages 有多份 dist-info：${dups.join(", ")}（删掉旧版本后重跑）`
    : null;
}

/**
 * 算出 macOS 上实际执行的解释器与参数。
 * @param {{ python: string; args: string[]; constraintsFile: string; pythonDir: string;
 *   target?: ReturnType<typeof resolveMacosTarget>; env?: Record<string, string | undefined>;
 *   readFile?: (p: string) => string; writeFile?: (p: string, s: string) => void; tmpDir?: string }} opts
 * @returns {{ python: string; args: string[]; cross: boolean; constraintsFile: string;
 *   cleanupBin: string | null; note: string | null }}
 */
export function planMacosSkillPipInstall({
  python,
  args,
  constraintsFile,
  pythonDir,
  target = resolveMacosTarget(),
  env = process.env,
  readFile = (p) => fs.readFileSync(p, "utf8"),
  writeFile = (p, s) => fs.writeFileSync(p, s),
  tmpDir = os.tmpdir(),
}) {
  let planArgs = args;
  let constraints = constraintsFile;
  const notes = [];
  const overrides = MACOS_CONSTRAINT_OVERRIDES[target.arch];
  if (overrides) {
    constraints = path.join(tmpDir, `stabledge-skill-constraints-${target.arch}.txt`);
    writeFile(constraints, applyConstraintOverrides(readFile(constraintsFile), overrides));
    planArgs = planArgs.map((a) => (a === constraintsFile ? constraints : a));
    notes.push(
      `约束改钉 ${Object.entries(overrides)
        .map(([n, v]) => `${n}==${v}`)
        .join(", ")}`,
    );
  }
  if (!target.cross) {
    return {
      python,
      args: planArgs,
      cross: false,
      constraintsFile: constraints,
      cleanupBin: null,
      note: notes.join("；") || null,
    };
  }
  const sitePackages = path.join(
    pythonDir,
    "lib",
    `python${BUNDLED_PYTHON_VERSION}`,
    "site-packages",
  );
  notes.push(`交叉安装 ${target.arch} wheel → ${sitePackages}`);
  return {
    python: env[CROSS_PIP_PYTHON_ENV]?.trim() || "python3",
    args: crossPipArgs(planArgs, target, sitePackages),
    cross: true,
    constraintsFile: constraints,
    cleanupBin: path.join(sitePackages, "bin"),
    note: notes.join("；"),
  };
}
