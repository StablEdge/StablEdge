/**
 * 提醒条「上一条 / 下一条 / 查看」的定位：都交给对话内搜索同一套「滚到并高亮」，不另起锚点。
 */
import { useConversationFindStore } from "../../conversation-find/conversationFindStore";
import { questionViaCardId } from "../../../platform/threadQuestionCommands";
import type { KnownThreadQuestion } from "../master-slave/question/questionApi";
import { revealMirror } from "../master-slave/question/mirrorReveal";
import { openQuestionPanel } from "../master-slave/question/questionNavigation";
import { requestQuestionFocus } from "../master-slave/question/questionFocus";
import type { PendingDecision } from "./pendingDecisionModel";

/** 普通问题：有提问卡先定位卡；没有卡或卡已找不到时，打开待确定并定位到这一题。 */
async function revealQuestion(masterId: string, question: KnownThreadQuestion): Promise<void> {
  if (questionViaCardId(question) !== null && (await revealMirror(question))) return;
  openQuestionPanel(masterId);
  requestQuestionFocus(question.id);
}

export function revealDecision(decision: PendingDecision): void {
  const target = decision.target;
  if (target.kind === "segment") {
    useConversationFindStore.getState().requestReveal(target.threadId, target.segmentId);
  } else if (target.kind === "mirror") {
    void revealMirror(target.question);
  } else {
    void revealQuestion(target.masterId, target.question);
  }
}
