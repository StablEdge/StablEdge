/**
 * 「选择其他应用…」的宿主调用（方案 §3.6）。
 *
 * - 候选按扩展名缓存：同一会话里本机程序很少变化，弹框不必每次重新枚举。
 * - token 由宿主签发、打开前宿主会重新核对；前端只原样传回，拿不到程序路径。
 * - 打开失败时清掉该扩展名的缓存，下次重新枚举。
 */
import type { OpenHandlerInfo } from "../../generated/commands";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { extOfPath } from "./openChoices";
import { currentOs, type OpenWithOs } from "./openWithPrefs";

export type { OpenHandlerInfo } from "../../generated/commands";

const handlersByExt = new Map<string, Promise<OpenHandlerInfo[]>>();

/** 本系统是否提供「选择其他应用…」（Linux 暂不提供）。 */
export function supportsOtherApps(os: OpenWithOs = currentOs()): boolean {
  return os !== "linux";
}

/** 能打开该类文件的程序；`path` 只用来取扩展名。 */
export function listOpenHandlers(path: string): Promise<OpenHandlerInfo[]> {
  const ext = extOfPath(path);
  const cached = handlersByExt.get(ext);
  if (cached) return cached;
  const pending = invokeCmd(CMD.FS_LIST_OPEN_HANDLERS, { path }).catch((error: unknown) => {
    handlersByExt.delete(ext);
    throw error;
  });
  handlersByExt.set(ext, pending);
  return pending;
}

/** 让该扩展名下次重新枚举（程序被卸载、token 失效后调用）。 */
export function forgetOpenHandlers(path: string): void {
  handlersByExt.delete(extOfPath(path));
}

export function clearOpenHandlerCache(): void {
  handlersByExt.clear();
}

/** 用 token 打开；token 不在当前候选里时宿主返回 `FS_OPEN_HANDLER_UNAVAILABLE`。 */
export async function invokeOpenWithHandler(path: string, token: string): Promise<void> {
  await invokeCmd(CMD.FS_OPEN_WITH_HANDLER, { path, token });
}

/** 系统自带的「打开方式」选择框；返回是否已打开（用户取消为 `false`）。 */
export function openWithSystemDialog(path: string): Promise<boolean> {
  return invokeCmd(CMD.FS_OPEN_WITH_DIALOG, { path });
}
