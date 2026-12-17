/**
 * 把一个 assistant 轮的 segment 还原成 wire 形状的 history 条目。
 *
 * 每个由 segment 组成的条目都带 `anchor_seq`（组成它的首个 segment 的 seqNo）：sidecar 写成消息 id，
 * 后台压缩据此回报切点（非阻断式上下文压缩设计 §5.1）。缺结果占位的 tool 条目不对应真实 segment，不写。
 */
import type { ChatSegment, HistoryEntry, HistoryToolCall } from "../entities/chat/types";
import { toolImageInjectionKwargs } from "../entities/chat/toolImageInjection";
import { historyToolCall, mergeHistoryToolCall } from "../entities/chat/wireToolCall";
import { planToHistoryText, getSegmentPlan } from "./planHelpers";
import { getToolCallSegmentId } from "./renderTurns";
import { parseThinkingBlocks, THINKING_BLOCKS_SEG_TYPE } from "../entities/chat/thinkingBlocks";
import {
  collectIterationThinking,
  isIterationOwnedThinking,
  thinkingTextFromBlocks,
  type IterationThinking,
} from "./historyIterationThinking";

import { missingToolResultText } from "./historyInterruptedCall";

// 缺结果占位按调用情况（参数不完整 / 被中断 / 未记录）选文案，见 historyInterruptedCall。
export { MISSING_TOOL_RESULT_TEXT } from "./historyInterruptedCall";

const LEGACY_ITERATION_KEY = "__legacy__";

/** 组成条目的各 segment 中最小的 seqNo；全部缺省时为 undefined。 */
function firstSeq(...seqs: (number | undefined)[]): number | undefined {
  const present = seqs.filter((seq): seq is number => seq !== undefined);
  return present.length > 0 ? Math.min(...present) : undefined;
}

/** 有锚点时写上 `anchor_seq`，没有时不加该键（保持旧条目形状）。 */
export function withAnchor(entry: HistoryEntry, anchorSeq: number | undefined): HistoryEntry {
  return anchorSeq === undefined ? entry : { ...entry, anchor_seq: anchorSeq };
}

function toolResultEntry(
  toolCall: HistoryToolCall,
  result: ChatSegment | undefined,
  group: readonly ChatSegment[],
): HistoryEntry {
  const reminder = result?.metadata?.definitionReminder;
  const reminderState = result?.metadata?.definitionState;
  const toolModelContent = result?.metadata?.modelContent;
  return withAnchor(
    {
      type: "tool",
      role: "tool",
      content: result?.content ?? missingToolResultText(group, toolCall),
      tool_call_id: toolCall.id,
      ...(typeof reminder === "string" && reminder ? { definition_reminder: reminder } : {}),
      ...(typeof toolModelContent === "string" && toolModelContent
        ? { model_content: toolModelContent }
        : {}),
      ...(reminderState && typeof reminderState === "object" && !Array.isArray(reminderState)
        ? { definition_state: reminderState as Record<string, unknown> }
        : {}),
      ...toolImageInjectionKwargs(result?.metadata),
    },
    result?.seqNo,
  );
}

function mergeToolCalls(group: ChatSegment[]): HistoryToolCall[] {
  const toolCallMap = new Map<string, HistoryToolCall>();
  for (const groupSegment of group) {
    const id = getToolCallSegmentId(groupSegment);
    const incoming = historyToolCall(groupSegment, id);
    const current = toolCallMap.get(id);
    toolCallMap.set(id, current ? mergeHistoryToolCall(current, incoming) : incoming);
  }
  return [...toolCallMap.values()];
}

/**
 * 按 segment 原始顺序还原一个 assistant 轮的 wire 形状。
 *
 * 运行态一次模型迭代发出的是「正文 + reasoning + tool_calls 同一条消息」，落库
 * 时被拆成 thinking / assistant_final / tool_call 多条 segment。重建若把正文与
 * reasoning 统一挪到轮末，同一 `cache_epoch` 下发出的历史前缀就与运行态那份不
 * 一致，上游按 `cache_prefix_drift` 返回 409。所以这里严格按顺序把正文和
 * reasoning 回挂到它们所属的那次迭代。
 */
export function buildAssistantTurnEntries(turnSegments: ChatSegment[]): HistoryEntry[] {
  const entries: HistoryEntry[] = [];
  // 新记录按真实模型迭代拆分；旧记录没有 modelIterationId 时仍聚为一个 legacy
  // 组，保持向后兼容。每组 AI(tool_calls) 与结果作为独立 trim 单元。
  const iterationGroups = new Map<string, ChatSegment[]>();
  const toolResultMap = new Map<string, ChatSegment>();
  // 思考块随 done 事件到达，落库时排在本次迭代的 tool_call 之后，按位置认领会
  // 挂错人——只能按 modelIterationId 归属。
  const blocksByIteration = new Map<string, unknown[]>();
  for (const segment of turnSegments) {
    if (segment.role !== "assistant") continue;
    if (segment.segType === "tool_call") {
      const key = segment.modelIterationId || LEGACY_ITERATION_KEY;
      iterationGroups.set(key, [...(iterationGroups.get(key) ?? []), segment]);
      continue;
    }
    if (segment.segType === "tool_result" && segment.toolCallId) {
      toolResultMap.set(segment.toolCallId, segment);
      continue;
    }
    // 块原样回挂（含 redacted_thinking / 仅签名块）：data / signature 不改一个字节。
    if (segment.segType === THINKING_BLOCKS_SEG_TYPE) {
      const blocks = parseThinkingBlocks(segment.content);
      if (blocks) blocksByIteration.set(segment.modelIterationId || LEGACY_ITERATION_KEY, blocks);
    }
  }

  // 有工具调用的迭代，reasoning 按 modelIterationId 认领，不看段落位置。
  const toolIterations = new Set(
    [...iterationGroups.keys()].filter((key) => key !== LEGACY_ITERATION_KEY),
  );
  const ownedThinking = collectIterationThinking(turnSegments, toolIterations);

  let pendingText = "";
  let pendingThinking = "";
  let pendingBlocks: unknown[] | undefined;
  // 尚未发出的正文 / reasoning 各自的首个 segment seqNo，随所属条目一起发出后清空。
  let textAnchor: number | undefined;
  let thinkingAnchor: number | undefined;
  const emittedIterations = new Set<string>();

  const takeThinking = (
    owned?: IterationThinking,
  ): { kwargs?: Record<string, unknown>; anchor?: number } => {
    const additionalKwargs: Record<string, unknown> = {};
    let anchor: number | undefined;
    if (owned) {
      additionalKwargs.reasoning_content = owned.text;
      anchor = owned.anchor;
    } else if (pendingThinking) {
      additionalKwargs.reasoning_content = pendingThinking;
      anchor = thinkingAnchor;
      pendingThinking = "";
      thinkingAnchor = undefined;
    } else {
      // thinking 帧没落下来时，用签名思考块的原文兜底：运行态的 reasoning 就是这些增量的拼接。
      const fromBlocks = thinkingTextFromBlocks(pendingBlocks);
      if (fromBlocks) additionalKwargs.reasoning_content = fromBlocks;
    }
    if (pendingBlocks) {
      additionalKwargs.thinking_blocks = pendingBlocks;
      pendingBlocks = undefined;
    }
    return Object.keys(additionalKwargs).length > 0 ? { kwargs: additionalKwargs, anchor } : {};
  };

  const takeText = (): { text: string; anchor?: number } => {
    const taken = { text: pendingText, anchor: textAnchor };
    pendingText = "";
    textAnchor = undefined;
    return taken;
  };

  /**
   * 纯空白正文：带 thinking 的那次迭代轮内发过 AIMessage(空白 + reasoning)，轮中原样保留；
   * 不带 thinking 的仍跳过。轮末的纯空白回答轮内不会再发，跳过不造成前缀漂移，还避开上游
   * 拒收纯空白 text block 的 400。两种跳过都把这次迭代的 thinking 一起丢掉，不串到下一条。
   */
  const flushText = (atTurnEnd = false): void => {
    // 没有正文：思考留给紧随其后的 plan 等条目认领（同一次迭代），行为不变。
    if (!pendingText) return;
    const hasThinking = Boolean(pendingThinking || pendingBlocks);
    if (!pendingText.trim() && (atTurnEnd || !hasThinking)) {
      takeText();
      takeThinking();
      return;
    }
    const text = takeText();
    const thinking = takeThinking();
    entries.push(
      withAnchor(
        { type: "ai", role: "assistant", content: text.text, additional_kwargs: thinking.kwargs },
        firstSeq(text.anchor, thinking.anchor),
      ),
    );
  };

  for (const segment of turnSegments) {
    if (segment.role !== "assistant") continue;

    if (segment.segType === "thinking") {
      if (isIterationOwnedThinking(segment, ownedThinking)) continue;
      // 空 thinking 段不会让 takeThinking 发出 reasoning，锚点不能先占住，否则会残留到后面的条目。
      if (segment.content) thinkingAnchor ??= segment.seqNo;
      pendingThinking += segment.content;
      continue;
    }

    if (segment.segType === "assistant_final") {
      textAnchor ??= segment.seqNo;
      pendingText += segment.content;
      continue;
    }

    if (segment.segType === "plan") {
      flushText();
      const plan = getSegmentPlan(segment);
      const thinking = takeThinking();
      entries.push(
        withAnchor(
          {
            type: "ai",
            role: "assistant",
            content: plan ? planToHistoryText(plan) : segment.content,
            additional_kwargs: thinking.kwargs,
          },
          firstSeq(thinking.anchor, segment.seqNo),
        ),
      );
      continue;
    }

    if (segment.segType === "harness_summary") {
      // Harness（Agent Complex 档）收尾总结：以一条紧凑 ai 条目回流后续轮次
      // 上下文（L2 产物承接：Complex → Lite / Chat 同 thread 切换零搬运）。
      if (!segment.content.trim()) continue;
      flushText();
      entries.push(
        withAnchor(
          { type: "ai", role: "assistant", content: `【任务收尾总结】\n${segment.content}` },
          segment.seqNo,
        ),
      );
      continue;
    }

    if (segment.segType !== "tool_call") continue;

    const iterationKey = segment.modelIterationId || LEGACY_ITERATION_KEY;
    if (emittedIterations.has(iterationKey)) continue;
    emittedIterations.add(iterationKey);

    const group = iterationGroups.get(iterationKey) ?? [];
    const toolCalls = mergeToolCalls(group);
    pendingBlocks = blocksByIteration.get(iterationKey);
    blocksByIteration.delete(iterationKey);
    const text = takeText();
    const thinking = takeThinking(ownedThinking.get(iterationKey));
    entries.push(
      withAnchor(
        {
          type: "ai",
          role: "assistant",
          content: text.text,
          tool_calls: toolCalls,
          additional_kwargs: thinking.kwargs ?? { reasoning_content: "" },
        },
        firstSeq(text.anchor, thinking.anchor, segment.seqNo),
      ),
    );

    for (const toolCall of toolCalls) {
      entries.push(toolResultEntry(toolCall, toolResultMap.get(toolCall.id), group));
    }
  }

  // 没被任何 tool_call 迭代认领的思考块，属于"这轮没调工具"的那次迭代——也就是
  // 轮末这条纯文本回答。
  pendingBlocks = [...blocksByIteration.values()][0];
  flushText(true);
  return entries;
}
