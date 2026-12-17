/**
 * 子代理隐藏线程的持久化放行：子线程实况由本地流构建，是它的权威来源；标记 hydrated 后
 * 持久化闸门才放行。库里已有历史的子线程（复用的实例线程、全量段已释放的线程）必须先把
 * 历史并入再放行，否则保存会用这几帧覆盖整条历史。读库失败保持未放行（宁可不存，不覆盖）。
 */
import type { ChatSegment } from "../../entities/chat/types";
import type { ChatState } from "../chatState";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { sortSegments, getNextSeqNo } from "../renderTurns";
import { markThreadHydrated, takeThreadReleased } from "../chatHydrationGate";
import { normalizeLoadedSegments } from "../historyBuilder";
import type { StreamContext } from "./streamSegments";

/**
 * 库内历史排在本次实况之前；实况段按序接在历史之后重新编号。实况里的用户段若与历史里
 * 某个用户段同一回合（释放后重放同一轮的 task / 插话），以历史为准，不再追加第二份。
 */
export function prependHistory(history: ChatSegment[], live: ChatSegment[]): ChatSegment[] {
  const known = new Set(history.map((segment) => segment.id));
  const userTurns = new Set(
    history.filter((segment) => segment.role === "user").map((segment) => segment.turnId),
  );
  let next = getNextSeqNo(history);
  const appended = live
    .filter((segment) => !known.has(segment.id))
    .filter((segment) => !(segment.role === "user" && userTurns.has(segment.turnId)))
    .map((segment) => ({ ...segment, seqNo: next++ }));
  return sortSegments([...history, ...appended]);
}

export async function hydrateSubagentThread(
  ctx: StreamContext,
  subTid: string,
  reusesHistory: boolean,
) {
  if (reusesHistory) {
    try {
      const raw = await invokeCmd(CMD.THREAD_MESSAGES_LOAD, { threadId: subTid });
      const { segments: history } = normalizeLoadedSegments(subTid, raw);
      if (history.length > 0) {
        ctx.set((s: ChatState) => ({
          segmentsByThread: {
            ...s.segmentsByThread,
            [subTid]: prependHistory(history, s.segmentsByThread[subTid] || []),
          },
        }));
      }
    } catch (e) {
      logger.warn("subagent history load failed; live run will not be persisted:", e);
      return;
    }
  }
  markThreadHydrated(subTid);
  const segments = ctx.get().segmentsByThread[subTid];
  if (segments?.length) ctx.scheduleSave(subTid, segments);
}

/**
 * 全量段已释放的子线程又来了 worker 帧（续聊、后台回放）：转去从库里读回历史并入后再放行
 * 保存，与复用实例线程同一条路。必须在写入这些帧之前调用。
 */
export function reviveReleasedSubagentThread(ctx: StreamContext, subTid: string): void {
  if (takeThreadReleased(subTid)) void hydrateSubagentThread(ctx, subTid, true);
}
