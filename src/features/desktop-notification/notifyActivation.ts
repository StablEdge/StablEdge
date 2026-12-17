/**
 * 「点了通知」的统一入口：系统通知被点击（宿主 `desktop_notification_activated`），和应用内提示（轻提示、
 * 提示条）上点「查看」，走同一批处理函数，落到同一个地方（系统通知方案第 3 节）。
 *
 * 各处理方照旧按 target 的 kind 和 id 前缀认领自己的那一类，认不出的忽略。
 */
import { EVENT, type DesktopNotifyTarget } from "../../platform/events";
import { listenHostEventInWindow } from "../../platform/listen";
import { logger } from "../../platform/log";

type ActivationHandler = (target: DesktopNotifyTarget) => void;

const localHandlers = new Set<ActivationHandler>();

/** 应用内「查看」：按点了这条系统通知处理。 */
export function activateNotifyTargetLocally(target: DesktopNotifyTarget): void {
  for (const handler of [...localHandlers]) {
    try {
      handler(target);
    } catch (error) {
      logger.warn("[notify] local activation handler failed", error);
    }
  }
}

/** 同时订系统通知点击和应用内「查看」；返回取消函数。 */
export function listenNotifyActivation(handler: ActivationHandler): () => void {
  localHandlers.add(handler);
  const off = listenHostEventInWindow(EVENT.HOST.DESKTOP_NOTIFICATION_ACTIVATED, (event) => {
    handler(event.payload.target);
  });
  return () => {
    localHandlers.delete(handler);
    void off.then((unlisten) => unlisten()).catch(() => undefined);
  };
}
