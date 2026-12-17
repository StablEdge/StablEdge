import { useEffect } from "react";
import { EVENT, type WindowFocusThreadEvent } from "../../platform/events";
import { listenHostEvent, listenHostEventInWindow } from "../../platform/listen";
import { useChatStore } from "../../stores/chatStore";
import { THREAD_SWITCH_REASON } from "../../stores/chatActions/threadSwitchLog";
import { useWorkspaceOrderSync } from "../workspace-order/useWorkspaceOrderSync";
import { useArchiveEventsSync } from "../archive-sync/useArchiveEventsSync";
import { useTeamChangedSync } from "../agent-team/useTeamChangedSync";
import { useThreadOwnersStore } from "./threadOwnersStore";
import { startWindowThreadsSync } from "./windowThreadsSync";

/** 别的窗口点了本窗口开着的对话：宿主已把本窗口拉到前台，这里切过去（已开在别栏就聚焦那栏）。 */
export async function focusThreadHere(payload: WindowFocusThreadEvent): Promise<void> {
  const chat = useChatStore.getState();
  const id = payload.thread_id;
  if (!chat.threads.some((thread) => thread.id === id) && !chat.subagentTabs[id]) {
    await chat.refreshThreadList();
  }
  useChatStore.getState().switchThread(id, THREAD_SWITCH_REASON.WINDOW_HANDOFF);
}

/** 维护「别的窗口打开着哪些对话」缓存、上报本窗口打开的对话，并接收宿主的切换请求。 */
export function useWindowThreadOwners(): void {
  // 同属「跨窗口保持侧栏一致」：别的窗口拖动排序项目后本窗口跟着重拉。
  useWorkspaceOrderSync();
  // 归档状态同理：任一窗口归档 / 恢复 / 彻底删除后，各窗口的 store 跟着更新。
  useArchiveEventsSync();
  // 终端改了办公室 / 团队 / 角色：各窗口已经读过的团队页列表静默重读。
  useTeamChangedSync();
  useEffect(() => {
    void useThreadOwnersStore.getState().refresh();
    const offOwners = listenHostEvent(EVENT.HOST.WINDOW_THREAD_OWNERS_CHANGED, (event) => {
      useThreadOwnersStore.getState().replace(event.payload.owners);
    });
    const offFocus = listenHostEventInWindow(EVENT.HOST.WINDOW_FOCUS_THREAD, (event) => {
      void focusThreadHere(event.payload);
    });
    const stopSync = startWindowThreadsSync();
    return () => {
      void offOwners.then((unlisten) => unlisten());
      void offFocus.then((unlisten) => unlisten());
      stopSync();
    };
  }, []);
}
