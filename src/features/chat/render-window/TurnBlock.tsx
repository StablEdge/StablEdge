/**
 * 轮次里的一个 turn：外层包装带 `data-turn-id`（导航、吸顶判定、搜索定位都按它找），
 * 里面是 MessageBubble，助手轮末尾接本轮产物文件卡。从 ChatMessageList 的 RoundBlock 抽出。
 * 助手轮的根上挂 AI 回复底板类：只有这一层能把过程条到产物卡整段包住，且一轮一块、不会嵌套。
 */
import type { FillInputHandler } from "../../../components/Chat/chatInput";
import { MessageBubble } from "../../../components/Chat/MessageBubble";
import type { RevisePlanHandler } from "../../../entities/chat/planTypes";
import { ASSISTANT_MESSAGE_CLASS } from "../../../shared/theme/constants";
import type { RenderTurn, StoredPlan } from "../../../stores/chatStore";
import { TurnEndArtifacts } from "../../agent-outputs/turn-end/TurnEndArtifacts";
import "./assistantMessagePanel.css";

export type PlanHandler = (
  turnId: string,
  plan: StoredPlan,
  answeredQuestions?: Record<string, string>,
) => void;

export interface TurnBlockProps {
  turn: RenderTurn;
  threadId: string | null;
  isStreaming: boolean;
  currentStreamingTurnId: string | null;
  hidePinnedPlan?: boolean;
  dockedTodoSeqNo?: number | null;
  onFillInput: FillInputHandler;
  onQuoteMessage: (text: string) => void;
  onExecutePlan: PlanHandler;
  onRevisePlan: RevisePlanHandler;
}

export function TurnBlock({
  turn,
  threadId,
  isStreaming,
  currentStreamingTurnId,
  hidePinnedPlan = false,
  dockedTodoSeqNo = null,
  onFillInput,
  onQuoteMessage,
  onExecutePlan,
  onRevisePlan,
}: TurnBlockProps) {
  return (
    <div
      data-turn-id={turn.turnId}
      className={turn.role === "assistant" ? ASSISTANT_MESSAGE_CLASS : undefined}
      {...(turn.role === "user" ? { "data-anchor-role": "user" } : {})}
    >
      <MessageBubble
        turn={turn}
        threadId={threadId}
        isStreaming={
          // 进行中那一轮的 turnId 是助手轮；用户气泡要知道的是整个对话是否在跑，
          // 否则点击刚发出的问题会被当成"无人回答"直接撤回并中止任务。
          isStreaming && (turn.role === "user" || turn.turnId === currentStreamingTurnId)
        }
        hidePinnedPlan={hidePinnedPlan}
        dockedTodoSeqNo={dockedTodoSeqNo}
        onFillInput={onFillInput}
        onQuote={onQuoteMessage}
        onExecutePlan={onExecutePlan}
        onRevisePlan={onRevisePlan}
      />
      {turn.role === "assistant" && <TurnEndArtifacts threadId={threadId} turnId={turn.turnId} />}
    </div>
  );
}
