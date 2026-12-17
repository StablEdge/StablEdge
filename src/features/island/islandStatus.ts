/**
 * 小球状态环：岛对话此刻需要用户注意什么。
 *
 * 优先级：等待用户（审批 / 提问）> 流式进行中 > 完成未读 > 空闲。数据全部来自 chatStore，
 * 不另起状态：审批 = `tool_permission` 段 `metadata.status === "pending"`；提问 = `ask_question`
 * 段还没有 `answer` 也没过期；两者都只在该对话仍在流式时算"待处理"，历史里遗留的旧卡片不算。
 *
 * 同一套判据也用于切换器里每一行的状态；小球状态环统计所有岛对话，按同一优先级取最高。
 */
import type { ChatSegment } from "../../entities/chat/segmentTypes";

export type IslandStatus = "idle" | "streaming" | "attention" | "unread";

export interface IslandStatusInput {
  streaming: boolean;
  unread: boolean;
  segments: readonly ChatSegment[];
}

export function hasPendingUserAction(segments: readonly ChatSegment[]): boolean {
  return segments.some((seg) => {
    const meta = seg.metadata ?? {};
    if (seg.segType === "tool_permission") return meta.status === "pending";
    if (seg.segType === "ask_question") return meta.answer === undefined && !meta.answerExpired;
    return false;
  });
}

/** 优先级：数字越大越需要用户注意。 */
export const ISLAND_STATUS_PRIORITY: Readonly<Record<IslandStatus, number>> = {
  idle: 0,
  unread: 1,
  streaming: 2,
  attention: 3,
};

const NO_SEGMENTS: readonly ChatSegment[] = [];

/** 从 chatStore 读一条对话状态所需的字段（结构类型，测试里可直接造）。 */
export interface IslandStatusSource {
  streamingByThread: Record<string, unknown>;
  completedUnreadThreadIds: readonly string[];
  segmentsByThread: Record<string, readonly ChatSegment[] | undefined>;
}

export function threadIslandStatus(source: IslandStatusSource, threadId: string): IslandStatus {
  return deriveIslandStatus({
    streaming: !!source.streamingByThread[threadId],
    unread: source.completedUnreadThreadIds.includes(threadId),
    segments: source.segmentsByThread[threadId] ?? NO_SEGMENTS,
  });
}

/** 多条对话取优先级最高的状态；没有对话即空闲。 */
export function aggregateIslandStatus(statuses: Iterable<IslandStatus>): IslandStatus {
  let top: IslandStatus = "idle";
  for (const status of statuses) {
    if (ISLAND_STATUS_PRIORITY[status] > ISLAND_STATUS_PRIORITY[top]) top = status;
  }
  return top;
}

/** 不在眼前的对话是否值得提醒（标题旁的小黄点）：等你处理或未读。 */
export function isIslandAlertStatus(status: IslandStatus): boolean {
  return status === "attention" || status === "unread";
}

export function deriveIslandStatus({
  streaming,
  unread,
  segments,
}: IslandStatusInput): IslandStatus {
  if (streaming && hasPendingUserAction(segments)) return "attention";
  if (streaming) return "streaming";
  if (unread) return "unread";
  return "idle";
}
