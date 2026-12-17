/**
 * dev 启动前的冻结 sidecar 过期检查（只警告，不阻断，不重建）。
 *
 * 背景：设置了自定义 `CARGO_TARGET_DIR` 时，`<target>/debug/` 里可能残留
 * tauri-build 从 `src-tauri/binaries` 复制过来的旧 PyInstaller 包。
 * Rust 侧 debug 构建会优先用 `CARGO_MANIFEST_DIR` 定位源码 sidecar，正常不会
 * 走到冻结包；这里再提示一次，避免旧包悄悄跑起来、新路由 404。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const CARGO_TARGET_DIR_ENV = "CARGO_TARGET_DIR";
export const DEBUG_PROFILE_DIR = "debug";
export const SIDECAR_EXE_PREFIX = "agent-sidecar";
export const SIDECAR_EXE_SUFFIX = ".exe";
const GIT_HEAD_COMMIT_TIME_ARGS = ["log", "-1", "--format=%ct"];
const MS_PER_SECOND = 1000;
const DECIMAL_RADIX = 10;
const WARN_RULE = "=".repeat(72);

/** 文件名是否为冻结 sidecar（`agent-sidecar*.exe`）。 */
export function isSidecarExeName(name) {
  const lower = name.toLowerCase();
  return lower.startsWith(SIDECAR_EXE_PREFIX) && lower.endsWith(SIDECAR_EXE_SUFFIX);
}

/**
 * 纯判断：返回修改时间早于 HEAD 提交时间的冻结 sidecar。
 * @param {{targetDir?: string, headCommitMs?: number, files: {path: string, mtimeMs: number}[]}} input
 */
export function findStaleSidecars({ targetDir, headCommitMs, files }) {
  if (!targetDir || !Number.isFinite(headCommitMs)) return [];
  return files.filter((f) => isSidecarExeName(path.basename(f.path)) && f.mtimeMs < headCommitMs);
}

/** 读取 HEAD 提交时间（毫秒）；失败返回 NaN。 */
export function readHeadCommitMs(cwd) {
  const res = spawnSync("git", GIT_HEAD_COMMIT_TIME_ARGS, { cwd, encoding: "utf8", shell: false });
  if (res.status !== 0) return Number.NaN;
  return Number.parseInt(res.stdout.trim(), DECIMAL_RADIX) * MS_PER_SECOND;
}

/** 列出 `<target>/debug/agent-sidecar*.exe` 及其修改时间。 */
export function listDebugSidecars(targetDir) {
  const debugDir = path.join(targetDir, DEBUG_PROFILE_DIR);
  let names;
  try {
    names = fs.readdirSync(debugDir);
  } catch {
    return [];
  }
  return names.filter(isSidecarExeName).map((name) => {
    const full = path.join(debugDir, name);
    return { path: full, mtimeMs: fs.statSync(full).mtimeMs };
  });
}

export function formatStaleWarning(stale, headCommitMs) {
  const lines = stale.map((f) => `  - ${f.path} (modified ${new Date(f.mtimeMs).toISOString()})`);
  return [
    WARN_RULE,
    `[tauri-cli] WARNING: stale frozen sidecar in ${CARGO_TARGET_DIR_ENV}, older than HEAD commit (${new Date(headCommitMs).toISOString()}):`,
    ...lines,
    "  dev should run the source sidecar (python/app/main.py). Debug builds locate it via",
    "  CARGO_MANIFEST_DIR; if logs show a FROZEN sidecar, new routes may 404.",
    WARN_RULE,
  ].join("\n");
}

/** dev 启动前调用：有过期冻结包就打印醒目警告；任何异常都不阻断。 */
export function warnStaleDebugSidecar({ env, cwd, log = console.warn }) {
  try {
    const targetDir = env[CARGO_TARGET_DIR_ENV];
    if (!targetDir) return [];
    const headCommitMs = readHeadCommitMs(cwd);
    const stale = findStaleSidecars({
      targetDir,
      headCommitMs,
      files: listDebugSidecars(targetDir),
    });
    if (stale.length > 0) log(formatStaleWarning(stale, headCommitMs));
    return stale;
  } catch {
    return [];
  }
}
