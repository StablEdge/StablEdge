/**
 * 镜像行「定位到卡片」（方案 §6.3）：切到卡片所在对话 → 在已加载的段里按卡片 id 找卡 →
 * 找不到时按宿主补好的 seqNo 补页再找 → 交给对话内搜索同一套定位高亮。
 *
 * - 确认卡：`tool_permission` 段的 `metadata.approvalId` 等于 `via_card_id`；批准后的确认卡
 *   渲染为空，回落到同一次调用的 `tool_call` 段（call_id 从 approvalId 末段解析），再回落到这一轮。
 * - 其他卡：`ask_question` 段的 `metadata.questionId` 等于 `via_card_id`。
 * 都找不到（消息已删除或撤回）返回 false，由行展开摘录提示原卡已不可定位。
 */
import type { ChatSegment } from "../../../../entities/chat/types";
import { logger } from "../../../../platform/log";
import { useChatStore } from "../../../../stores/chatStore";
import { useConversationFindStore } from "../../../conversation-find/conversationFindStore";
import { openPeerThread } from "../../../peer-inbox/peerMessages";
import type { KnownThreadQuestion } from "./questionApi";
import { isConfirmMirror } from "./mirrorModel";
import {
  MIRROR_APPROVAL_ID_SEPARATOR,
  MIRROR_META,
  MIRROR_PERMISSION_APPROVED,
  MIRROR_SEG,
} from "./mirrorConstants";

type MirrorTarget = Pick<
  KnownThreadQuestion,
  | "card_kind"
  | "source_kind"
  | "source_thread_id"
  | "source_turn_id"
  | "source_seq_no"
  | "via_card_id"
>;

function loadedSegments(threadId: string): ChatSegment[] {
  const state = useChatStore.getState();
  return [
    ...(state.segmentsByThread[threadId] ?? []),
    ...(state.renderPagesByThread?.[threadId]?.segments ?? []),
  ];
}

/** approvalId `{thread}:{tool}:{call_id}` 的 call_id；格式不对时返回 null。 */
export function callIdOfApproval(approvalId: string): string | null {
  const index = approvalId.lastIndexOf(MIRROR_APPROVAL_ID_SEPARATOR);
  if (index < 0 || index === approvalId.length - 1) return null;
  return approvalId.slice(index + 1);
}

function findConfirmSegment(
  segments: readonly ChatSegment[],
  target: MirrorTarget,
  cardId: string,
): ChatSegment | null {
  const permission = segments.find(
    (segment) =>
      segment.segType === MIRROR_SEG.PERMISSION &&
      segment.metadata?.[MIRROR_META.APPROVAL_ID] === cardId,
  );
  // 批准后的确认卡不再渲染，DOM 里没有它的节点：改去同一次调用的工具卡。
  if (permission && permission.metadata?.[MIRROR_META.STATUS] !== MIRROR_PERMISSION_APPROVED) {
    return permission;
  }
  const callId = callIdOfApproval(cardId);
  const toolCall = callId
    ? segments.find(
        (segment) => segment.segType === MIRROR_SEG.TOOL_CALL && segment.toolCallId === callId,
      )
    : undefined;
  if (toolCall) return toolCall;
  const turnId = target.source_turn_id;
  if (!turnId) return null;
  return segments.find((segment) => segment.turnId === turnId) ?? null;
}

/** 在已加载的段里找镜像对应的卡；找不到返回 null。 */
export function findMirrorSegment(
  segments: readonly ChatSegment[],
  target: MirrorTarget,
): ChatSegment | null {
  const cardId = target.via_card_id;
  if (!cardId) return null;
  if (isConfirmMirror(target)) return findConfirmSegment(segments, target, cardId);
  return (
    segments.find(
      (segment) =>
        segment.segType === MIRROR_SEG.ASK &&
        segment.metadata?.[MIRROR_META.QUESTION_ID] === cardId,
    ) ?? null
  );
}

/** 定位到镜像对应的卡片；找到并已请求高亮时返回 true。 */
export async function revealMirror(target: MirrorTarget): Promise<boolean> {
  const threadId = target.source_thread_id;
  try {
    await openPeerThread(threadId);
  } catch (error) {
    logger.warn("mirror reveal open failed:", error);
  }
  let segment = findMirrorSegment(loadedSegments(threadId), target);
  if (!segment && target.source_seq_no !== null) {
    try {
      await useChatStore.getState().loadMessagesAround(threadId, target.source_seq_no);
    } catch (error) {
      logger.warn("mirror reveal load failed:", error);
    }
    segment = findMirrorSegment(loadedSegments(threadId), target);
  }
  // 卡片段本身找不到（如旧数据没有 seqNo）：退到入表时记下的那一轮。
  segment ??= target.source_turn_id
    ? (loadedSegments(threadId).find((item) => item.turnId === target.source_turn_id) ?? null)
    : null;
  if (!segment) return false;
  useConversationFindStore.getState().requestReveal(threadId, segment.id);
  return true;
}
