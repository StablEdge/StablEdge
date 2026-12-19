/**
 * Me：sidecar 不再使用 langgraph / langchain / langsmith 的任何组件（用户 Q-463，只落 Me）。
 *
 * 由 check-me-flavor.mjs 调用，三条：
 * 1. 受 git 跟踪的 python/ 下 .py（含测试）没有 `import` / `from ... import` 这些包，也没有按名字动态导入；
 * 2. requirements-build.txt、requirements.txt、scripts/me-sidecar-constraints.txt 里没有这些包；
 * 3. build.py 的 EXCLUDES 仍列着它们：没重建的 build venv 里可能还装着，排除才不会被打进包。
 *
 * 注释、文档字符串里提到这些名字（如「语义同 langgraph」）不算，只认导入语句。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const PACKAGES = "langgraph|langchain|langsmith";
const IMPORT_RE = new RegExp(`^\\s*(?:from|import)\\s+(?:${PACKAGES})(?:[\\w.]*)\\b`);
const DYNAMIC_RE = new RegExp(`(?:import_module|find_spec|__import__)\\(\\s*["'](?:${PACKAGES})`);
const REQUIREMENT_RE = new RegExp(`^\\s*(?:${PACKAGES})[\\w.-]*\\s*(?:[<>=!~;\\[]|$)`, "i");

export const DEPENDENCY_FILES = [
  "python/requirements-build.txt",
  "python/requirements.txt",
  "scripts/me-sidecar-constraints.txt",
  // mac 分支（保护清单 §98）：macOS 各架构自己冻的快照
  "scripts/me-sidecar-constraints.macos-arm64.txt",
  "scripts/me-sidecar-constraints.macos-x86_64.txt",
];
export const BUILD_PY = "python/build.py";
export const REQUIRED_EXCLUDES = [
  "langchain_core",
  "langchain_protocol",
  "langsmith",
  "langgraph",
  "langgraph_sdk",
];

/** 一份 .py 源码里的导入违规，返回 `行号: 内容`。 */
export function importViolations(source) {
  const hits = [];
  source.split(/\r?\n/).forEach((line, index) => {
    if (IMPORT_RE.test(line) || DYNAMIC_RE.test(line)) hits.push(`${index + 1}: ${line.trim()}`);
  });
  return hits;
}

/** 一份依赖清单里的违规行。 */
export function requirementViolations(text) {
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/#.*$/, ""))
    .filter((line) => REQUIREMENT_RE.test(line))
    .map((line) => line.trim());
}

/** build.py 的 EXCLUDES 里缺了哪些。 */
export function missingExcludes(buildPy) {
  const start = buildPy.indexOf("EXCLUDES = [");
  const block = start < 0 ? "" : buildPy.slice(start, buildPy.indexOf("]", start));
  return REQUIRED_EXCLUDES.filter((name) => !block.includes(`"${name}"`));
}

const SKIP_DIRS = new Set(["build_venv", "codegen_venv", ".venv", "venv", "__pycache__"]);

/** 导出目录不是 git 仓库（公开树、干净环境出包）时逐目录找，跳过本地 venv。 */
function walkPython(root, dir = "python", out = []) {
  for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) walkPython(root, rel, out);
    } else if (e.name.endsWith(".py")) out.push(rel);
  }
  return out;
}

function trackedPython(root) {
  const result = spawnSync("git", ["ls-files", "-z", "--", "python/*.py"], {
    cwd: root,
    encoding: "utf-8",
  });
  if (result.status === 0) return result.stdout.split("\0").filter(Boolean);
  return fs.existsSync(path.join(root, "python")) ? walkPython(root) : null;
}

export function noLanggraphFailures(root) {
  const failures = [];
  const files = trackedPython(root);
  if (files === null) failures.push("git ls-files 失败，无法检查 python/ 的 langgraph 导入");
  for (const rel of files ?? []) {
    const abs = path.join(root, rel);
    if (!fs.existsSync(abs)) continue;
    for (const hit of importViolations(fs.readFileSync(abs, "utf-8")))
      failures.push(
        `${rel}:${hit}（Me 不再使用 langgraph / langchain / langsmith，改用 app.primitives）`,
      );
  }
  for (const rel of DEPENDENCY_FILES) {
    const abs = path.join(root, rel);
    if (!fs.existsSync(abs)) continue;
    for (const line of requirementViolations(fs.readFileSync(abs, "utf-8")))
      failures.push(`${rel} 不能再列 ${line}`);
  }
  const buildPy = path.join(root, BUILD_PY);
  if (fs.existsSync(buildPy))
    for (const name of missingExcludes(fs.readFileSync(buildPy, "utf-8")))
      failures.push(`${BUILD_PY} 的 EXCLUDES 缺 "${name}"（旧 build venv 里的残留会被打进包）`);
  return failures;
}
