/**
 * 多流并行的流式运行态纯辅助（无副作用，可单测）。
 *
 * `streamingByThread` 是按 thread 的在途流真源；`isStreaming` /
 * `currentStreamingTurnId` 只是"当前激活 thread"的镜像，便于既有 UI 直接消费。
 * 这里集中"写入/移除某 thread 的流态并同步镜像"的逻辑，避免散落各处口径不一。
 */
import type { ChatState, ThreadStreamRuntime } from "../chatState";

type StreamingMirror = Pick<
  ChatState,
  "streamingByThread" | "isStreaming" | "currentStreamingTurnId"
>;

/** 按激活 thread 计算 `isStreaming` / `currentStreamingTurnId` 镜像。 */
export function deriveActiveStreamMirror(
  streamingByThread: Record<string, ThreadStreamRuntime>,
  activeThreadId: string | null,
): Pick<ChatState, "isStreaming" | "currentStreamingTurnId"> {
  const active = activeThreadId ? streamingByThread[activeThreadId] : undefined;
  return {
    isStreaming: Boolean(active),
    currentStreamingTurnId: active?.turnId ?? null,
  };
}

/** 写入某 thread 的在途流态，并同步激活镜像。 */
export function withThreadStreaming(
  state: ChatState,
  threadId: string,
  runtime: ThreadStreamRuntime,
): StreamingMirror {
  const streamingByThread = { ...state.streamingByThread, [threadId]: runtime };
  return {
    streamingByThread,
    ...deriveActiveStreamMirror(streamingByThread, state.activeThreadId),
  };
}

/** 移除某 thread 的在途流态（幂等），并同步激活镜像。 */
export function withoutThreadStreaming(state: ChatState, threadId: string): StreamingMirror {
  if (!state.streamingByThread[threadId]) {
    return {
      streamingByThread: state.streamingByThread,
      ...deriveActiveStreamMirror(state.streamingByThread, state.activeThreadId),
    };
  }
  const { [threadId]: _removed, ...rest } = state.streamingByThread;
  return {
    streamingByThread: rest,
    ...deriveActiveStreamMirror(rest, state.activeThreadId),
  };
}

/**
 * 只移除本轮自己（`streamId`）写入的流态；该 thread 已换成别的流（如恢复出的 Host 活动流）
 * 时原样保留，不误清别人的 streaming。
 */
export function withoutOwnThreadStreaming(
  state: ChatState,
  threadId: string,
  streamId: string,
): StreamingMirror {
  if (state.streamingByThread[threadId]?.streamId !== streamId) {
    return {
      streamingByThread: state.streamingByThread,
      ...deriveActiveStreamMirror(state.streamingByThread, state.activeThreadId),
    };
  }
  return withoutThreadStreaming(state, threadId);
}
