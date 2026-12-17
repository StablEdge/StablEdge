import {
  check,
  type CheckOptions,
  type DownloadEvent,
  type Update,
} from "@tauri-apps/plugin-updater";
import { STATIC_UPDATE_MANIFEST } from "../api/updatePolicyConstants";
import { isTauriRuntime } from "./invoke";

const UPDATE_CHECK_TIMEOUT_MS = 30_000;

/** 官方 release 构建显式注入；普通本地构建和 fork 默认关闭更新通道。 */
export function isUpdaterEnabled(): boolean {
  return (
    !import.meta.env.DEV &&
    isTauriRuntime() &&
    import.meta.env.VITE_STABLEDGE_UPDATER_ENABLED === "1"
  );
}

/**
 * 应用里唯一调用更新插件 `check()` 的地方。`target` 必填：它替换清单地址里的 `{{target}}`
 * （`windows-10` / `windows-11` / `macos`），由 `api/updatePolicy` 的 `updateTargetForApp` 算出，
 * 和策略请求用同一份。不传时插件会填默认的系统名（`windows`），更新服务器认不出来。
 * `target` 放在最后，`options` 里带的同名字段盖不掉它。
 */
export async function checkForAppUpdate(
  target: string,
  options: Omit<CheckOptions, "target"> = {},
): Promise<Update | null> {
  if (!isUpdaterEnabled()) return null;
  try {
    return await check({
      timeout: UPDATE_CHECK_TIMEOUT_MS,
      allowDowngrades: false,
      ...options,
      target,
    });
  } catch (error) {
    if (STATIC_UPDATE_MANIFEST && isPlatformMissing(error, target)) return null;
    throw error;
  }
}

/**
 * 静态清单分批发布：本平台的包还没挂出时，最新的 `latest.json` 里没有这个键，插件报
 * `TargetNotFound`。这对用户就是「没有更新」，不算检查失败。只认带本次通道名的那一句，别的错照旧抛。
 */
function isPlatformMissing(error: unknown, target: string): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes(`the platform \`${target}\` was not found`);
}

export type { DownloadEvent, Update };
