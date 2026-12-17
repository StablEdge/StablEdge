/**
 * AI 搭建侧栏的对话工作区：消息列表 + 输入框对齐 `ChatThreadView`。
 * 发送仍走 Task Builder store（图操作 Agent），不复用 chatStore.sendMessage。
 */
import { useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AssistantTurnBody } from "../../../../components/Chat/AssistantTurnBody";
import { ChatComposer } from "../../../../components/Chat/ChatComposer";
import { ChatMessageListBoundary } from "../../../../components/Chat/ChatMessageListBoundary";
import { AskQuestionCard } from "../../../../components/Chat/chatCards/AskQuestionCard";
import { ToolPermissionCard } from "../../../../components/Chat/chatCards/ToolPermissionCard";
import {
  CLAMPED_BUBBLE_DEFAULT_BG_CLASS,
  ClampedUserBubbleContent,
} from "../../../../components/Chat/ClampedUserBubbleContent";
import { serializeEditable } from "../../../../components/Chat/chatInput";
import { renderUserContent } from "../../../../components/Chat/UserMessageContent";
import { useChatAttachments } from "../../../../components/Chat/useChatAttachments";
import { useChatAutocomplete } from "../../../../components/Chat/useChatAutocomplete";
import { useComposerHandlers } from "../../../../components/Chat/useComposerHandlers";
import type { ApprovalScope, ChatSegment } from "../../../../entities/chat/types";
import { buildRenderTurns, type SendMessageOptions } from "../../../../stores/chatStore";
import { resolveModelEffort, useModelStore } from "../../../../stores/modelStore";
import type {
  TaskBuilderApproval,
  TaskBuilderQuestion,
  TaskBuilderShellPolicy,
} from "../../builder/taskBuilderTypes";
import { TaskModelControl } from "./TaskModelControl";

export function BuilderChatWorkspace({
  threadId,
  segments,
  busy,
  streaming,
  streamingTurnId,
  error,
  question,
  approval,
  shellPolicy,
  modelKey,
  effortByModel,
  enableThinking,
  onSend,
  onAbort,
  onAnswer,
  onApprove,
  onShellPolicyChange,
  onModelChange,
  onModelEffortChange,
  onThinkingChange,
}: {
  threadId: string | null;
  segments: ChatSegment[];
  busy: boolean;
  streaming: boolean;
  streamingTurnId: string | null;
  error: string | null;
  question: TaskBuilderQuestion | null;
  approval: TaskBuilderApproval | null;
  shellPolicy: TaskBuilderShellPolicy;
  modelKey: string;
  effortByModel: Record<string, string>;
  enableThinking: boolean;
  onSend: (prompt: string) => void;
  onAbort: () => void;
  onAnswer: (answer: string) => void;
  onApprove: (approved: boolean, scope?: ApprovalScope) => void;
  onShellPolicyChange: (policy: TaskBuilderShellPolicy) => void;
  onModelChange: (modelKey: string) => void;
  onModelEffortChange: (modelKey: string, effort: string) => void;
  onThinkingChange: (enabled: boolean) => void;
}) {
  const { t } = useTranslation("tasks");
  const editableRef = useRef<HTMLDivElement>(null);
  const composingRef = useRef(false);
  const [rawText, setRawText] = useState("");
  const [quotedText, setQuotedText] = useState("");
  const selectedEffort = useModelStore((s) =>
    resolveModelEffort(s.models, modelKey, effortByModel),
  );

  const syncFromDom = useCallback(() => {
    const el = editableRef.current;
    if (!el) return "";
    const text = serializeEditable(el);
    setRawText(text);
    return text;
  }, []);

  const autocomplete = useChatAutocomplete({ editableRef, syncFromDom });
  const attachments = useChatAttachments({ threadId, editableRef, syncFromDom });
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

  const turns = useMemo(() => buildRenderTurns(segments), [segments]);

  const handleFillInput = useCallback((text: string) => {
    const el = editableRef.current;
    if (!el) return;
    el.textContent = text;
    setRawText(text);
    requestAnimationFrame(() => el.focus());
  }, []);

  const sendMessage = useCallback(
    (options: SendMessageOptions) => {
      const text = options.content?.trim();
      if (text) onSend(text);
    },
    [onSend],
  );

  const { handleSend, handleInput, handleKeyDown } = useComposerHandlers({
    threadId,
    editableRef,
    composingRef,
    quotedText,
    setQuotedText,
    setRawText,
    attachedFiles,
    setAttachedFiles,
    isStreaming: streaming,
    isCopyingFiles,
    setIsCopyingFiles,
    sendMessage,
    selectedModelKey: modelKey,
    selectedEffort,
    chatMode: "agent",
    enableThinking,
    syncFromDom,
    autocomplete,
  });

  const hasContent =
    rawText.trim().length > 0 || quotedText.trim().length > 0 || attachedFiles.length > 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ChatMessageListBoundary resetKey={threadId}>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
          <div className="mx-auto max-w-3xl space-y-6">
            {turns.length === 0 && (
              <p className="text-caption leading-5 text-fg-subtle">{t("builder.empty")}</p>
            )}
            {turns.map((turn) => {
              const isStreamingTurn = Boolean(streaming && turn.turnId === streamingTurnId);
              if (turn.role === "user") {
                return (
                  <div
                    key={turn.turnId}
                    className={`w-full rounded-lg px-5 py-3 ${CLAMPED_BUBBLE_DEFAULT_BG_CLASS}`}
                  >
                    <ClampedUserBubbleContent onClick={() => handleFillInput(turn.userText ?? "")}>
                      {renderUserContent(turn.userText ?? "")}
                    </ClampedUserBubbleContent>
                  </div>
                );
              }
              return (
                <div key={turn.turnId} className="mr-1 min-w-0">
                  <AssistantTurnBody
                    turn={turn}
                    isStreaming={isStreamingTurn}
                    markInterruptedTools
                    emptyStreamingFallback={
                      <span className="text-caption text-fg-subtle">{t("builder.thinking")}</span>
                    }
                  />
                </div>
              );
            })}
            {question && (
              <AskQuestionCard
                questionId={question.questionId}
                question={question.question}
                options={question.options}
                allowMultiple={question.allowMultiple}
                questions={question.questions}
                onSubmit={(_questionId, answer) => onAnswer(answer)}
              />
            )}
            {approval && (
              <ToolPermissionCard
                approvalId={approval.approvalId}
                toolName={approval.toolName}
                toolInput={approval.toolInput}
                status="pending"
                kind={approval.kind}
                timeoutSeconds={approval.timeoutSeconds}
                sessionKey={approval.sessionKey}
                approvalMode={
                  approval.approvalMode === "once" || approval.approvalMode === "always"
                    ? approval.approvalMode
                    : "standard"
                }
                turnWideAllowed={approval.turnWideAllowed}
                approvalScope={approval.approvalScope}
                onApprove={onApprove}
              />
            )}
            {error && <p className="text-caption text-danger">{error}</p>}
          </div>
        </div>
      </ChatMessageListBoundary>

      <ChatComposer
        variant="builder"
        compact
        threadId={threadId}
        editableRef={editableRef}
        rawText={rawText}
        composingRef={composingRef}
        attachedFiles={attachedFiles}
        setAttachedFiles={setAttachedFiles}
        isCopyingFiles={isCopyingFiles}
        isDragOver={isDragOver}
        handleDragOver={handleDragOver}
        handleDragLeave={handleDragLeave}
        handleDrop={handleDrop}
        syncFromDom={syncFromDom}
        handleInput={handleInput}
        handleKeyDown={handleKeyDown}
        handlePaste={handlePaste}
        autocomplete={autocomplete}
        isStreaming={streaming}
        hasContent={hasContent && !busy}
        chatMode="agent"
        setChatMode={() => undefined}
        enableThinking={enableThinking}
        setEnableThinking={onThinkingChange}
        handleSend={handleSend}
        stopStreaming={onAbort}
        handleFilePick={handleFilePick}
        handleFolderPick={handleFolderPick}
        quotedText={quotedText}
        onClearQuote={() => setQuotedText("")}
        leadingExtras={
          <TaskModelControl
            variant="composer"
            selectedKey={modelKey}
            effortByModel={effortByModel}
            promptCache
            onSelectModel={onModelChange}
            onSelectEffort={onModelEffortChange}
          />
        }
        trailingExtras={
          <select
            value={shellPolicy}
            onChange={(event) => onShellPolicyChange(event.target.value as TaskBuilderShellPolicy)}
            className="max-w-28 rounded-chat-control border border-line bg-chat-field px-2 py-1 text-caption text-fg"
            title={t("builder.shellPolicy")}
          >
            <option value="auto">{t("builder.shellPolicyAuto")}</option>
            <option value="once">{t("builder.shellPolicyOnce")}</option>
            <option value="always">{t("builder.shellPolicyAlways")}</option>
          </select>
        }
      />
    </div>
  );
}
