import { useCallback, useRef, type MouseEvent } from "react";
import { useChatStore, type UiChatMode, type RenderTurn } from "../../stores/chatStore";
import { DEFAULT_CHAT_MODE, DRAFT_THREAD_MODE_KEY } from "../../stores/chatState";
import {
  resolveThreadModelKey,
  resolveThreadThinking,
  useModelStore,
} from "../../stores/modelStore";
import { resolveThreadEffort } from "../../stores/threadEffort";
import { LOCAL_FILE_DROPZONE_ATTR } from "../../platform/localFileDrag";
import { ChatInputActionBar } from "./ChatInputActionBar";
import { ChatInputHeaderBar } from "./ChatInputHeaderBar";
import { ClampedUserBubbleContent } from "./ClampedUserBubbleContent";
import { CopyMessageButton } from "./CopyMessageButton";
import { renderUserContent } from "./UserMessageContent";
import { splitLeadingQuoteBlock } from "./messageText";
import { ComposerEditable } from "../../features/chat/composer/ComposerEditable";
import {
  COMPOSER_FRAME_BASE_CLASS,
  COMPOSER_FRAME_COMPACT_PADDING_CLASS,
  COMPOSER_FRAME_DRAG_CLASS,
  COMPOSER_FRAME_IDLE_CLASS,
} from "../../features/chat/composer/composerClasses";
import { useBubbleEditMorph } from "../../features/chat/bubble-edit/useBubbleEditMorph";
import { useEditableTextContextMenu } from "./EditableTextContextMenu";
import { useBubbleEditSession } from "./useBubbleEditSession";
import { BUBBLE_HYDRATING_CLASS } from "./constants";
import type { FillInputHandler } from "./chatInput";
import { TEAM_SHARE_VIEWS } from "../../flavor/teamShareViews";
import { USER_BUBBLE_SURFACE_ATTR } from "../../features/chat/question-nav/jumpTarget";

interface UserMessageBubbleProps {
  turn: RenderTurn;
  threadId?: string | null;
  isThreadStreaming?: boolean;
  onFillInput?: FillInputHandler;
  hasPinnedPlan?: boolean;
}

export function UserMessageBubble({
  turn,
  threadId,
  isThreadStreaming = false,
  onFillInput,
  hasPinnedPlan = false,
}: UserMessageBubbleProps) {
  const bubbleRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const columnRef = useRef<HTMLDivElement>(null);
  const storeStopStreaming = useChatStore((s) => s.stopStreaming);
  const chatMode = useChatStore(
    (s) => s.modeByThread[threadId ?? DRAFT_THREAD_MODE_KEY] ?? DEFAULT_CHAT_MODE,
  );
  const storeSetThreadMode = useChatStore((s) => s.setThreadMode);
  // 编辑重发沿用**本 thread** 的模型 / 思考开关，而不是当前全局选择。
  const selectedModelKey = useModelStore((s) => resolveThreadModelKey(s, threadId));
  const selectedEffort = useModelStore((s) =>
    resolveThreadEffort(s, threadId, resolveThreadModelKey(s, threadId)),
  );
  const enableThinking = useModelStore((s) => resolveThreadThinking(s, threadId));
  const setThreadThinking = useModelStore((s) => s.setThreadThinking);
  const setEnableThinking = useCallback(
    (enabled: boolean) => setThreadThinking(threadId ?? null, enabled),
    [setThreadThinking, threadId],
  );
  const setChatMode = useCallback(
    (mode: UiChatMode) => {
      storeSetThreadMode(threadId ?? null, mode);
    },
    [storeSetThreadMode, threadId],
  );
  const handleStop = useCallback(
    () => storeStopStreaming(threadId ?? undefined),
    [storeStopStreaming, threadId],
  );
  const session = useBubbleEditSession({
    turn,
    threadId,
    isThreadStreaming,
    onFillInput,
    bubbleRef,
    chatMode,
    selectedModelKey,
    enableThinking,
    selectedEffort,
  });
  const { editing, editRef, attachments, syncEditDraft, handleEditClick } = session;
  const morph = useBubbleEditMorph({ editing, frameRef, headerRef, barRef, columnRef, editRef });
  const { showEdit, capture } = morph;
  const onContentClick = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      capture();
      void handleEditClick(event);
    },
    [capture, handleEditClick],
  );
  const editableMenu = useEditableTextContextMenu({
    editableRef: editRef,
    onMutate: syncEditDraft,
    disabled: !editing,
    onPaste: attachments.handlePaste,
  });
  const userText = turn.userText ?? "";
  const quoted = splitLeadingQuoteBlock(userText);
  const visibleUserText = quoted.rest || userText;

  return (
    <div
      ref={bubbleRef}
      className="group/bubble relative flex gap-3"
      data-conversation-find-segment={turn.userSegmentId}
      aria-busy={session.checkingOutput || session.submitting || undefined}
      {...(editing ? { [LOCAL_FILE_DROPZONE_ATTR]: "", "data-fs-dropzone": "" } : {})}
    >
      <div className="min-w-0 relative flex-1">
        {showEdit && (
          // flow-root：把模式条的 mb-2 收在外层里，补间量到的高度才含这段间距。
          <div ref={headerRef} className="flow-root">
            <ChatInputHeaderBar
              threadId={threadId}
              chatMode={chatMode}
              setChatMode={setChatMode}
              solid
              className="mb-2"
            />
          </div>
        )}
        {/* 常态与编辑态是同一个外框节点（只换 className），变形补间靠它。底色由补间接管，不带 transition-colors。 */}
        <div
          ref={frameRef}
          {...{ [USER_BUBBLE_SURFACE_ATTR]: "" }}
          className={
            showEdit
              ? `w-full ${COMPOSER_FRAME_BASE_CLASS} ${COMPOSER_FRAME_COMPACT_PADDING_CLASS} ${
                  attachments.isDragOver ? COMPOSER_FRAME_DRAG_CLASS : COMPOSER_FRAME_IDLE_CLASS
                }`
              : `ml-auto w-full max-w-[var(--theme-bubble-max-width,100%)] rounded-bubble px-5 py-3 bg-user-message ${
                  hasPinnedPlan ? "border border-line shadow-sm" : ""
                } ${session.checkingOutput ? BUBBLE_HYDRATING_CLASS : ""}`
          }
        >
          {showEdit ? (
            <div ref={columnRef} className="relative flex flex-col gap-2">
              <ComposerEditable
                editableRef={editRef}
                composingRef={session.composingRef}
                onMutate={syncEditDraft}
                onRemoveFile={session.handleRemoveFile}
                onInput={syncEditDraft}
                onPaste={attachments.handlePaste}
                onKeyDown={session.handleEditKeyDown}
                onContextMenu={editableMenu.onContextMenu}
                onCompositionEnd={syncEditDraft}
                className="max-h-[min(16rem,40vh)] min-h-[1.6em]"
              />
              {editableMenu.menuElement}
              <div ref={barRef}>
                <ChatInputActionBar
                  variant="general"
                  threadId={threadId}
                  enableThinking={enableThinking}
                  setEnableThinking={setEnableThinking}
                  isStreaming={isThreadStreaming}
                  canSend={session.canSend}
                  onFilePick={attachments.handleFilePick}
                  onFolderPick={attachments.handleFolderPick}
                  onSend={session.handleEditConfirm}
                  onStop={handleStop}
                  stopOnlyWhileStreaming
                />
              </div>
            </div>
          ) : (
            <ClampedUserBubbleContent
              onClick={onContentClick}
              fadeFromClass="from-user-message"
              panelBgClass="bg-user-message"
              findSegmentId={turn.userSegmentId}
            >
              {quoted.quote && (
                <div
                  data-bubble-quote=""
                  className="mb-2 rounded-md border-l-2 border-brand-400 bg-surface px-2 py-1.5 text-caption text-fg-muted"
                >
                  {quoted.quote}
                </div>
              )}
              {renderUserContent(visibleUserText)}
            </ClampedUserBubbleContent>
          )}
        </div>
        {!showEdit && (
          <div className="relative">
            <div className="absolute right-0 top-0.5 z-10 flex items-center gap-1">
              {/* 复制发送时的原文（含引用块与附件 marker），与助手消息的复制按钮同款、悬停出现；
                  排在转发入口左侧、同一行。 */}
              <span className="inline-flex opacity-0 transition-opacity group-hover/bubble:opacity-100">
                <CopyMessageButton text={userText} testId="user-message-copy" />
              </span>
              <TEAM_SHARE_VIEWS.TurnShareActions turn={turn} threadId={threadId} />
            </div>
            <TEAM_SHARE_VIEWS.UserTurnShareStatus turn={turn} threadId={threadId} />
          </div>
        )}
      </div>
    </div>
  );
}
