import { useCallback } from "react";
import { useChatStore, type StoredPlan, type UiChatMode } from "../../../stores/chatStore";
import { buildRevisePlanContext } from "../../../stores/planHelpers";
import type { RevisePlanHandler } from "../../../entities/chat/types";

interface ThreadPlanActionsOptions {
  threadId: string | null;
  /** 切档位（可能弹「放弃进行中的复杂任务」确认）；返回 false 表示用户取消。 */
  setChatMode: (mode: UiChatMode) => Promise<boolean>;
  /** 最近一次被打断、可续跑的复杂任务方案；没有时为 null。 */
  interruptedHarness: StoredPlan | null;
  selectedModelKey: string;
  enableThinking: boolean;
  selectedEffort: string | null;
}

/** 方案卡与复杂任务续跑卡上的操作（从 ChatThreadView 拆出）：执行、卡内修改、续跑、放弃。 */
export function useThreadPlanActions({
  threadId,
  setChatMode,
  interruptedHarness,
  selectedModelKey,
  enableThinking,
  selectedEffort,
}: ThreadPlanActionsOptions) {
  const sendMessage = useChatStore((s) => s.sendMessage);
  const executePlan = useChatStore((s) => s.executePlan);
  const abandonHarness = useChatStore((s) => s.abandonHarness);

  const handleExecutePlan = useCallback(
    async (turnId: string, plan: StoredPlan, answeredQuestions?: Record<string, string>) => {
      if (await setChatMode("agent")) {
        executePlan(turnId, plan, answeredQuestions, threadId);
      }
    },
    [executePlan, setChatMode, threadId],
  );

  // 卡内修改：修改要求直接作为 plan 请求发出，旧方案经 plan_context（intent=revise）带上。
  const handleRevisePlan = useCallback<RevisePlanHandler>(
    async (plan, instruction, answeredQuestions) => {
      if (!threadId || !(await setChatMode("plan"))) return;
      sendMessage({
        threadId,
        content: instruction,
        modelKey: selectedModelKey,
        chatMode: "plan",
        enableThinking,
        reasoningEffort: selectedEffort ?? undefined,
        planContext: buildRevisePlanContext(plan, answeredQuestions),
      });
    },
    [enableThinking, selectedEffort, selectedModelKey, sendMessage, setChatMode, threadId],
  );

  const handleResumeHarness = useCallback(() => {
    if (!threadId || !interruptedHarness?.harnessResume) return;
    sendMessage({
      threadId,
      content: "",
      modelKey: selectedModelKey,
      chatMode: "complex",
      enableThinking,
      reasoningEffort: selectedEffort ?? undefined,
      harnessResume: interruptedHarness.harnessResume,
    });
  }, [enableThinking, interruptedHarness, selectedEffort, selectedModelKey, sendMessage, threadId]);

  const handleAbandonHarness = useCallback(() => {
    if (!threadId || !interruptedHarness) return;
    void abandonHarness(threadId, interruptedHarness);
  }, [abandonHarness, interruptedHarness, threadId]);

  return { handleExecutePlan, handleRevisePlan, handleResumeHarness, handleAbandonHarness };
}
