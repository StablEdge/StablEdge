import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Bot, Columns2, History, Plus, Search, X } from "../../shared/ui/icons";
import { useThreadWorktreeStore } from "../../features/thread-worktree/threadWorktreeStore";
import { useChatStore } from "../../stores/chatStore";
import { DEFAULT_CHAT_MODE } from "../../stores/chatState";
import { parseNoToolUseKey, resolveTabModeIcon, selectNoToolUseKey } from "./tabModeIcon";
import { CHAT_GROUPS_MAX } from "../../stores/chatActions/chatGroupActions";
import { ConversationHistoryMenu } from "./ConversationHistoryMenu";
import { ConversationTabContextMenu } from "./ConversationTabContextMenu";
import { WorkspaceTabBar, type WorkspaceTabItem } from "../../shared/ui/WorkspaceTabBar";
import { resolveThreadDisplayTitle } from "../../stores/chatActions/threadTitle";
import { useConversationFindStore } from "../../features/conversation-find";
import { getModKeyLabel } from "../../i18n/modKey";
import { useBackgroundSubagentStore } from "../../features/background-subagents/backgroundSubagentStore";
import { isSubagentTabRunning } from "../../features/background-subagents/subagentRunning";
import {
  interventionKey,
  parseInterventionKey,
  pendingInterventionOf,
} from "../../features/chat/intervention/pendingIntervention";
import { InterventionTabIcon } from "../../features/chat/intervention/InterventionTabIcon";
import { useUntimedSettingsKey } from "../../features/chat/decision-card/approvalOverdue";
import { FoldedTabStack } from "../../features/chat/tab-fold/FoldedTabStack";
import { installTabFoldSync } from "../../features/chat/tab-fold/tabFoldActions";
import { conversationTabDragProps } from "../../features/chat/tab-drag/conversationTabDragProps";
import { useMasterSlaveTabs } from "../../features/chat/master-slave/useMasterSlaveTabs";
import { NetworkIcon } from "../../features/chat/master-slave/NetworkIcon";
import { ConversationTabIcon } from "./ConversationTabIcon";
import { MergeHintBar } from "../../features/chat/master-slave/MergeHintBar";
import { MasterSlaveDialogs } from "../../features/chat/master-slave/MasterSlaveDialogs";
import { PinnedTabMark } from "../../features/chat/tab-pin/PinnedTabMark";
import "../../features/chat/tab-pin/tabPinUnits";
import { isOwnPinned } from "../../stores/chatActions/tabPinOrder";

const INTERVENTION_ENTRY_SEPARATOR = "\n";
const INTERVENTION_ID_SEPARATOR = "\t";

const ICON_BUTTON_CLASS =
  "flex h-7 w-7 items-center justify-center rounded text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg-secondary disabled:opacity-40";

/**
 * 对话区一栏的顶部标签条：展示该栏「已打开」的会话标签，点击切换会话，关闭仅从标签条
 * 移除（不删除会话——侧边栏仍可见、仍可再次打开）。标签不按项目过滤：不同项目的对话
 * 可以并排开着，切到哪条，文件工作区就跟到它所属的项目。视觉与右侧富编辑器的文件标签
 * （`EditorTabs`）对齐。右侧固定搜索、历史、向右拆分、新建，多栏时再加关闭此栏；
 * 有收起的对话时搜索左边多一摘叠起来的标签，点它展开回标签栏。
 *
 * 外层按下事件会先聚焦本栏；点标签 / 历史仍显式带 groupId 走 selectTabInGroup，不靠焦点。
 */
export function ConversationTabs({
  groupId,
  tabIds,
  activeId,
  groupCount,
}: {
  groupId: string;
  tabIds: string[];
  activeId: string | null;
  groupCount: number;
}) {
  const { t } = useTranslation("chat");
  const { t: tw } = useTranslation("workspace");
  const threads = useChatStore((s) => s.threads);
  const subagentTabs = useChatStore((s) => s.subagentTabs);
  const modeByThread = useChatStore((s) => s.modeByThread);
  const streamingByThread = useChatStore((s) => s.streamingByThread);
  const completedUnreadThreadIds = useChatStore((s) => s.completedUnreadThreadIds);
  const interruptedThreadIds = useChatStore((s) => s.interruptedThreadIds);
  const pinnedTabIds = useChatStore((s) => s.pinnedTabIds);
  const worktreeByThread = useThreadWorktreeStore((s) => s.byThread);
  const polledByThread = useBackgroundSubagentStore((s) => s.byThread);
  // 拼成字符串比较：流式 token 每次都换 segments 引用，不能让整条标签栏跟着重渲。
  const runningSubagentKey = useChatStore((s) =>
    tabIds
      .filter((id) => {
        const tab = s.subagentTabs[id];
        return (
          tab &&
          isSubagentTabRunning(
            tab,
            s.segmentsByThread[tab.parentThreadId],
            polledByThread[tab.parentThreadId]?.running,
          )
        );
      })
      .join("\n"),
  );
  const runningSubagents = new Set(runningSubagentKey ? runningSubagentKey.split("\n") : []);
  // 限时设置读到或变了就重渲，下面重判确认卡是否已过截止时间。
  useUntimedSettingsKey();
  // 同样拼成字符串：只有某个标签的待介入状态变了才重渲。
  const interventionsKey = useChatStore((s) =>
    tabIds
      .map((id) => {
        const key = interventionKey(pendingInterventionOf(s.segmentsByThread[id]));
        return key ? `${id}${INTERVENTION_ID_SEPARATOR}${key}` : "";
      })
      .filter(Boolean)
      .join(INTERVENTION_ENTRY_SEPARATOR),
  );
  const interventions = new Map(
    (interventionsKey ? interventionsKey.split(INTERVENTION_ENTRY_SEPARATOR) : []).map((entry) => {
      const index = entry.indexOf(INTERVENTION_ID_SEPARATOR);
      return [entry.slice(0, index), parseInterventionKey(entry.slice(index + 1))] as const;
    }),
  );
  // 同样拼成字符串：Agent Lite / Complex 没用过工具的对话显示气泡图标。
  const noToolUseKey = useChatStore((s) => selectNoToolUseKey(s, tabIds));
  const noToolUse = parseNoToolUseKey(noToolUseKey);
  const selectTabInGroup = useChatStore((s) => s.selectTabInGroup);
  const closeTabInGroup = useChatStore((s) => s.closeTabInGroup);
  const reorderTab = useChatStore((s) => s.reorderTab);
  const createThread = useChatStore((s) => s.createThread);
  const splitChatGroup = useChatStore((s) => s.splitChatGroup);
  const closeChatGroup = useChatStore((s) => s.closeChatGroup);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [tabMenu, setTabMenu] = useState<{ tabId: string; x: number; y: number } | null>(null);
  useEffect(() => installTabFoldSync(), []);

  // 历史 / 新建以本栏当前对话所属项目为准（null=全局对话）。
  const activeThread = threads.find((t) => t.id === activeId);
  const activeSubagent = activeId ? subagentTabs[activeId] : undefined;
  const activeWorkspaceUuid = activeThread?.workspaceUuid ?? activeSubagent?.workspaceUuid ?? null;

  /** 标签图标位；主对话由 useMasterSlaveTabs 按胶囊布局认出后以 master=true 重算。 */
  const iconOf = (id: string, master = false): ReactNode => {
    const subagent = subagentTabs[id];
    const intervention = interventions.get(id);
    const icon = intervention ? (
      <InterventionTabIcon intervention={intervention} />
    ) : subagent ? (
      <Bot
        size={13}
        data-testid="subagent-tab-icon"
        data-running={runningSubagents.has(id) || undefined}
        className={`shrink-0 text-fg-muted ${runningSubagents.has(id) ? "sd-bot-working" : ""}`}
      />
    ) : (
      <ConversationTabIcon
        icon={
          master
            ? NetworkIcon
            : resolveTabModeIcon(modeByThread[id] ?? DEFAULT_CHAT_MODE, !noToolUse.has(id))
        }
        running={Boolean(streamingByThread[id])}
        unread={completedUnreadThreadIds.includes(id)}
        interrupted={(interruptedThreadIds ?? []).includes(id)}
        worktree={worktreeByThread[id]?.branch}
      />
    );
    return isOwnPinned(pinnedTabIds, tabIds, id) ? <PinnedTabMark>{icon}</PinnedTabMark> : icon;
  };
  const tabItems: WorkspaceTabItem[] = tabIds.flatMap((id) => {
    const thread = threads.find((item) => item.id === id);
    const subagent = subagentTabs[id];
    if (!thread && !subagent) return [];
    return [
      {
        id,
        title: resolveThreadDisplayTitle(thread?.title ?? subagent?.title ?? ""),
        active: id === activeId,
        icon: iconOf(id),
      },
    ];
  });
  const masterSlave = useMasterSlaveTabs({
    groupId,
    tabIds,
    activeId,
    tabItems,
    reorderTab,
    closeTabInGroup,
    masterIconOf: (id) => iconOf(id, true),
  });

  return (
    <div className="min-w-0">
      <WorkspaceTabBar
        tabs={masterSlave.tabs}
        onSelect={(id) => selectTabInGroup(groupId, id)}
        onClose={masterSlave.onClose}
        merge={masterSlave.merge}
        tabRunWrapper={masterSlave.tabRunWrapper}
        {...conversationTabDragProps({
          groupId,
          reorderInPlace: masterSlave.onReorder,
          // 标签组下拉里拖出的协作对话可能还没开成标签：标题按对话列表取。
          titleOf: (id) =>
            tabItems.find((tab) => tab.id === id)?.title ??
            resolveThreadDisplayTitle(threads.find((thread) => thread.id === id)?.title ?? ""),
        })}
        onTabContextMenu={(tabId, anchor) => setTabMenu({ tabId, ...anchor })}
        closeTitle={t("tabs.closeTab")}
        rightActions={
          <>
            <FoldedTabStack groupId={groupId} />
            <button
              type="button"
              onClick={() => {
                if (activeId) useConversationFindStore.getState().open(activeId);
              }}
              disabled={!activeId}
              className={ICON_BUTTON_CLASS}
              title={`${tw("find.open")} (${getModKeyLabel()}+F)`}
              aria-label={tw("find.open")}
            >
              <Search size={15} />
            </button>
            <button
              type="button"
              onClick={() => setHistoryOpen((v) => !v)}
              className={ICON_BUTTON_CLASS}
              title={t("tabs.history")}
              aria-label={t("tabs.history")}
            >
              <History size={15} />
            </button>
            <button
              type="button"
              onClick={() => splitChatGroup()}
              disabled={groupCount >= CHAT_GROUPS_MAX}
              className={ICON_BUTTON_CLASS}
              title={t("tabs.splitRight")}
              aria-label={t("tabs.splitRight")}
              data-testid="chat-group-split"
            >
              <Columns2 size={15} />
            </button>
            {groupCount > 1 ? (
              <button
                type="button"
                onClick={() => closeChatGroup(groupId)}
                className={ICON_BUTTON_CLASS}
                title={t("tabs.closeGroup")}
                aria-label={t("tabs.closeGroup")}
                data-testid="chat-group-close"
              >
                <X size={15} />
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => createThread(activeWorkspaceUuid)}
              className="flex h-7 w-7 items-center justify-center rounded bg-brand text-on-accent shadow-sm transition-colors hover:bg-brand-active"
              title={t("tabs.newThread")}
              aria-label={t("tabs.newThread")}
            >
              <Plus size={15} />
            </button>
            {historyOpen && (
              <ConversationHistoryMenu
                threads={threads}
                activeThreadId={activeId}
                workspaceUuid={activeWorkspaceUuid}
                onSelect={(id) => selectTabInGroup(groupId, id)}
                onClose={() => setHistoryOpen(false)}
              />
            )}
          </>
        }
      />
      <ConversationTabContextMenu
        menu={tabMenu}
        groupId={groupId}
        tabIds={tabIds}
        groupCount={groupCount}
        onClose={() => setTabMenu(null)}
      />
      <MergeHintBar hover={masterSlave.mergeHover} masterId={masterSlave.mergeMasterId} />
      <MasterSlaveDialogs ownerId={groupId} />
    </div>
  );
}
