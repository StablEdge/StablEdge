/**
 * 兜底模型切换 / 断网轮询 SSE 帧 → 提示段（docs/events.md §2.1.1）。
 *
 * - `model_failover`：每次切换追加一条 `model_failover` 段（与本轮上一条同一对 from→to 时不重复记；
 *   主模型恢复切回后又切走是新的一条），段元数据带 `respondedModelKey`（实际应答模型），供回复底部模型标签使用；
 *   reason=`primary_restored` 是切回主模型（from=兜底、to=主模型），同样一条段；新一帧的 from 就是上一条的 to
 *   （又从它切走）时，上一条段标 `failoverFailed`（提示条改说「也没有成功」，0.4.6-2）；
 * - `network_wait`：追加一条 waiting 态 `network_wait` 段（同轮已有 waiting 段则不重复）；
 * - `network_restored`：把本轮最后一条 waiting 段转为 restored 并写入等待时长；
 * - `output_limit_reached`：自动续写用满仍没写完（P-040c），追加一条 `output_limit` 段（同轮已有则不重复）。
 *
 * 提示段随 scheduleStreamingSave 落盘；historyBuilder 只认已知 segType，不会进入模型 history。
 */
import type {
  ChatSegment,
  ModelFailoverMetadata,
  NetworkWaitMetadata,
} from "../../entities/chat/types";
import { SSE_AGENT_EVENT } from "../../platform/events";
import type { ChatState } from "../chatState";
import { sortSegments, getNextSeqNo } from "../renderTurns";
import type { StreamContext } from "./streamSegments";
import { childContext } from "./streamSubagent";
import { patchWorker } from "./streamWorkers";
import {
  DEFAULT_NETWORK_POLL_INTERVAL_SECONDS,
  FAILOVER_REASON,
  NETWORK_WAIT_STATUS,
  NOTICE_SEG_TYPES,
  RESPONDED_MODEL_META_KEY,
} from "../../features/chat/model-failover/constants";
import { markLastFailoverFailed } from "../../features/chat/model-failover/turnFailoverSummary";

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function num(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function appendSegment(
  ctx: StreamContext,
  segType: ChatSegment["segType"],
  metadata: Record<string, unknown>,
  skip: (turnSegs: ChatSegment[]) => boolean,
) {
  const { threadId: tid, assistantTurnId } = ctx;
  ctx.set((s: ChatState) => {
    const segs = s.segmentsByThread[tid] || [];
    if (skip(segs.filter((seg) => seg.turnId === assistantTurnId))) return {};
    const newSeg: ChatSegment = {
      id: `seg-${tid}-${Date.now()}-${segType}-${segs.length}`,
      threadId: tid,
      turnId: assistantTurnId,
      seqNo: getNextSeqNo(segs),
      createdAt: Date.now(),
      role: "assistant",
      segType,
      content: "",
      metadata,
    };
    return {
      segmentsByThread: { ...s.segmentsByThread, [tid]: sortSegments([...segs, newSeg]) },
    };
  });
}

function isWaiting(seg: ChatSegment): boolean {
  return (
    seg.segType === NOTICE_SEG_TYPES.NETWORK_WAIT &&
    (seg.metadata as NetworkWaitMetadata | undefined)?.status === NETWORK_WAIT_STATUS.WAITING
  );
}

function markPreviousFailed(ctx: StreamContext, fromModel: string) {
  const { threadId: tid, assistantTurnId } = ctx;
  ctx.set((s: ChatState) => {
    const segs = s.segmentsByThread[tid] || [];
    const next = markLastFailoverFailed(segs, assistantTurnId, fromModel);
    return next === segs ? {} : { segmentsByThread: { ...s.segmentsByThread, [tid]: next } };
  });
}

export function handleModelFailover(evt: Record<string, unknown>, ctx: StreamContext) {
  const metadata: ModelFailoverMetadata = {
    fromModel: str(evt.from_model),
    toModel: str(evt.to_model),
    reason: str(evt.reason),
    source: str(evt.source),
  };
  // 又从上一次切过去的模型切走：那条提示不能再说「本轮已由它完成」。
  // 切回主模型是主模型恢复了，不说明上一次的目标失败。
  if (metadata.fromModel && metadata.reason !== FAILOVER_REASON.PRIMARY_RESTORED) {
    markPreviousFailed(ctx, metadata.fromModel);
  }
  // 切换目标就是此后应答的模型：随提示段落盘，回复底部标签（流式与历史回放）都读它。
  const persisted = { ...metadata, [RESPONDED_MODEL_META_KEY]: metadata.toModel };
  appendSegment(ctx, NOTICE_SEG_TYPES.MODEL_FAILOVER, persisted, (turnSegs) => {
    const last = turnSegs.filter((seg) => seg.segType === NOTICE_SEG_TYPES.MODEL_FAILOVER).at(-1);
    const meta = last?.metadata as ModelFailoverMetadata | undefined;
    return meta?.fromModel === metadata.fromModel && meta?.toModel === metadata.toModel;
  });
}

export function handleNetworkWait(evt: Record<string, unknown>, ctx: StreamContext) {
  const metadata: NetworkWaitMetadata = {
    status: NETWORK_WAIT_STATUS.WAITING,
    startedAt: num(evt.started_at, Date.now()),
    pollIntervalSeconds: num(evt.poll_interval, DEFAULT_NETWORK_POLL_INTERVAL_SECONDS),
  };
  appendSegment(ctx, NOTICE_SEG_TYPES.NETWORK_WAIT, { ...metadata }, (turnSegs) =>
    turnSegs.some(isWaiting),
  );
}

export function handleNetworkRestored(evt: Record<string, unknown>, ctx: StreamContext) {
  const { threadId: tid, assistantTurnId } = ctx;
  ctx.set((s: ChatState) => {
    const segs = s.segmentsByThread[tid] || [];
    const target = [...segs]
      .reverse()
      .find((seg) => seg.turnId === assistantTurnId && isWaiting(seg));
    if (!target) return {};
    const metadata: NetworkWaitMetadata = {
      ...(target.metadata as unknown as NetworkWaitMetadata),
      status: NETWORK_WAIT_STATUS.RESTORED,
      waitedSeconds: num(evt.waited_seconds, 0),
    };
    return {
      segmentsByThread: {
        ...s.segmentsByThread,
        [tid]: segs.map((seg) => (seg === target ? { ...seg, metadata: { ...metadata } } : seg)),
      },
    };
  });
}

export function handleOutputLimitReached(_evt: Record<string, unknown>, ctx: StreamContext) {
  appendSegment(ctx, NOTICE_SEG_TYPES.OUTPUT_LIMIT, {}, (turnSegs) =>
    turnSegs.some((seg) => seg.segType === NOTICE_SEG_TYPES.OUTPUT_LIMIT),
  );
}

/** worker_* 版本：按 worker_id 写入子代理隐藏子线程。 */
export function handleWorkerModelFailover(evt: Record<string, unknown>, ctx: StreamContext) {
  const child = childContext(evt, ctx);
  if (child) handleModelFailover(evt, child);
  // 父对话里的卡片也要知道实际应答模型：模型标签按它显示。
  const workerId = str(evt.worker_id);
  const toModel = str(evt.to_model);
  if (workerId && toModel) patchWorker(ctx, workerId, { respondedModelKey: toModel });
}

export function handleWorkerNetworkWait(evt: Record<string, unknown>, ctx: StreamContext) {
  const child = childContext(evt, ctx);
  if (child) handleNetworkWait(evt, child);
}

export function handleWorkerNetworkRestored(evt: Record<string, unknown>, ctx: StreamContext) {
  const child = childContext(evt, ctx);
  if (child) handleNetworkRestored(evt, child);
}

/** 本文件处理的全部帧：提示条落持久段（worker_* 写子线程），由 streamHandlers/index.ts 展开登记。 */
export const FAILOVER_EVENT_HANDLERS: Record<
  string,
  (evt: Record<string, unknown>, ctx: StreamContext) => void
> = {
  [SSE_AGENT_EVENT.MODEL_FAILOVER]: handleModelFailover,
  [SSE_AGENT_EVENT.NETWORK_WAIT]: handleNetworkWait,
  [SSE_AGENT_EVENT.NETWORK_RESTORED]: handleNetworkRestored,
  [SSE_AGENT_EVENT.OUTPUT_LIMIT_REACHED]: handleOutputLimitReached,
  [SSE_AGENT_EVENT.WORKER_MODEL_FAILOVER]: handleWorkerModelFailover,
  [SSE_AGENT_EVENT.WORKER_NETWORK_WAIT]: handleWorkerNetworkWait,
  [SSE_AGENT_EVENT.WORKER_NETWORK_RESTORED]: handleWorkerNetworkRestored,
};
