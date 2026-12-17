/**
 * check-bundle 的随包 Skill TypeScript 运行时检查（Q500-D）。`--pre` 查源目录
 * src-tauri/resources/skill-runtime/node_modules，`--post` 查 bundler 渲染的 installer.nsi
 * 里真正装进 `$INSTDIR\skill-runtime\` 的文件。两处用同一套规则：
 *   (a) 每个包目录都必须是本目录 package-lock.json 里的条目。嵌套的 node_modules、lock 外的包
 *       （例如从仓库根 node_modules 混进来的 vite 用的 esbuild）都会被报出来；
 *   (b) 包目录里的 package.json 版本必须等于 lock 里的版本；
 *   (c) 整个 skill-runtime 里 esbuild.exe 恰好一份（Windows）。这一条按文件实际数，不靠目录结构推断；
 *   (d) tsx 入口 node_modules/tsx/dist/cli.mjs 在。
 * 不按包名列白名单：以 lock 为准，升级 tsx 只改 package.json 和 lock。
 */
import fs from "node:fs";
import path from "node:path";

import { parseInstalledFiles } from "./installer-shell-release.mjs";

export const SKILL_RUNTIME_DIR = "skill-runtime";
export const SKILL_RUNTIME_SOURCE = path.join("src-tauri", "resources", SKILL_RUNTIME_DIR);
export const TSX_ENTRY = "node_modules/tsx/dist/cli.mjs";
export const ESBUILD_EXE = "esbuild.exe";
const NM = "node_modules";

/**
 * 文件所在的最深一层包目录（`node_modules/a`、`node_modules/@s/b/node_modules/c` 等）。
 * 不在任何包里的文件（`node_modules/.package-lock.json`、`.bin/` 下的启动脚本）返回 null。
 */
export function packageDirOf(rel) {
  const segs = rel.split("/");
  let dir = null;
  let i = 0;
  while (segs[i] === NM) {
    const name = segs[i + 1] ?? "";
    if (name === "" || name.startsWith(".")) break;
    const step = name.startsWith("@") ? 3 : 2;
    if (i + step >= segs.length) break;
    dir = segs.slice(0, i + step).join("/");
    i += step;
  }
  return dir;
}

/**
 * files：`{ rel, source }`，rel 为相对 skill-runtime 的 `/` 路径，source 为可读的绝对路径。
 * lockPackages：lock 的 `packages`。readVersion(source) 读一个 package.json 的 version。
 */
export function skillRuntimeIssues(files, lockPackages, { readVersion, windows = true }) {
  const issues = [];
  const strays = new Set();
  for (const file of files) {
    const dir = packageDirOf(file.rel);
    if (dir === null) continue;
    const locked = lockPackages[dir];
    if (!locked) {
      strays.add(dir);
      continue;
    }
    if (file.rel === `${dir}/package.json`) {
      const version = readVersion(file.source);
      if (version !== locked.version) {
        issues.push(`skill-runtime 的 ${dir} 版本 ${version} 与 lock 的 ${locked.version} 不一致`);
      }
    }
  }
  if (strays.size > 0) {
    issues.push(
      `skill-runtime 里有 lock 之外的包（嵌套或混入的旧包）：\n    ${[...strays].sort().join("\n    ")}`,
    );
  }
  if (windows) {
    const exes = files.filter((f) => path.posix.basename(f.rel).toLowerCase() === ESBUILD_EXE);
    if (exes.length !== 1) {
      const list = exes.map((f) => f.rel).join(", ") || "无";
      issues.push(`skill-runtime 里 ${ESBUILD_EXE} 应恰好一份，实际 ${exes.length} 份：${list}`);
    }
  }
  if (!files.some((f) => f.rel === TSX_ENTRY))
    issues.push(`skill-runtime 缺 tsx 入口 ${TSX_ENTRY}`);
  return issues;
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const readVersion = (file) => readJson(file).version;
export const readLockPackages = (desktopRoot) =>
  readJson(path.join(desktopRoot, SKILL_RUNTIME_SOURCE, "package-lock.json")).packages;

/** 递归列出 root 下的文件，rel 相对 root、用 `/` 分隔；不跟随目录联接。 */
export function listTree(root, prefix = "") {
  const out = [];
  for (const entry of fs.readdirSync(path.join(root, prefix), { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...listTree(root, rel));
    else if (entry.isFile()) out.push({ rel, source: path.join(root, rel) });
  }
  return out;
}

/** --pre：源目录。没装就直接指到 `npm run skill-runtime:install`。 */
export function checkSkillRuntimeSource(desktopRoot, { windows = true } = {}) {
  const root = path.join(desktopRoot, SKILL_RUNTIME_SOURCE);
  if (!fs.existsSync(path.join(root, NM))) {
    const issue =
      `随包 skill-runtime 未预装：${path.join(SKILL_RUNTIME_SOURCE, NM)} 不存在。` +
      "先执行 `npm run skill-runtime:install`（`npm run release` 会自动执行）。";
    return { issues: [issue], notes: [] };
  }
  const files = listTree(root, NM);
  const issues = skillRuntimeIssues(files, readLockPackages(desktopRoot), { readVersion, windows });
  return { issues, notes: issues.length ? [] : [`skill-runtime OK · ${files.length} files`] };
}

/** installed：parseInstalledFiles 的结果；挑出装到 `skill-runtime\` 下的文件。 */
export function installedSkillRuntimeFiles(installed) {
  const prefix = `${SKILL_RUNTIME_DIR}\\`;
  return installed
    .filter((file) => file.dest.toLowerCase().startsWith(prefix))
    .map((file) => ({
      rel: file.dest.slice(prefix.length).replaceAll("\\", "/"),
      source: file.source,
    }));
}

/** --post（NSIS）：按渲染后的安装清单查，和用户机器上装出来的完全一致。 */
export function checkSkillRuntimeInstalled(nsiPath, desktopRoot) {
  if (!fs.existsSync(nsiPath)) {
    return { issues: [`找不到渲染后的安装清单 ${nsiPath}，无法检查 skill-runtime`], notes: [] };
  }
  const files = installedSkillRuntimeFiles(parseInstalledFiles(fs.readFileSync(nsiPath, "utf8")));
  const issues = skillRuntimeIssues(files, readLockPackages(desktopRoot), { readVersion });
  const notes = issues.length ? [] : [`NSIS skill-runtime OK · ${files.length} files`];
  return { issues, notes };
}
