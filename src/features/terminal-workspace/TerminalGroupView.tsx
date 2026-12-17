import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Bot, History, SquareTerminal, X } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { TerminalTabBody } from "../../components/editor/TerminalTabBody";
import { estimateTerminalGrid } from "../../components/editor/constants";
import { terminalOwnerLabel, terminalTabTitle } from "../../components/editor/terminalDisplay";
import { WorkspaceTabBar, type WorkspaceTabItem } from "../../shared/ui/WorkspaceTabBar";
import { useTerminalStore } from "../../stores/terminalStore";
import { PaneDropOverlay } from "../../shared/ui/PaneDropOverlay";
import { FocusTerminalGrantBanner } from "../focus/components/FocusTerminalGrantBanner";
import { PaneHideButton } from "../chat-workspace/PaneHideButton";
import { NewTerminalMenu } from "./NewTerminalMenu";
import { TerminalTabContextMenu } from "./TerminalTabContextMenu";
import { useTerminalSplitStore } from "./terminalSplitStore";
import {
  TERMINAL_GROUP_ATTR,
  groupIdOfTabBar,
  onTerminalTabDragEnd,
  onTerminalTabDragMove,
  onTerminalTabDrop,
  terminalTabBarId,
} from "./terminalTabDrop";

const ICON_BUTTON_CLASS =
  "flex h-7 w-7 items-center justify-center rounded-md text-fg-muted hover:bg-surface-hover hover:text-fg";

/** 终端区里的一块：自己的标签栏、当前会话与落点高亮；分屏时画成独立卡片。 */
export function TerminalGroupView({
  groupId,
  split,
  onOpenHistory,
}: {
  groupId: string;
  /** 终端区是否已拆成多块。 */
  split: boolean;
  onOpenHistory: (shellId: string) => void;
}) {
  const { t } = useTranslation("editor");
  const { t: tw } = useTranslation("workspace");
  const sessions = useTerminalStore((state) => state.sessions);
  const setActive = useTerminalStore((state) => state.setActive);
  const createTerminal = useTerminalStore((state) => state.createUserTerminal);
  const kill = useTerminalStore((state) => state.kill);
  const setViewportGrid = useTerminalStore((state) => state.setViewportGrid);
  const group = useTerminalSplitStore((state) => state.groups[groupId]);
  const focused = useTerminalSplitStore((state) => state.focusedGroupId === groupId);
  const dropEdge = useTerminalSplitStore((state) =>
    state.dropTarget?.groupId === groupId ? state.dropTarget.edge : null,
  );
  const select = useTerminalSplitStore((state) => state.select);
  const focusGroup = useTerminalSplitStore((state) => state.focusGroup);
  const moveShell = useTerminalSplitStore((state) => state.moveShell);
  const mergeGroup = useTerminalSplitStore((state) => state.mergeGroup);
  const [tabMenu, setTabMenu] = useState<{ shellId: string; x: number; y: number } | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const focusedRef = useRef(focused);
  focusedRef.current = focused;

  const groupSessions = useMemo(() => {
    const byId = new Map(sessions.map((session) => [session.shell_id, session]));
    return (group?.shellIds ?? []).flatMap((id) => {
      const session = byId.get(id);
      return session && session.status !== "killed" ? [session] : [];
    });
  }, [group?.shellIds, sessions]);
  const active =
    groupSessions.find((session) => session.shell_id === group?.activeId) ??
    groupSessions[0] ??
    null;

  // 新会话开在当前块：尚未创建 xterm 时按当前块内容区估算首个 PTY 的网格，已有 xterm
  // 时 TerminalTabBody 会用 FitAddon 得到的精确行列覆盖此值。
  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const sync = () => {
      if (!focusedRef.current) return;
      const rect = el.getBoundingClientRect();
      const grid = estimateTerminalGrid(rect.width, rect.height);
      setViewportGrid(grid.rows, grid.cols);
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    return () => observer.disconnect();
  }, [focused, setViewportGrid]);

  if (!group) return null;

  const selectShell = (shellId: string) => {
    select(groupId, shellId);
    setActive(shellId);
  };

  const closeShell = (shellId: string) => {
    const ids = group.shellIds;
    const at = ids.indexOf(shellId);
    const next = group.activeId === shellId ? (ids[at + 1] ?? ids[at - 1]) : group.activeId;
    void kill(shellId).then(() => {
      if (next && next !== shellId) select(groupId, next);
    });
  };

  // P-046：标签上用图标分清 Agent 开的还是用户开的，悬停提示也写上创建方。
  const tabs: WorkspaceTabItem[] = groupSessions.map((session) => {
    const owner = terminalOwnerLabel(session.owner);
    const Icon = session.owner === "agent" ? Bot : SquareTerminal;
    return {
      id: session.shell_id,
      title: terminalTabTitle(session),
      active: session.shell_id === active?.shell_id,
      tooltip: `${owner} · ${session.cwd || terminalTabTitle(session)}`,
      icon: (
        <Icon
          size={14}
          className="shrink-0 text-fg-muted"
          aria-label={owner}
          data-terminal-owner={session.owner}
        />
      ),
    };
  });

  const frameClass = split
    ? `rounded-lg border bg-surface ${focused ? "border-brand-500/50" : "border-line"}`
    : "";

  return (
    <div
      {...{ [TERMINAL_GROUP_ATTR]: groupId }}
      onMouseDownCapture={() => focusGroup(groupId)}
      className={`relative flex h-full w-full min-h-0 min-w-0 flex-col overflow-hidden ${frameClass}`}
    >
      <WorkspaceTabBar
        tabs={tabs}
        tabBarId={terminalTabBarId(groupId)}
        onSelect={selectShell}
        onClose={closeShell}
        onTabBarDrop={(dragId, barId, targetId, placement) => {
          const target = groupIdOfTabBar(barId);
          if (!target || targetId === dragId) return;
          moveShell(dragId, target, targetId, placement);
        }}
        onExternalDragMove={onTerminalTabDragMove}
        onExternalDrop={onTerminalTabDrop}
        onExternalDragEnd={onTerminalTabDragEnd}
        onTabContextMenu={(shellId, anchor) => setTabMenu({ shellId, ...anchor })}
        closeTitle={t("file.closeTab")}
        rightActions={
          <>
            <button
              type="button"
              onClick={() => active && onOpenHistory(active.shell_id)}
              className={ICON_BUTTON_CLASS}
              title={t("terminal.history.title")}
              aria-label={t("terminal.history.title")}
              disabled={!active}
            >
              <History size={15} />
            </button>
            <NewTerminalMenu
              onCreate={(memberWorkspaceUuid) => {
                focusGroup(groupId);
                void createTerminal(undefined, undefined, memberWorkspaceUuid);
              }}
            />
            {/* 拆块时 X 只合并当前块；只剩一块时 X 收起整个终端区（与布局开关联动）。 */}
            {split ? (
              <button
                type="button"
                onClick={() => mergeGroup(groupId)}
                className={ICON_BUTTON_CLASS}
                title={t("terminal.split.merge")}
                aria-label={t("terminal.split.merge")}
              >
                <X size={15} />
              </button>
            ) : (
              <PaneHideButton pane="terminal" className={ICON_BUTTON_CLASS} iconSize={15} />
            )}
          </>
        }
      />
      <TerminalTabContextMenu
        menu={tabMenu}
        groupId={groupId}
        sessions={groupSessions}
        split={split}
        onCloseShell={closeShell}
        onOpenHistory={onOpenHistory}
        onClose={() => setTabMenu(null)}
      />
      <FocusTerminalGrantBanner shellId={active?.shell_id ?? null} />
      <div ref={bodyRef} className="min-h-0 flex-1">
        {groupSessions.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-fg-muted">
            <SquareTerminal size={24} />
            <span className="text-body">{tw("terminal.empty")}</span>
            <button
              type="button"
              onClick={() => void createTerminal()}
              className="rounded-md bg-brand-500 px-3 py-1.5 text-body text-on-accent hover:bg-brand-600"
            >
              {tw("terminal.create")}
            </button>
          </div>
        ) : (
          groupSessions.map((session) => (
            <div
              key={session.shell_id}
              className={active?.shell_id === session.shell_id ? "h-full min-h-0" : "hidden"}
              aria-hidden={active?.shell_id !== session.shell_id}
            >
              <TerminalTabBody
                shellId={session.shell_id}
                active={active?.shell_id === session.shell_id}
              />
            </div>
          ))
        )}
      </div>
      <PaneDropOverlay edge={dropEdge} />
    </div>
  );
}
