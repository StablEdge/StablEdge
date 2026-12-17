/**
 * 落库段 → 导出条目。按 seqNo 全量遍历（不走 historyAssembly：它会切掉摘要前的轮次并做预算裁剪），
 * 用户段各成一条，其余段按 turnId 归并成助手回合；摘要段只在原文已被清理时输出正文。
 */
import type { ChatSegment, CompactSummaryMetadata } from "../../../entities/chat/types";
import { sortSegments } from "../../../stores/renderTurnsSegments";
import { SUBAGENT_TOOL_NAME } from "../../subagent-branches/constants";
import {
  COMPACTED_ORIGINAL_MIN_RATIO,
  EXPORTED_METADATA_KEYS,
  ORIGINAL_SEG_TYPES,
  SKIPPED_SEG_TYPES,
} from "./constants";

export interface ToolPair {
  call: ChatSegment | null;
  result: ChatSegment | null;
}

export type AssistantItem =
  | { kind: "segment"; segment: ChatSegment }
  | { kind: "tool"; pair: ToolPair };

export type ExportItem =
  | { kind: "user"; segment: ChatSegment }
  | { kind: "assistant"; turnId: string; items: AssistantItem[] }
  | { kind: "compact"; segment: ChatSegment; originalMissing: boolean };

export interface CollectOptions {
  /** 仍在流式中的回合：它的段只是半截，不导出。 */
  excludeTurnId?: string | null;
}

/**
 * 正向白名单投影：只留界面展示用的字段与 `EXPORTED_METADATA_KEYS` 里的 metadata，
 * 渲染层拿到的段里不再有发给模型的全文、分段状态等注入内容。
 */
export function projectForExport(segment: ChatSegment): ChatSegment {
  const source = segment.metadata ?? {};
  const metadata: Record<string, unknown> = {};
  for (const key of EXPORTED_METADATA_KEYS) {
    if (key in source) metadata[key] = source[key];
  }
  return {
    id: segment.id,
    threadId: segment.threadId,
    turnId: segment.turnId,
    seqNo: segment.seqNo,
    createdAt: segment.createdAt,
    role: segment.role,
    segType: segment.segType,
    content: segment.content,
    toolCallId: segment.toolCallId,
    toolName: segment.toolName,
    metadata,
  };
}

function isHidden(segment: ChatSegment): boolean {
  return segment.metadata?.hidden === true;
}

/** 摘要覆盖的原始段是否已不在库里（被清理过）。 */
export function isCompactOriginalMissing(summary: ChatSegment, all: ChatSegment[]): boolean {
  const meta = (summary.metadata ?? {}) as Partial<CompactSummaryMetadata>;
  const cut = typeof meta.coversThroughSeqNo === "number" ? meta.coversThroughSeqNo : summary.seqNo;
  const originals = all.filter(
    (seg) => seg.seqNo <= cut && seg.segType !== "summary" && ORIGINAL_SEG_TYPES.has(seg.segType),
  ).length;
  if (originals === 0) return true;
  const compacted = typeof meta.messagesCompacted === "number" ? meta.messagesCompacted : 0;
  return originals < compacted * COMPACTED_ORIGINAL_MIN_RATIO;
}

/** 每个回合是否有子代理卡片：有时不再重复输出 subagent_tool 的工具块。 */
function turnsWithWorkers(segments: ChatSegment[]): Set<string> {
  return new Set(segments.filter((s) => s.segType === "worker_group").map((s) => s.turnId));
}

export function collectExportItems(raw: ChatSegment[], options: CollectOptions = {}): ExportItem[] {
  const segments = sortSegments(raw)
    .filter((seg) => !options.excludeTurnId || seg.turnId !== options.excludeTurnId)
    .map(projectForExport);
  const workerTurns = turnsWithWorkers(segments);
  const resultsByCallId = new Map<string, ChatSegment>();
  for (const seg of segments) {
    if (seg.segType === "tool_result" && seg.toolCallId && !resultsByCallId.has(seg.toolCallId)) {
      resultsByCallId.set(seg.toolCallId, seg);
    }
  }
  // 隐藏工具（如 ask_user）的结果未必带 hidden 标记，按调用 id 一起跳过。
  const hiddenCallIds = new Set(
    segments
      .filter((s) => s.segType === "tool_call" && isHidden(s) && s.toolCallId)
      .map((s) => s.toolCallId),
  );
  const pairedResults = new Set<ChatSegment>();
  const items: ExportItem[] = [];
  let current: Extract<ExportItem, { kind: "assistant" }> | null = null;

  const assistantFor = (turnId: string) => {
    if (!current || current.turnId !== turnId) {
      current = { kind: "assistant", turnId, items: [] };
      items.push(current);
    }
    return current;
  };

  for (const seg of segments) {
    if (SKIPPED_SEG_TYPES.has(seg.segType) || isHidden(seg)) continue;
    if (seg.toolCallId && hiddenCallIds.has(seg.toolCallId)) continue;
    if (seg.segType === "user") {
      current = null;
      items.push({ kind: "user", segment: seg });
      continue;
    }
    if (seg.segType === "summary") {
      current = null;
      items.push({
        kind: "compact",
        segment: seg,
        originalMissing: isCompactOriginalMissing(seg, segments),
      });
      continue;
    }
    if (seg.toolName === SUBAGENT_TOOL_NAME && workerTurns.has(seg.turnId)) continue;
    if (seg.segType === "tool_call") {
      const result = seg.toolCallId ? (resultsByCallId.get(seg.toolCallId) ?? null) : null;
      if (result) pairedResults.add(result);
      assistantFor(seg.turnId).items.push({ kind: "tool", pair: { call: seg, result } });
      continue;
    }
    if (seg.segType === "tool_result") {
      if (pairedResults.has(seg)) continue;
      assistantFor(seg.turnId).items.push({ kind: "tool", pair: { call: null, result: seg } });
      continue;
    }
    if (seg.segType === "assistant_final" && !seg.content.trim()) continue;
    assistantFor(seg.turnId).items.push({ kind: "segment", segment: seg });
  }
  return items.filter((item) => item.kind !== "assistant" || item.items.length > 0);
}
