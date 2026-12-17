/**
 * 后台（非阻断）压缩的 SSE handler（非阻断式上下文压缩设计 §5）。
 *
 * - `compact_background_started`：不插进行中卡片；把切点映射成 `coversThroughSeqNo`，连同切点之前
 *   segment 的指纹按 compaction_id 暂存，输入框上方显示「正在后台整理上下文」。
 * - `compact_applied`：按帧自带的切点（退而用暂存）写摘要 segment，并带上 `coversThroughSeqNo`
 *   （重建历史时其后的 segment 原样保留）。切点完全定位不了才不写。
 * - `compact_discarded`：清掉对应暂存与提示条。
 * - 流结束时仍在的暂存是 sidecar 移交轮后送达的任务（其余已先收到 `compact_discarded`）：保留等轮询认领，
 *   前缀指纹按轮末重取（`keepPendingCompactionAfterTurn`，见 `postTurnCompaction`）。
 */
import type { ChatSegment } from "../../entities/chat/types";
import { useBackgroundCompactStore } from "../../features/background-compact/backgroundCompactStore";
import {
  coveredPrefixFingerprint,
  resolveCoversThroughSeqNo,
} from "../../features/background-compact/compactAnchor";
import { MESSAGES_RETAINED_KEY } from "../../features/background-compact/backgroundCompactConstants";
import { logger } from "../../platform/log";
import { handleCompact } from "./streamCompact";
import type { StreamContext } from "./streamSegments";

function compactionIdOf(evt: Record<string, unknown>): string {
  return typeof evt.compaction_id === "string" ? evt.compaction_id : "";
}

function threadSegments(ctx: StreamContext) {
  return ctx.get().segmentsByThread[ctx.threadId] || [];
}

export function handleCompactBackgroundStarted(evt: Record<string, unknown>, ctx: StreamContext) {
  const compactionId = compactionIdOf(evt);
  if (!compactionId) return;
  const segments = threadSegments(ctx);
  const covers = resolveCoversThroughSeqNo(segments, evt.cut_anchor);
  if (covers === null) {
    // 映射不了，这次结果到了也只能作废：不登记，换入帧到达时因找不到暂存而丢弃。
    logger.warn(`后台压缩切点无法映射 thread=${ctx.threadId} compaction=${compactionId}`);
    return;
  }
  useBackgroundCompactStore.getState().start(ctx.threadId, {
    compactionId,
    coversThroughSeqNo: covers,
    prefixFingerprint: coveredPrefixFingerprint(segments, covers),
    tokensBefore: Number(evt.tokens_before) || 0,
    contextWindow: Number(evt.context_window) || 0,
  });
}

/**
 * 轮内送达的 applied 是 sidecar 已经换入、并按它自己的前缀校验通过之后才发的，这里作废只会让
 * 两端分叉，所以信任 sidecar：切点优先按帧自带的 `cut_anchor` 现算，算不出才用暂存的；前缀指纹
 * 只做诊断（plan 段推进 todo、token 撤回都会原地改写覆盖区，不代表 sidecar 的前缀变了）。
 */
export function handleCompactApplied(evt: Record<string, unknown>, ctx: StreamContext) {
  const compactionId = compactionIdOf(evt);
  if (!compactionId) {
    logger.warn(`后台压缩结果缺少 compaction_id，忽略 thread=${ctx.threadId}`);
    return;
  }
  const store = useBackgroundCompactStore.getState();
  const stashed = store.byThread[ctx.threadId];
  const pending = stashed?.compactionId === compactionId ? stashed : undefined;
  store.clear(ctx.threadId, compactionId);
  const segments = threadSegments(ctx);
  const covers = resolveCoversThroughSeqNo(segments, evt.cut_anchor) ?? pending?.coversThroughSeqNo;
  if (covers === undefined) {
    logger.warn(`后台压缩结果无法定位切点，丢弃 thread=${ctx.threadId} compaction=${compactionId}`);
    return;
  }
  if (pending && pending.coversThroughSeqNo !== covers) {
    logger.warn(
      `后台压缩切点与开始时不一致，按换入帧为准 thread=${ctx.threadId} compaction=${compactionId}`,
    );
  } else if (pending && coveredPrefixFingerprint(segments, covers) !== pending.prefixFingerprint) {
    logger.info(`后台压缩切点前的段有原地改写 thread=${ctx.threadId} compaction=${compactionId}`);
  }
  const retained = Number(evt[MESSAGES_RETAINED_KEY]);
  handleCompact(evt, ctx, {
    coversThroughSeqNo: covers,
    background: true,
    ...(Number.isInteger(retained) && retained > 0 ? { messagesRetained: retained } : {}),
  });
}

/**
 * 流结束：留下暂存等轮后认领。与轮内换入同口径，本轮里对覆盖区的原地改写（plan 段推进、token 撤回）
 * 不算前缀变化，指纹按轮末的 segment 重取；之后再变（回退、编辑）才让轮后结果作废。
 */
export function keepPendingCompactionAfterTurn(threadId: string, segments: ChatSegment[]) {
  const store = useBackgroundCompactStore.getState();
  const pending = store.byThread[threadId];
  if (!pending) return;
  store.start(threadId, {
    ...pending,
    prefixFingerprint: coveredPrefixFingerprint(segments, pending.coversThroughSeqNo),
  });
}

export function handleCompactDiscarded(evt: Record<string, unknown>, ctx: StreamContext) {
  const compactionId = compactionIdOf(evt);
  // 缺 id 时不清：避免误清同一对话里另一个仍在途的任务（流结束时 streamEnd 会兜底清理）。
  if (compactionId) useBackgroundCompactStore.getState().clear(ctx.threadId, compactionId);
  logger.info(
    `后台压缩已丢弃 thread=${ctx.threadId} compaction=${compactionId} reason=${String(evt.reason ?? "")}`,
  );
}
