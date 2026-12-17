import { useEffect } from "react";
import { EVENT } from "../../platform/events";
import { listenHostEvent } from "../../platform/listen";

/**
 * 别的窗口分叉出新对话后，本窗口的侧栏跟着出现它。
 *
 * 发起窗口已自己插入并打开新对话，这里重拉一次列表也只是对齐库里的真值；新对话不会是
 * 本窗口正看着的那条，所以不重读消息。
 */
export function useThreadForkedSync(refreshThreadList: () => void | Promise<void>): void {
  useEffect(() => {
    const off = listenHostEvent(EVENT.HOST.THREAD_FORKED, () => {
      void refreshThreadList();
    });
    return () => void off.then((unlisten) => unlisten());
  }, [refreshThreadList]);
}
