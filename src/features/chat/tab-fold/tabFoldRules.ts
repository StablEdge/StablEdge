/**
 * 哪些对话标签可以收起：只收没在忙、也不需要用户看的普通对话。
 * 当前对话、进行中 / 待处理（审批、提问）、完成后未读、后台子代理或终端还在跑的对话，
 * 以及子代理标签都留在标签栏。
 */
import type { ChatState } from "../../../stores/chatState";
import { chatGroupActiveId, chatGroupTabs } from "../../../stores/chatActions/chatGroupActions";
import { pendingInterventionOf } from "../intervention/pendingIntervention";
import {
  BACKGROUND_WORK,
  backgroundWorkOf,
  readBackgroundSources,
  type BackgroundSources,
} from "./tabFoldBackground";

export const FOLD_BLOCK_REASON = {
  ACTIVE: "active",
  RUNNING: "running",
  INTERVENTION: "intervention",
  UNREAD: "unread",
  BACKGROUND: "background",
  BACKGROUND_SUBAGENT: "backgroundSubagent",
  BACKGROUND_TERMINAL: "backgroundTerminal",
} as const;

export type FoldBlockReason = (typeof FOLD_BLOCK_REASON)[keyof typeof FOLD_BLOCK_REASON];

/** 对话正在忙或在等用户：收纳里的这种对话要自动回到标签栏。 */
export function threadNeedsTab(state: ChatState, id: string): boolean {
  return (
    Boolean(state.streamingByThread[id]) ||
    Boolean(state.modeTransitioningByThread?.[id]) ||
    pendingInterventionOf(segmentsForIntervention(state, id)) !== null
  );
}

/** 没水合的对话只有渲染页：待答卡片也要从里面读，不然会被当成空闲。 */
function segmentsForIntervention(state: ChatState, id: string) {
  return state.segmentsByThread[id] ?? state.renderPagesByThread?.[id]?.segments;
}

/** 不能收起时给出原因；可以收起返回 null。 */
export function foldBlockReason(
  state: ChatState,
  groupId: string,
  id: string,
  sources: BackgroundSources = readBackgroundSources(),
): FoldBlockReason | null {
  if (id === chatGroupActiveId(state, groupId)) return FOLD_BLOCK_REASON.ACTIVE;
  if (state.subagentTabs[id] || !state.threads.some((thread) => thread.id === id)) {
    return FOLD_BLOCK_REASON.BACKGROUND;
  }
  if (pendingInterventionOf(segmentsForIntervention(state, id)) !== null) {
    return FOLD_BLOCK_REASON.INTERVENTION;
  }
  if (threadNeedsTab(state, id)) return FOLD_BLOCK_REASON.RUNNING;
  const background = backgroundWorkOf(state, id, sources);
  if (background === BACKGROUND_WORK.TERMINAL) return FOLD_BLOCK_REASON.BACKGROUND_TERMINAL;
  if (background === BACKGROUND_WORK.SUBAGENT) return FOLD_BLOCK_REASON.BACKGROUND_SUBAGENT;
  if (state.completedUnreadThreadIds.includes(id)) return FOLD_BLOCK_REASON.UNREAD;
  return null;
}

/** 本栏里「折叠空闲对话」会收起的标签。 */
export function idleFoldableIds(state: ChatState, groupId: string): string[] {
  const sources = readBackgroundSources();
  return chatGroupTabs(state, groupId).filter(
    (id) => foldBlockReason(state, groupId, id, sources) === null,
  );
}

/** 任一栏里正开着的对话标签。 */
export function openTabIdsInAnyGroup(state: ChatState): Set<string> {
  const ids = new Set(state.openTabIds);
  for (const group of state.chatGroups ?? []) {
    if (group.id === state.focusedChatGroupId) continue;
    for (const id of group.tabIds) ids.add(id);
  }
  return ids;
}
