/**
 * `need.resolve`：手机处理待处理项（docs/手机随行配对方案.md §6.2），走桌面本人操作的同一条路——
 * 审批 `submitToolApproval`、提问卡 `submitQuestionAnswer`、待确定 `useQuestionStore.answer`。
 *
 * 从 mobileBridge.ts 拆出；桥的进程内状态（处理中、由手机处理的记录、排一次推送）经 `ResolveContext` 传入。
 */
import type { MobileAck } from "../../api/mobile";
import { narrowThreadQuestion } from "../../platform/threadQuestionCommands";
import { useChatStore } from "../../stores/chatStore";
import { useQuestionStore } from "../chat/master-slave/question/questionStore";
import { usePendingQuestionsStore } from "../issues/questions/pendingQuestionsStore";
import { ACK, fail, str, type Body } from "./bridgeAck";
import { answerPayload } from "./bridgeAnswer";
import { decisionAnswer, findPendingDecision } from "./bridgeDecisions";
import { declinePayload } from "./bridgeDecline";
import { declinedByPhone, findNeedSegment } from "./bridgeNeeds";
import { claimPhoneCard, settlePhoneCard } from "./bridgePhoneCards";
import { needsOf, parseNeedId } from "./snapshot";

export type ResolveContext = {
  /** 正在处理的 need id：同一项的重复请求直接回已处理。 */
  inflight: Set<string>;
  /** 由手机处理掉的 need id，`need.closed` 据此标 `by: "phone"`。 */
  resolvedByPhone: Set<string>;
  scheduleFlush: () => void;
};

export async function handleResolve(body: Body, ctx: ResolveContext): Promise<MobileAck> {
  const needId = str(body.need_id);
  const decision = str(body.decision);
  const parsed = parseNeedId(needId);
  if (!parsed) return fail(ACK.BAD_REQUEST);
  if (parsed.kind === "decision") return resolveDecision(needId, parsed.rawId, body, ctx);
  const found = findNeedSegment(parsed.kind, parsed.rawId);
  if (!found) return fail(ACK.NOT_FOUND);
  const need = needsOf(found.thread, [found.segment])[0];
  if (!need) return fail(ACK.ALREADY_RESOLVED);
  // 桌面同一张卡只能拒绝（如安装载荷不完整）：手机发来的允许一律不执行。
  if (parsed.kind === "approval" && decision === "allow" && need.approval?.allow === false) {
    return fail(ACK.NOT_ALLOWED, "this request can only be rejected");
  }
  if (ctx.inflight.has(needId)) return fail(ACK.ALREADY_RESOLVED);
  ctx.inflight.add(needId);
  try {
    const chat = useChatStore.getState();
    if (parsed.kind === "approval") {
      if (decision !== "allow" && decision !== "reject") return fail(ACK.BAD_REQUEST);
      ctx.resolvedByPhone.add(needId);
      await chat.submitToolApproval(
        parsed.rawId,
        decision === "allow",
        need.tool_name ?? "",
        "once",
        found.thread.id,
      );
      const after = findNeedSegment("approval", parsed.rawId)?.segment.metadata?.status;
      if (after === "approved" || after === "denied") return { ok: true };
      ctx.resolvedByPhone.delete(needId);
      return fail(ACK.EXPIRED);
    }
    // 拒绝回答密钥类也可以（等同电脑卡片的「暂不提供」），所以先于 answerable 判断。
    const declining = decision === "decline";
    if (!declining && !need.answerable) return fail(ACK.FORBIDDEN, "answer this on the desktop");
    if (!declining && decision !== "answer") return fail(ACK.BAD_REQUEST);
    const answer = declining
      ? declinePayload(found.segment.metadata ?? {})
      : answerPayload(need.questions ?? [], body.answer);
    if (!answer) return fail(ACK.BAD_REQUEST, "every question needs an answer");
    // 密钥类 / 同事卡可能正在另一台手机上处理（§6.22、同事三线接口 §6）：拒绝也要先抢宿主锁。
    const secret = declining && !need.answerable;
    if (secret && !(await claimPhoneCard(needId))) return fail(ACK.BUSY, "being filled in");
    ctx.resolvedByPhone.add(needId);
    if (declining) declinedByPhone.add(needId);
    await chat.submitQuestionAnswer(parsed.rawId, answer, found.thread.id);
    const metadata = findNeedSegment("question", parsed.rawId)?.segment.metadata ?? {};
    const answered = Boolean(metadata.answer && !metadata.answerExpired);
    if (secret) settlePhoneCard(needId, answered ? "answered" : "expired");
    if (answered) return { ok: true };
    ctx.resolvedByPhone.delete(needId);
    declinedByPhone.delete(needId);
    return fail(ACK.EXPIRED);
  } finally {
    ctx.inflight.delete(needId);
    ctx.scheduleFlush();
  }
}

/**
 * 待确定项（`d:`）：只回答，不作废（`decline` 回 unsupported）。revision 取 store 当前值；
 * 已不在待答（别处答了 / 作废 / revision 冲突）回已处理。
 */
async function resolveDecision(
  needId: string,
  questionId: string,
  body: Body,
  ctx: ResolveContext,
): Promise<MobileAck> {
  const decision = str(body.decision);
  if (decision === "decline") return fail(ACK.UNSUPPORTED, "decline is not supported here");
  if (decision !== "answer") return fail(ACK.BAD_REQUEST);
  const item = findPendingDecision(questionId);
  if (!item) return fail(ACK.ALREADY_RESOLVED);
  const draft = decisionAnswer(item.question.options, body.answer);
  if (!draft) return fail(ACK.BAD_REQUEST, "pick an option or write an answer");
  const question = narrowThreadQuestion(item.question);
  if (!question) return fail(ACK.INTERNAL, "unknown question state");
  if (ctx.inflight.has(needId)) return fail(ACK.ALREADY_RESOLVED);
  ctx.inflight.add(needId);
  ctx.resolvedByPhone.add(needId);
  try {
    if (await useQuestionStore.getState().answer(question, draft)) {
      void usePendingQuestionsStore.getState().refresh();
      return { ok: true };
    }
    ctx.resolvedByPhone.delete(needId);
    // 失败多半是别处先处理了（revision 冲突）：按宿主真相重读后再判断。
    await usePendingQuestionsStore.getState().refresh();
    if (!findPendingDecision(questionId)) return fail(ACK.ALREADY_RESOLVED);
    return fail(ACK.REJECTED, "desktop did not accept the answer");
  } finally {
    ctx.inflight.delete(needId);
    ctx.scheduleFlush();
  }
}
