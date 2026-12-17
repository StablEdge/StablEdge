import { memo } from "react";
import { useTranslation } from "react-i18next";
import { useChatStore, type RenderTurn, type StoredPlan } from "../../stores/chatStore";
import type { RevisePlanHandler } from "../../entities/chat/planTypes";
import { StatusIndicator } from "./chatCards";
import { UserMessageBubble } from "./UserMessageBubble";
import type { FillInputHandler } from "./chatInput";
import { MessageActions } from "./MessageActions";
import { stripThinkBlocks } from "./messageText";
import { AssistantTurnBody } from "./AssistantTurnBody";
import { ACCESS_SCOPE_DEDICATED } from "./modelSelectorBranding";
import { AssistantTurnMeta } from "../../features/chat/turn-meta/AssistantTurnMeta";
import { canOfferThreadFork } from "../../stores/chatActions/threadForkAction";
import { SystemTurnNotice } from "../../features/chat/system-turn/SystemTurnNotice";
import { isSystemTurn } from "../../features/chat/system-turn/systemTurn";
import { SubagentSteerFrame } from "../../features/subagent-dialog/SubagentSteerFrame";
import { steerSourceOfTurn } from "../../stores/streamHandlers/streamSubagentDialog";
import { isUserSteerTurnId } from "../../entities/chat/userSteer";
import { MESSAGE_ORIGIN, MessageOriginFrame } from "../../features/chat/badges/MessageOriginBadge";
import {
  resolveThreadModelKey,
  resolveThreadThinking,
  useModelStore,
} from "../../stores/modelStore";
import { resolveThreadEffort } from "../../stores/threadEffort";
import { forwardExpiredQuestion } from "../../features/chat/expired-answer/forwardExpiredAnswer";
import { toPeerMessages, usePeerMessagesRaw } from "../../features/peer-inbox/peerMessages";
import { turnLabelModelKey } from "../../features/chat/model-failover/failoverParts";
import { QuestionAnswerTag } from "../../features/chat/master-slave/question/QuestionAnswerTag";
import { PluginOriginFrame } from "../../features/chat/plugin-origin/PluginOriginFrame";
import { TEAM_SHARE_VIEWS } from "../../flavor/teamShareViews";
import { MessageItemBoundary } from "./MessageItemBoundary";

type MessageBubbleProps = Parameters<typeof MessageBubbleContent>[0];

/** 流式期间边界不逐帧复位；流结束后按最终这一轮再渲一次。 */
const STREAMING_RESET_KEY = "streaming";

/** 单条消息各自一道错误边界（A3）：一条渲染出错只坏这一条。 */
export const MessageBubble = memo(function MessageBubble(props: MessageBubbleProps) {
  return (
    <MessageItemBoundary resetKey={props.isStreaming ? STREAMING_RESET_KEY : props.turn}>
      <MessageBubbleContent {...props} />
    </MessageItemBoundary>
  );
});

function MessageBubbleContent({
  turn,
  threadId,
  isStreaming,
  onFillInput,
  onQuote,
  onExecutePlan,
  onRevisePlan,
  hidePinnedPlan = false,
  hasPinnedPlan = false,
  dockedTodoSeqNo = null,
}: {
  turn: RenderTurn;
  threadId?: string | null;
  isStreaming?: boolean;
  hidePinnedPlan?: boolean;
  hasPinnedPlan?: boolean;
  dockedTodoSeqNo?: number | null;
  onFillInput?: FillInputHandler;
  onQuote?: (text: string) => void;
  onExecutePlan?: (
    turnId: string,
    plan: StoredPlan,
    answeredQuestions?: Record<string, string>,
  ) => void;
  onRevisePlan?: RevisePlanHandler;
}) {
  const { t } = useTranslation("chat");
  const isUser = turn.role === "user";
  // 只按 selector 取 action（引用稳定）：无 selector 订阅整 store 会让每个
  // bubble 在任意 store 写入（含 subagent 高频流）时全量重渲染。
  const submitToolApproval = useChatStore((s) => s.submitToolApproval);
  const submitQuestionAnswer = useChatStore((s) => s.submitQuestionAnswer);
  const sendMessage = useChatStore((s) => s.sendMessage);
  const selectedModelKey = useModelStore((s) => resolveThreadModelKey(s, threadId));
  // 发生过兜底切换时标签显示实际应答的模型，而不是发起时选的模型。
  const labelModelKey = turnLabelModelKey(turn);
  const turnModel = useModelStore((s) =>
    labelModelKey ? s.models.find((model) => model.key === labelModelKey) : undefined,
  );
  const canFork = useChatStore((s) => !isUser && canOfferThreadFork(s, threadId));
  const peerRaw = usePeerMessagesRaw(isUser ? threadId : null, turn.userSegmentId);

  if (isUser) {
    // 系统轮和来信轮一律画成系统提示行：正文为空或解析不出条目时也不能落到空的用户气泡。
    const peerMessages = toPeerMessages(peerRaw);
    if (peerMessages.length > 0 || isSystemTurn(turn)) {
      return <SystemTurnNotice turn={turn} peerMessages={peerMessages} threadId={threadId} />;
    }
    const bubble = (
      <UserMessageBubble
        turn={turn}
        threadId={threadId}
        isThreadStreaming={Boolean(isStreaming)}
        onFillInput={onFillInput}
        hasPinnedPlan={hasPinnedPlan}
      />
    );
    if (isUserSteerTurnId(turn.turnId)) {
      return <MessageOriginFrame origin={MESSAGE_ORIGIN.USER_STEER}>{bubble}</MessageOriginFrame>;
    }
    const steerSource = steerSourceOfTurn(turn.turnId);
    return steerSource ? (
      <SubagentSteerFrame source={steerSource}>{bubble}</SubagentSteerFrame>
    ) : (
      <QuestionAnswerTag threadId={threadId} segmentId={turn.userSegmentId}>
        <PluginOriginFrame threadId={threadId} segmentId={turn.userSegmentId}>
          {bubble}
        </PluginOriginFrame>
      </QuestionAnswerTag>
    );
  }

  const assistantActionText = stripThinkBlocks(turn.finalText || "");
  const metaModel = labelModelKey
    ? {
        key: labelModelKey,
        name: turnModel?.displayName || labelModelKey,
        dedicated: turnModel?.accessScope === ACCESS_SCOPE_DEDICATED,
        brand: turnModel?.brand,
      }
    : null;

  return (
    <div className="group/bubble relative flex gap-3">
      <div className="min-w-0 relative w-full">
        <AssistantTurnBody
          turn={turn}
          isStreaming={isStreaming}
          markInterruptedTools
          threadId={threadId}
          hidePinnedPlan={hidePinnedPlan}
          dockedTodoSeqNo={dockedTodoSeqNo}
          canForwardExpiredAnswer={!!threadId}
          onSubmitQuestion={(questionId, answer) =>
            submitQuestionAnswer(questionId, answer, threadId, () =>
              forwardExpiredQuestion(turn, threadId, questionId, answer, t),
            )
          }
          onApproveTool={(approvalId, approved, toolName, scope) =>
            submitToolApproval(approvalId, approved, toolName, scope, threadId)
          }
          onExecutePlan={onExecutePlan}
          onRevisePlan={onRevisePlan}
          selectedModelKey={selectedModelKey}
          onResumeModelFailure={(modelKey) => {
            if (!threadId) return;
            const modelState = useModelStore.getState();
            sendMessage({
              threadId,
              content: "",
              modelKey,
              resume: true,
              chatMode: useChatStore.getState().modeByThread[threadId] || "agent",
              enableThinking: resolveThreadThinking(modelState, threadId),
              reasoningEffort: resolveThreadEffort(modelState, threadId, modelKey) || undefined,
            });
          }}
          emptyStreamingFallback={<StatusIndicator threadId={threadId} />}
        />

        {!isStreaming ? (
          <AssistantTurnMeta
            createdAt={turn.createdAt}
            endedAt={turn.endedAt}
            model={metaModel}
            actions={
              <>
                <MessageActions
                  text={assistantActionText}
                  onQuote={onQuote}
                  onFork={
                    canFork && threadId
                      ? () => void useChatStore.getState().forkThread(threadId, turn.turnId)
                      : undefined
                  }
                />
                <TEAM_SHARE_VIEWS.TurnShareActions turn={turn} threadId={threadId} />
              </>
            }
          />
        ) : null}
        {!isStreaming ? (
          <TEAM_SHARE_VIEWS.AssistantTurnShareStatus turn={turn} threadId={threadId} />
        ) : null}
      </div>
    </div>
  );
}
