/**
 * e2e 独立数据目录：每次运行在 os.tmpdir() 下建一个唯一目录，经环境变量交给被测应用，
 * 结束时删除；同时清理 e2e 专属 keyring 服务名下的系统凭据。
 *
 * 通道：wdio launcher 在 onPrepare 把目录写进 process.env → worker 继承 → spawnTauriDriver
 * 用 buildE2eEnv()（展开 process.env）起 tauri-driver → tauri-driver / msedgedriver 起应用时
 * 继承环境（与 STABLEDGE_E2E_FAKE_LLM 同一条链路）。宿主侧解析见
 * src-tauri/src/storage/data_root.rs：只有 debug 构建 + 非 release 渠道才认这个变量。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { E2E_DATA_DIR_ENV } from "../../scripts/check-release-e2e-config.mjs";

export { E2E_DATA_DIR_ENV };
/** 置为 "1" 时运行结束不删数据目录（排查现场用），keyring 条目也一并保留。 */
export const E2E_KEEP_DATA_ENV = "STABLEDGE_E2E_KEEP_DATA";
export const E2E_KEEP_DATA_ON = "1";
/** 临时目录名前缀。 */
export const E2E_DATA_DIR_PREFIX = "stabledge-e2e-";
/** 与宿主 `storage::data_root::E2E_KEYRING_SERVICE` 一致。 */
export const E2E_KEYRING_SERVICE = "stabedge-e2e";

/** Windows 凭据目标形如 `<user>.<service>`；按服务名后缀精确匹配。 */
const E2E_CREDENTIAL_TARGET_RE = new RegExp(
  `target=(\\S+\\.${E2E_KEYRING_SERVICE.replace(/[-.]/g, "\\$&")})\\s*$`,
  "gm",
);
const CMDKEY = "cmdkey";

/** 建唯一临时目录并写入 process.env；返回目录路径。 */
export function createE2eDataDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), E2E_DATA_DIR_PREFIX));
  process.env[E2E_DATA_DIR_ENV] = dir;
  return dir;
}

/** 当前进程看到的 e2e 数据目录（worker 从 launcher 继承）；未设置时 null。 */
export function currentE2eDataDir() {
  const value = process.env[E2E_DATA_DIR_ENV];
  return value && value.trim() !== "" ? value : null;
}

/** `candidate` 是否落在 e2e 数据目录之内（Windows 路径不区分大小写）。 */
export function isInsideE2eDataDir(dataDir, candidate) {
  if (!candidate || candidate.trim() === "") return false;
  const rel = path.relative(path.resolve(dataDir), path.resolve(candidate));
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

export function keepE2eData() {
  return process.env[E2E_KEEP_DATA_ENV] === E2E_KEEP_DATA_ON;
}

/** 从 `cmdkey /list` 输出里挑出 e2e 服务名下的凭据目标。 */
export function parseE2eCredentialTargets(listing) {
  return [...String(listing).matchAll(E2E_CREDENTIAL_TARGET_RE)].map((m) => m[1]);
}

/**
 * 删除 e2e 服务名下的系统凭据（只动 `*.stabedge-e2e`，不碰正式版 `*.stabedge`）。
 * 仅 Windows 实现；其他平台打印提示。返回删除条数。
 */
export function purgeE2eKeyring() {
  if (process.platform !== "win32") {
    console.warn(`[e2e] 非 Windows 平台未自动清理 keyring 服务 ${E2E_KEYRING_SERVICE} 下的条目。`);
    return 0;
  }
  const list = spawnSync(CMDKEY, ["/list"], { encoding: "utf-8" });
  if (list.status !== 0) {
    console.warn(`[e2e] ${CMDKEY} /list 失败，跳过 e2e 凭据清理。`);
    return 0;
  }
  let removed = 0;
  for (const target of parseE2eCredentialTargets(list.stdout)) {
    const del = spawnSync(CMDKEY, [`/delete:${target}`], { encoding: "utf-8" });
    if (del.status === 0) removed += 1;
    else console.warn(`[e2e] 删除 e2e 凭据失败：${target}`);
  }
  return removed;
}

/** 删除数据目录（STABLEDGE_E2E_KEEP_DATA=1 时保留并打印位置）。可重复调用。 */
export function removeE2eDataDir(dir) {
  if (!dir) return;
  if (keepE2eData()) {
    console.log(`[e2e] ${E2E_KEEP_DATA_ENV}=${E2E_KEEP_DATA_ON}：保留数据目录 ${dir}`);
    return;
  }
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
