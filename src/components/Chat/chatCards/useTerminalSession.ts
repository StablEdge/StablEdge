import { useEffect } from "react";
import { useTerminalStore } from "../../../stores/terminalStore";

/** 多张历史卡同时挂载时只刷新一次 session 列表。 */
const SESSION_REFRESH_THROTTLE_MS = 2000;
let lastSessionRefreshAt = 0;

/** 卡片对应的常驻终端会话（宿主列表里没有时为 null）。 */
export function useTerminalSession(shellId: string) {
  const session = useTerminalStore((s) =>
    shellId ? (s.sessions.find((x) => x.shell_id === shellId) ?? null) : null,
  );
  useEffect(() => {
    if (!shellId) return;
    const now = Date.now();
    if (now - lastSessionRefreshAt < SESSION_REFRESH_THROTTLE_MS) return;
    lastSessionRefreshAt = now;
    void useTerminalStore.getState().refreshList();
  }, [shellId]);
  return session;
}
