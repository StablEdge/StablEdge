/**
 * 子代理 / Team 成员提问卡的收尾：该 worker 结束（worker_done）时，它名下还没回答的提问卡
 * 已不可能再被 sidecar 认领（超时后子代理继续跑完、或被中止），就地标记为过期，和普通提问卡
 * 在本轮流结束时的处理一致。只按卡片来源的 workerId 匹配，父对话自己的卡与别的 worker 的卡不动。
 */
import type { ChatSegment } from "../../entities/chat/types";
import { readQuestionSource } from "../../entities/chat/questionSource";
import type { ChatState } from "../chatState";
import type { StreamContext } from "./streamSegments";

function isOpenQuestionOf(segment: ChatSegment, workerId: string): boolean {
  if (segment.segType !== "ask_question") return false;
  const meta = segment.metadata;
  if (meta?.answer || meta?.answerExpired) return false;
  return readQuestionSource(meta)?.workerId === workerId;
}

/** 把 `workerId` 名下未回答的提问卡标为过期；返回改了几张（调用方据此决定是否落库）。 */
export function expireWorkerQuestions(ctx: StreamContext, workerId: string): number {
  if (!workerId) return 0;
  const { threadId: tid } = ctx;
  const segments = ctx.get().segmentsByThread[tid];
  const count = segments?.filter((segment) => isOpenQuestionOf(segment, workerId)).length ?? 0;
  if (count === 0) return 0;
  ctx.set((s: ChatState) => ({
    segmentsByThread: {
      ...s.segmentsByThread,
      [tid]: (s.segmentsByThread[tid] || []).map((segment) =>
        isOpenQuestionOf(segment, workerId)
          ? { ...segment, metadata: { ...segment.metadata, answerExpired: true } }
          : segment,
      ),
    },
  }));
  return count;
}

/** `worker_done` 帧的处理入口：取帧里的 worker_id。 */
export function handleWorkerQuestionsDone(
  evt: Record<string, unknown>,
  ctx: StreamContext,
): number {
  const workerId = typeof evt.worker_id === "string" ? evt.worker_id : "";
  return expireWorkerQuestions(ctx, workerId);
}
