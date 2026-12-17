import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TerminalCommandHistoryRow } from "../../generated/commands";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import {
  WORKSPACE_PANE_FILL_CLASS,
  WORKSPACE_PANE_FRAME_CLASS,
} from "../../shared/ui/workspacePaneStyles";
import {
  TERMINAL_CLOSED_LIST_POLL_INTERVAL_MS,
  useTerminalStore,
} from "../../stores/terminalStore";
import { TerminalCommandHistoryModal } from "./TerminalCommandHistoryModal";
import { TerminalSplitView } from "./TerminalSplitView";
import { useTerminalSplitStore } from "./terminalSplitStore";
import { TERMINAL_GROUP_ATTR } from "./terminalTabDrop";
import {
  TERMINAL_COMMAND_SUBMIT,
  TERMINAL_FOCUS_EVENT,
  TERMINAL_HISTORY_LATEST_LIMIT,
  TERMINAL_HISTORY_OPEN_KEY,
  TERMINAL_HISTORY_RERUN_KEY,
} from "./constants";

/**
 * 独立终端工作区：会话生命周期直接由 terminalStore 承载，不再借用编辑器标签。
 *
 * 终端区内部可以拆成几块（`terminalSplitStore`），各块的当前会话里，当前块那一个
 * 与 terminalStore 的 `activeShellId` 双向对齐：外部切换会话时跳到它所在的块，
 * 在块里点选 / 切块时回写给 terminalStore。
 */
export function TerminalWorkspacePane() {
  const { t: tw } = useTranslation("workspace");
  const sessions = useTerminalStore((state) => state.sessions);
  const activeShellId = useTerminalStore((state) => state.activeShellId);
  const setActive = useTerminalStore((state) => state.setActive);
  const refreshList = useTerminalStore((state) => state.refreshList);
  const sync = useTerminalSplitStore((state) => state.sync);
  const reveal = useTerminalSplitStore((state) => state.reveal);
  const focusedActive = useTerminalSplitStore(
    (state) => state.groups[state.focusedGroupId]?.activeId ?? null,
  );
  const [historyShellId, setHistoryShellId] = useState<string | null>(null);
  // 列表每 3 秒刷新一次都会换新数组，按 id 串比对，会话没变就不重新收敛。
  const visibleKey = sessions
    .filter((session) => session.status !== "killed")
    .map((session) => session.shell_id)
    .join("\n");
  const visibleIds = useMemo(() => (visibleKey ? visibleKey.split("\n") : []), [visibleKey]);

  useEffect(() => {
    void refreshList();
    const handle = window.setInterval(
      () => void refreshList(),
      TERMINAL_CLOSED_LIST_POLL_INTERVAL_MS,
    );
    return () => window.clearInterval(handle);
  }, [refreshList]);

  // 归属先收敛，下面两个对齐才能在块里找到新会话。
  useLayoutEffect(() => {
    sync(visibleIds);
  }, [sync, visibleIds]);

  useLayoutEffect(() => {
    if (activeShellId) reveal(activeShellId);
  }, [activeShellId, reveal, visibleIds]);

  useEffect(() => {
    if (focusedActive && focusedActive !== useTerminalStore.getState().activeShellId) {
      setActive(focusedActive);
    }
  }, [focusedActive, setActive]);

  useEffect(() => {
    const groupActive = (target: Element) => {
      const groupId = target.closest(`[${TERMINAL_GROUP_ATTR}]`)?.getAttribute(TERMINAL_GROUP_ATTR);
      return groupId ? (useTerminalSplitStore.getState().groups[groupId]?.activeId ?? null) : null;
    };
    const handleShortcut = (event: KeyboardEvent) => {
      const target = event.target as Element | null;
      if (!target?.closest?.("[data-terminal-workspace]") || !(event.ctrlKey || event.metaKey)) {
        return;
      }
      const shellId = groupActive(target);
      const key = event.key.toLowerCase();
      if (event.altKey && event.shiftKey && key === TERMINAL_HISTORY_OPEN_KEY) {
        event.preventDefault();
        event.stopPropagation();
        if (shellId) setHistoryShellId(shellId);
        return;
      }
      if (!event.altKey || event.shiftKey || key !== TERMINAL_HISTORY_RERUN_KEY || !shellId) return;
      event.preventDefault();
      event.stopPropagation();
      void invokeCmd(CMD.TERMINAL_HISTORY_LIST, {
        shellId,
        query: null,
        limit: TERMINAL_HISTORY_LATEST_LIMIT,
      }).then((rows: TerminalCommandHistoryRow[]) => {
        const latest = rows[0];
        if (!latest) return;
        void invokeCmd(CMD.TERMINAL_WRITE, {
          shellId,
          input: `${latest.command}${TERMINAL_COMMAND_SUBMIT}`,
        });
        window.dispatchEvent(new CustomEvent(TERMINAL_FOCUS_EVENT, { detail: shellId }));
      });
    };
    window.addEventListener("keydown", handleShortcut, true);
    return () => window.removeEventListener("keydown", handleShortcut, true);
  }, []);

  return (
    <section
      className={`${WORKSPACE_PANE_FILL_CLASS} ${WORKSPACE_PANE_FRAME_CLASS}`}
      aria-label={tw("pane.terminal")}
      data-terminal-workspace
      data-workspace-pane-kind="terminal"
    >
      <TerminalSplitView onOpenHistory={setHistoryShellId} />
      <TerminalCommandHistoryModal
        open={historyShellId !== null}
        shellId={historyShellId}
        onClose={() => setHistoryShellId(null)}
      />
    </section>
  );
}
