/**
 * 右侧问题导航的跳转编排：
 * - 目标已在渲染页 → 已挂载，`useQuestionNav` 直接滚动定位，这里无事可做；
 * - 目标不在渲染页 → 用 Host 段 id 载入独立邻域，不把到该轮之间的几万段都拉回。
 *   缺 id 的旧索引仍连续补页。
 */
import { useCallback, useRef } from "react";
import type { UserQuestionAnchor } from "../../../components/Chat/useQuestionNav";
import { logger } from "../../../platform/log";
import { useConversationFindStore } from "../../conversation-find/conversationFindStore";
import { useChatStore, type RenderTurn } from "../../../stores/chatStore";
import { sendAnchorId } from "../system-turn/systemTurn";
import { chatTrace } from "./trace";

/** 只看最新轮；系统送达时不能回退去置顶历史里最后一个本人的问题。 */
export function lastUserTurnId(turns: RenderTurn[]): string | null {
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    if (turns[index].role === "user") return sendAnchorId(turns[index]);
  }
  return null;
}

export function useQuestionJump(threadId: string | null, turns: RenderTurn[]) {
  const loadMessagesAround = useChatStore((s) => s.loadMessagesAround);
  const turnsRef = useRef(turns);
  turnsRef.current = turns;

  return useCallback(
    (question: UserQuestionAnchor | null) => {
      if (!question) return;
      const inPage = turnsRef.current.some((turn) => turn.turnId === question.turnId);
      chatTrace("nav.focus", { turnId: question.turnId, seqNo: question.seqNo, inPage });
      if (inPage || !threadId) return;
      if (question.segmentId) {
        useConversationFindStore.getState().requestReveal(threadId, question.segmentId);
        return;
      }
      if (question.seqNo === undefined) return;
      void loadMessagesAround(threadId, question.seqNo).catch((error) => {
        logger.warn("[chat] failed to load question page", {
          threadId,
          turnId: question.turnId,
          error: String(error),
        });
      });
    },
    [loadMessagesAround, threadId],
  );
}
