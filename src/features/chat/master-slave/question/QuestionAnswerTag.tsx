/** 问题表回答回传成的系统轮：气泡上方标一行「问题表回答 Q-n」，点了回到主对话的问题表。 */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useSegmentMetadataField } from "../../../peer-inbox/peerMessages";
import { CHAT_ORIGIN_LABEL_GAP_CLASS } from "../../render-window/chatSpacing";
import { openQuestionPanel, questionMasterOf } from "./questionNavigation";
import { questionNosOf } from "./questionModel";
import { QUESTION_ANSWER_TAG_CLASS, QUESTION_FILTER } from "./constants";

const QUESTION_ANSWERS_FIELD = "questionAnswers";
const QUESTION_NO_JOINER = "、";

export interface QuestionAnswerTagProps {
  threadId: string | null | undefined;
  segmentId: string | undefined;
  children: ReactNode;
}

export function QuestionAnswerTag({ threadId, segmentId, children }: QuestionAnswerTagProps) {
  const { t } = useTranslation("chat");
  const nos = questionNosOf(useSegmentMetadataField(threadId, segmentId, QUESTION_ANSWERS_FIELD));
  if (!threadId || nos.length === 0) return <>{children}</>;
  return (
    <div
      data-testid="question-answer-tag"
      className={`flex flex-col ${CHAT_ORIGIN_LABEL_GAP_CLASS}`}
    >
      <button
        type="button"
        className={`self-end ${QUESTION_ANSWER_TAG_CLASS}`}
        title={t("masterSlave.question.answerTagTitle")}
        onClick={() => openQuestionPanel(questionMasterOf(threadId), QUESTION_FILTER.DELIVERED)}
      >
        {t("masterSlave.question.answerTag", { no: nos.join(QUESTION_NO_JOINER) })}
      </button>
      {children}
    </div>
  );
}
