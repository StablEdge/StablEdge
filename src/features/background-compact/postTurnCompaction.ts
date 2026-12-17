/**
 * 轮后完成的后台压缩（非阻断式上下文压缩设计 §5.2「轮后完成」）。
 *
 * 流结束时 sidecar 把锚点已确认、还没换入的任务移交 worker 通道（`kind=compaction`），前端暂存留着
 * （`keepPendingCompactionAfterTurn`）。任务做完后后台轮询在对话空闲时按 kind 认领，逐条校验：
 *
 * - 暂存还在且是同一个 compaction_id（应用重载、或新任务启动覆盖了暂存时作废）；
 * - 切点仍映射到暂存时的 `coversThroughSeqNo`，覆盖区指纹与轮末一致（没被回退、编辑）；
 * - 切点之后没有更新的摘要段（之后又压缩过，这份已过时）。
 *
 * 通过就像轮内换入一样写摘要段（带 `coversThroughSeqNo`）并立即落盘，再结算为已送达；不通过结算为作废。
 * 不唤醒新一轮：下一轮按摘要重建历史即可。认领返回时对话又忙起来就释放认领，等它空闲再来。
 */
import type { ChatSegment } from "../../entities/chat/types";
import { WORKER_KIND } from "../../generated/ipc_constants";
import { captureAccountScopeToken, type AccountScopeToken } from "../../platform/accountScope";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { flushThreadSave, scheduleSave } from "../../stores/chatPersistence";
import { useChatStore } from "../../stores/chatStore";
import { sortSegments } from "../../stores/renderTurns";
import { handleCompact } from "../../stores/streamHandlers/streamCompact";
import type { StreamContext } from "../../stores/streamHandlers/streamSegments";
import { useBackgroundCompactStore } from "./backgroundCompactStore";
import { coveredPrefixFingerprint, resolveCoversThroughSeqNo } from "./compactAnchor";

interface CompactionClaimItem {
  worker_id?: string;
  payload?: Record<string, unknown>;
}

interface CompactionClaim {
  claim_id: string;
  results: CompactionClaimItem[];
}

export interface PostTurnDeps {
  /** 对话正在答或在切模式：认领要释放，不能在流进行中改写历史。 */
  busy: (threadId: string) => boolean;
  /** 结算认领（带瞬时错误重试，由轮询提供）。 */
  settle: (claimId: string, delivered: boolean, discard: boolean) => Promise<void>;
}

function segmentsOf(threadId: string): ChatSegment[] {
  return useChatStore.getState().segmentsByThread[threadId] || [];
}

/** 校验通过返回摘要覆盖到的 seqNo，否则 `null`（原因写日志）。 */
export function verifyPostTurnCompaction(
  threadId: string,
  payload: Record<string, unknown>,
): number | null {
  const compactionId = typeof payload.compaction_id === "string" ? payload.compaction_id : "";
  const pending = useBackgroundCompactStore.getState().byThread[threadId];
  const reject = (reason: string) => {
    logger.info(`轮后压缩结果作废 thread=${threadId} compaction=${compactionId} reason=${reason}`);
    return null;
  };
  if (!compactionId || pending?.compactionId !== compactionId) return reject("no_pending");
  const segments = segmentsOf(threadId);
  const covers = resolveCoversThroughSeqNo(segments, payload.cut_anchor);
  if (covers === null || covers !== pending.coversThroughSeqNo) return reject("cut_moved");
  if (coveredPrefixFingerprint(segments, covers) !== pending.prefixFingerprint) {
    return reject("prefix_changed");
  }
  if (segments.some((segment) => segment.segType === "summary" && segment.seqNo > covers)) {
    return reject("superseded");
  }
  return covers;
}

/** 摘要段挂在最后一轮上，和轮内换入的位置一致；保存走立即落盘（没有流收尾替它保存）。 */
function applyPostTurnCompaction(
  threadId: string,
  payload: Record<string, unknown>,
  covers: number,
  scopeToken: AccountScopeToken,
): void {
  const sorted = sortSegments(segmentsOf(threadId));
  const ctx: StreamContext = {
    threadId,
    scopeToken,
    assistantTurnId: sorted[sorted.length - 1]?.turnId ?? "",
    get: useChatStore.getState,
    set: useChatStore.setState,
    scheduleSave,
  };
  handleCompact(payload, ctx, { coversThroughSeqNo: covers, background: true });
}

/** 认领并换入轮后完成的压缩结果；释放了认领（结果还在待认领）时返回 `false`，调用方应稍等再试。 */
export async function deliverCompactions(threadId: string, deps: PostTurnDeps): Promise<boolean> {
  const claim = (await invokeCmd(CMD.AGENT_WORKERS_CLAIM, {
    threadId,
    kind: WORKER_KIND.COMPACTION,
  })) as unknown as CompactionClaim | null;
  if (!claim?.claim_id || !claim.results?.length) return true;
  const scopeToken = captureAccountScopeToken();
  // 对话又忙起来、或账号正在切换：释放认领，结果留给下一次。
  if (deps.busy(threadId) || !scopeToken) {
    await deps.settle(claim.claim_id, false, false);
    return false;
  }
  const store = useBackgroundCompactStore.getState();
  let applied = false;
  for (const item of claim.results) {
    const payload = item.payload;
    if (!payload) continue;
    const covers = verifyPostTurnCompaction(threadId, payload);
    if (covers !== null) {
      applyPostTurnCompaction(threadId, payload, covers, scopeToken);
      applied = true;
    }
    if (typeof payload.compaction_id === "string") store.clear(threadId, payload.compaction_id);
  }
  if (applied) await flushThreadSave(threadId, segmentsOf(threadId));
  await deps.settle(claim.claim_id, applied, !applied);
  return true;
}
