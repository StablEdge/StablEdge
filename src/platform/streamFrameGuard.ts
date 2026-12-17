/**
 * `agent_stream` 帧的线程守卫：所有监听者都会收到每一帧，先按 `stream_id` 过滤，
 * 再用宿主注入的 `stream_thread_id` 核对归属线程，防止帧被写进错误的线程。
 *
 * 字段缺失时放行（兼容旧宿主与前端自合成的帧）；不一致时丢弃并告警。
 * 日志里的 id 只记前缀。
 */
import { SSE_STREAM_ID_FIELD, SSE_STREAM_THREAD_ID_FIELD } from "./agentSseEvents";
import { logger } from "./log";

/** 日志里 thread / stream id 只记这么多字符，与 Rust `sse::LOG_ID_PREFIX_CHARS` 同值。 */
export const LOG_ID_PREFIX_CHARS = 16;

export function idPrefix(id: unknown): string {
  return typeof id === "string" ? id.slice(0, LOG_ID_PREFIX_CHARS) : "";
}

/** 帧带了宿主线程字段且与期望线程不同 → 是别人的帧。 */
export function isForeignThreadFrame(
  payload: Record<string, unknown>,
  expectedThreadId: string,
): boolean {
  const frameThread = payload[SSE_STREAM_THREAD_ID_FIELD];
  return typeof frameThread === "string" && frameThread !== expectedThreadId;
}

/**
 * 守卫入口：返回 true 表示该帧应被丢弃（已告警）。`source` 标明是哪个监听者，便于排查。
 */
export function rejectForeignThreadFrame(
  payload: Record<string, unknown>,
  expectedThreadId: string,
  source: string,
): boolean {
  if (!isForeignThreadFrame(payload, expectedThreadId)) return false;
  logger.warn(
    `[stream:guard] 丢弃线程不符的帧 source=${source} type=${String(payload.type ?? "")} ` +
      `stream=${idPrefix(payload[SSE_STREAM_ID_FIELD])} ` +
      `expected=${idPrefix(expectedThreadId)} got=${idPrefix(payload[SSE_STREAM_THREAD_ID_FIELD])}`,
  );
  return true;
}

/** 各监听者的 `source` 标签。 */
export const STREAM_GUARD_SOURCE = {
  CHAT: "chat",
  TASK_AGENT_NODE: "task_agent_node",
  TASK_BUILDER: "task_builder",
} as const;
