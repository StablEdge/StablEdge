import { useTranslation } from "react-i18next";
import { Columns2, Copy, GitBranch, Pin, PinOff, Split, X } from "../../shared/ui/icons";
import "../../features/chat/tab-pin/tabPinUnits";
import { canTogglePin, isOwnPinned } from "../../stores/chatActions/tabPinOrder";
import { tabFoldMenuEntries } from "../../features/chat/tab-fold/tabFoldMenuEntries";
import { masterSlaveMenuEntries } from "../../features/chat/master-slave/masterSlaveMenuEntries";
import { useChatStore } from "../../stores/chatStore";
import { CHAT_GROUPS_MAX } from "../../stores/chatActions/chatGroupActions";
import { canOfferThreadFork, lastAssistantTurnId } from "../../stores/chatActions/threadForkAction";
import { resolveThreadDisplayTitle } from "../../stores/chatActions/threadTitle";
import { copyTextToClipboard } from "../Layout/projectFiles/fileActions";
import {
  TabContextMenu,
  type TabMenuAnchor,
  type TabMenuEntry,
} from "../../shared/ui/TabContextMenu";

/** 对话区标签右键菜单：关闭类与编辑区一致；关闭只把标签移出本栏，不删除对话。 */
export function ConversationTabContextMenu({
  menu,
  groupId,
  tabIds,
  groupCount,
  onClose,
}: {
  menu: (TabMenuAnchor & { tabId: string }) | null;
  groupId: string;
  tabIds: string[];
  groupCount: number;
  onClose: () => void;
}) {
  const { t } = useTranslation("workspace");
  const { t: tc } = useTranslation("chat");
  const thread = useChatStore((s) =>
    menu ? s.threads.find((item) => item.id === menu.tabId) : undefined,
  );
  const subagentTitle = useChatStore((s) => (menu ? s.subagentTabs[menu.tabId]?.title : undefined));
  const pinnedTabIds = useChatStore((s) => s.pinnedTabIds);
  if (!menu || !tabIds.includes(menu.tabId)) return null;

  const tabId = menu.tabId;
  const chat = useChatStore.getState();
  const closeIds = (ids: string[]) => {
    for (const id of ids) useChatStore.getState().closeTabInGroup(groupId, id);
  };
  const index = tabIds.indexOf(tabId);
  const others = tabIds.filter((id) => id !== tabId);
  const toRight = tabIds.slice(index + 1);
  const title = resolveThreadDisplayTitle(thread?.title ?? subagentTitle ?? "");
  const forkAnchor = thread
    ? lastAssistantTurnId(
        chat.segmentsByThread[thread.id] ?? chat.renderPagesByThread[thread.id]?.segments ?? [],
        chat.streamingByThread[thread.id]?.turnId,
      )
    : null;

  const tabPinned = isOwnPinned(pinnedTabIds, tabIds, tabId);
  const entries: TabMenuEntry[] = [
    {
      key: "pinTab",
      label: tabPinned ? tc("tabMenu.unpin") : tc("tabMenu.pin"),
      icon: tabPinned ? <PinOff size={14} /> : <Pin size={14} />,
      disabled: !canTogglePin(tabId, tabIds),
      onSelect: () => useChatStore.getState().togglePinTab(groupId, tabId),
    },
    "divider",
    {
      key: "close",
      label: t("tabMenu.close"),
      icon: <X size={14} />,
      hint: t("tabMenu.middleClick"),
      onSelect: () => closeIds([tabId]),
    },
    {
      key: "closeOthers",
      label: t("tabMenu.closeOthers"),
      disabled: others.length === 0,
      onSelect: () => closeIds(others),
    },
    {
      key: "closeRight",
      label: t("tabMenu.closeRight"),
      disabled: toRight.length === 0,
      onSelect: () => closeIds(toRight),
    },
    {
      key: "closeAll",
      label: t("tabMenu.closeAll"),
      onSelect: () => closeIds([...tabIds]),
    },
    "divider",
    ...tabFoldMenuEntries(chat, groupId, tabId, t),
    "divider",
    {
      key: "copyTitle",
      label: t("tabMenu.copyTitle"),
      icon: <Copy size={14} />,
      disabled: !title,
      onSelect: () => void copyTextToClipboard(title),
    },
    "divider",
    ...(thread
      ? ([
          {
            key: "pin",
            label: thread.isPinned ? t("tabMenu.unpinThread") : t("tabMenu.pinThread"),
            icon: thread.isPinned ? <PinOff size={14} /> : <Pin size={14} />,
            onSelect: () => void chat.toggleThreadPin(thread.id, !thread.isPinned),
          },
          {
            key: "fork",
            label: t("tabMenu.forkThread"),
            icon: <Split size={14} />,
            disabled: !forkAnchor || !canOfferThreadFork(chat, thread.id),
            onSelect: () => {
              if (forkAnchor) void chat.forkThread(thread.id, forkAnchor);
            },
          },
          {
            key: "forkWorktree",
            label: t("tabMenu.forkThreadWorktree"),
            icon: <GitBranch size={14} />,
            disabled: !forkAnchor || !thread.workspaceUuid || !canOfferThreadFork(chat, thread.id),
            onSelect: () => {
              if (forkAnchor) void chat.forkThread(thread.id, forkAnchor, { worktree: true });
            },
          },
          "divider",
          ...masterSlaveMenuEntries(groupId, thread.id, menu, tc),
          "divider",
        ] satisfies TabMenuEntry[])
      : []),
    {
      key: "moveRight",
      label: t("tabMenu.moveToNewGroup"),
      icon: <Columns2 size={14} />,
      disabled: groupCount >= CHAT_GROUPS_MAX || tabIds.length <= 1,
      onSelect: () => {
        useChatStore.getState().focusChatGroup(groupId);
        useChatStore.getState().splitChatGroup(tabId);
      },
    },
  ];

  return (
    <TabContextMenu
      anchor={menu}
      entries={entries}
      onClose={onClose}
      testId="conversation-tab-context-menu"
    />
  );
}
