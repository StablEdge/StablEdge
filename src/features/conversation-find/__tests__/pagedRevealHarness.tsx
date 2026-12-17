/**
 * 分页历史对话的渲染装置：真实的投影、贴底、定位 hook + ChatMessageList。
 * 与 notificationReveal.integration.test.tsx 的 Harness 同构；数据与步进见 pagedRevealFixture.ts。
 */
import { useMemo } from "react";
import { ChatMessageList } from "../../../components/Chat/ChatMessageList";
import { useChatScroll } from "../../../components/Chat/useChatScroll";
import { buildRenderTurns } from "../../../stores/chatStore";
import { lastUserTurnId } from "../../chat/render-window/useQuestionJump";
import { trimLeadingPartialRound } from "../../chat/render-window/usePagedTurns";
import { useThreadRenderProjection } from "../../chat/render-window/useThreadRenderProjection";
import { useConversationFindReveal } from "../useConversationFindReveal";
import { PAGED_THREAD, lockSpy } from "./pagedRevealFixture";

const noop = () => {};

export function PagedHarness({ active }: { active: boolean }) {
  const { segments, renderPage, revealRequest } = useThreadRenderProjection(PAGED_THREAD, active);
  const turns = useMemo(
    () =>
      trimLeadingPartialRound(
        buildRenderTurns(segments),
        Boolean(renderPage?.hasMoreBefore),
        revealRequest?.segmentId,
      ),
    [renderPage?.hasMoreBefore, revealRequest?.segmentId, segments],
  );
  const scroll = useChatScroll({
    enabled: active,
    contentVersion: [turns],
    isStreaming: false,
    latestUserTurnId: lastUserTurnId(turns),
  });
  const lock = () => {
    lockSpy();
    scroll.lockAutoScroll();
  };
  useConversationFindReveal(active, PAGED_THREAD, scroll.scrollContainerRef, turns, lock);
  return (
    <ChatMessageList
      compact={false}
      turns={turns}
      isStreaming={false}
      currentStreamingTurnId={null}
      threadId={PAGED_THREAD}
      hasMoreHistory
      onLoadMoreHistory={noop}
      scrollContainerRef={scroll.scrollContainerRef}
      contentWrapRef={scroll.contentWrapRef}
      messagesEndRef={scroll.messagesEndRef}
      showScrollBtn
      resumeAutoScroll={scroll.resumeAutoScroll}
      onFillInput={noop}
      onQuoteMessage={noop}
      onExecutePlan={noop}
      onRevisePlan={noop}
    />
  );
}
