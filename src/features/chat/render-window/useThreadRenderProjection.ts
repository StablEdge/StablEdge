import { useMemo } from "react";
import { useChatStore } from "../../../stores/chatStore";
import { useConversationFindStore } from "../../conversation-find/conversationFindStore";
import { projectRenderSegments } from "./projectSegments";
import {
  hideWithdrawingSegments,
  useTurnWithdrawalStore,
} from "../../../stores/turnWithdrawalStore";

const EMPTY_SEGMENTS: never[] = [];

export function useThreadRenderProjection(threadId: string | null, active: boolean) {
  const revealRequest = useConversationFindStore((state) =>
    threadId ? state.revealByThread[threadId] : undefined,
  );
  const canonicalSegments = useChatStore((state) =>
    active && threadId ? (state.segmentsByThread[threadId] ?? EMPTY_SEGMENTS) : EMPTY_SEGMENTS,
  );
  const renderPage = useChatStore((state) =>
    active && threadId ? state.renderPagesByThread?.[threadId] : undefined,
  );
  // 子代理线程运行中只存在于内存（结束才落库），截掉的部分无法再分页取回。
  const isSubagent = useChatStore((state) => Boolean(threadId && state.subagentTabs?.[threadId]));
  // 撤回在途时先隐去这一轮及之后，确认停流前不删片段，失败时清掉登记即恢复。
  const withdrawing = useTurnWithdrawalStore((state) =>
    threadId ? state.pendingByThread[threadId] : undefined,
  );
  const segments = useMemo(
    () =>
      hideWithdrawingSegments(
        projectRenderSegments(canonicalSegments, renderPage, revealRequest?.segmentId, isSubagent),
        withdrawing,
      ),
    [canonicalSegments, renderPage, revealRequest?.segmentId, isSubagent, withdrawing],
  );
  return { segments, canonicalSegments, renderPage, revealRequest };
}
