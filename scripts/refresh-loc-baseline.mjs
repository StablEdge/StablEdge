#!/usr/bin/env node
/**
 * P7-7 PR-W1：行数基线脚本化。
 *
 * 扫描四类源文件的行数，把"≥ 评估区下限（默认 300 行）"的文件按行数倒序
 * 输出到：
 *
 *   - `docs/loc-baseline.json`：machine-readable，每条 `{ path, lines, tier }`，
 *     由 `check-structure.ts` 的 `checkLocHardLimits`（PR-W2）等下游脚本消费。
 *   - `docs/loc-baseline.md`：人读表格，按 tier 分块（`>=500 必拆区` /
 *     `300-500 评估区`），便于 PR review 时对比基线漂移。
 *
 * 扫描范围（与 docs/P7全处理文档.md §4.1 口径对齐）：
 *   - src 下递归所有 .ts / .tsx / .js / .jsx（前端 / 渲染层）
 *   - src-tauri/src 下递归所有 .rs（宿主 / Rust 层）
 *   - python/app 下递归所有 .py（sidecar 层）
 *   - office-worker 下递归所有 .mjs（随包分发的 Office 处理进程，0.4.5 任务四十五起纳入）
 *
 * 排除：
 *   - 自动生成文件（src/generated 整目录、python/app/ipc/generated_constants.py）。
 *   - 其余 codegen 产物：首行带生成器头标记的文件（Q401，见 scripts/loc-codegen-exclude.mjs）。
 *   - office-worker/probes（一次性探针脚本，不随运行时调用）。
 *   - 依赖 / 构建产物（node_modules / dist / target / __pycache__）。
 *
 * 行数口径：原文件行数（含空行 + 注释 + tests），与 `Get-Content | Measure-Object -Line`
 * 一致。这是"物理体积"基线；逻辑体积阈值（去注释 / 去空行）属另一切片。
 *
 * 使用：
 *
 *   `npm run loc:refresh`           更新 baseline（CI 不允许带 diff 提交）。
 *   `npm run loc:refresh:staged`    同上，但按 git 暂存区（index）统计：文件清单取自
 *                                   `git ls-files -s`，内容经 `git cat-file --batch` 读 blob，
 *                                   完全不读工作树——未暂存改动与未跟踪文件都不计入。
 *                                   多窗口并行修改时用它，产出与 CI 干净检出一致；
 *                                   pre-commit 钩子会自动以此模式刷新并 `git add` 基线。
 *   `npm run check:loc-baseline`    跑 refresh 后比 git diff，CI 用。
 *
 * 行数阈值与豁免清单对齐 `docs/P7全处理文档.md §4.1` / §4.2.1，本脚本只产出
 * 数字本身，不内置例外判断——例外清单由 PR-W2 在 `docs/loc-exceptions.json`
 * 单点登记，并由 `check-structure.ts` 的 `checkLocHardLimits` 消费。
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { isCodegenArtifact } from "./loc-codegen-exclude.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DESKTOP_ROOT = path.resolve(__dirname, "..");

/** 评估区下限：低于此值的文件不进入 baseline。 */
const ASSESSMENT_LOWER = 300;
/** 必拆区下限：≥ 此值视为"硬护栏触线"（除非在例外清单内）。 */
const HARD_LIMIT = 500;

/** 命令行开关：按暂存区统计。 */
const STAGED_FLAG = "--staged";
/** git 对象模式：符号链接 / gitlink（子模块），二者都不是源码正文。 */
const GIT_MODE_SYMLINK = "120000";
const GIT_MODE_GITLINK = "160000";
/** 暂存区合并阶段号：0 = 无冲突的正常条目。 */
const GIT_STAGE_NORMAL = "0";
/** 一次性读全部 blob，给足输出缓冲（默认 1 MiB 不够）。 */
const GIT_MAX_BUFFER = 1024 * 1024 * 1024;

/**
 * 扫描根集合：每条 `{ root, exts, excludes }`。
 *
 * `.js` / `.jsx` 当前在 `src` 下零文件，但保留在扩展名清单里以保证文档口径
 * 落地——一旦有人引入 `.js` 配置 / 工具脚本到 `src/`（脚本目录 `scripts/`
 * 的 `.mjs` 不在治理范围），行数 hard gate 自动覆盖。
 *
 * `office-worker` 的 `.mjs` 是运行时代码（Tauri 原样打进安装包，由宿主拉起），与
 * `scripts/` 的工程脚本不同，必须受同一套行数门禁约束；`*.test.mjs` 由
 * `check-structure.ts` 的非运行代码规则豁免硬护栏，但仍计入基线。
 */
const SCAN_ROOTS = [
  {
    root: "src",
    exts: [".ts", ".tsx", ".js", ".jsx"],
    excludes: ["src/generated"],
  },
  {
    root: "src-tauri/src",
    exts: [".rs"],
    excludes: [],
  },
  {
    root: "python/app",
    exts: [".py"],
    excludes: ["python/app/ipc/generated_constants.py"],
  },
  {
    root: "office-worker",
    exts: [".mjs"],
    excludes: ["office-worker/probes"],
  },
];

const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  ".next",
  ".vite",
  "target",
  "__pycache__",
  ".pytest_cache",
  ".venv",
  "venv",
]);

/**
 * @param {string} dir absolute
 * @param {readonly string[]} exts
 * @param {readonly string[]} excludes 相对 DESKTOP_ROOT 的路径前缀
 * @returns {string[]} absolute paths
 */
function walk(dir, exts, excludes) {
  /** @type {string[]} */
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const fp = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (SKIP_DIRS.has(ent.name)) continue;
      if (isExcluded(rel(fp), excludes)) continue;
      out.push(...walk(fp, exts, excludes));
      continue;
    }
    if (!hasScannedExt(ent.name, exts)) continue;
    if (isExcluded(rel(fp), excludes)) continue;
    out.push(fp);
  }
  return out;
}

/**
 * 目录或文件是否命中排除规则（精确匹配或位于被排除目录之下）。
 * 工作树遍历与暂存区清单共用，保证两种模式口径一致。
 * @param {string} relPath 相对 DESKTOP_ROOT、`/` 分隔
 * @param {readonly string[]} excludes
 */
function isExcluded(relPath, excludes) {
  return excludes.some((x) => relPath === x || relPath.startsWith(x + "/"));
}

/**
 * @param {string} name 文件名或路径
 * @param {readonly string[]} exts
 */
function hasScannedExt(name, exts) {
  return exts.some((e) => name.endsWith(e));
}

/** @param {string} p absolute */
function rel(p) {
  return path.relative(DESKTOP_ROOT, p).replaceAll("\\", "/");
}

/**
 * 与 `Get-Content | Measure-Object -Line` 一致的口径（最终换行不另算）。
 *
 * 同时接受字符串（工作树按 utf-8 读出）与 Buffer（暂存区 blob 原始字节）：
 * UTF-8 中 0x0A / 0x0D 字节只会表示 \n / \r 本身，按字节或按 UTF-16 码元
 * 计数结果相同，空内容与"末尾半行"判断也等价。
 * @param {string | Buffer} content
 */
function countLines(content) {
  const at = typeof content === "string" ? (i) => content.charCodeAt(i) : (i) => content[i];
  const len = content.length;
  if (len === 0) return 0;
  // \n / \r\n / \r 三种换行；每出现一次算一行结束。文件不以换行结尾时
  // 最后一段也算一行。
  let lines = 0;
  let i = 0;
  while (i < len) {
    const c = at(i);
    if (c === 0x0a) {
      lines += 1;
      i += 1;
      continue;
    }
    if (c === 0x0d) {
      lines += 1;
      i += at(i + 1) === 0x0a ? 2 : 1;
      continue;
    }
    i += 1;
  }
  // 若最后一个字符不是换行，且文件非空，则末尾还有半行 → 计入。
  const last = at(len - 1);
  if (last !== 0x0a && last !== 0x0d) lines += 1;
  return lines;
}

/**
 * @param {readonly string[]} args
 * @param {string | Buffer} [input]
 * @returns {Buffer}
 */
function runGit(args, input) {
  const res = spawnSync("git", args, {
    cwd: DESKTOP_ROOT,
    input,
    maxBuffer: GIT_MAX_BUFFER,
    windowsHide: true,
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`git ${args[0]} 失败（exit=${res.status}）：${res.stderr.toString("utf-8")}`);
  }
  return res.stdout;
}

/**
 * 工作树模式：遍历磁盘文件。
 * @returns {{ path: string; content: string }[]}
 */
function listWorktreeSources() {
  /** @type {{ path: string; content: string }[]} */
  const out = [];
  for (const scan of SCAN_ROOTS) {
    const absRoot = path.join(DESKTOP_ROOT, scan.root);
    for (const fp of walk(absRoot, scan.exts, scan.excludes)) {
      out.push({ path: rel(fp), content: fs.readFileSync(fp, "utf-8") });
    }
  }
  return out;
}

/**
 * 暂存区路径是否在扫描范围内：复用 SCAN_ROOTS / SKIP_DIRS / 排除规则。
 * @param {string} relFile
 */
function isScannedStagedPath(relFile) {
  const scan = SCAN_ROOTS.find((s) => relFile.startsWith(s.root + "/"));
  if (!scan) return false;
  const dirSegments = relFile
    .slice(scan.root.length + 1)
    .split("/")
    .slice(0, -1);
  if (dirSegments.some((seg) => SKIP_DIRS.has(seg))) return false;
  if (!hasScannedExt(relFile, scan.exts)) return false;
  return !isExcluded(relFile, scan.excludes);
}

/**
 * 暂存区模式：`git ls-files -s -z` 取清单，`git cat-file --batch` 一次读出全部 blob。
 * @returns {{ path: string; content: Buffer }[]}
 */
function listStagedSources() {
  const listing = runGit(["ls-files", "-s", "-z", "--", ...SCAN_ROOTS.map((s) => s.root)])
    .toString("utf-8")
    .split("\0")
    .filter(Boolean);
  /** @type {{ path: string; sha: string }[]} */
  const files = [];
  for (const record of listing) {
    // 格式：`<mode> <sha> <stage>\t<path>`
    const tab = record.indexOf("\t");
    const [mode, sha, stage] = record.slice(0, tab).split(" ");
    const relFile = record.slice(tab + 1);
    if (mode === GIT_MODE_SYMLINK || mode === GIT_MODE_GITLINK) continue;
    if (stage !== GIT_STAGE_NORMAL) continue;
    if (!isScannedStagedPath(relFile)) continue;
    files.push({ path: relFile, sha });
  }
  if (files.length === 0) return [];

  const batch = runGit(["cat-file", "--batch"], files.map((f) => f.sha).join("\n") + "\n");
  /** @type {{ path: string; content: Buffer }[]} */
  const out = [];
  let offset = 0;
  for (const f of files) {
    // 每条：`<sha> <type> <size>\n<content>\n`
    const headerEnd = batch.indexOf(0x0a, offset);
    const header = batch.subarray(offset, headerEnd).toString("utf-8").split(" ");
    if (header[0] !== f.sha || header[1] !== "blob") {
      throw new Error(`git cat-file 返回异常：${f.path} → ${header.join(" ")}`);
    }
    const size = Number(header[2]);
    const start = headerEnd + 1;
    out.push({ path: f.path, content: batch.subarray(start, start + size) });
    offset = start + size + 1;
  }
  return out;
}

/**
 * @param {boolean} staged true = 按暂存区统计，false = 按工作树统计
 * @returns {{ path: string; lines: number; tier: "hard" | "assess" }[]}
 */
function collectBaseline(staged) {
  /** @type {{ path: string; lines: number; tier: "hard" | "assess" }[]} */
  const entries = [];
  const sources = staged ? listStagedSources() : listWorktreeSources();
  for (const src of sources) {
    if (isCodegenArtifact(src.content)) continue;
    const lines = countLines(src.content);
    if (lines < ASSESSMENT_LOWER) continue;
    entries.push({
      path: src.path,
      lines,
      tier: lines >= HARD_LIMIT ? "hard" : "assess",
    });
  }
  entries.sort((a, b) => b.lines - a.lines || a.path.localeCompare(b.path));
  return entries;
}

/**
 * @param {{ path: string; lines: number; tier: "hard" | "assess" }[]} entries
 */
function writeJson(entries) {
  const out = {
    $schemaNote:
      "P7-7 PR-W1 自动生成；勿手工编辑。规则与口径见 scripts/refresh-loc-baseline.mjs 顶部注释。",
    generatedBy: "scripts/refresh-loc-baseline.mjs",
    thresholds: {
      assessmentLower: ASSESSMENT_LOWER,
      hardLimit: HARD_LIMIT,
    },
    entries,
  };
  const fp = path.join(DESKTOP_ROOT, "docs", "loc-baseline.json");
  fs.writeFileSync(fp, JSON.stringify(out, null, 2) + "\n", "utf-8");
}

/**
 * @param {{ path: string; lines: number; tier: "hard" | "assess" }[]} entries
 */
function writeMarkdown(entries) {
  const hard = entries.filter((e) => e.tier === "hard");
  const assess = entries.filter((e) => e.tier === "assess");

  const renderTable = (rows) => {
    if (rows.length === 0) return "_（无）_\n";
    const lines = ["| 文件 | 行数 |", "|---|---:|"];
    for (const r of rows) lines.push(`| \`${r.path}\` | ${r.lines} |`);
    return lines.join("\n") + "\n";
  };

  const md = `# 大文件行数基线

> P7-7 PR-W1 自动生成。**勿手工编辑**——任何修改都会被 \`npm run check:loc-baseline\` 拒绝。
> 重新生成请运行 \`npm run loc:refresh\`，并把变更与对应拆分 PR 一起提交。
>
> 阈值口径：
> - \`>= ${HARD_LIMIT}\` 行：**硬护栏区**，未在 \`docs/loc-exceptions.json\` 登记则 CI hard fail（PR-W2 落地后生效）。
> - \`${ASSESSMENT_LOWER}–${HARD_LIMIT - 1}\` 行：**评估区**，PR review 时对比基线漂移。
> - \`< ${ASSESSMENT_LOWER}\` 行：默认放行，不进入本基线。
>
> 行数口径：原文件行数（含空行 + 注释 + tests），与
> \`Get-Content | Measure-Object -Line\` 一致。

## 硬护栏区（≥ ${HARD_LIMIT} 行）

${renderTable(hard)}
## 评估区（${ASSESSMENT_LOWER}–${HARD_LIMIT - 1} 行）

${renderTable(assess)}`;

  const fp = path.join(DESKTOP_ROOT, "docs", "loc-baseline.md");
  fs.writeFileSync(fp, md, "utf-8");
}

function main() {
  const staged = process.argv.slice(2).includes(STAGED_FLAG);
  const entries = collectBaseline(staged);
  writeJson(entries);
  writeMarkdown(entries);
  const hard = entries.filter((e) => e.tier === "hard").length;
  const assess = entries.filter((e) => e.tier === "assess").length;
  console.log(
    `[loc:refresh${staged ? " --staged" : ""}] OK · hard=${hard} · assess=${assess} · total=${entries.length} → docs/loc-baseline.{json,md}`,
  );
}

main();
