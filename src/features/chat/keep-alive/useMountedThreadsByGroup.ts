import { useMemo, useRef } from "react";
import { useChatStore } from "../../../stores/chatStore";
import { useQueuedMessageStore } from "../../../stores/queuedMessageStore";
import { threadComposerPending } from "./threadKeepAlive";
import {
  planThreadMounts,
  type ChatGroupView,
  type ThreadMountCache,
  type ThreadMountPlan,
} from "./threadMountPlan";

/**
 * 流式中、有排队消息、输入框有还没落定的附件的对话不卸载（读的是重算那一刻的快照）。
 * 普通草稿不拦：它在 composerDraftStore 里，重新挂载时还原。
 */
function threadPinned(threadId: string): boolean {
  const { streamingByThread } = useChatStore.getState();
  const { queueByThread } = useQueuedMessageStore.getState();
  return (
    Boolean(streamingByThread[threadId]) ||
    (queueByThread[threadId]?.length ?? 0) > 0 ||
    threadComposerPending(threadId)
  );
}

/**
 * 全部栏的对话视图挂载计划。聚焦栏的标签与当前对话就是 `openTabIds` / `activeThreadId`，
 * 其余栏读 `chatGroups`（与 `chatGroupTabs` / `chatGroupActiveId` 同口径）。
 */
export function useMountedThreadsByGroup(): ThreadMountPlan {
  const groups = useChatStore((s) => s.chatGroups);
  const focusedGroupId = useChatStore((s) => s.focusedChatGroupId);
  const openTabIds = useChatStore((s) => s.openTabIds);
  const activeThreadId = useChatStore((s) => s.activeThreadId);
  const cacheRef = useRef<ThreadMountCache>(new Map());
  return useMemo(() => {
    const views: ChatGroupView[] = groups.map((group) =>
      group.id === focusedGroupId
        ? { groupId: group.id, tabIds: openTabIds, activeId: activeThreadId }
        : { groupId: group.id, tabIds: group.tabIds, activeId: group.activeId },
    );
    return planThreadMounts(views, focusedGroupId, cacheRef.current, threadPinned);
  }, [groups, focusedGroupId, openTabIds, activeThreadId]);
}
