#!/usr/bin/env node
/**
 * 发版检查：内置 Python 运行时（`src-tauri/resources/python`）必须预装 Office 三件套
 * python-pptx / python-docx / openpyxl（0.4.5 任务四十五 范围 7）。
 *
 * Agent 经 shell_execute 用内置解释器读写 Office 文件；运行时现装依赖要联网、慢且可能
 * 失败（离线 / 企业代理），所以打包前就要装好。用内置解释器真正 import 一遍，而不是只看
 * site-packages 目录：python-pptx / python-docx 依赖 lxml，缺了照样 import 失败。
 *
 * 内置 pdf 技能的脚本（`python/app/skills/builtin/pdf/scripts`）也由宿主用这个解释器运行，
 * 它们 import 的 pypdf / pdfplumber / pypdfium2 同样要预装（0.4.5 移除 AGPL PDF 库后的替代）。
 * 只登记脚本里真正 import 到的库；reportlab 只在 SKILL.md 示例里出现，不在此列。
 *
 * 调用方：
 *   - `scripts/check-bundle.mjs --pre`（发版第 4 步，与内置 runtime 资源检查放在一起）；
 *   - `npm run check:python-office-libs`（手动 / 准备打包机时自查）。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DESKTOP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** 内置解释器相对 `src-tauri/resources` 的位置；与 check-bundle.mjs 的 RUNTIME_RESOURCE_FILES 同口径。 */
export const BUNDLED_PYTHON_REL = {
  win32: path.join("python", "python.exe"),
  darwin: path.join("python", "bin", "python3"),
};

/** pip 包名 → import 名。 */
export const PYTHON_OFFICE_LIBS = [
  { pip: "python-pptx", module: "pptx" },
  { pip: "python-docx", module: "docx" },
  { pip: "openpyxl", module: "openpyxl" },
  { pip: "pypdf", module: "pypdf" },
  { pip: "pdfplumber", module: "pdfplumber" },
  { pip: "pypdfium2", module: "pypdfium2" },
];

/** 首次 import 会编译 .pyc，杀毒扫描时可能较慢。 */
export const PYTHON_IMPORT_TIMEOUT_MS = 60 * 1000;

export const PYTHON_OFFICE_STATUS = {
  OK: "ok",
  PYTHON_MISSING: "python-missing",
  LIBS_MISSING: "libs-missing",
  PROBE_FAILED: "probe-failed",
};

/** 逐个 import，把失败的模块名以 JSON 数组打到 stdout；模块名从 argv 传入。 */
const IMPORT_PROBE = [
  "import importlib, json, sys",
  "missing = []",
  "for name in sys.argv[1:]:",
  "    try:",
  "        importlib.import_module(name)",
  "    except Exception:",
  "        missing.append(name)",
  "print(json.dumps(missing))",
].join("\n");

export function bundledPythonPath(platform, root = DESKTOP_ROOT) {
  const rel = BUNDLED_PYTHON_REL[platform];
  return rel ? path.join(root, "src-tauri", "resources", rel) : null;
}

export function pipInstallHint(pythonPath) {
  const pkgs = PYTHON_OFFICE_LIBS.map((lib) => lib.pip).join(" ");
  return `"${pythonPath}" -m pip install ${pkgs}`;
}

/** 取 stdout 最后一个非空行解析成模块名数组；解析不了返回 null。 */
export function parseMissingModules(stdout) {
  const last = String(stdout ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .pop();
  if (!last) return null;
  try {
    const parsed = JSON.parse(last);
    return Array.isArray(parsed) && parsed.every((m) => typeof m === "string") ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * 检查内置解释器能否 import 三件套。
 * @param {{ platform: string; root?: string; spawn?: typeof spawnSync; exists?: (p: string) => boolean }} opts
 * @returns {{ status: string; python: string | null; missing: string[]; detail: string }}
 */
export function checkPythonOfficeLibs({
  platform,
  root = DESKTOP_ROOT,
  spawn = spawnSync,
  exists = fs.existsSync,
}) {
  const python = bundledPythonPath(platform, root);
  if (!python || !exists(python)) {
    return { status: PYTHON_OFFICE_STATUS.PYTHON_MISSING, python, missing: [], detail: "" };
  }
  const modules = PYTHON_OFFICE_LIBS.map((lib) => lib.module);
  const res = spawn(python, ["-c", IMPORT_PROBE, ...modules], {
    encoding: "utf-8",
    timeout: PYTHON_IMPORT_TIMEOUT_MS,
    windowsHide: true,
  });
  const missing = res.error || res.status !== 0 ? null : parseMissingModules(res.stdout);
  if (missing === null) {
    const detail = res.error ? res.error.message : `exit=${res.status} ${res.stderr ?? ""}`.trim();
    return { status: PYTHON_OFFICE_STATUS.PROBE_FAILED, python, missing: [], detail };
  }
  const missingPip = PYTHON_OFFICE_LIBS.filter((lib) => missing.includes(lib.module)).map(
    (lib) => lib.pip,
  );
  return missingPip.length > 0
    ? { status: PYTHON_OFFICE_STATUS.LIBS_MISSING, python, missing: missingPip, detail: "" }
    : { status: PYTHON_OFFICE_STATUS.OK, python, missing: [], detail: "" };
}

/** 检查结果 → 失败文案；通过返回 null。 */
export function describePythonOfficeFailure(result) {
  const shown = result.python ? path.relative(DESKTOP_ROOT, result.python) : "(unknown platform)";
  switch (result.status) {
    case PYTHON_OFFICE_STATUS.OK:
      return null;
    case PYTHON_OFFICE_STATUS.PYTHON_MISSING:
      return `内置 Python 缺失：${shown}，无法检查 Office 库（见 src-tauri/resources/python/README.md）。`;
    case PYTHON_OFFICE_STATUS.LIBS_MISSING:
      return (
        `内置 Python 缺少 Office 库：${result.missing.join(", ")}。打包前执行 ` +
        `${pipInstallHint(result.python)}，否则装机后 Agent 读写 pptx/docx/xlsx、跑 pdf 技能脚本要现场联网安装。`
      );
    default:
      return `内置 Python Office 库检查失败（${shown}）：${result.detail}`;
  }
}

function main() {
  const platform = process.argv[2] ?? process.platform;
  const result = checkPythonOfficeLibs({ platform });
  const failure = describePythonOfficeFailure(result);
  if (failure) {
    console.error(`[check:python-office-libs] FAIL: ${failure}`);
    process.exit(1);
  }
  const libs = PYTHON_OFFICE_LIBS.map((lib) => lib.pip).join(", ");
  console.log(`[check:python-office-libs] OK · ${libs}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
