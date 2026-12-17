/**
 * 托盘菜单「退出」的前端回话。宿主先发 `tray_exit_requested`（payload 为请求号），等前端用
 * `window_tray_exit_respond` 回话：`exit` 退出、`waiting` 确认框已弹出（宿主停止计时并把主窗口
 * 拉到前台）、`cancel` 不退出。宿主等不到回话会按原行为直接退出。
 * 宿主见 `src-tauri/src/commands/tray_exit.rs`，事件见 `docs/events.md` §2.28.1。
 *
 * 本文件只放回话本身，供常驻的 `mainCloseFallback` 用；带确认框的回话在 `trayExitConfirm`。
 */
import { CMD } from "../../platform/commands";
import { invokeCommand } from "../../platform/invoke";
import { logger } from "../../platform/log";

/** 与宿主 `TrayExitResponse`（snake_case）一致。 */
export const TRAY_EXIT_RESPONSE = {
  WAITING: "waiting",
  EXIT: "exit",
  CANCEL: "cancel",
} as const;

export type TrayExitResponse = (typeof TRAY_EXIT_RESPONSE)[keyof typeof TRAY_EXIT_RESPONSE];

export async function respondTrayExit(
  requestId: number,
  response: TrayExitResponse,
): Promise<void> {
  try {
    await invokeCommand<void>(CMD.WINDOW_TRAY_EXIT_RESPOND, { requestId, response });
  } catch (error: unknown) {
    logger.warn("[window] tray exit respond failed", { error: String(error) });
  }
}

/** 没有确认框的页面（登录 / 引导 / 升级 / 启动失败）：没有编辑器，直接放行退出。 */
export function answerTrayExitDirectly(requestId: number): Promise<void> {
  return respondTrayExit(requestId, TRAY_EXIT_RESPONSE.EXIT);
}
