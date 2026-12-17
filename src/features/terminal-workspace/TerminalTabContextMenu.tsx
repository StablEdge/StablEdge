import { useTranslation } from "react-i18next";
import {
  ArrowDownToLine,
  ArrowLeftToLine,
  ArrowRightToLine,
  ArrowUpToLine,
  Copy,
  History,
  Merge,
  X,
} from "../../shared/ui/icons";
import type { TerminalSessionInfo } from "../../generated/commands";
import { copyTextToClipboard } from "../../components/Layout/projectFiles/fileActions";
import { useTerminalStore } from "../../stores/terminalStore";
import { WORKSPACE_DROP_EDGE, type WorkspaceDropEdge } from "../../stores/workspaceLayoutTree";
import {
  TabContextMenu,
  type TabMenuAnchor,
  type TabMenuEntry,
} from "../../shared/ui/TabContextMenu";
import { canSplitMore, useTerminalSplitStore } from "./terminalSplitStore";

/** 终端标签右键菜单：对齐编辑区标签菜单的关闭 / 拆分分组，外加终端特有的工作目录与历史。 */
export function TerminalTabContextMenu({
  menu,
  groupId,
  sessions,
  split,
  onCloseShell,
  onOpenHistory,
  onClose,
}: {
  menu: (TabMenuAnchor & { shellId: string }) | null;
  groupId: string;
  /** 当前块内可见的会话，顺序与标签栏一致。 */
  sessions: TerminalSessionInfo[];
  split: boolean;
  onCloseShell: (shellId: string) => void;
  onOpenHistory: (shellId: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation("workspace");
  const { t: te } = useTranslation("editor");
  const tree = useTerminalSplitStore((state) => state.tree);
  const index = menu ? sessions.findIndex((s) => s.shell_id === menu.shellId) : -1;
  if (!menu || index < 0) return null;

  const session = sessions[index];
  const { kill } = useTerminalStore.getState();
  const splitStore = useTerminalSplitStore.getState();
  const ids = sessions.map((s) => s.shell_id);
  const others = ids.filter((id) => id !== session.shell_id);
  const toRight = ids.slice(index + 1);
  // 块里只有这一个会话时，拿它在自己身上切块等于什么都没变（见 splitWithShell）。
  const canSplit = canSplitMore(tree) && ids.length > 1;
  const closeMany = (targets: string[]) => {
    void Promise.all(targets.map((id) => kill(id))).then(() =>
      splitStore.select(groupId, session.shell_id),
    );
  };
  const splitTo = (edge: WorkspaceDropEdge) =>
    splitStore.splitWithShell(session.shell_id, groupId, edge);

  const entries: TabMenuEntry[] = [
    {
      key: "close",
      label: t("tabMenu.close"),
      icon: <X size={14} />,
      hint: t("tabMenu.middleClick"),
      onSelect: () => onCloseShell(session.shell_id),
    },
    {
      key: "closeOthers",
      label: t("tabMenu.closeOthers"),
      disabled: others.length === 0,
      onSelect: () => closeMany(others),
    },
    {
      key: "closeRight",
      label: t("tabMenu.closeRight"),
      disabled: toRight.length === 0,
      onSelect: () => closeMany(toRight),
    },
    {
      key: "closeAll",
      label: t("tabMenu.closeAll"),
      onSelect: () => void Promise.all(ids.map((id) => kill(id))),
    },
    "divider",
    {
      key: "copyCwd",
      label: te("terminal.menu.copyCwd"),
      icon: <Copy size={14} />,
      disabled: !session.cwd,
      onSelect: () => void copyTextToClipboard(session.cwd),
    },
    {
      key: "history",
      label: te("terminal.history.title"),
      icon: <History size={14} />,
      onSelect: () => onOpenHistory(session.shell_id),
    },
    "divider",
    {
      key: "splitUp",
      label: t("tabMenu.splitUp"),
      icon: <ArrowUpToLine size={14} />,
      disabled: !canSplit,
      onSelect: () => splitTo(WORKSPACE_DROP_EDGE.TOP),
    },
    {
      key: "splitDown",
      label: t("tabMenu.splitDown"),
      icon: <ArrowDownToLine size={14} />,
      disabled: !canSplit,
      onSelect: () => splitTo(WORKSPACE_DROP_EDGE.BOTTOM),
    },
    {
      key: "splitLeft",
      label: t("tabMenu.splitLeft"),
      icon: <ArrowLeftToLine size={14} />,
      disabled: !canSplit,
      onSelect: () => splitTo(WORKSPACE_DROP_EDGE.LEFT),
    },
    {
      key: "splitRight",
      label: t("tabMenu.splitRight"),
      icon: <ArrowRightToLine size={14} />,
      disabled: !canSplit,
      onSelect: () => splitTo(WORKSPACE_DROP_EDGE.RIGHT),
    },
    ...(split
      ? ([
          {
            key: "merge",
            label: te("terminal.split.merge"),
            icon: <Merge size={14} />,
            onSelect: () => splitStore.mergeGroup(groupId),
          },
        ] satisfies TabMenuEntry[])
      : []),
  ];

  return (
    <TabContextMenu
      anchor={menu}
      entries={entries}
      onClose={onClose}
      testId="terminal-tab-context-menu"
    />
  );
}
