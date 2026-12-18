import { useCallback, useMemo, useRef, useState } from "react";
import { ArtifactDrawer } from "../agent-outputs/ArtifactDrawer";
import {
  buildRenderTurns,
  buildRenderTurnsIncremental,
  useChatStore,
  type ChatSegment,
  type RenderTurn,
  type UiChatMode,
} from "../../stores/chatStore";
import { DEFAULT_CHAT_MODE, DRAFT_THREAD_MODE_KEY } from "../../stores/chatState";
import {
  resolveThreadModelKey,
  resolveThreadThinking,
  useModelStore,
} from "../../stores/modelStore";
import { resolveThreadEffort } from "../../stores/threadEffort";
import { ChatMessageList } from "../../components/Chat/ChatMessageList";
import { ChatMessageListBoundary } from "../../components/Chat/ChatMessageListBoundary";
import { ChatComposer } from "../../components/Chat/ChatComposer";
import { useChatScroll } from "../../components/Chat/useChatScroll";
import { useChatAutocomplete } from "../../components/Chat/useChatAutocomplete";
import { useChatAttachments } from "../../components/Chat/useChatAttachments";
import { useComposerHandlers } from "../../components/Chat/useComposerHandlers";
import { serializeEditable, type ChipHints } from "../../components/Chat/chatInput";
import { findInterruptedHarnessPlan } from "../../stores/planHelpers";
import { isSubagentThreadId } from "../../entities/chat/types";
import { ThreadComposerNotice } from "./ThreadComposerNotice";
import { usePagedTurns } from "./render-window/usePagedTurns";
import { AnchorNavigationBar } from "./render-window/AnchorNavigationBar";
import { useThreadRenderProjection } from "./render-window/useThreadRenderProjection";
import { useThreadUserMessageIndex } from "./render-window/useThreadUserMessageIndex";
import { lastUserTurnId, useQuestionJump } from "./render-window/useQuestionJump";
import { useConversationFindReveal } from "../conversation-find/useConversationFindReveal";
import { useQueuedMessages } from "./queue";
import { useComposerAttachedTop } from "./outbox";
import { ThreadComposerDock } from "./ThreadComposerDock";
import { THREAD_VIEW_ID_ATTR, useComposerInsertTarget } from "./composerInsert";
import {
  findActivePlanPart,
  findDockedTodoPart,
} from "../../components/Chat/ChatMessageList.logic";
import { splitLatestRound } from "../../stores/historyWindow";
import { useModeAbandonConfirm } from "./useModeAbandonConfirm";
import { THREAD_VIEW_ACTIVE_ATTR, useFloatingComposer } from "./useFloatingComposer";
import { UI_MODE_FOCUS } from "../../entities/chat/modeTiers";
import { useThreadComposerPending, useThreadHistoryHold } from "./keep-alive";
import { useComposerDraftPersistence } from "./draft/useComposerDraftPersistence";
import { applyComposerFill } from "./composerFill";
import { useComposerBlockState } from "./thread-view/useComposerBlockState";
import { useThreadPlanActions } from "./thread-view/useThreadPlanActions";
import { ModelRefreshFailedAlert, ThreadOverlayNotices } from "./thread-view/ThreadOverlayNotices";
import { ChatExamplePrompts } from "./example-prompts/ChatExamplePrompts";
import { useThreadModelPin } from "./thread-view/useThreadModelPin";

export interface ChatThreadViewProps {
  threadId: string | null;
  active: boolean;
  focused?: boolean;
  compact: boolean;
}

// 没有缓存时复用空数组，避免每次读取都产生新引用。
const EMPTY_RENDER_TURNS: never[] = [];

export function ChatThreadView({ threadId, active, focused = true, compact }: ChatThreadViewProps) {
  const editableRef = useRef<HTMLDivElement>(null);
  const composingRef = useRef(false);
  const [rawText, setRawText] = useState("");
  const [quotedText, setQuotedText] = useState("");
  const modeAbandon = useModeAbandonConfirm();
  const readOnlySubagent = isSubagentThreadId(threadId);
  const modeKey = threadId ?? DRAFT_THREAD_MODE_KEY;
  const chatMode = useChatStore((s) => s.modeByThread[modeKey] ?? DEFAULT_CHAT_MODE);
  const storeSetThreadMode = useChatStore((s) => s.setThreadMode);
  const { segments, canonicalSegments, renderPage, revealRequest, anchor } =
    useThreadRenderProjection(threadId, active);
  const streamingRuntime = useChatStore((s) =>
    active && threadId ? s.streamingByThread[threadId] : undefined,
  );
  const messagesLoading = useChatStore(
    (s) => Boolean(threadId) && s.messageLoadStatusByThread?.[threadId ?? ""] === "loading",
  );
  const sendMessage = useChatStore((s) => s.sendMessage);
  const stopStreaming = useChatStore((s) => s.stopStreaming);
  // 模型 / 思考开关都按**本 thread** 解析：别的标签切模型不改这里的展示与发送 payload。
  const selectedModelKey = useModelStore((s) => resolveThreadModelKey(s, threadId));
  const selectedEffort = useModelStore((s) =>
    resolveThreadEffort(s, threadId, resolveThreadModelKey(s, threadId)),
  );
  const enableThinking = useModelStore((s) => resolveThreadThinking(s, threadId));
  const setThreadThinking = useModelStore((s) => s.setThreadThinking);
  const setEnableThinking = useCallback(
    (enabled: boolean) => setThreadThinking(threadId, enabled),
    [setThreadThinking, threadId],
  );
  useThreadModelPin(threadId, readOnlySubagent);

  const syncFromDom = useCallback(() => {
    const el = editableRef.current;
    if (!el) return "";
    const text = serializeEditable(el);
    setRawText(text);
    return text;
  }, []);

  const autocomplete = useChatAutocomplete({ editableRef, syncFromDom });
  useComposerInsertTarget(threadId, editableRef, syncFromDom);

  const renderCacheRef = useRef<{ segments: ChatSegment[]; turns: RenderTurn[] } | null>(null);
  // 非活动标签冻结在最后一次活动时的 turns：列表 DOM 保留、不随后台流重渲染；
  // 切回来时按最新 segments 增量重建一次。
  const allTurns = useMemo(() => {
    if (!active) return renderCacheRef.current?.turns ?? EMPTY_RENDER_TURNS;
    const previous = renderCacheRef.current;
    const stable = previous
      ? buildRenderTurnsIncremental(previous.segments, previous.turns, segments)
      : buildRenderTurns(segments);
    renderCacheRef.current = { segments, turns: stable };
    return stable;
  }, [active, segments]);
  const navigationQuestions = useThreadUserMessageIndex(threadId, active, allTurns);
  const { turns, hasMoreHistory, loadMoreHistory } = usePagedTurns(
    threadId,
    allTurns,
    anchor.detached ? undefined : renderPage,
    revealRequest?.segmentId,
  );
  const handleQuestionFocus = useQuestionJump(threadId, turns);
  // 空白新对话：输入框居中，问候语贴在其上方；发出第一条后回到底部。
  const centerComposer = turns.length === 0 && !hasMoreHistory && !messagesLoading;
  const floatingComposer = useFloatingComposer(!centerComposer);
  // 各栏 active thread 都接拖放，按指针所在栏路由；聚焦栏（primary）另接无落点的投递。
  const attachments = useChatAttachments({
    threadId,
    editableRef,
    syncFromDom,
    active,
    regionRef: floatingComposer.rootRef,
    primary: focused,
  });
  const {
    attachedFiles,
    setAttachedFiles,
    isCopyingFiles,
    setIsCopyingFiles,
    isDragOver,
    handleFilePick,
    handleFolderPick,
    handlePaste,
    handleDragOver,
    handleDragLeave,
    handleDrop,
  } = attachments;
  const isStreaming = Boolean(streamingRuntime);
  const latestUserTurnId = useMemo(() => lastUserTurnId(turns), [turns]);
  // 扫全部回合（不受分页影响）：清单没打完勾前，后续几轮闲聊都不该把它挤掉。
  const dockedTodo = useMemo(() => findDockedTodoPart(allTurns), [allTurns]);
  const dockedPlan = useMemo(
    () => findActivePlanPart(splitLatestRound(allTurns).restTurns),
    [allTurns],
  );
  const interruptedHarness = useMemo(
    () =>
      active
        ? findInterruptedHarnessPlan(canonicalSegments.length > 0 ? canonicalSegments : segments)
        : null,
    [active, canonicalSegments, segments],
  );
  const currentStreamingTurnId = streamingRuntime?.turnId ?? null;

  const scroll = useChatScroll({
    enabled: active,
    contentVersion: [turns, currentStreamingTurnId],
    isStreaming,
    latestUserTurnId,
    viewportKey: threadId,
  });
  // 只允许贴底的主视图收缩到尾页，保留上翻或定位时正在阅读的窗口。
  useThreadHistoryHold(
    threadId,
    active || scroll.showScrollBtn || !!revealRequest,
    active && !readOnlySubagent && !scroll.showScrollBtn && !revealRequest,
  );
  useConversationFindReveal(
    active,
    threadId,
    scroll.scrollContainerRef,
    turns,
    scroll.lockAutoScroll,
  );

  const setChatMode = useCallback(
    (mode: UiChatMode) =>
      storeSetThreadMode(threadId, mode, {
        confirmAbandonActiveHarness: modeAbandon.confirm,
      }),
    [modeAbandon.confirm, storeSetThreadMode, threadId],
  );

  const handleFillInput = useCallback(
    (text: string, hints?: ChipHints) =>
      applyComposerFill(
        editableRef.current,
        text,
        { setAttachedFiles, setQuotedText, syncFromDom },
        hints,
      ),
    [setAttachedFiles, syncFromDom],
  );

  const handleQuoteMessage = useCallback((text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    setQuotedText(trimmed);
    requestAnimationFrame(() => editableRef.current?.focus());
  }, []);

  const planActions = useThreadPlanActions({
    threadId,
    setChatMode,
    interruptedHarness,
    selectedModelKey,
    enableThinking,
    selectedEffort,
  });

  const {
    canUseAgent,
    accountingPending,
    blockReason,
    modelBlocked,
    recoverModel,
    sendDisabledReason,
    modelRefreshFailureText,
  } = useComposerBlockState(threadId);

  const queued = useQueuedMessages({ threadId, blocked: !!blockReason, sendMessage });
  const attachedTop = useComposerAttachedTop(threadId, queued, handleFillInput);
  const { handleSend, handleInput, handleKeyDown } = useComposerHandlers({
    threadId,
    editableRef,
    composingRef,
    quotedText,
    setQuotedText,
    setRawText,
    attachedFiles,
    setAttachedFiles,
    isStreaming,
    isCopyingFiles,
    inferenceBlocked: Boolean(blockReason) && !modelBlocked,
    recoverModel: modelBlocked ? recoverModel : undefined,
    setIsCopyingFiles,
    sendMessage,
    onQueue: queued.enqueue,
    selectedModelKey,
    selectedEffort,
    chatMode,
    enableThinking,
    syncFromDom,
    autocomplete,
  });

  const hasContent =
    rawText.trim().length > 0 || quotedText.trim().length > 0 || attachedFiles.length > 0;
  const draftOptions = { threadId, editableRef, rawText, quotedText, setQuotedText, syncFromDom };
  useComposerDraftPersistence({ enabled: !readOnlySubagent, setAttachedFiles, ...draftOptions });
  useThreadComposerPending(threadId, isCopyingFiles, attachedFiles);
  const canSend = hasContent && (!blockReason || modelBlocked);

  // 隐藏而非卸载后台标签，避免重建列表，并保留输入框的光标和撤销栈。
  // 每栏超过保活上限后，重挂载时还原视口和草稿；附件未落定的标签不卸载。
  // 对话框、告警只在活动标签渲染，避免隐藏副本抢焦点或重复弹出。
  return (
    <div
      ref={floatingComposer.rootRef}
      className={active ? "relative flex flex-1 flex-col min-h-0 bg-surface" : "hidden"}
      {...{ [THREAD_VIEW_ACTIVE_ATTR]: active ? "true" : "false" }}
      {...(threadId ? { [THREAD_VIEW_ID_ATTR]: threadId } : {})}
      aria-hidden={!active}
    >
      {active && !compact && <ArtifactDrawer threadId={threadId ?? null} />}
      {active && <AnchorNavigationBar anchor={anchor} onNavigate={scroll.lockAutoScroll} />}
      <ChatMessageListBoundary resetKey={threadId}>
        <ChatMessageList
          compact={compact}
          turns={turns}
          navigationQuestions={navigationQuestions}
          anchorFocus={anchor.focus}
          isStreaming={isStreaming}
          currentStreamingTurnId={currentStreamingTurnId}
          threadId={threadId}
          dockedTodo={dockedTodo}
          hasMoreHistory={hasMoreHistory}
          emptyAlignBottom={centerComposer}
          focusMode={chatMode === UI_MODE_FOCUS}
          onLoadMoreHistory={loadMoreHistory}
          onQuestionFocus={handleQuestionFocus}
          onBeforeNavigate={scroll.lockAutoScroll}
          scrollContainerRef={scroll.scrollContainerRef}
          contentWrapRef={scroll.contentWrapRef}
          messagesEndRef={scroll.messagesEndRef}
          showScrollBtn={scroll.showScrollBtn}
          resumeAutoScroll={scroll.resumeAutoScroll}
          onFillInput={handleFillInput}
          onQuoteMessage={handleQuoteMessage}
          onExecutePlan={planActions.handleExecutePlan}
          onRevisePlan={planActions.handleRevisePlan}
        />
      </ChatMessageListBoundary>

      <div
        ref={floatingComposer.overlayRef}
        data-testid="chat-composer-overlay"
        className={floatingComposer.overlayClassName}
      >
        {!centerComposer && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 -top-6 h-6 bg-gradient-to-t from-surface to-transparent"
          />
        )}
        {active ? (
          <ThreadOverlayNotices
            interruptedHarness={interruptedHarness}
            isStreaming={isStreaming}
            onResumeHarness={planActions.handleResumeHarness}
            onAbandonHarness={planActions.handleAbandonHarness}
            modeAbandon={modeAbandon}
            showAccountingPending={accountingPending && !blockReason}
          />
        ) : null}

        <ChatComposer
          variant="general"
          compact={compact}
          readOnly={readOnlySubagent}
          threadId={threadId}
          editableRef={editableRef}
          rawText={rawText}
          composingRef={composingRef}
          attachedFiles={attachedFiles}
          setAttachedFiles={setAttachedFiles}
          isCopyingFiles={isCopyingFiles}
          isDragOver={active && isDragOver}
          handleDragOver={handleDragOver}
          handleDragLeave={handleDragLeave}
          handleDrop={handleDrop}
          syncFromDom={syncFromDom}
          handleInput={handleInput}
          handleKeyDown={handleKeyDown}
          handlePaste={handlePaste}
          autocomplete={autocomplete}
          isStreaming={isStreaming}
          hasContent={hasContent}
          canSend={canSend}
          sendDisabledReason={sendDisabledReason}
          canUseAgent={canUseAgent}
          notice={
            <>
              <ModelRefreshFailedAlert
                text={modelRefreshFailureText}
                onRetry={() => void recoverModel()}
              />
              <ThreadComposerNotice threadId={threadId} blockReason={blockReason} />
              <ThreadComposerDock
                threadId={threadId}
                active={active}
                plan={dockedPlan?.part.plan}
                todos={dockedTodo?.part.todos}
                readOnly={readOnlySubagent}
              />
            </>
          }
          attachedTop={attachedTop}
          chatMode={chatMode}
          setChatMode={setChatMode}
          enableThinking={enableThinking}
          setEnableThinking={setEnableThinking}
          handleSend={handleSend}
          stopStreaming={() => stopStreaming(threadId ?? undefined)}
          handleFilePick={handleFilePick}
          handleFolderPick={handleFolderPick}
          quotedText={quotedText}
          onClearQuote={() => setQuotedText("")}
        />
        <ChatExamplePrompts
          visible={centerComposer && !readOnlySubagent && chatMode !== UI_MODE_FOCUS}
          threadId={threadId}
          compact={compact}
          onPick={handleFillInput}
        />
      </div>
      {centerComposer && <div aria-hidden="true" {...floatingComposer.centerSpacerProps} />}
    </div>
  );
}
