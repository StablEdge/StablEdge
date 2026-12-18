/**
 * 消息列表按轮分组文件，内容溢出时才显示右侧问题导航。
 * 回到底部按钮由 useChatScroll 控制。
 * 只读分叉来源、补页中标记与定位目标，其余通过 props 注入，memo 后输入框按键不重渲染列表。
 */
import { memo, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { ChatEmptyState } from "./ChatEmptyState";
import { ChatScrollToBottomButton } from "./ChatScrollToBottomButton";
import type { FillInputHandler } from "./chatInput";
import { ChatQuestionNav } from "./ChatQuestionNav";
import type { RenderTurn, StoredPlan } from "../../stores/chatStore";
import type { RevisePlanHandler } from "../../entities/chat/planTypes";
import { ForkOriginDivider, useThreadForkOrigin } from "./ForkOriginDivider";
import { ModelSwitchDivider } from "./ModelSwitchDivider";
import { findModelSwitches, precedingModelByQuestion, precedingModelByRound } from "./modelSwitch";
import { roundIdForSegment, splitLatestRound, type RenderRound } from "../../stores/historyWindow";
import { useChatStore } from "../../stores/chatStore";
import {
  useNavigationRevealRelease,
  usePendingRevealSegmentId,
} from "../../features/conversation-find/useNavigationReveal";
import { useQuestionNav, type UserQuestionAnchor } from "./useQuestionNav";
import {
  findActivePlanPart,
  type ActivePlanPart,
  type DockedTodoPart,
} from "./ChatMessageList.logic";
import { PREF_KEY_CHAT_PIN_SENT_AFTER_DONE } from "../Layout/layoutPrefs";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import {
  LATER_PREFETCH_ROOT_MARGIN,
  useHistoryAutoLoader,
} from "../../features/chat/render-window/useHistoryAutoLoader";
import { useLatestRoundFiller } from "../../features/chat/render-window/useLatestRoundFiller";
import { PrependScrollAnchor } from "../../features/chat/render-window/PrependScrollAnchor";
import { useRoundVisibility } from "../../features/chat/render-window/useRoundVisibility";
import { useRoundWindow } from "../../features/chat/render-window/useRoundWindow";
import { useStableRounds } from "../../features/chat/render-window/useStableRounds";
import { useAnchorFocus, type AnchorFocus } from "../../features/chat/render-window/useAnchorFocus";
import { COMPOSER_INSET_VAR } from "../../features/chat/useFloatingComposer";
import {
  isRoundLeadPinned,
  ROUND_LEAD_KIND,
  roundBlockClassName,
  roundLeadKind,
  type RoundLeadKind,
} from "../../features/chat/render-window/roundPin";
import { RoundStartPlaceholder } from "../../features/chat/render-window/RoundStartPlaceholder";
import { TurnBlock, type PlanHandler } from "../../features/chat/render-window/TurnBlock";
import { sendAnchorId } from "../../features/chat/system-turn/systemTurn";
import { SystemTurnPin } from "../../features/chat/system-turn/SystemTurnPin";
import {
  CHAT_SCROLL_ROOT_ATTR,
  PIN_BACKDROP_CLASS,
} from "../../features/chat/system-turn/constants";
import {
  CHAT_COLUMN_CONTAINER_CLASS,
  ChatColumnContent,
  ChatColumnResizeHandles,
  useChatColumn,
} from "../../features/chat/wide-column";

interface ChatMessageListProps {
  compact: boolean;

  turns: RenderTurn[];
  navigationQuestions?: UserQuestionAnchor[];
  anchorFocus?: AnchorFocus;
  isStreaming: boolean;
  currentStreamingTurnId: string | null;
  threadId: string | null;
  /** 已显示在输入框上方进度条里的 todo 清单，正文里不再重复渲染。 */
  dockedTodo?: DockedTodoPart | null;

  /** 是否仍有更早历史可加载（显示顶部加载提示 + 手动按钮兜底）。 */
  hasMoreHistory: boolean;
  onLoadMoreHistory: () => void;
  /** 空白对话且输入框居中时，问候语贴列表底部（紧挨输入框）而不是在列表中间。 */
  emptyAlignBottom?: boolean;
  /** 专注模式下空态标题换成专注文案。 */
  focusMode?: boolean;
  onQuestionFocus?: (question: UserQuestionAnchor | null) => void;
  /** 导航程序化滚动前先锁定并持有自动贴底，返回交还函数；持有被用户撤销时调用 onCancel。 */
  onBeforeNavigate?: (onCancel?: () => void) => (() => void) | void;

  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  contentWrapRef: React.RefObject<HTMLDivElement | null>;
  messagesEndRef: React.RefObject<HTMLDivElement | null>;

  // Scroll
  showScrollBtn: boolean;
  resumeAutoScroll: () => void;

  // Bubble handlers
  onFillInput: FillInputHandler;
  onQuoteMessage: (text: string) => void;
  onExecutePlan: (
    turnId: string,
    plan: StoredPlan,
    answeredQuestions?: Record<string, string>,
  ) => void;
  onRevisePlan: RevisePlanHandler;
}

interface RoundBlockProps {
  round: RenderRound;
  pinned: boolean;
  leadKind: RoundLeadKind;
  activePlanPart: ActivePlanPart | null;
  dockedTodoTurnId: string | null;
  dockedTodoSeqNo: number | null;
  threadId: string | null;
  /** 本轮含分叉点时为父对话 id，其余轮次为 null。 */
  forkParentThreadId: string | null;
  /** 本轮之前最近一次助手回复所用的模型，用来画模型切换分割线。 */
  precedingModelKey: string;
  isStreaming: boolean;
  currentStreamingTurnId: string | null;
  onFillInput: FillInputHandler;
  onQuoteMessage: (text: string) => void;
  onExecutePlan: PlanHandler;
  onRevisePlan: RevisePlanHandler;
}

// 最新轮必须和历史轮走同一个数组、同一套 key，只靠 className 切 sticky：一旦让它
// 单独占一个子节点槽位，每次发送都会把上一轮整棵子树跨槽位卸载重建，而子树里的
// Monaco diff / 流式 markdown 在 teardown 时抛错会击穿 WindowErrorBoundary
// （每个 XMarkdown 外层的 MarkdownErrorBoundary 自身也在被卸载，接不住）。
const RoundBlock = memo(function RoundBlock({
  round,
  pinned,
  leadKind,
  activePlanPart,
  dockedTodoTurnId,
  dockedTodoSeqNo,
  forkParentThreadId,
  precedingModelKey,
  ...turnProps
}: RoundBlockProps) {
  const modelSwitches = new Map(
    findModelSwitches(round.turns, precedingModelKey).map((change) => [
      change.beforeTurnId,
      change,
    ]),
  );
  const renderModelSwitch = (turnId: string) => {
    const change = modelSwitches.get(turnId);
    return change ? (
      <ModelSwitchDivider key={`model-switch-${turnId}`} from={change.from} to={change.to} />
    ) : null;
  };
  const [leadTurn, ...tailTurns] = round.turns;
  const bubblePinned = pinned && leadKind === ROUND_LEAD_KIND.BUBBLE;
  return (
    <div data-round-id={round.id} className={roundBlockClassName(pinned, leadKind)}>
      {renderModelSwitch(leadTurn.turnId)}
      {/* 系统轮：原位提示条不动，前面插一个不占位的 sticky 精简条；占位条自己吸顶。 */}
      {pinned && leadKind === ROUND_LEAD_KIND.SYSTEM && (
        <SystemTurnPin turn={leadTurn} threadId={turnProps.threadId} />
      )}
      {leadKind === ROUND_LEAD_KIND.PLACEHOLDER && (
        <div
          data-chat-pinned-lead={pinned ? "" : undefined}
          className={pinned ? `sticky top-0 z-10 ${PIN_BACKDROP_CLASS}` : ""}
        >
          <RoundStartPlaceholder threadId={turnProps.threadId} />
        </div>
      )}
      {/* 底部遮罩画在盒外：占进布局会让吸顶轮的气泡与回答比不吸顶时多隔一段。
          data-chat-pinned-lead 供产物小窗避让（ARTIFACT_PEEK_AVOID_ATTR），不盖住吸顶气泡。 */}
      <div
        data-chat-pinned-lead={bubblePinned ? "" : undefined}
        className={bubblePinned ? `sticky top-0 z-10 ${PIN_BACKDROP_CLASS}` : ""}
      >
        <TurnBlock turn={leadTurn} {...turnProps} />
      </div>
      {tailTurns.flatMap((turn) => [
        renderModelSwitch(turn.turnId),
        <TurnBlock
          key={turn.turnId}
          turn={turn}
          {...turnProps}
          hidePinnedPlan={turn.turnId === activePlanPart?.turnId}
          dockedTodoSeqNo={turn.turnId === dockedTodoTurnId ? dockedTodoSeqNo : null}
        />,
      ])}
      {forkParentThreadId && <ForkOriginDivider parentThreadId={forkParentThreadId} />}
    </div>
  );
});

export const ChatMessageList = memo(function ChatMessageList({
  compact,
  turns,
  navigationQuestions,
  anchorFocus,
  isStreaming,
  currentStreamingTurnId,
  threadId,
  dockedTodo = null,
  hasMoreHistory,
  onLoadMoreHistory,
  emptyAlignBottom = false,
  focusMode = false,
  onQuestionFocus,
  onBeforeNavigate,
  scrollContainerRef,
  contentWrapRef,
  messagesEndRef,
  showScrollBtn,
  resumeAutoScroll,
  onFillInput,
  onQuoteMessage,
  onExecutePlan,
  onRevisePlan,
}: ChatMessageListProps) {
  const { t } = useTranslation("chat");
  const forkOrigin = useThreadForkOrigin(threadId);
  const { userTurn, restTurns } = useMemo(() => splitLatestRound(turns), [turns]);
  const activePlanPart = useMemo(() => findActivePlanPart(restTurns), [restTurns]);
  const pinSentAfterDone =
    useUiPreferences((s) => s.values[PREF_KEY_CHAT_PIN_SENT_AFTER_DONE]) !== "0";
  const shouldPinLatestRound = pinSentAfterDone || isStreaming || Boolean(activePlanPart);
  const loadingEarlier = useChatStore((s) =>
    threadId ? Boolean(s.renderPagesByThread?.[threadId]?.loadingEarlier) : false,
  );
  const revealSegmentId = usePendingRevealSegmentId(threadId);

  const rounds = useStableRounds(turns);
  // 按全部已加载轮次算，渲染窗口裁掉的轮次也不影响窗口首轮的判断。
  const questionPrecedingModels = useMemo(
    () => precedingModelByQuestion(navigationQuestions ?? []),
    [navigationQuestions],
  );
  const precedingModels = useMemo(
    () => precedingModelByRound(rounds, questionPrecedingModels),
    [questionPrecedingModels, rounds],
  );
  const latestRoundId = userTurn?.turnId ?? null;
  const sentByUser = sendAnchorId(userTurn) !== null;
  const releaseReveal = useNavigationRevealRelease(threadId, latestRoundId, sentByUser);
  const revealRoundId = useMemo(
    () => (revealSegmentId ? roundIdForSegment(rounds, revealSegmentId) : null),
    [revealSegmentId, rounds],
  );
  const roundWindow = useRoundWindow({
    rounds,
    scrollContainerRef,
    contentWrapRef,
    latestRoundId,
    sentByUser,
    busy: loadingEarlier || Boolean(revealSegmentId),
    revealRoundId,
  });
  const { visibleRounds, hasMoreAbove, hasMoreBelow, reveal, resetToTail } = roundWindow;
  useAnchorFocus(anchorFocus, scrollContainerRef, rounds, reveal);
  const windowedTurns = useMemo(
    () => (visibleRounds === rounds ? turns : visibleRounds.flatMap((round) => round.turns)),
    [rounds, turns, visibleRounds],
  );
  // 已加载但被窗口裁掉的轮次由 useQuestionNav 经 revealRound 放回窗口，挂载后定位。
  const questionNav = useQuestionNav({
    turns,
    questionAnchors: navigationQuestions,
    renderedTurns: windowedTurns,
    scrollContainerRef,
    contentRef: contentWrapRef,
    onRequestQuestionFocus: onQuestionFocus,
    onBeforeNavigate,
    revealRound: reveal,
    trimPauseRef: roundWindow.trimPauseRef,
  });
  // 对话区宽度档、问题导航让位与对话字体字号：变化时作废轮次的实测高度。
  const column = useChatColumn(scrollContainerRef, compact, emptyAlignBottom, questionNav.visible);
  useRoundVisibility(
    contentWrapRef,
    latestRoundId,
    useMemo(() => visibleRounds.map((round) => round.id).join("|"), [visibleRounds]),
    column.layoutKey,
    scrollContainerRef,
  );
  const contentVersion = windowedTurns.length + (navigationQuestions?.length ?? 0);
  const historySentinelRef = useHistoryAutoLoader(
    !questionNav.jumping && (hasMoreAbove || hasMoreHistory),
    hasMoreAbove ? roundWindow.expandUp : onLoadMoreHistory,
    scrollContainerRef,
    contentVersion,
  );
  const laterSentinelRef = useHistoryAutoLoader(
    hasMoreBelow,
    roundWindow.expandDown,
    scrollContainerRef,
    contentVersion,
    LATER_PREFETCH_ROOT_MARGIN,
  );
  const scrollToBottom = useCallback(() => {
    releaseReveal();
    if (hasMoreBelow) resetToTail();
    resumeAutoScroll();
  }, [hasMoreBelow, releaseReveal, resetToTail, resumeAutoScroll]);

  useLatestRoundFiller(scrollContainerRef, contentWrapRef, hasMoreBelow ? null : latestRoundId);

  const renderRound = (round: RenderRound, index: number) => {
    const dockedHere = dockedTodo && round.turns.some((turn) => turn.turnId === dockedTodo.turnId);
    // 只有已加载记录的首轮可能从中间开始；窗口裁掉的上方轮次放回来之前不画占位条。
    const startMissing = index === 0 && hasMoreHistory && !hasMoreAbove;
    const pinned = isRoundLeadPinned(
      round,
      latestRoundId,
      shouldPinLatestRound,
      pinSentAfterDone,
      startMissing,
    );
    return (
      <RoundBlock
        key={`round-${round.id}`}
        round={round}
        pinned={pinned}
        leadKind={roundLeadKind(round, startMissing)}
        activePlanPart={round.id === latestRoundId ? activePlanPart : null}
        dockedTodoTurnId={dockedHere ? dockedTodo.turnId : null}
        dockedTodoSeqNo={dockedHere ? dockedTodo.part.seqNo : null}
        threadId={threadId}
        forkParentThreadId={
          forkOrigin && round.turns.some((turn) => turn.turnId === forkOrigin.anchorTurnId)
            ? forkOrigin.threadId
            : null
        }
        precedingModelKey={precedingModels.get(round.id) ?? ""}
        isStreaming={isStreaming}
        currentStreamingTurnId={currentStreamingTurnId}
        onFillInput={onFillInput}
        onQuoteMessage={onQuoteMessage}
        onExecutePlan={onExecutePlan}
        onRevisePlan={onRevisePlan}
      />
    );
  };

  return (
    // 滚动条隐藏由 .sd-anchorWrap 无条件承担，不能按导航显隐切 class 导致布局振荡。
    // 空白新对话时按内容撑高，避免矮窗口下问候语被截断。
    <div
      className={`relative isolate flex-1 sd-anchorWrap ${CHAT_COLUMN_CONTAINER_CLASS} ${
        emptyAlignBottom ? "flex flex-col justify-end" : "min-h-0"
      }`}
    >
      {/* 只挂载渲染窗口内的轮次（useRoundWindow）；顶部增删的补偿交给浏览器原生 scroll anchoring
          + PrependScrollAnchor 兜底。哨兵始终挂载，轮间距的 margin 结构不随窗口状态变化。
          上边距放在内容列而不是滚动容器：sticky 吸在滚动容器内边距的下沿，容器带上内边距时
          吸顶气泡上方会露出上一轮的尾巴。 */}
      <div
        ref={scrollContainerRef}
        {...{ [CHAT_SCROLL_ROOT_ATTR]: "" }}
        className={`${emptyAlignBottom ? "" : "absolute inset-0 "}overflow-y-auto ${
          compact ? "px-4 pb-4" : "px-6 pb-8"
        }`}
      >
        <ChatColumnContent ref={contentWrapRef} column={column}>
          <div
            ref={historySentinelRef}
            role="status"
            aria-live="polite"
            data-testid="history-sentinel"
          >
            {hasMoreHistory && <span className="sr-only">{t("message.loadEarlier")}</span>}
          </div>
          <PrependScrollAnchor
            firstRoundId={visibleRounds[0]?.id ?? null}
            scrollContainerRef={scrollContainerRef}
            contentWrapRef={contentWrapRef}
          >
            {turns.length === 0 ? (
              <ChatEmptyState
                compact={emptyAlignBottom}
                focusMode={focusMode}
                threadId={threadId}
              />
            ) : (
              visibleRounds.map(renderRound)
            )}
          </PrependScrollAnchor>
          {/* 悬浮输入区的占位：用元素高度而不是 padding，长高时内容盒变化才能触发贴底的 ResizeObserver。 */}
          <div
            aria-hidden="true"
            data-testid="composer-inset-spacer"
            style={{ height: `var(${COMPOSER_INSET_VAR}, 0px)` }}
          >
            <div ref={laterSentinelRef} data-testid="later-sentinel" />
          </div>
          <div ref={messagesEndRef} />
        </ChatColumnContent>
      </div>
      {/* 对话区两侧的宽度手柄：放在问题导航之前，两者贴近时导航盖在上面。 */}
      {!compact && <ChatColumnResizeHandles />}

      {questionNav.visible && (
        <ChatQuestionNav
          questions={questionNav.questions}
          activeIdx={questionNav.activeIdx}
          navRef={questionNav.navRef}
          scrollToQuestion={questionNav.scrollToQuestion}
          scrollContainerRef={scrollContainerRef}
        />
      )}

      {(showScrollBtn || hasMoreBelow) && <ChatScrollToBottomButton onClick={scrollToBottom} />}
    </div>
  );
});
