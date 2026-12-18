import { useMemo } from "react";
import { useChatStore } from "../../../stores/chatStore";
import { useConversationFindStore } from "../../conversation-find/conversationFindStore";
import { useAnchorWindow } from "./useAnchorWindow";
import { projectRenderSegments } from "./projectSegments";
import { joinAnchor } from "./anchorPages";
import { segmentMatchesAnchor } from "../../../entities/chat/planAnchor";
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
  const anchor = useAnchorWindow(
    threadId,
    active,
    revealRequest,
    canonicalSegments,
    renderPage?.segments,
    renderPage?.revision,
  );
  const target = revealRequest?.segmentId;
  const segments = useMemo(() => {
    // 先裁实况尾巴，独立窗口已有限额，不能再按最初命中裁一次，否则续读的内容会立即消失。
    let tail = projectRenderSegments(canonicalSegments, renderPage, target, isSubagent);
    if (
      target &&
      revealRequest?.revision !== undefined &&
      renderPage?.revision !== revealRequest.revision
    ) {
      // 旧页和新命中不在同一版本时，DOM 不能在新邻域到达之前先滚到旧偏移。
      tail = tail.filter((s) => !segmentMatchesAnchor(s, target) || canonicalSegments.includes(s));
    }
    const projected = anchor.rows ? joinAnchor(anchor.rows, tail, canonicalSegments) : tail;
    return hideWithdrawingSegments(projected, withdrawing);
  }, [
    anchor.rows,
    canonicalSegments,
    renderPage,
    target,
    revealRequest?.revision,
    isSubagent,
    withdrawing,
  ]);
  return { segments, canonicalSegments, renderPage, revealRequest, anchor };
}
