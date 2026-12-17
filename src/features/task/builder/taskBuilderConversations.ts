import type { ChatSegment } from "../../../entities/chat/types";

let navigationRevision = 0;

export const beginTaskBuilderNavigation = (): number => {
  navigationRevision += 1;
  return navigationRevision;
};

export const isCurrentTaskBuilderNavigation = (revision: number): boolean =>
  revision === navigationRevision;

export interface TaskBuilderConversation {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
}

export const conversationIds = (items: TaskBuilderConversation[]): string[] =>
  items.map((item) => item.id);

export const openTabsForTask = (
  openByTask: Record<string, string[]>,
  conversations: TaskBuilderConversation[],
  taskId: string,
): string[] => {
  const known = new Set(conversationIds(conversations));
  const stored = openByTask[taskId];
  return (stored ?? conversationIds(conversations)).filter((id) => known.has(id));
};

export const withOpenTab = (ids: string[], threadId: string): string[] =>
  ids.includes(threadId) ? ids : [...ids, threadId];

interface TaskBuilderAttentionState {
  conversationsByTask: Record<string, TaskBuilderConversation[]>;
  openTabIdsByTask: Record<string, string[]>;
  activeThreadByTask: Record<string, string>;
}

export function taskBuilderAttentionPatch(
  state: TaskBuilderAttentionState,
  taskId: string,
  threadId: string,
  segments: ChatSegment[],
) {
  const conversations = state.conversationsByTask[taskId] ?? [];
  if (!conversations.some((conversation) => conversation.id === threadId)) return null;

  return {
    open: true,
    activeTaskId: taskId,
    hydratedTaskId: taskId,
    threadId,
    segments,
    activeThreadByTask: {
      ...state.activeThreadByTask,
      [taskId]: threadId,
    },
    openTabIdsByTask: {
      ...state.openTabIdsByTask,
      [taskId]: withOpenTab(
        openTabsForTask(state.openTabIdsByTask, conversations, taskId),
        threadId,
      ),
    },
  };
}

interface CurrentStreamAttentionState {
  streamId: string | null;
  focusStreamAttention: (taskId: string, threadId: string, segments: ChatSegment[]) => void;
}

export function requestTaskBuilderStreamAttention(
  state: CurrentStreamAttentionState,
  expectedStreamId: string,
  taskId: string,
  threadId: string,
  segments: ChatSegment[],
): void {
  if (state.streamId !== expectedStreamId) return;
  state.focusStreamAttention(taskId, threadId, segments);
}
