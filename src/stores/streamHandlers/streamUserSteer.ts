/**
 * `user_steer_applied`：主图在工具 → 思考之间把一条排队插话作为用户消息注入了。
 *
 * 前端据此：从队列删掉这条 → 写一条独立的插话用户段（`${root}-steer-N`）→ 之后的回答
 * 换到 `${root}-run-N`。落库顺序与模型看到的一致：工具结果 → 插话 → 回答，下一轮
 * `historyAssembly` 按回合归并时插话自成一条 human，modelContent / definitionState 原样回放。
 *
 * 两端都按 steer_id 去重：同一条插话已写过段（重复帧、断流补写）就只清队列。
 */
import type { ChatSegment } from "../../entities/chat/types";
import {
  parseAppliedUserSteer,
  steerRunCount,
  steerRunTurnId,
  steerUserTurnId,
  userSteerIdOf,
  userSteerMetadata,
  type AppliedUserSteer,
} from "../../entities/chat/userSteer";
import type { ChatState } from "../chatState";
import { withThreadStreaming } from "../chatActions/streamingState";
import { useQueuedMessageStore } from "../queuedMessageStore";
import { createSegment, getNextSeqNo } from "../renderTurns";
import type { StreamContext } from "./streamSegments";

export function hasUserSteerSegment(segments: readonly ChatSegment[], steerId: string): boolean {
  return segments.some((segment) => userSteerIdOf(segment) === steerId);
}

/** 在末尾追加一条插话用户段；已存在同 steer_id 的段时原样返回。 */
export function withUserSteerSegment(
  segments: ChatSegment[],
  threadId: string,
  turnId: string,
  applied: AppliedUserSteer,
): ChatSegment[] {
  if (hasUserSteerSegment(segments, applied.steerId)) return segments;
  const segment = createSegment(
    threadId,
    turnId,
    getNextSeqNo(segments),
    "user",
    "user",
    applied.content,
    { metadata: userSteerMetadata(applied) },
  );
  return [...segments, segment];
}

export function handleUserSteerApplied(evt: Record<string, unknown>, ctx: StreamContext) {
  const applied = parseAppliedUserSteer(evt);
  if (!applied) return;
  const { threadId: tid } = ctx;
  useQueuedMessageStore.getState().remove(tid, applied.steerId);
  const current = ctx.get().segmentsByThread[tid] || [];
  if (hasUserSteerSegment(current, applied.steerId)) return;
  injectUserTurn(ctx, current, (segments, turnId) =>
    withUserSteerSegment(segments, tid, turnId, applied),
  );
}

/**
 * 轮中注入（插话、后台送达）共用的换回合：在 `${root}-steer-N` 写一条用户段，之后的回答
 * 换到 `${root}-run-N`。两类注入共用 N 的编号，续接监听时按段里最大的 N 恢复。
 */
export function injectUserTurn(
  ctx: StreamContext,
  current: readonly ChatSegment[],
  write: (segments: ChatSegment[], turnId: string) => ChatSegment[],
): void {
  const { threadId: tid } = ctx;
  const root = ctx.rootAssistantTurnId ?? ctx.assistantTurnId;
  const run = (ctx.steerRun ?? steerRunCount(current, root)) + 1;
  const nextTurnId = steerRunTurnId(root, run);
  ctx.set((s: ChatState) => {
    const runtime = s.streamingByThread[tid];
    // 在途回合跟着换：列表按它判断哪一轮在流式，分叉也据此跳过在途回合。
    const owned = runtime && (!ctx.streamId || runtime.streamId === ctx.streamId) ? runtime : null;
    return {
      segmentsByThread: {
        ...s.segmentsByThread,
        [tid]: write(s.segmentsByThread[tid] || [], steerUserTurnId(root, run)),
      },
      ...(owned ? withThreadStreaming(s, tid, { ...owned, turnId: nextTurnId }) : {}),
    };
  });
  // 分发入口已先冲刷文本 / 工具入参缓冲，换回合不会把旧回合的尾巴写进新回合。
  ctx.rootAssistantTurnId = root;
  ctx.steerRun = run;
  ctx.assistantTurnId = nextTurnId;
}

/**
 * 续接已在跑的流（重启 / 切账号后恢复监听）：本条流已经注入过插话时，接着写最后一个续答回合，
 * 而不是把后续回答写回 root（那会排到插话前面）。
 */
export function resumeUserSteerContext(ctx: StreamContext): void {
  const root = ctx.rootAssistantTurnId ?? ctx.assistantTurnId;
  const run = steerRunCount(ctx.get().segmentsByThread[ctx.threadId] || [], root);
  if (run <= 0) return;
  ctx.rootAssistantTurnId = root;
  ctx.steerRun = run;
  ctx.assistantTurnId = steerRunTurnId(root, run);
}
