import { useEffect, useMemo } from "react";
import type { TerminalSessionInfo } from "../../generated/commands";
import { useTerminalStore } from "../../stores/terminalStore";
import { isLiveTerminal } from "./focusTerminals";

/** 应用内正在运行的终端（本地 / SSH，用户开的和 agent 开的都算）；挂上时重拉一次列表。 */
export function useLiveTerminals(): TerminalSessionInfo[] {
  const sessions = useTerminalStore((s) => s.sessions);
  const refreshList = useTerminalStore((s) => s.refreshList);
  useEffect(() => {
    void refreshList();
  }, [refreshList]);
  return useMemo(() => sessions.filter(isLiveTerminal), [sessions]);
}
