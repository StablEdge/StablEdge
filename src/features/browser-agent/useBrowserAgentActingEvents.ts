/**
 * 订阅宿主的三个指示条事件（docs/events.md §2.51），转交 `browserAgentActingStore`。
 *
 * 在对话工作区外壳挂一次（不按标签挂），卸载时退订。用户接手（`took_over`）时
 * 指示条直接收起，等同 dismiss，不显示结束提示。
 */
import { useEffect } from "react";
import { EVENT } from "../../platform/events";
import { listenHostEvent } from "../../platform/listen";
import { useBrowserAgentActingStore } from "../../stores/browserAgentActingStore";

export function useBrowserAgentActingEvents(): void {
  useEffect(() => {
    const store = () => useBrowserAgentActingStore.getState();
    const offs = [
      listenHostEvent(EVENT.HOST.BROWSER_TAB_AGENT_ACTING_STARTED, (e) =>
        store().onStarted(e.payload),
      ),
      listenHostEvent(EVENT.HOST.BROWSER_TAB_AGENT_ACTING_STEP, (e) => store().onStep(e.payload)),
      listenHostEvent(EVENT.HOST.BROWSER_TAB_AGENT_ACTING_ENDED, (e) => {
        store().onEnded(e.payload);
        if (e.payload.reason === "took_over") store().dismiss(e.payload.tab_id);
      }),
    ];
    return () => {
      for (const off of offs) void off.then((fn) => fn());
    };
  }, []);
}
