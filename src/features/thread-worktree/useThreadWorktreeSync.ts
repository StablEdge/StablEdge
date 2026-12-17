import { useEffect } from "react";
import { EVENT } from "../../platform/events";
import { listenHostEvent } from "../../platform/listen";
import { useChatStore } from "../../stores/chatStore";
import { useThreadWorktreeStore } from "./threadWorktreeStore";

/** 启动拉一次对话工作树列表；分叉出对话、切换账号时重拉；跟踪当前激活对话。 */
export function useThreadWorktreeSync(): void {
  useEffect(() => {
    const store = useThreadWorktreeStore.getState();
    void store.refresh();
    store.setActiveThread(useChatStore.getState().activeThreadId);
    const unsubscribe = useChatStore.subscribe((state, prev) => {
      if (state.activeThreadId !== prev.activeThreadId) {
        useThreadWorktreeStore.getState().setActiveThread(state.activeThreadId);
      }
    });
    const refresh = () => void useThreadWorktreeStore.getState().refresh();
    const offs = [
      listenHostEvent(EVENT.HOST.THREAD_FORKED, refresh),
      listenHostEvent(EVENT.HOST.ACCOUNT_SCOPE_CHANGED, refresh),
    ];
    return () => {
      unsubscribe();
      for (const off of offs) void off.then((unlisten) => unlisten());
    };
  }, []);
}
