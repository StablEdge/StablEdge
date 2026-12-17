import { useEffect } from "react";
import { subscribeNotificationUpdates, useNotificationStore } from "./notificationStore";

/** 挂载期间跟随宿主通知域更新，并在挂载时读一次当前快照。 */
export function useNotificationSync(): void {
  useEffect(() => {
    const unlisten = subscribeNotificationUpdates();
    void useNotificationStore.getState().refresh();
    return () => {
      void unlisten.then((fn) => fn()).catch(() => undefined);
    };
  }, []);
}
