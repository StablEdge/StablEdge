#!/usr/bin/env node
/**
 * 发版第 3 步：把内置技能声明的 Python 依赖按钉死的版本装进内置解释器（`src-tauri/resources/python`）。
 *
 * 为什么在构建时装：Windows 智能应用控制（SAC）开着时，用户机器上现装的 `.pyd` / `.dll` 没有签名，
 * 加载会被拦。依赖必须随包带上，并在后面的签名步骤里和整个 `resources/python` 一起签。
 *
 * 声明约定（docs/builtin-skill-python-deps.md）：
 *   - 每个内置技能目录下可放一个 `requirements.txt`，只写 `名字==版本`，导入名不同的在行尾注 `# import: 模块名`；
 *   - 传递依赖统一钉在 `scripts/skill-python-deps.constraints.txt`，安装时作为 `-c` 约束。
 *     不放进 `python/requirements*.txt`：那几份是 sidecar 构建依赖，一改 Linux 出包就要重装。
 * 冲突（两个技能钉了同一个包的不同版本、约束解不出来）交给 pip 报错，脚本原样失败退出。
 *
 * 调用方：`scripts/release.mjs` 第 3 步（`npm run python-skill-deps:install`）；准备打包机时也可手动跑。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { bundledPythonPath } from "./check-python-office-libs.mjs";
// mac 分支（保护清单 §64）：x86_64 约束改钉与交叉编译时改用本机 pip，只在 darwin 上用。
import { finishMacosCrossInstall, planMacosSkillPipInstall } from "./skill-python-deps-macos.mjs";

const DESKTOP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** 内置技能根目录（相对桌面仓库根）。 */
export const BUILTIN_SKILLS_REL = path.join("python", "app", "skills", "builtin");
/** 每个技能目录里的依赖声明文件名。 */
export const SKILL_REQUIREMENTS_FILE = "requirements.txt";
/** 传递依赖约束文件（相对桌面仓库根）。 */
export const SKILL_CONSTRAINTS_REL = path.join("scripts", "skill-python-deps.constraints.txt");

/**
 * 只装二进制轮子：源码包要在打包机上现编，产物没有可复现的来源；不跑包自带的构建脚本。
 * `--no-warn-script-location`：`Scripts/` 不在构建机 PATH 里是预期的。
 */
export const PIP_INSTALL_ARGS = [
  "-m",
  "pip",
  "install",
  "--no-input",
  "--disable-pip-version-check",
  "--no-warn-script-location",
  "--only-binary=:all:",
];

/** 安装要联网下载几十 MB 的轮子，给足时间。 */
export const PIP_INSTALL_TIMEOUT_MS = 15 * 60 * 1000;

/**
 * 找出所有声明了依赖的内置技能，按技能名排序，返回声明文件的绝对路径。
 * @param {string} root 桌面仓库根
 * @param {{ readdir?: typeof fs.readdirSync; exists?: (p: string) => boolean }} [io]
 * @returns {string[]}
 */
export function collectSkillRequirementFiles(root, io = {}) {
  const readdir = io.readdir ?? fs.readdirSync;
  const exists = io.exists ?? fs.existsSync;
  const skillsDir = path.join(root, BUILTIN_SKILLS_REL);
  return readdir(skillsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .map((name) => path.join(skillsDir, name, SKILL_REQUIREMENTS_FILE))
    .filter((file) => exists(file));
}

/**
 * 内置解释器要执行的 pip 参数：每个声明文件一个 `-r`，约束文件一个 `-c`。
 * @param {string[]} requirementFiles
 * @param {string} constraintsFile
 * @returns {string[]}
 */
export function pipInstallArgs(requirementFiles, constraintsFile) {
  const reqs = requirementFiles.flatMap((file) => ["-r", file]);
  return [...PIP_INSTALL_ARGS, ...reqs, "-c", constraintsFile];
}

/**
 * mac 分支（保护清单 §62）：mac 随包 CPython 是 python-build-standalone，带 PEP 668 的
 * `EXTERNALLY-MANAGED` 标记，pip 不加 `--break-system-packages` 拒装。这份解释器是应用私有的副本，
 * 不是系统 Python，加这个参数是预期的（docs/MacOS-only/pkg打包.md 手工装 Office 库同样加）。Windows 不变。
 * @param {string} platform
 * @param {string[]} args
 * @returns {string[]}
 */
export function withPlatformPipArgs(platform, args) {
  if (platform !== "darwin") return args;
  const at = args.indexOf("install") + 1;
  return [...args.slice(0, at), "--break-system-packages", ...args.slice(at)];
}

/**
 * @param {{ platform: string; root?: string; spawn?: typeof spawnSync; exists?: (p: string) => boolean; readdir?: typeof fs.readdirSync; macosPlan?: typeof planMacosSkillPipInstall; macosFinish?: typeof finishMacosCrossInstall }} opts
 * @returns {{ ok: boolean; message: string }}
 */
export function installSkillPythonDeps({
  platform,
  root = DESKTOP_ROOT,
  spawn = spawnSync,
  exists = fs.existsSync,
  readdir = fs.readdirSync,
  macosPlan = planMacosSkillPipInstall,
  macosFinish = finishMacosCrossInstall,
}) {
  const python = bundledPythonPath(platform, root);
  if (!python || !exists(python)) {
    return {
      ok: false,
      message: `内置 Python 缺失：${python ?? platform}（见 src-tauri/resources/python/README.md）。`,
    };
  }
  const files = collectSkillRequirementFiles(root, { readdir, exists });
  if (files.length === 0) {
    return { ok: true, message: "没有内置技能声明 Python 依赖，跳过。" };
  }
  const constraints = path.join(root, SKILL_CONSTRAINTS_REL);
  let exe = python;
  let args = withPlatformPipArgs(platform, pipInstallArgs(files, constraints));
  // mac 分支（保护清单 §64）
  const plan =
    platform === "darwin"
      ? macosPlan({
          python,
          args,
          constraintsFile: constraints,
          pythonDir: path.dirname(path.dirname(python)),
        })
      : null;
  if (plan) {
    exe = plan.python;
    args = plan.args;
    if (plan.note) console.log(`[python-skill-deps:install] macOS · ${plan.note}`);
  }
  const res = spawn(exe, args, {
    stdio: "inherit",
    timeout: PIP_INSTALL_TIMEOUT_MS,
    windowsHide: true,
  });
  if (res.error || res.status !== 0) {
    const detail = res.error ? res.error.message : `exit=${res.status}`;
    return { ok: false, message: `预装内置技能 Python 依赖失败（${detail}）。` };
  }
  if (plan?.cleanupBin) {
    const problem = macosFinish(plan.cleanupBin);
    if (problem) return { ok: false, message: problem };
  }
  const skills = files.map((file) => path.basename(path.dirname(file))).join(", ");
  return { ok: true, message: `已预装内置技能 Python 依赖 · ${skills}` };
}

function main() {
  const platform = process.argv[2] ?? process.platform;
  const result = installSkillPythonDeps({ platform });
  if (!result.ok) {
    console.error(`[python-skill-deps:install] FAIL: ${result.message}`);
    process.exit(1);
  }
  console.log(`[python-skill-deps:install] OK · ${result.message}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
