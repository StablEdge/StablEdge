/**
 * 读出历史时给「早已结束、却没收尾」的轮次补收尾（自愈）。
 *
 * 前端收不到终止帧时（界面整页重载、进程退出），`streamEnd` 的收尾没机会跑：压缩过程段停在
 * running、没有结果的工具调用也没有取消标记，卡片一直转圈，下一轮模型看到的是半截调用。
 *
 * 判断条件（只看读出的段本身，不依赖 store 状态，所以页加载、全量水合、子线程读历史都能用）：
 * - 只处理 assistant 段，旧格式迁移出来的记录不经这里；
 * - 读出的段里最后一个 assistant 轮所在的那条流（root 与插话后的 `-run-N` 续答回合）整体跳过：
 *   它可能正是宿主仍在跑的流（`recoverHostActiveStreams` 先读页、后登记 streaming），也可能是
 *   页边界切开的一轮。这一轮由渲染侧按 `turnEnded` 显示「已中断」，历史侧按参数是否完整选占位文案；
 * - 更早的轮次后面已经有新轮次，不可能还在跑：running 压缩段转中断态，没有 tool_result 的
 *   tool_call 打取消标记。提问卡与轮次结束时间不在这里改（读出时拿不到真实结束时间）；
 * - 确认卡只看绝对截止时间（`createdAt + timeoutSeconds`）：仍标 pending 但已过截止时间的置为
 *   expired，包括最后一轮（sidecar 到点已取消它）；没到期的、不限时的、还没读到限时设置时的都不动
 *   （见 `approvalOverdue`）。
 *
 * 只改内存里的段：是否落库取决于调用方（`ensureThreadHydrated` 只在库内容与内存不一致时补存；
 * 改写过的段在增量基线里记为未同步，水合后的下一次保存随增量写回）。
 */
import type { ChatSegment } from "../entities/chat/types";
import { isTurnOfStream, streamRootTurnId } from "../entities/chat/userSteer";
import { TOOL_CALL_CANCELLED_META } from "../features/chat/tool-output/cancelledHints";
import { isPendingApprovalOverdue } from "../features/chat/decision-card/approvalOverdue";
import { normalizeLoadedSegments, normalizeParsedSegments } from "./historyLegacy";
import {
  COMPACT_INTERRUPTED_META,
  COMPACT_STATUS_FAILED,
  COMPACT_STATUS_RUNNING,
} from "./interruptedTurnConstants";

const APPROVAL_EXPIRED = "expired";

function lastAssistantRoot(segments: readonly ChatSegment[]): string | null {
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    if (segments[i].role === "assistant") return streamRootTurnId(segments[i].turnId);
  }
  return null;
}

function settledMetadata(
  segment: ChatSegment,
  answered: ReadonlySet<string | undefined>,
): Record<string, unknown> | null {
  const metadata = segment.metadata ?? {};
  if (
    segment.segType === "compact_status" &&
    (metadata.status ?? COMPACT_STATUS_RUNNING) === COMPACT_STATUS_RUNNING
  ) {
    return { ...metadata, status: COMPACT_STATUS_FAILED, [COMPACT_INTERRUPTED_META]: true };
  }
  if (
    segment.segType === "tool_call" &&
    !answered.has(segment.toolCallId) &&
    metadata[TOOL_CALL_CANCELLED_META] !== true
  ) {
    return { ...metadata, [TOOL_CALL_CANCELLED_META]: true };
  }
  return null;
}

/** 按 seqNo 排好序的段 → 收尾后的段；没有需要改的段时原样返回同一数组。 */
export function settleStaleLoadedTurns(segments: ChatSegment[]): ChatSegment[] {
  const liveRoot = lastAssistantRoot(segments);
  const answered = new Set<string | undefined>();
  for (const segment of segments) {
    if (segment.segType === "tool_result") answered.add(segment.toolCallId);
  }
  let changed = false;
  const now = Date.now();
  const settled = segments.map((segment) => {
    if (segment.role !== "assistant") return segment;
    if (isPendingApprovalOverdue(segment, now)) {
      changed = true;
      return { ...segment, metadata: { ...segment.metadata, status: APPROVAL_EXPIRED } };
    }
    if (isTurnOfStream(segment.turnId, liveRoot)) return segment;
    const metadata = settledMetadata(segment, answered);
    if (!metadata) return segment;
    changed = true;
    return { ...segment, metadata };
  });
  return changed ? settled : segments;
}

function settleNormalized(
  normalized: ReturnType<typeof normalizeLoadedSegments>,
): ReturnType<typeof normalizeLoadedSegments> {
  if (normalized.migrated) return normalized;
  return { ...normalized, segments: settleStaleLoadedTurns(normalized.segments) };
}

/** 对话页 / 全量水合读库用：`normalizeLoadedSegments` 之后给早已结束的轮次补收尾。 */
export function normalizeSettledSegments(
  threadId: string,
  raw: string,
): ReturnType<typeof normalizeLoadedSegments> {
  return settleNormalized(normalizeLoadedSegments(threadId, raw));
}

export interface SettledHistory {
  segments: ChatSegment[];
  migrated: boolean;
  /** 该段是否原样来自库（没有被读出时的规范化 / 补收尾改写）。 */
  isVerbatim: (segment: ChatSegment) => boolean;
}

/** 完整水合读库用：同 `normalizeSettledSegments`，另外能分辨哪些段原样来自库（供预置增量基线）。 */
export function readSettledHistory(threadId: string, raw: string): SettledHistory {
  return settleParsedHistory(threadId, JSON.parse(raw || "[]"));
}

/** 必须收齐所有块再补收尾：工具调用与结果可能不在同一块。只记录改写过的对象。 */
export function settleParsedHistory(threadId: string, rows: unknown[]): SettledHistory {
  const changed = new WeakSet<ChatSegment>();
  const normalized = normalizeParsedSegments(threadId, rows, (segment) => changed.add(segment));
  const history = settleNormalized(normalized);
  if (history.segments !== normalized.segments) {
    history.segments.forEach((segment, index) => {
      if (segment !== normalized.segments[index]) changed.add(segment);
    });
  }
  return { ...history, isVerbatim: (segment) => !history.migrated && !changed.has(segment) };
}
