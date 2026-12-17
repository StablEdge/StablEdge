import { useEffect } from "react";
import { EVENT } from "../../platform/events";
import { listenHostEvent } from "../../platform/listen";
import { useRemoteTurnStore } from "./remoteTurnStore";

/**
 * 让桌面端跟上远端聊出来的对话。
 *
 * 渠道对话由宿主写库，前端不经手：不订阅这条事件，侧栏就要等下次启动才看得见刚刚在飞书
 * 里聊的那条。事件同时带着"这条对话此刻是否正在被回答"，远端一轮往往要跑一分钟，没有它
 * 界面上这段时间完全是静止的。
 */
export function useChannelThreadSync(
  refreshThreadList: (threadId: string) => void | Promise<void>,
): void {
  useEffect(() => {
    const off = listenHostEvent(EVENT.HOST.CHANNEL_THREAD_CHANGED, (event) => {
      const { thread_id: threadId, busy } = event.payload;
      useRemoteTurnStore.getState().setBusy(threadId, busy);
      void refreshThreadList(threadId);
    });
    return () => void off.then((unlisten) => unlisten());
  }, [refreshThreadList]);
}
