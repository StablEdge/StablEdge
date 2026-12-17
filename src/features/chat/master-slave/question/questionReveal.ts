/**
 * 问题卡上的跳转：「↩ 出处」回到提出问题的那一轮，「已回传」跳到送达的那条用户段。
 * 切到目标对话 → 按 seqNo 补页 → 按段 id / turnId 找到段 → 交给对话内搜索同一套定位高亮。
 * 找不到（被删除、撤回或不在已加载范围）时返回 false，由卡片展开摘录并标「原文已不可定位」。
 */
import type { ChatSegment } from "../../../../entities/chat/types";
import { logger } from "../../../../platform/log";
import { useChatStore } from "../../../../stores/chatStore";
import { useConversationFindStore } from "../../../conversation-find/conversationFindStore";
import { openPeerThread } from "../../../peer-inbox/peerMessages";

export interface RevealTarget {
  threadId: string;
  segmentId?: string | null;
  turnId?: string | null;
  seqNo?: number | null;
}

function loadedSegments(threadId: string): ChatSegment[] {
  const state = useChatStore.getState();
  return [
    ...(state.segmentsByThread[threadId] ?? []),
    ...(state.renderPagesByThread?.[threadId]?.segments ?? []),
  ];
}

/** 在已加载的段里找目标：段 id 命中且（有 turnId 时）同轮，否则退到该轮任意一段。 */
export function findRevealSegment(
  segments: readonly ChatSegment[],
  target: RevealTarget,
): ChatSegment | null {
  const sameTurn = (segment: ChatSegment) => !target.turnId || segment.turnId === target.turnId;
  const exact = target.segmentId
    ? segments.find((segment) => segment.id === target.segmentId && sameTurn(segment))
    : undefined;
  if (exact) return exact;
  if (!target.turnId) return null;
  return segments.find((segment) => segment.turnId === target.turnId) ?? null;
}

export async function revealInThread(target: RevealTarget): Promise<boolean> {
  try {
    await openPeerThread(target.threadId);
    if (target.seqNo !== null && target.seqNo !== undefined) {
      await useChatStore.getState().loadMessagesAround(target.threadId, target.seqNo);
    }
  } catch (error) {
    logger.warn("question reveal load failed:", error);
  }
  const segment = findRevealSegment(loadedSegments(target.threadId), target);
  if (!segment) return false;
  useConversationFindStore.getState().requestReveal(target.threadId, segment.id);
  return true;
}
