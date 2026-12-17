import { useEffect } from "react";
import { CMD } from "../../platform/commands";
import { EVENT } from "../../platform/events";
import { invokeCommand } from "../../platform/invoke";
import { listenHostEvent } from "../../platform/listen";
import { logger } from "../../platform/log";
import { isMainWindow } from "../../platform/windowIdentity";
import { answerTrayExitDirectly } from "./trayExit";

/**
 * `main_close_requested` 的兜底接收方。
 *
 * 宿主在「询问」偏好下拦下系统关闭（任务栏 / Alt+F4）后只发事件，由 `useMainWindowClose`
 * 弹确认框；但它只挂在 AppLayout 里。登录 / 引导 / 升级 / 启动失败页没有 AppLayout，
 * 事件没人接，窗口就关不掉。这里在应用壳上常驻监听：没有确认框认领时，按这些页面
 * 标题栏 × 的同一路径走 `window_close`（主窗口上即退出）。
 *
 * 托盘「退出」的 `tray_exit_requested` 同理：没有确认框认领时立即回话 `exit`，
 * 免得宿主干等到超时才退出。
 */
let claimedHandlers = 0;

/** 能弹确认框的一方挂载时认领，返回释放函数（可重复调用）。 */
export function claimMainCloseRequests(): () => void {
  claimedHandlers += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    claimedHandlers -= 1;
  };
}

export function mainCloseRequestsClaimed(): boolean {
  return claimedHandlers > 0;
}

export function useMainCloseFallback(): void {
  useEffect(() => {
    if (!isMainWindow()) return;
    const off = listenHostEvent(EVENT.HOST.MAIN_CLOSE_REQUESTED, () => {
      if (mainCloseRequestsClaimed()) return;
      void invokeCommand<void>(CMD.WINDOW_CLOSE).catch((error: unknown) => {
        logger.warn("[window] fallback close failed", { error: String(error) });
      });
    });
    const offTray = listenHostEvent(EVENT.HOST.TRAY_EXIT_REQUESTED, (event) => {
      if (mainCloseRequestsClaimed()) return;
      void answerTrayExitDirectly(event.payload);
    });
    return () => {
      void off.then((unlisten) => unlisten());
      void offTray.then((unlisten) => unlisten());
    };
  }, []);
}
