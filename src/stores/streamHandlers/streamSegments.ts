/**
 * P7-2 抽出：流事件处理器共用的 segment 写入工具。
 *
 * `appendAssistantSegment` 维持原 `agentStreamHandler` 的语义：
 * - 优先复用已有的空 placeholder（首次 emit 用），
 * - 否则与最后一段同 `segType` 合并（thinking / assistant_final 文本累加），
 * - 否则按最大序号追加；显式传入较小序号时回退排序。
 */
import type { ChatSegment, SegmentType } from "../../entities/chat/types";
import type { ChatState } from "../chatState";
import { sortSegments, getNextSeqNo, createSegment } from "../renderTurns";
import { inheritStreamFacts, orderedBySequence } from "../segmentFacts";
import type { AccountScopeToken } from "../../platform/accountScope";

export interface StreamContext {
  threadId: string;
  streamId?: string;
  /** 当前写入的 assistant 回合；主对话插话后换成 `${root}-run-N`（`streamUserSteer`）。 */
  assistantTurnId: string;
  /** 本条流最初的 assistant 回合（插话前的 `assistantTurnId`）；未插话时缺省。 */
  rootAssistantTurnId?: string;
  /** 本条流已注入的插话数。 */
  steerRun?: number;
  /** 流注册时捕获；迟到事件不得借用切换后的当前账号令牌。 */
  scopeToken?: AccountScopeToken;
  get: () => ChatState;
  set: (partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => void;
  scheduleSave: (threadId: string, segments: ChatSegment[]) => void;
}

export interface StreamLocalState {
  pendingToolCalls: Map<string, { toolCallId: string; toolName: string; args: string }>;
  toolCallCounter: number;
  toolDeltaStates: Map<
    string,
    { segmentId: string; toolCallId: string; toolName: string; args: string; indexHint?: number }
  >;
  lastActiveToolCallId: string;
  currentModelIterationId: string;
  seenEventIds: Set<string>;
}

export function createStreamLocalState(): StreamLocalState {
  return {
    pendingToolCalls: new Map(),
    toolCallCounter: 0,
    toolDeltaStates: new Map(),
    lastActiveToolCallId: "",
    currentModelIterationId: "",
    seenEventIds: new Set(),
  };
}

/**
 * 当前轮 seqNo 最大的段的下标。流式轮的段总在数组末尾（seqNo 最大），从尾部反向找，
 * 遇到更早轮次且 seqNo 更小的段即停——合帧成本只与当前轮有关，不随会话变长。
 */
function findLastTurnSegmentIndex(segments: ChatSegment[], turnId: string): number {
  let best = -1;
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const segment = segments[i];
    if (segment.turnId === turnId) {
      if (best < 0 || segment.seqNo > segments[best].seqNo) best = i;
    } else if (best >= 0 && segment.seqNo < segments[best].seqNo) {
      break;
    }
  }
  return best;
}

export interface AssistantRun {
  segType: SegmentType;
  text: string;
  modelIterationId?: string;
  extra?: Partial<ChatSegment>;
}

export function nextSequence(current: ChatSegment[]): number {
  if (!orderedBySequence(current)) return getNextSeqNo(current);
  return Math.max(0, current.at(-1)?.seqNo ?? 0) + 1;
}

export function appendAssistantSegment(
  ctx: StreamContext,
  segType: SegmentType,
  contentChunk: string,
  extra: Partial<ChatSegment> = {},
) {
  appendAssistantRuns(ctx, [{ segType, text: contentChunk, extra }]);
}

/** 一个合帧窗口仅发布一次。只改新数组和新段对象，旧快照仍可能在保存队列里。 */
export function appendAssistantRuns(ctx: StreamContext, runs: readonly AssistantRun[]) {
  const { threadId: tid, assistantTurnId } = ctx;
  if (!runs.length) return;
  ctx.set((s: ChatState) => {
    const current = s.segmentsByThread[tid] || [];
    let next = current.slice();
    let sequence: number | undefined;
    let textOnly = true;
    for (const run of runs) {
      const { segType, text, modelIterationId } = run;
      const extra: Partial<ChatSegment> =
        run.extra ?? (modelIterationId ? { modelIterationId } : {});
      const isText = segType === "thinking" || segType === "assistant_final";
      if (!isText || "seqNo" in extra || "segType" in extra || "createdAt" in extra) {
        textOnly = false;
      }
      const index = findLastTurnSegmentIndex(next, assistantTurnId);
      const last = next[index];
      if (last?.segType === "assistant_final" && !last.content && !last.toolCallId) {
        next[index] = {
          ...last,
          segType,
          content: text,
          ...extra,
          metadata: { ...last.metadata, ...extra.metadata },
        };
      } else if (
        last &&
        last.segType === segType &&
        !last.toolCallId &&
        last.modelIterationId === extra.modelIterationId &&
        isText
      ) {
        next[index] = { ...last, content: last.content + text };
      } else {
        sequence ??= textOnly ? nextSequence(current) : getNextSeqNo(next);
        const added = createSegment(
          tid,
          assistantTurnId,
          sequence,
          "assistant",
          segType,
          text,
          extra,
        );
        const tail = next.at(-1);
        next.push(added);
        if (tail && tail.seqNo >= added.seqNo) {
          next = sortSegments(next);
          textOnly = false;
        }
        sequence += 1;
      }
      if (!textOnly) sequence = undefined;
    }
    if (textOnly) inheritStreamFacts(current, next);
    return { segmentsByThread: { ...s.segmentsByThread, [tid]: next } };
  });
}

/**
 * `token_retract`：删掉某次模型迭代已经写出的正文与思考（plugin_guard 驳回的答案）。
 * 第一段正文清空后留作占位，保证这一轮在下一次迭代出字前仍有 assistant 段。
 */
export function retractIterationText(ctx: StreamContext, modelIterationId: string) {
  retractIterationSegments(
    ctx,
    modelIterationId,
    (segment) =>
      !segment.toolCallId &&
      (segment.segType === "assistant_final" || segment.segType === "thinking"),
  );
}

/** `token_retract.scope`：缺省只撤回正文与思考；`attempt` 撤回一次失败尝试写出的全部模型输出段。 */
export const TOKEN_RETRACT_SCOPE_ATTEMPT = "attempt";

/** 一次模型调用流式写出的段；工具结果 / 审批等只在调用成功后才会出现，不在撤回之列。 */
const MODEL_OUTPUT_SEG_TYPES: ReadonlySet<SegmentType> = new Set<SegmentType>([
  "assistant_final",
  "thinking",
  "thinking_blocks",
  "tool_call",
]);

/**
 * `token_retract(scope=attempt)`：上游给出无效结果（如 `UPSTREAM_TOOL_CALL_INVALID`）时，
 * 撤回失败那次尝试已写出的正文、思考、思考块和半截工具调用，并清掉这些调用在本地的
 * 累计状态——随后的自动重试或错误收尾都不会把这次尝试的半截内容落盘。用户气泡不动。
 */
export function retractIterationAttempt(
  ctx: StreamContext,
  local: StreamLocalState,
  modelIterationId: string,
) {
  const removed = retractIterationSegments(ctx, modelIterationId, (segment) =>
    MODEL_OUTPUT_SEG_TYPES.has(segment.segType),
  );
  for (const callId of removed.toolCallIds) {
    local.toolDeltaStates.delete(callId);
    local.pendingToolCalls.delete(callId);
    if (local.lastActiveToolCallId === callId) local.lastActiveToolCallId = "";
  }
}

/** `token_retract` 分发：`scope=attempt` 走整次尝试撤回，缺省只撤正文与思考（plugin_guard）。 */
export function handleTokenRetract(
  evt: Record<string, unknown>,
  ctx: StreamContext,
  local: StreamLocalState,
) {
  const iterationId = typeof evt.model_iteration_id === "string" ? evt.model_iteration_id : "";
  if (!iterationId) return;
  if (evt.scope === TOKEN_RETRACT_SCOPE_ATTEMPT) retractIterationAttempt(ctx, local, iterationId);
  else retractIterationText(ctx, iterationId);
}

/** 删掉本轮该迭代中满足条件的段；第一段正文清空后留作占位（下一次迭代接着写）。 */
function retractIterationSegments(
  ctx: StreamContext,
  modelIterationId: string,
  shouldRetract: (segment: ChatSegment) => boolean,
): { toolCallIds: string[] } {
  const toolCallIds: string[] = [];
  if (!modelIterationId) return { toolCallIds };
  const { threadId: tid, assistantTurnId } = ctx;
  ctx.set((s: ChatState) => {
    const current = s.segmentsByThread[tid] || [];
    let keptPlaceholder = false;
    let changed = false;
    const next: ChatSegment[] = [];
    for (const segment of current) {
      const retracted =
        segment.turnId === assistantTurnId &&
        segment.modelIterationId === modelIterationId &&
        shouldRetract(segment);
      if (!retracted) {
        next.push(segment);
        continue;
      }
      changed = true;
      if (segment.toolCallId) toolCallIds.push(segment.toolCallId);
      if (segment.segType === "assistant_final" && !segment.toolCallId && !keptPlaceholder) {
        keptPlaceholder = true;
        next.push({ ...segment, content: "", modelIterationId: undefined });
      }
    }
    if (!changed) return {};
    return { segmentsByThread: { ...s.segmentsByThread, [tid]: next } };
  });
  return { toolCallIds };
}
