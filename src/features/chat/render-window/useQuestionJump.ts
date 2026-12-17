/**
 * 右侧问题导航的跳转编排：
 * - 目标已在渲染页 → 已挂载，`useQuestionNav` 直接滚动定位，这里无事可做；
 * - 目标不在渲染页 → `loadMessagesAround` 连续补页到该 seqNo，挂载后由
 *   `useQuestionNav` 的 pending 逻辑完成定位。
 */
import { useCallback, useRef } from "react";
import type { UserQuestionAnchor } from "../../../components/Chat/useQuestionNav";
import { logger } from "../../../platform/log";
import { useChatStore, type RenderTurn } from "../../../stores/chatStore";
import { chatTrace } from "./trace";

/** 最后一个 user turn 的 id；用于把新发送的气泡置顶。 */
export function lastUserTurnId(turns: RenderTurn[]): string | null {
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    if (turns[index].role === "user") return turns[index].turnId;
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
      if (inPage || !threadId || question.seqNo === undefined) return;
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
