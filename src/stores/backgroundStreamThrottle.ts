/**
 * 后台流节流的装配（Q-286 1c）：应用启动时打开，单测默认不装。
 *
 * - 打开对话 store 的暂缓通知（`chatNotifyHold`）：看不见的对话的流帧不立刻通知订阅者。
 * - 积压的通知在这些时刻立刻发出：窗口变可见、页面卸载前（beforeunload / pagehide）、
 *   账号冻结前（退出、换号）。普通 `set`、紧急帧、到点由 `chatNotifyHold` 自己处理。
 * - 看不见的对话流式保存放宽到 `STREAM_SAVE_BACKGROUND_INTERVAL_MS`。
 */
import { onAccountScopeFreeze } from "../platform/accountScope";
import {
  setStreamSaveIntervalResolver,
  STREAM_SAVE_BACKGROUND_INTERVAL_MS,
  STREAM_SAVE_INTERVAL_MS,
} from "./chatPersistence";
import { flushChatNotify, setChatNotifyHoldEnabled } from "./chatNotifyHold";
import { useChatStore } from "./chatStore";
import { isThreadOnScreen } from "./streamHandlers/streamFlushWindow";

let uninstall: (() => void) | null = null;

function flushWhenVisible(): void {
  if (document.visibilityState === "visible") flushChatNotify();
}

/** 打开后台流节流；重复调用只装一次。返回卸载函数（定向测试在 afterEach 里调）。 */
export function installBackgroundStreamThrottle(): () => void {
  if (uninstall) return uninstall;
  setChatNotifyHoldEnabled(true);
  setStreamSaveIntervalResolver((threadId) =>
    isThreadOnScreen(useChatStore.getState(), threadId)
      ? STREAM_SAVE_INTERVAL_MS
      : STREAM_SAVE_BACKGROUND_INTERVAL_MS,
  );
  const offFreeze = onAccountScopeFreeze(flushChatNotify);
  const hasDom = typeof window !== "undefined" && typeof document !== "undefined";
  if (hasDom) {
    document.addEventListener("visibilitychange", flushWhenVisible);
    window.addEventListener("beforeunload", flushChatNotify);
    window.addEventListener("pagehide", flushChatNotify);
  }
  uninstall = () => {
    uninstall = null;
    if (hasDom) {
      document.removeEventListener("visibilitychange", flushWhenVisible);
      window.removeEventListener("beforeunload", flushChatNotify);
      window.removeEventListener("pagehide", flushChatNotify);
    }
    offFreeze();
    setStreamSaveIntervalResolver(null);
    setChatNotifyHoldEnabled(false);
  };
  return uninstall;
}

/** 关闭后台流节流（先发出积压的通知）；没装时什么也不做。 */
export function uninstallBackgroundStreamThrottle(): void {
  uninstall?.();
}
