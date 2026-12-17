#!/usr/bin/env node
/**
 * P8-4：轻量预提交脚本，只覆盖**暂存文件**级别的快速检查。
 *
 * 设计纪律（对应 docs/工程化落地标准.md §10、改造切片清单 P8-4）：
 * - 仅做"几秒内能完成"的检查：ESLint / Prettier / ruff / cargo fmt；
 * - 不调 cargo clippy、不跑 pytest、不跑 vitest、不做 npm run build；
 *   重门禁全部留给 CI（参见 .gitlab-ci.yml）；
 * - 所有 stdout/stderr 走原生通道，方便用户在 IDE 终端直接看到错误位置；
 * - 任何子命令非零退出都阻断本次 commit；当无对应类型暂存文件时跳过。
 *
 * 集成方式：
 * - 在仓库根（`d:\desktop\wnalab-system`）执行：
 *   `git config core.hooksPath stabledge_desktop/.githooks`
 *   将 `stabledge_desktop/.githooks/pre-commit` 设为本仓 hook 入口；该
 *   入口再 shell 出 `node stabledge_desktop/scripts/precommit.mjs`。
 *   不要写成 `core.hooksPath .githooks`：仓根没有 `.githooks/` 目录，
 *   git 会静默忽略（hook 不会触发）。
 * - 或直接在 `stabledge_desktop/` 下 `node scripts/precommit.mjs` 手动
 *   跑同一组检查（用于本地复盘）。
 *
 * Windows 注意：
 * - 路径用 `path.resolve` 处理，避免 PowerShell 与 cmd 行为差异；
 * - cargo 通过同目录的 `run-cargo.mjs` 间接调用，统一处理 `%USERPROFILE%\.cargo\bin`。
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const runCargoScript = path.join(__dirname, "run-cargo.mjs");

function runGit(args) {
  return execFileSync("git", args, { cwd: repoRoot, encoding: "utf8" });
}

function getStagedFiles() {
  // --diff-filter=ACMR：新增 / 复制 / 修改 / 重命名；删除文件不需要 lint。
  const out = runGit(["diff", "--name-only", "--cached", "--diff-filter=ACMR"]);
  return out
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function classify(files) {
  // 评审修订（p8r3-precommit-rootfile）：仅识别明确落在 stabledge_desktop/
  // 子目录下的暂存文件。仓库根的 `.gitlab-ci.yml` / 顶层 README 等"无斜线"
  // 文件不再被错误地当成 desktop 内部文件，避免在错误 cwd 下跑工具链。
  const desktopPrefix = "stabledge_desktop/";

  const ts = [];
  const prettier = [];
  const py = [];
  const rs = [];

  for (const file of files) {
    if (!file.startsWith(desktopPrefix)) continue;
    const r = file.slice(desktopPrefix.length);
    if (r.startsWith("src/generated/")) continue;
    if (/\.(ts|tsx)$/.test(r) && r.startsWith("src/")) {
      ts.push(r);
    }
    if (/\.(ts|tsx|css|json|md|js|cjs|mjs)$/.test(r)) {
      prettier.push(r);
    }
    if (/\.py$/.test(r) && r.startsWith("python/")) {
      py.push(r.slice("python/".length));
    }
    if (/\.rs$/.test(r) && r.startsWith("src-tauri/")) {
      rs.push(r);
    }
  }

  return { ts, prettier, py, rs };
}

function run(label, cmd, args, opts = {}) {
  if (!args) return true;
  console.log(`[precommit] ${label}: ${cmd} ${args.join(" ")}`);
  const result = spawnSync(cmd, args, {
    cwd: opts.cwd ?? repoRoot,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (result.status !== 0) {
    console.error(`[precommit] ${label} 未通过（exit=${result.status}）`);
    return false;
  }
  return true;
}

function main() {
  const staged = getStagedFiles();
  if (staged.length === 0) {
    console.log("[precommit] 没有暂存文件，跳过门禁。");
    return 0;
  }

  const { ts, prettier, py, rs } = classify(staged);
  const errors = [];

  if (ts.length > 0) {
    // 评审修订（review-3）：eslint 默认就不会因 warning 失败（exit code 由
    // error 决定），原 `--max-warnings=999` 实际是无效但易误读的参数；与
    // CI 侧 `npm run lint` 行为对齐，此处不再传该参数。
    const ok = run("ESLint", "npx", ["eslint", ...ts]);
    if (!ok) errors.push("ESLint");
  } else {
    console.log("[precommit] 暂存中无 src/**/*.{ts,tsx}，跳过 ESLint。");
  }

  if (prettier.length > 0) {
    const ok = run("Prettier", "npx", ["prettier", "--check", ...prettier]);
    if (!ok) errors.push("Prettier");
  } else {
    console.log("[precommit] 暂存中无 Prettier 治理范围内的文件，跳过格式检查。");
  }

  if (py.length > 0) {
    const cwdPy = path.join(repoRoot, "python");
    const okCheck = run("ruff check", "python", ["-m", "ruff", "check", ...py], {
      cwd: cwdPy,
    });
    if (!okCheck) errors.push("ruff check");
    const okFmt = run("ruff format --check", "python", ["-m", "ruff", "format", "--check", ...py], {
      cwd: cwdPy,
    });
    if (!okFmt) errors.push("ruff format");
  } else {
    console.log("[precommit] 暂存中无 Python 文件，跳过 ruff。");
  }

  if (rs.length > 0) {
    if (!existsSync(runCargoScript)) {
      // 评审修订（p8r3-precommit-cargo-hard）：脚本被误删时不再静默 warn —
      // 暂存里有 .rs 改动却无法跑 cargo fmt 等同于让 Rust fmt 门禁绕过，必须
      // hard fail 让开发者立即可见。如确需临时跳过，请手动 git commit --no-verify。
      console.error(
        "[precommit] 缺失 scripts/run-cargo.mjs；暂存中存在 Rust 改动，无法执行 cargo fmt --check。",
      );
      errors.push("cargo fmt (run-cargo.mjs missing)");
    } else {
      // 暂存文件级 fmt 较难精准；CI 走全量。pre-commit 退而求 manifest 级 --check。
      const ok = run("cargo fmt --check", "node", [
        runCargoScript,
        "fmt",
        "--manifest-path",
        "src-tauri/Cargo.toml",
        "--check",
      ]);
      if (!ok) errors.push("cargo fmt");
    }
  } else {
    console.log("[precommit] 暂存中无 Rust 源码，跳过 cargo fmt。");
  }

  if (errors.length > 0) {
    console.error(`[precommit] 以下门禁未通过：${errors.join(", ")}。请修复后重新 commit。`);
    return 1;
  }

  console.log("[precommit] 暂存文件级门禁全部通过。");
  return 0;
}

process.exit(main());
