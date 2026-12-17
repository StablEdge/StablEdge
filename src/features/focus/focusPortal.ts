/**
 * 系统弹框选的画面（Linux Wayland 的 xdg-desktop-portal）在前端的小工具。
 * 宿主命令与错误码见 `src-tauri/src/commands/focus_portal.rs`。
 */
import { LINUX_CMD } from "../../platform/linuxCommands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { isPortalCandidate, type FocusCandidate } from "./focusTargets";

/** 用户在系统弹框里取消了：不提示。 */
export const FOCUS_PORTAL_CANCELLED = "FOCUS_PORTAL_CANCELLED";

/** 关掉一路系统弹框选的画面；`forget` 时连记住的选择一起删。不是这类目标时什么都不做，失败只记日志。 */
export function releasePortal(candidate: FocusCandidate, forget: boolean): Promise<void> {
  if (!isPortalCandidate(candidate)) return Promise.resolve();
  return invokeCmd(LINUX_CMD.FOCUS_PORTAL_RELEASE, { target: candidate.target, forget })
    .then(() => undefined)
    .catch((error: unknown) => logger.warn("focus portal release failed:", error));
}
