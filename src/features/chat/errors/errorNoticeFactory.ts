import {
  decideDabError,
  isHostKnownErrorCode,
  type DabErrorDetail,
} from "../../../entities/errors";
import { redactLogValue } from "../../../platform/redact";
import type { ChatErrorNotice } from "../../../stores/chatState";
import { resolveThreadModelKey, useModelStore } from "../../../stores/modelStore";
import type { TurnFailoverSummary } from "../model-failover/turnFailoverSummary";
import { buildErrorReport, type ErrorReport } from "./errorReport";
import { cachedErrorReportAppContext, loadErrorReportAppContext } from "./errorReportContext";

/** 不属于任何一轮流的错误条（分叉、模式切换、保存失败等）用空串作 stream。 */
export const NO_STREAM_ID = "";

export interface CreateChatErrorNoticeInput {
  threadId: string;
  detail: DabErrorDetail;
  streamId?: string;
  createdAt?: number;
  /** 覆盖目录文案（例如撞上仍在收尾的上一轮）；code / known 等判定不变。 */
  textKey?: string;
  /** 这一轮的兜底切换汇总：报告里写「实际应答模型」与「尝试过的模型」。 */
  failover?: TurnFailoverSummary;
}

function resolveModelKey(threadId: string): string | undefined {
  // 部分测试只 mock 了 modelStore 的一部分；取不到模型不能让错误条本身建不出来。
  try {
    return resolveThreadModelKey(useModelStore.getState(), threadId) || undefined;
  } catch {
    return undefined;
  }
}

function redactReport(report: ErrorReport): ErrorReport {
  return redactLogValue(report) as ErrorReport;
}

/**
 * 聊天错误条的唯一构造点：同时生成错误条状态与结构化诊断报告（键即「复制详情」的行键）。
 * 报告在这里脱敏一次，之后复制、下载、上报宿主与 conversation status 都原样使用。
 */
export function createChatErrorNotice(input: CreateChatErrorNoticeInput): ChatErrorNotice {
  const decided = decideDabError(input.detail);
  // Host 自己的码（如撞流）不在 DAB 目录里，但前端有专门处理与文案，诊断报告里标为已知。
  const decision = isHostKnownErrorCode(input.detail.code) ? { ...decided, known: true } : decided;
  const streamId = input.streamId ?? NO_STREAM_ID;
  const createdAt = input.createdAt ?? Date.now();
  // 版本信息异步取一次后缓存；首条错误条可能还没取到，由上报 / 复制时补齐。
  void loadErrorReportAppContext();
  const report = buildErrorReport(
    { detail: input.detail, decision, streamId, createdAt },
    {
      threadId: input.threadId,
      modelKey: resolveModelKey(input.threadId),
      respondedModel: input.failover?.respondedModel || undefined,
      fallbackModels: input.failover?.triedModels,
      ...cachedErrorReportAppContext(),
    },
  );
  return {
    detail: input.detail,
    decision: input.textKey ? { ...decision, textKey: input.textKey } : decision,
    streamId,
    createdAt,
    report: redactReport(report),
  };
}

/** 往 `errorNoticeByThread` 写一条错误条的 state patch。 */
export function withErrorNotice(
  notices: Readonly<Record<string, ChatErrorNotice>>,
  input: CreateChatErrorNoticeInput,
): Record<string, ChatErrorNotice> {
  return { ...notices, [input.threadId]: createChatErrorNotice(input) };
}
