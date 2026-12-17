/**
 * 开发开关 `STREAM_TURN_AUDIT`：核对「流式时看到的」与「定稿后剩下的」是否一致。
 *
 * 默认关闭；`localStorage.setItem(STORAGE_KEY.DEV_STREAM_TURN_AUDIT, "1")` 后，从下一条流开始
 * 生效（每条流在首帧读一次开关）。开启后：
 * - 入口按帧类型计数；
 * - 终止帧处理前后各记一次本轮段统计（按 segType 计段数、tool_call 数、thinking 数）；
 * - 定稿后再记 `buildRenderTurns` 的 parts 数与折叠计划的工具 / 推理数，并附上帧计数。
 *
 * 全部走 `logger.warn` 并带 `[stream:audit]` 前缀：前端日志转发器只把 warn / error 落进宿主
 * host.log，打包版也一样。用 info 只会在 dev 控制台里出现，真机复盘拿不到；为一个默认关闭
 * 的诊断开关去扩宿主 `FrontendLogLevel`（specta 生成类型 + codegen）不值得。id 只记前缀。
 */
import type { ChatSegment } from "../../entities/chat/types";
import { logger } from "../../platform/log";
import { STORAGE_KEY } from "../../platform/storage";
import { idPrefix } from "../../platform/streamFrameGuard";
import { buildRenderTurns } from "../renderTurns";
import type { StreamContext } from "./streamSegments";

export const STREAM_TURN_AUDIT_PREFIX = "[stream:audit]";
export const STREAM_TURN_AUDIT_ON = "1";
/** 同时跟踪的流上限；没收到终止帧的流不会无限占内存。 */
const MAX_TRACKED_STREAMS = 64;
const ROLE_ASSISTANT = "assistant";
const SEG_TOOL_CALL = "tool_call";
const SEG_THINKING = "thinking";

export type StreamTurnAuditPhase = "before" | "after";

type FrameCounts = Record<string, number>;

/** 每条流一项：`false` 表示首帧读到开关是关的，后续帧零开销跳过。 */
const framesByStream = new Map<string, FrameCounts | false>();
/** 在途的 `render` 投影（动态 import 折叠计划后才落日志），供 `flushStreamTurnAudit` 等待。 */
const pendingRenders = new Set<Promise<void>>();

export function isStreamTurnAuditEnabled(): boolean {
  try {
    return (
      globalThis.localStorage?.getItem(STORAGE_KEY.DEV_STREAM_TURN_AUDIT) === STREAM_TURN_AUDIT_ON
    );
  } catch {
    return false;
  }
}

function trackedFrames(streamKey: string): FrameCounts | false {
  const existing = framesByStream.get(streamKey);
  if (existing !== undefined) return existing;
  if (framesByStream.size >= MAX_TRACKED_STREAMS) {
    const oldest = framesByStream.keys().next().value;
    if (oldest !== undefined) framesByStream.delete(oldest);
  }
  const created: FrameCounts | false = isStreamTurnAuditEnabled() ? {} : false;
  framesByStream.set(streamKey, created);
  return created;
}

/** `handleStreamEvent` 入口调用：按帧类型计数（开关关闭时只做一次 Map 查找）。 */
export function noteAuditFrame(streamKey: string, evtType: string): void {
  const counts = trackedFrames(streamKey);
  if (!counts) return;
  const key = evtType || "<empty>";
  counts[key] = (counts[key] ?? 0) + 1;
}

export interface TurnSegmentStats {
  segments: number;
  bySegType: Record<string, number>;
  toolCalls: number;
  thinking: number;
}

export function summarizeTurnSegments(
  segments: readonly ChatSegment[],
  turnId: string,
): TurnSegmentStats {
  const bySegType: Record<string, number> = {};
  let total = 0;
  for (const segment of segments) {
    if (segment.turnId !== turnId) continue;
    total += 1;
    bySegType[segment.segType] = (bySegType[segment.segType] ?? 0) + 1;
  }
  return {
    segments: total,
    bySegType,
    toolCalls: bySegType[SEG_TOOL_CALL] ?? 0,
    thinking: bySegType[SEG_THINKING] ?? 0,
  };
}

export interface TurnProjectionStats {
  parts: number;
  foldToolCount: number;
  foldThinkingCount: number;
}

/**
 * 把本轮段过一遍渲染投影。折叠计划模块挂着卡片组件依赖，只在开关打开时动态加载，
 * store 层平时不引它。
 */
export async function projectTurn(
  segments: ChatSegment[],
  turnId: string,
): Promise<TurnProjectionStats> {
  const turn = buildRenderTurns(segments).find(
    (item) => item.turnId === turnId && item.role === ROLE_ASSISTANT,
  );
  const parts = turn?.parts ?? [];
  const { buildTurnSegments } = await import("../../features/chat/turn-fold/foldPlan");
  let foldToolCount = 0;
  let foldThinkingCount = 0;
  for (const segment of buildTurnSegments(parts)) {
    if (segment.kind !== "fold") continue;
    foldToolCount += segment.toolCount;
    foldThinkingCount += segment.thinkingCount;
  }
  return { parts: parts.length, foldToolCount, foldThinkingCount };
}

function identity(ctx: StreamContext): string {
  return (
    `thread=${idPrefix(ctx.threadId)} turn=${idPrefix(ctx.assistantTurnId)} ` +
    `stream=${idPrefix(ctx.streamId)}`
  );
}

function formatStats(stats: TurnSegmentStats): string {
  return (
    `segs=${stats.segments} bySegType=${JSON.stringify(stats.bySegType)} ` +
    `tool_calls=${stats.toolCalls} thinking=${stats.thinking}`
  );
}

/**
 * 终止帧处理前（`before`）/ 后（`after`）各调一次。`after` 额外输出渲染投影与帧计数，
 * 并释放该流的计数。返回的 Promise 只为测试等待投影日志；调用方不必 await。
 */
export function auditStreamTurn(
  phase: StreamTurnAuditPhase,
  ctx: StreamContext,
  streamKey: string,
): Promise<void> {
  const counts = framesByStream.get(streamKey);
  if (!counts) return Promise.resolve();
  const segments = ctx.get().segmentsByThread[ctx.threadId] || [];
  const stats = summarizeTurnSegments(segments, ctx.assistantTurnId);
  logger.warn(`${STREAM_TURN_AUDIT_PREFIX} ${phase} ${identity(ctx)} ${formatStats(stats)}`);
  if (phase === "before") return Promise.resolve();
  framesByStream.delete(streamKey);
  const pending = projectTurn(segments, ctx.assistantTurnId).then(
    (projection) =>
      logger.warn(
        `${STREAM_TURN_AUDIT_PREFIX} render ${identity(ctx)} parts=${projection.parts} ` +
          `foldToolCount=${projection.foldToolCount} foldThinking=${projection.foldThinkingCount} ` +
          `frames=${JSON.stringify(counts)}`,
      ),
    (error: unknown) =>
      logger.warn(`${STREAM_TURN_AUDIT_PREFIX} render failed ${identity(ctx)}`, error),
  );
  pendingRenders.add(pending);
  void pending.finally(() => pendingRenders.delete(pending));
  return pending;
}

/**
 * 仅供测试：等所有在途的 `render` 投影日志写完。生产调用方 `void` 掉了 `auditStreamTurn`
 * 的返回值，测试拿不到那个 Promise，就靠这里确定性地等待（动态 import 在高负载下可能远超 1s）。
 */
export async function flushStreamTurnAudit(): Promise<void> {
  while (pendingRenders.size > 0) {
    await Promise.all([...pendingRenders]);
  }
}

/** 测试与账号切换用：丢掉所有在途计数。 */
export function resetStreamTurnAudit(): void {
  framesByStream.clear();
}
