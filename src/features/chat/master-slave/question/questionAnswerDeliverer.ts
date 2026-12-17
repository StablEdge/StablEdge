/**
 * 问题表回答回传：用户在问题表回答后，由持有目标对话（`answer_to_thread_id`）的窗口认领，
 * 以 `systemOrigin=question_answer` 发一轮（body 是用户的回答，`question_answers` 带问题原文
 * 与出处），Host 登记这一轮流后带本轮用户段 id 结算为已送达（「跳到送达处」靠它）。
 *
 * - 对话忙（含 Host 上上一轮还在收尾）时不认领，只在空闲时认领；同一对话的认领串行（循环骨架与
 *   来信共用，见 `deliveryLoop`）。
 * - 认领后发现忙、或发送撞上活动流（`SEND_REJECT_REASON.THREAD_STREAM_ACTIVE`）→ 软释放（不带
 *   error，不计次数），按来信的节奏短退避重投。
 * - 其他拒发与落盘超时 → 真失败（带 error，宿主把尝试次数加一，到上限后显示「回传失败」）。
 * - 触发点：收到 `thread_question_inbox_changed`、问题列表里有已答问题、对话忙转闲、窗口启动。
 *   认领是否归本窗口由宿主判定（与来信相同），本窗口没有这条对话时循环直接退出。
 */
import { logger } from "../../../../platform/log";
import {
  createDeliveryLoop,
  DELIVERY_OUTCOME,
  type DeliveryOutcome,
  isBusyRejection,
  outcomeOf,
  sendSystemTurn,
  settleWithRetry,
  SYSTEM_TURN_BUSY,
  type SystemTurnResult,
  threadOrHostBusy,
} from "../../../peer-inbox/deliveryLoop";
import { onThreadsBecameIdle } from "../../../peer-inbox/idleWatch";
import { useThreadLinkStore } from "../threadLinkStore";
import {
  claimQuestionAnswers,
  isMirrorQuestion,
  listenQuestionInboxChanged,
  QUESTION_ANSWER_SYSTEM_ORIGIN,
  settleQuestionClaim,
  type ThreadQuestionClaim,
} from "./questionApi";
import { QUESTION_SETTLE_ERROR } from "./constants";
import { composeAnswerBody, toAnswerRef } from "./questionModel";

const LABEL = "question answer";

function sendAnswerTurn(
  threadId: string,
  questions: ThreadQuestionClaim["questions"],
): Promise<SystemTurnResult> {
  const body = composeAnswerBody(questions);
  return sendSystemTurn(threadId, {
    content: body,
    questionAnswers: questions.map(toAnswerRef),
    systemOrigin: QUESTION_ANSWER_SYSTEM_ORIGIN,
  });
}

/** 发送结果 → 结算附加参数：送达带段 id，软释放什么都不带，真失败带 error。 */
function settleExtraOf(result: SystemTurnResult) {
  if (result.kind === "saved") return { segmentId: result.segmentId };
  // 已在 Host 上跑、只是确认没赶上：按送达结算，但拿不到本轮用户段 id。
  if (result.kind === "running" || isBusyRejection(result)) return {};
  const error =
    result.kind === "timeout"
      ? QUESTION_SETTLE_ERROR.SAVE_TIMEOUT
      : QUESTION_SETTLE_ERROR.SEND_REJECTED;
  return { error };
}

async function deliverOnce(threadId: string): Promise<DeliveryOutcome | null> {
  const claim = await claimQuestionAnswers(threadId);
  if (!claim?.claim_id || claim.questions.length === 0) return null;
  // 防御：卡片镜像只读、不会变成 answered；万一认领到也不进回传正文。
  const questions = claim.questions.filter((question) => !isMirrorQuestion(question));
  if (questions.length === 0) {
    await settleWithRetry(LABEL, () => settleQuestionClaim(claim.claim_id, false));
    return null;
  }
  // 认领返回前用户可能抢先开了一轮，或 Host 上上一轮还没收尾：不发，软释放后等它跑完。
  const result = (await threadOrHostBusy(threadId))
    ? SYSTEM_TURN_BUSY
    : await sendAnswerTurn(threadId, questions);
  const outcome = outcomeOf(result);
  const delivered = outcome === DELIVERY_OUTCOME.DELIVERED;
  await settleWithRetry(LABEL, () =>
    settleQuestionClaim(claim.claim_id, delivered, settleExtraOf(result)),
  );
  return outcome;
}

const loop = createDeliveryLoop(LABEL, deliverOnce);

export function ensureQuestionDelivery(threadId: string, force = false): void {
  loop.ensure(threadId, force);
}

/** 主从组里的全部对话：问题表回答只会送往这些对话（P3a 只有主对话自己的问题）。 */
function linkedThreadIds(): string[] {
  const groups = Object.values(useThreadLinkStore.getState().groups);
  return groups.flatMap((group) => [
    group.master_thread_id,
    ...group.slaves.map((slave) => slave.thread_id),
  ]);
}

/** 订阅回传事件、启动补认领与忙转闲补认领。返回清理函数。 */
export function installQuestionAnswerDeliverer(): () => void {
  const off = listenQuestionInboxChanged((payload) => ensureQuestionDelivery(payload.thread_id));
  const kickLinked = () => {
    for (const threadId of linkedThreadIds()) ensureQuestionDelivery(threadId, true);
  };
  // 启动：主从关系读回来后对组内对话各认领一次；已读回就直接认领。
  let kicked = false;
  const kickOnce = () => {
    if (kicked || !useThreadLinkStore.getState().loaded) return;
    kicked = true;
    kickLinked();
  };
  kickOnce();
  const offLinks = useThreadLinkStore.subscribe(kickOnce);
  const linked = () => new Set(linkedThreadIds());
  const offIdle = onThreadsBecameIdle((threadIds) => {
    const members = linked();
    for (const threadId of threadIds) {
      if (members.has(threadId)) ensureQuestionDelivery(threadId, true);
    }
  });
  return () => {
    offLinks();
    offIdle();
    void off
      .then((unlisten) => unlisten())
      .catch((error: unknown) => logger.warn(`${LABEL} unlisten failed:`, error));
  };
}

export function resetQuestionDeliveryForTests(): void {
  loop.reset();
}
