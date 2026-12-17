/**
 * 问题表的宿主 IPC 收敛点：契约类型 + 命令调用 + 事件订阅。其他文件只依赖这里的导出。
 *
 * 类型来自生成产物（经 `platform/threadQuestionCommands.ts` 再导出）。写命令都带账号作用域 token，
 * list 不带。宿主的 `source_kind` / `status` 是字符串，界面用的 `KnownThreadQuestion` 须经
 * `narrowThreadQuestion` 收窄。
 */
import { CMD } from "../../../../platform/commands";
import { EVENT } from "../../../../platform/events";
import { invokeCmd } from "../../../../platform/invoke";
import { listenHostEvent, type UnlistenFn } from "../../../../platform/listen";
import { requireAccountScopeToken } from "../../../../platform/accountScope";
import {
  narrowBatchAnswerResult,
  type BatchAnswerItem,
  type KnownBatchAnswerItemResult,
  type ThreadQuestion,
  type ThreadQuestionChangedPayload,
  type ThreadQuestionClaim,
  type ThreadQuestionInboxChangedPayload,
  type ThreadQuestionList,
  type ThreadQuestionPendingAll,
  type ThreadQuestionStatus,
} from "../../../../platform/threadQuestionCommands";

export type {
  BatchAnswerItem,
  KnownBatchAnswerItemResult,
  KnownThreadQuestion,
  QuestionAnswerRef,
  ThreadQuestion,
  ThreadQuestionCardKind,
  ThreadQuestionChangedPayload,
  ThreadQuestionClaim,
  ThreadQuestionInboxChangedPayload,
  ThreadQuestionList,
  ThreadQuestionPendingAll,
  ThreadQuestionPendingItem,
  ThreadQuestionSourceKind,
  ThreadQuestionStatus,
} from "../../../../platform/threadQuestionCommands";
export {
  isMirrorQuestion,
  isThreadQuestionSourceKind,
  isThreadQuestionStatus,
  narrowThreadQuestion,
  QUESTION_ANSWER_SYSTEM_ORIGIN,
  THREAD_QUESTION_BATCH_ITEM_CODE,
  THREAD_QUESTION_BATCH_MAX,
  THREAD_QUESTION_CARD_KIND,
} from "../../../../platform/threadQuestionCommands";

export function listQuestions(
  masterThreadId: string,
  status?: ThreadQuestionStatus,
): Promise<ThreadQuestionList> {
  return invokeCmd(
    CMD.THREAD_QUESTION_LIST,
    status ? { masterThreadId, status } : { masterThreadId },
  );
}

/** 所有主对话里等回答的问题（待办页「等你回答」与标题栏角标用），等得最久的在前。 */
export function listPendingQuestions(): Promise<ThreadQuestionPendingAll> {
  return invokeCmd(CMD.THREAD_QUESTION_PENDING_ALL, {});
}

/** 回答 / 改答 / 回传失败后的重试都走它（同 revision 重答即重新可认领）。 */
export function answerQuestion(
  id: string,
  answerText: string,
  answerOption: string | undefined,
  baseRevision: number,
): Promise<ThreadQuestion> {
  return invokeCmd(CMD.THREAD_QUESTION_ANSWER, {
    id,
    answerText,
    ...(answerOption ? { answerOption } : {}),
    baseRevision,
    scopeToken: requireAccountScopeToken(),
  });
}

/**
 * 批量作答（部分成功）：结果与 `items` 同序，成功行的问题已收窄；整批失败（空批、超上限、
 * 存储失败）抛错，由调用方保留全部草稿。
 */
export async function answerQuestionsBatch(
  items: BatchAnswerItem[],
): Promise<KnownBatchAnswerItemResult[]> {
  const result = await invokeCmd(CMD.THREAD_QUESTION_ANSWER_BATCH, {
    items,
    scopeToken: requireAccountScopeToken(),
  });
  return narrowBatchAnswerResult(result);
}

export function voidQuestion(
  id: string,
  reason: string,
  baseRevision: number,
): Promise<ThreadQuestion> {
  return invokeCmd(CMD.THREAD_QUESTION_VOID, {
    id,
    reason,
    baseRevision,
    scopeToken: requireAccountScopeToken(),
  });
}

export function claimQuestionAnswers(threadId: string): Promise<ThreadQuestionClaim | null> {
  return invokeCmd(CMD.THREAD_QUESTION_CLAIM, { threadId, scopeToken: requireAccountScopeToken() });
}

/** 结算认领：`error` 缺省为软释放（不计次数），带上则计入一次失败。 */
export async function settleQuestionClaim(
  claimId: string,
  delivered: boolean,
  extra: { segmentId?: string; error?: string } = {},
): Promise<void> {
  await invokeCmd(CMD.THREAD_QUESTION_SETTLE, {
    claimId,
    delivered,
    ...extra,
    scopeToken: requireAccountScopeToken(),
  });
}

/**
 * 用户在 ask_user 提问卡上作答后（卡片收下，或失效后转成新消息发出），把 `viaCardId` 对应的
 * agent_card 记录标为已送达；与 sidecar 的回写先后到达只生效一次。返回本次标记的问题。
 */
export function settleCardQuestion(
  viaCardId: string,
  answerText: string,
  answerOption?: string,
): Promise<ThreadQuestion[]> {
  return invokeCmd(CMD.THREAD_QUESTION_CARD_SETTLED, {
    viaCardId,
    answerText,
    ...(answerOption ? { answerOption } : {}),
    scopeToken: requireAccountScopeToken(),
  });
}

export function listenQuestionChanged(
  handler: (payload: ThreadQuestionChangedPayload) => void,
): Promise<UnlistenFn> {
  return listenHostEvent(EVENT.HOST.THREAD_QUESTION_CHANGED, (event) => handler(event.payload));
}

export function listenQuestionInboxChanged(
  handler: (payload: ThreadQuestionInboxChangedPayload) => void,
): Promise<UnlistenFn> {
  return listenHostEvent(EVENT.HOST.THREAD_QUESTION_INBOX_CHANGED, (event) =>
    handler(event.payload),
  );
}
