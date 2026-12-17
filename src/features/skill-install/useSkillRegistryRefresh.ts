import { useEffect } from "react";

import { EVENT } from "../../platform/events";
import { listenHostEvent, type UnlistenFn } from "../../platform/listen";

/** Host 完成 reload→SQLite 后才触发 UI 重读；不在页面拼接同步事务。 */
export function useSkillRegistryRefresh(refresh: () => void): void {
  useEffect(() => {
    let unlisten: UnlistenFn | null = null;
    let disposed = false;
    void listenHostEvent(EVENT.HOST.SKILLS_REGISTRY_CHANGED, refresh).then((cleanup) => {
      if (disposed) {
        cleanup();
      } else {
        unlisten = cleanup;
      }
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [refresh]);
}
