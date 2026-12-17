/**
 * 将 Task Builder 的本地 `ChatSegment[]` 适配为对话流处理器所需的 `StreamContext`，
 * 从而复用 `appendAssistantSegment` / tool handlers，避免再写一套 segment 合并逻辑。
 */
import type { ChatSegment } from "../../../entities/chat/types";
import type { ChatState } from "../../../stores/chatState";
import type { StreamContext } from "../../../stores/streamHandlers/streamSegments";

export function createBuilderStreamContext(
  threadId: string,
  assistantTurnId: string,
  getSegments: () => ChatSegment[],
  setSegments: (segments: ChatSegment[]) => void,
  scheduleSave: (threadId: string, segments: ChatSegment[]) => void,
): StreamContext {
  const snapshot = (): ChatState =>
    ({
      segmentsByThread: { [threadId]: getSegments() },
      statusTextByThread: {},
      statusText: null,
    }) as ChatState;

  return {
    threadId,
    assistantTurnId,
    get: snapshot,
    set: (partial) => {
      const prev = snapshot();
      const next = typeof partial === "function" ? partial(prev) : partial;
      const segments = next.segmentsByThread?.[threadId];
      if (segments) setSegments(segments);
    },
    scheduleSave,
  };
}
