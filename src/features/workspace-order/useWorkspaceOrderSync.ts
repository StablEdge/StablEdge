import { useEffect } from "react";
import { EVENT } from "../../platform/events";
import { listenHostEvent } from "../../platform/listen";
import { useWorkspaceStore } from "../../stores/workspaceStore";

/** 项目清单变了（顺序、改名、置顶、删除、联调组、登记远程项目；任一窗口或终端改的），宿主广播该事件；各窗口重拉项目清单保持一致。 */
export function useWorkspaceOrderSync(): void {
  useEffect(() => {
    const off = listenHostEvent(EVENT.HOST.WORKSPACE_ORDER_CHANGED, () => {
      void useWorkspaceStore.getState().load();
    });
    return () => {
      void off.then((unlisten) => unlisten());
    };
  }, []);
}
