import { useState } from "react";
import { useTranslation } from "react-i18next";
import { copyText } from "../../../../components/Chat/messageText";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";
import { CHAT_BUTTON_GHOST_CLASS } from "../../surface/chatSurfaceStyles";
import { useQuestionBatchStore } from "./questionBatch";
import { BATCH_I18N } from "./mirrorConstants";
import { QUESTION_META_CLASS } from "./constants";

/** 批量提交后卡上的逐条反馈：转交给提问卡的一行说明，或没提交的原因 + 你填的内容 + 复制。 */
export function BatchFeedbackNote({ questionId }: { questionId: string }) {
  const { t } = useTranslation("chat");
  const feedback = useQuestionBatchStore((s) => s.feedback[questionId]);
  const [copied, setCopied] = useState(false);
  if (!feedback) return null;
  if (feedback.kind === "handedOff") {
    return (
      <p className={QUESTION_META_CLASS} data-testid="question-batch-handed-off">
        {t(BATCH_I18N.HANDED_OFF)}
      </p>
    );
  }
  return (
    <InlineAlert
      tone="warning"
      data-testid="question-batch-failed"
      actions={
        feedback.answer ? (
          <button
            type="button"
            className={CHAT_BUTTON_GHOST_CLASS}
            onClick={() => void copyText(feedback.answer).then(setCopied)}
          >
            {t(copied ? "masterSlave.question.action.copied" : "masterSlave.question.action.copy")}
          </button>
        ) : undefined
      }
    >
      <p>{t(feedback.messageKey)}</p>
      {feedback.answer ? (
        <p className="whitespace-pre-wrap break-words">
          {t(BATCH_I18N.YOUR_ANSWER, { answer: feedback.answer })}
        </p>
      ) : null}
    </InlineAlert>
  );
}
