/**
 * 卡片类段（权限确认、压缩、可恢复失败、提问、收尾总结、任务草稿）：
 * 把段的 metadata 映射成一个独立的渲染 part，不与相邻 part 合并。
 */
import type {
  ChatSegment,
  CompactRunStatus,
  RenderTurn,
  ToolPermissionApprovalScope,
  UserQuestionSpec,
} from "../entities/chat/types";
import { readQuestionSource } from "../entities/chat/questionSource";
import {
  EXPIRED_REASON_METADATA_KEY,
  asApprovalEndedReason,
} from "../entities/chat/approvalExpiry";
import { COMPACT_INTERRUPTED_META } from "./interruptedTurnConstants";

type AssistantPart = RenderTurn["parts"][number];

export function toolPermissionPart(segment: ChatSegment): AssistantPart {
  const meta = segment.metadata ?? {};
  return {
    type: "tool_permission",
    seqNo: segment.seqNo,
    anchorSegmentId: segment.id,
    approvalId: (meta.approvalId as string) || "",
    toolName: (meta.toolName as string) || "",
    toolInput: (meta.toolInput as Record<string, unknown>) || {},
    status: (meta.status as "pending" | "approved" | "denied" | "expired") || "pending",
    kind: (meta.kind as string) || undefined,
    timeoutSeconds: typeof meta.timeoutSeconds === "number" ? meta.timeoutSeconds : undefined,
    createdAt: segment.createdAt,
    timeoutCategory: (meta.timeoutCategory as string) || undefined,
    sessionKey: (meta.sessionKey as string) || undefined,
    subagentLabel: (meta.subagentLabel as string) || undefined,
    turnWideAllowed: meta.turnWideAllowed === true,
    approvalScope:
      meta.approvalScope === "single_call"
        ? (meta.approvalScope as ToolPermissionApprovalScope)
        : undefined,
    mcp: meta.mcp,
    groupSize:
      typeof meta.groupSize === "number" && meta.groupSize > 1 ? meta.groupSize : undefined,
    expiredReason: asApprovalEndedReason(meta[EXPIRED_REASON_METADATA_KEY]),
  };
}

/**
 * sidecar 压缩摘要（成功完成态）：只把统计元数据映射到用户可见卡片。
 * segment.content 是模型续跑上下文，不进入 RenderTurnPart/DOM。
 */
export function compactMarkerPart(segment: ChatSegment): AssistantPart {
  const meta = segment.metadata ?? {};
  return {
    type: "compact_marker",
    seqNo: segment.seqNo,
    tokensBefore: (meta.tokensBefore as number) || 0,
    tokensAfter: (meta.tokensAfter as number) || 0,
    messagesCompacted: (meta.messagesCompacted as number) || 0,
    messagesBefore: (meta.messagesBefore as number) || 0,
    background: meta.background === true,
    messagesRetained: (meta.messagesRetained as number) || 0,
  };
}

/** 压缩过程态（进行中 / 失败）：与思考、工具同级的可观测任务条目。 */
export function compactStatusPart(segment: ChatSegment): AssistantPart {
  const meta = segment.metadata ?? {};
  return {
    type: "compact_status",
    seqNo: segment.seqNo,
    status: (meta.status as CompactRunStatus) || "running",
    tokensBefore: (meta.tokensBefore as number) || 0,
    messagesBefore: (meta.messagesBefore as number) || 0,
    reason: (meta.reason as string) || undefined,
    interrupted: meta[COMPACT_INTERRUPTED_META] === true || undefined,
  };
}

export function recoverableModelFailurePart(segment: ChatSegment): AssistantPart {
  const meta = segment.metadata ?? {};
  return {
    type: "recoverable_model_failure",
    seqNo: segment.seqNo,
    modelKey: typeof meta.modelKey === "string" && meta.modelKey !== "auto" ? meta.modelKey : "",
    source: (meta.source as string) || "agent",
    safeMessage: (meta.safeMessage as string) || "模型服务暂时不可用",
  };
}

/** Harness 收尾总结：独立卡片（不混入 assistant_final 文本流）。 */
export function harnessSummaryPart(segment: ChatSegment): AssistantPart {
  return {
    type: "harness_summary",
    seqNo: segment.seqNo,
    content: segment.content,
  };
}

/** 任务档草稿卡片：内容由卡片按 segmentId 自取，避免大图快照参与渲染比对。 */
export function taskDraftPart(segment: ChatSegment): AssistantPart {
  return {
    type: "task_draft",
    seqNo: segment.seqNo,
    segmentId: segment.id,
    threadId: segment.threadId,
  };
}

export function askQuestionPart(segment: ChatSegment): AssistantPart {
  const meta = segment.metadata ?? {};
  return {
    type: "ask_question",
    seqNo: segment.seqNo,
    anchorSegmentId: segment.id,
    questionId: (meta.questionId as string) || "",
    question: (meta.question as string) || "",
    options: (meta.options as Array<{ label: string; description?: string }>) || [],
    allowMultiple: !!meta.allowMultiple,
    questions: Array.isArray(meta.questions) ? (meta.questions as UserQuestionSpec[]) : undefined,
    answer: (meta.answer as string) || undefined,
    answerExpired: !!meta.answerExpired,
    answerForwarded: !!meta.answerForwarded,
    timeoutSeconds: typeof meta.timeoutSeconds === "number" ? meta.timeoutSeconds : undefined,
    timeoutCategory: (meta.timeoutCategory as string) || undefined,
    source: readQuestionSource(meta),
  };
}
