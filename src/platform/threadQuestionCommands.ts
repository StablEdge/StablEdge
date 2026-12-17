/**
 * 主从对话问题表（P3a）的命令 args / result 契约与跨进程类型。
 *
 * 类型一律来自 `../generated/commands`（Rust 真相源经 specta 生成），本文件只做
 * re-export 与契约装配；与 `threadLinkCommands.ts` 同样经 `interface CommandContracts
 * extends` 合并，命令名常量仍登记在 `commands.ts` 的 `CMD` 字典。
 *
 * 宿主把 `ThreadQuestion.source_kind` / `status` 导出为 `string`，前端在这里给出取值
 * 常量、联合类型与类型守卫，读入宿主数据时用守卫收窄（见 `narrowThreadQuestion`）。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type {
  BatchAnswerItemResult,
  BatchAnswerResult,
  CommandSignatures as G,
  SystemOrigin,
  ThreadQuestion,
} from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

export type {
  BatchAnswerItem,
  BatchAnswerItemResult,
  BatchAnswerResult,
  QuestionAnswerRef,
  ThreadQuestion,
  ThreadQuestionChangedPayload,
  ThreadQuestionClaim,
  ThreadQuestionInboxChangedPayload,
  ThreadQuestionList,
  ThreadQuestionPendingAll,
  ThreadQuestionPendingItem,
} from "../generated/commands";

/**
 * `ThreadQuestion.source_kind` 的取值（与 Rust `thread_question` 模块同值）：
 * 用户自己记的、主对话 / 独立对话的 Agent 经 question_ask 提的、从对话的 Agent 提的、
 * ask_user 提问卡镜像进表的（卡 id 存在 `via_card_id`）、确认卡镜像进表的（`approvalId`）。
 */
export const THREAD_QUESTION_SOURCE_KIND = {
  USER: "user",
  MASTER_AGENT: "master_agent",
  SLAVE_AGENT: "slave_agent",
  AGENT_CARD: "agent_card",
  AGENT_CONFIRM: "agent_confirm",
} as const;
export const THREAD_QUESTION_SOURCE_KINDS = Object.values(THREAD_QUESTION_SOURCE_KIND);
export type ThreadQuestionSourceKind =
  (typeof THREAD_QUESTION_SOURCE_KIND)[keyof typeof THREAD_QUESTION_SOURCE_KIND];

/**
 * agent_card 记录对应的提问卡 id：宿主 `ThreadQuestion.via_card_id: Option<String>`，
 * 只有 agent_card 记录带值，其他来源为 null；空串按取不到处理。
 */
export function questionViaCardId(question: ThreadQuestion): string | null {
  const cardId = question.via_card_id;
  return cardId !== null && cardId.length > 0 ? cardId : null;
}

/**
 * `ThreadQuestion.card_kind` 的取值（与 Rust `thread_question` 模块同值）：卡片只读镜像的类别，
 * null 是普通问题。镜像只能定位回原卡处理，不能在表里作答。
 */
export const THREAD_QUESTION_CARD_KIND = {
  CONFIRM: "confirm",
  CREDENTIAL: "credential",
  SECRET_ENV: "secret_env",
  LOGIN_STATE: "login_state",
  SHARE: "share",
  /** Q314「接入本对话」插件卡（用户 11-22 定入问题面板）。 */
  PLUGIN_ACTIVATION: "plugin_activation",
} as const;
export type ThreadQuestionCardKind =
  (typeof THREAD_QUESTION_CARD_KIND)[keyof typeof THREAD_QUESTION_CARD_KIND];

/** 是否为卡片只读镜像：带 card_kind，或来源是确认卡（防御旧数据未写 card_kind）。 */
export function isMirrorQuestion(
  question: Pick<ThreadQuestion, "card_kind" | "source_kind">,
): boolean {
  const kind = question.card_kind;
  return (
    (kind !== null && kind.length > 0) ||
    question.source_kind === THREAD_QUESTION_SOURCE_KIND.AGENT_CONFIRM
  );
}

/** `ThreadQuestion.status` 的取值（与 Rust `thread_question` 模块同值）。 */
export const THREAD_QUESTION_STATUSES = ["pending", "answered", "delivered", "void"] as const;
export type ThreadQuestionStatus = (typeof THREAD_QUESTION_STATUSES)[number];

export function isThreadQuestionSourceKind(value: unknown): value is ThreadQuestionSourceKind {
  return THREAD_QUESTION_SOURCE_KINDS.some((kind) => kind === value);
}

export function isThreadQuestionStatus(value: unknown): value is ThreadQuestionStatus {
  return THREAD_QUESTION_STATUSES.some((status) => status === value);
}

/** 来源与状态已校验为已知取值的问题，供界面按取值分支。 */
export type KnownThreadQuestion = Omit<ThreadQuestion, "source_kind" | "status"> & {
  source_kind: ThreadQuestionSourceKind;
  status: ThreadQuestionStatus;
};

/** 用守卫收窄宿主返回的问题；来源或状态不是已知取值时返回 null。 */
export function narrowThreadQuestion(question: ThreadQuestion): KnownThreadQuestion | null {
  const { source_kind: sourceKind, status } = question;
  if (!isThreadQuestionSourceKind(sourceKind) || !isThreadQuestionStatus(status)) return null;
  return { ...question, source_kind: sourceKind, status };
}

/** 一次批量作答最多几条（与 Rust `QUESTION_BATCH_MAX` 同值）。 */
export const THREAD_QUESTION_BATCH_MAX = 20;

/** 批量作答里单条失败的错误码（与 Rust `thread_question` 错误码同值）。 */
export const THREAD_QUESTION_BATCH_ITEM_CODE = {
  STATE_CONFLICT: "QUESTION_STATE_CONFLICT",
  READ_ONLY: "QUESTION_READ_ONLY",
  NOT_FOUND: "QUESTION_NOT_FOUND",
  BODY_INVALID: "QUESTION_BODY_INVALID",
} as const;

/** 收窄后的批量单条结果：成功行的问题已校验为已知取值。 */
export type KnownBatchAnswerItemResult = Omit<BatchAnswerItemResult, "question"> & {
  question: KnownThreadQuestion | null;
};

/**
 * 收窄批量作答结果：成功行的问题经 `narrowThreadQuestion` 校验，取值未知时按失败处理
 * （code 保留宿主给的，为空时记为 NOT_FOUND），保证与入参同序。
 */
export function narrowBatchAnswerResult(result: BatchAnswerResult): KnownBatchAnswerItemResult[] {
  return result.results.map((item) => {
    const question = item.question ? narrowThreadQuestion(item.question) : null;
    if (item.ok && question === null) {
      return {
        ...item,
        ok: false,
        question: null,
        code: item.code ?? THREAD_QUESTION_BATCH_ITEM_CODE.NOT_FOUND,
      };
    }
    return { ...item, question };
  });
}

/** 问题表回答回传轮的 `system_origin`，类型与生成的 `SystemOrigin` 对齐。 */
export const QUESTION_ANSWER_SYSTEM_ORIGIN: Extract<SystemOrigin, "question_answer"> =
  "question_answer";

type P<K extends keyof G> = Parameters<G[K]>;
type R<K extends keyof G> = GeneratedCommandResult<G[K]>;

/** 可空参数：宿主是 `Option<T>`，前端可以不传。 */
type Opt<T> = NonNullable<T> | undefined;

export interface ThreadQuestionCommandContracts {
  thread_question_add: {
    args: {
      masterThreadId: P<"threadQuestionAdd">[0];
      title: P<"threadQuestionAdd">[1];
      body: P<"threadQuestionAdd">[2];
      options?: Opt<P<"threadQuestionAdd">[3]>;
      sourceTurnId: P<"threadQuestionAdd">[4];
      sourceMessageId?: Opt<P<"threadQuestionAdd">[5]>;
      sourceSeqNo?: Opt<P<"threadQuestionAdd">[6]>;
      sourceExcerpt?: Opt<P<"threadQuestionAdd">[7]>;
      scopeToken: P<"threadQuestionAdd">[8];
    };
    result: R<"threadQuestionAdd">;
  };
  thread_question_list: {
    args: {
      masterThreadId: P<"threadQuestionList">[0];
      status?: Opt<P<"threadQuestionList">[1]>;
    };
    result: R<"threadQuestionList">;
  };
  /** 跨主对话的待答汇总（Q175 ②）：只读，不带账号作用域 token。 */
  thread_question_pending_all: {
    args: Record<string, never>;
    result: R<"threadQuestionPendingAll">;
  };
  thread_question_answer: {
    args: {
      id: P<"threadQuestionAnswer">[0];
      answerText: P<"threadQuestionAnswer">[1];
      answerOption?: Opt<P<"threadQuestionAnswer">[2]>;
      baseRevision: P<"threadQuestionAnswer">[3];
      scopeToken: P<"threadQuestionAnswer">[4];
    };
    result: R<"threadQuestionAnswer">;
  };
  /** 批量作答（部分成功）：结果与 `items` 同序，单条失败带 code，整批失败抛错。 */
  thread_question_answer_batch: {
    args: {
      items: P<"threadQuestionAnswerBatch">[0];
      scopeToken: P<"threadQuestionAnswerBatch">[1];
    };
    result: R<"threadQuestionAnswerBatch">;
  };
  thread_question_void: {
    args: {
      id: P<"threadQuestionVoid">[0];
      reason: P<"threadQuestionVoid">[1];
      baseRevision: P<"threadQuestionVoid">[2];
      scopeToken: P<"threadQuestionVoid">[3];
    };
    result: R<"threadQuestionVoid">;
  };
  thread_question_claim: {
    args: { threadId: P<"threadQuestionClaim">[0]; scopeToken: P<"threadQuestionClaim">[1] };
    result: R<"threadQuestionClaim">;
  };
  thread_question_settle: {
    args: {
      claimId: P<"threadQuestionSettle">[0];
      delivered: P<"threadQuestionSettle">[1];
      segmentId?: Opt<P<"threadQuestionSettle">[2]>;
      error?: Opt<P<"threadQuestionSettle">[3]>;
      scopeToken: P<"threadQuestionSettle">[4];
    };
    result: R<"threadQuestionSettle">;
  };
  /** 卡上作答后把 agent_card 记录标为已送达（不限调用对话，与 sidecar 回写幂等）。 */
  thread_question_card_settled: {
    args: {
      viaCardId: P<"threadQuestionCardSettled">[0];
      answerText: P<"threadQuestionCardSettled">[1];
      answerOption?: Opt<P<"threadQuestionCardSettled">[2]>;
      scopeToken: P<"threadQuestionCardSettled">[3];
    };
    result: R<"threadQuestionCardSettled">;
  };
}
