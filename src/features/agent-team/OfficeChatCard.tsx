import { AskQuestionCard, ToolPermissionCard } from "../../components/Chat/chatCards";
import { useChatStore } from "../../stores/chatStore";
import type { OfficeCardPart } from "./types";

/** 负责人等用户回答的提问、成员等用户放行的操作；与对话页同一张卡，答复走同一条路。 */
export function OfficeChatCard({ part, threadId }: { part: OfficeCardPart; threadId: string }) {
  const submitQuestionAnswer = useChatStore((state) => state.submitQuestionAnswer);
  const submitToolApproval = useChatStore((state) => state.submitToolApproval);
  if (part.type === "ask_question") {
    return (
      <AskQuestionCard
        questionId={part.questionId}
        question={part.question}
        options={part.options}
        allowMultiple={part.allowMultiple}
        questions={part.questions}
        answer={part.answer}
        answerExpired={part.answerExpired}
        timeoutSeconds={part.timeoutSeconds}
        timeoutCategory={part.timeoutCategory}
        source={part.source}
        onSubmit={(questionId, answer) => submitQuestionAnswer(questionId, answer, threadId)}
      />
    );
  }
  return (
    <ToolPermissionCard
      approvalId={part.approvalId}
      toolName={part.toolName}
      toolInput={part.toolInput}
      status={part.status}
      kind={part.kind}
      timeoutSeconds={part.timeoutSeconds}
      createdAt={part.createdAt}
      timeoutCategory={part.timeoutCategory}
      sessionKey={part.sessionKey}
      subagentLabel={part.subagentLabel}
      turnWideAllowed={part.turnWideAllowed}
      approvalScope={part.approvalScope}
      mcp={part.mcp}
      onApprove={(approved, scope) =>
        submitToolApproval(part.approvalId, approved, part.toolName, scope, threadId)
      }
    />
  );
}
