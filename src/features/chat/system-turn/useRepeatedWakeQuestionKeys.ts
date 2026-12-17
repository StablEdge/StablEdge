import { useMemo } from "react";
import { useChatStore } from "../../../stores/chatStore";
import { repeatedWakeQuestionKeys, splitWakeQuestionKeys } from "./repeatedWakeQuestions";

/**
 * 本条唤醒轮里已在轮中送达过的提问（`wakeEntryKey`）；原位提示条与吸顶精简条共用同一份省略。
 * 渲染页只水合了一页时先查渲染页，再查完整段列表。
 */
export function useRepeatedWakeQuestionKeys(
  threadId: string | null | undefined,
  segmentId?: string,
): ReadonlySet<string> {
  const joined = useChatStore((state) => {
    if (!threadId || !segmentId) return "";
    const page = state.renderPagesByThread?.[threadId]?.segments;
    const inPage = page?.some((segment) => segment.id === segmentId);
    return repeatedWakeQuestionKeys(inPage ? page : state.segmentsByThread?.[threadId], segmentId);
  });
  return useMemo(() => splitWakeQuestionKeys(joined), [joined]);
}
