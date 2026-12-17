import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check } from "../../../../shared/ui/icons";
import { copyText } from "../../../../components/Chat/messageText";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";
import { StatusTag } from "../../../../shared/ui/StatusTag";
import {
  CHAT_BUTTON_GHOST_CLASS,
  CHAT_BUTTON_SOFT_CLASS,
  CHAT_LINK_TEXT_CLASS,
  CHAT_NUMBER_BADGE_CLASS,
} from "../../surface/chatSurfaceStyles";
import { THREAD_QUESTION_SOURCE_KIND } from "../../../../platform/threadQuestionCommands";
import { useChatStore } from "../../../../stores/chatStore";
import { resolveThreadDisplayTitle } from "../../../../stores/chatActions/threadTitle";
import { isMirrorQuestion, type KnownThreadQuestion } from "./questionApi";
import { BatchFeedbackNote } from "./BatchFeedbackNote";
import { isFilledForBatch } from "./questionBatch";
import { BATCH_I18N } from "./mirrorConstants";
import { formatQuestionSource, questionSourceLabel } from "./questionSource";
import { answerContent, displayState, questionNo } from "./questionModel";
import { useQuestionCardFocus } from "./questionFocus";
import { revealInThread } from "./questionReveal";
import { useQuestionStore } from "./questionStore";
import { QuestionAnswerForm, QuestionVoidForm } from "./QuestionAnswerForm";
import { QuestionInlineText } from "./QuestionInlineText";
import {
  QUESTION_ACTIONS_CLASS,
  QUESTION_ANSWER_TEXT_CLASS,
  QUESTION_CARD_BODY_CLASS,
  QUESTION_CARD_CLASS,
  QUESTION_CARD_FOCUSED_CLASS,
  QUESTION_CARD_HEAD_CLASS,
  QUESTION_CARD_HEAD_SEP,
  QUESTION_CARD_HEAD_SEP_CLASS,
  QUESTION_CARD_HEAD_TRAIL_CLASS,
  QUESTION_FILLED_TAG_CLASS,
  QUESTION_FILLED_TAG_ICON_SIZE,
  QUESTION_META_CLASS,
  QUESTION_STATE_TONE,
  QUESTION_STATUS,
  QUESTION_TEXT_CLASS,
  QUESTION_TITLE_CLASS,
} from "./constants";

type CardMode = "view" | "edit" | "void";

interface SourceProps {
  question: KnownThreadQuestion;
  onUnlocatable: () => void;
}

/** 跳回提问时那一段：来源标注与「第 n 轮」共用。 */
function revealSource(question: KnownThreadQuestion, onUnlocatable: () => void): void {
  void revealInThread({
    threadId: question.source_thread_id,
    segmentId: question.source_message_id,
    turnId: question.source_turn_id,
    seqNo: question.source_seq_no,
  }).then((found) => found || onUnlocatable());
}

/** 来源标注：本对话 / 从对话标题 / … · 提问卡；用户自己记的维持纯文字。 */
function SourceFrom({ question, onUnlocatable }: SourceProps) {
  const { t } = useTranslation("chat");
  const threads = useChatStore((s) => s.threads);
  const from = useMemo(
    () =>
      formatQuestionSource(
        questionSourceLabel(question, question.master_thread_id, (id) =>
          resolveThreadDisplayTitle(threads.find((thread) => thread.id === id)?.title ?? ""),
        ),
        (key, params) => t(key, params),
      ),
    [question, threads, t],
  );
  const text = t("masterSlave.question.card.from", { from });
  if (question.source_kind === THREAD_QUESTION_SOURCE_KIND.USER) {
    return <span className={`${QUESTION_META_CLASS} min-w-0 truncate`}>{text}</span>;
  }
  return (
    <button
      type="button"
      className={`${QUESTION_META_CLASS} ${CHAT_LINK_TEXT_CLASS} min-w-0 truncate`}
      title={question.source_excerpt ?? undefined}
      data-testid="question-source-from"
      onClick={() => revealSource(question, onUnlocatable)}
    >
      {text}
    </button>
  );
}

function SourceLink({ question, onUnlocatable }: SourceProps) {
  const { t } = useTranslation("chat");
  const turn =
    question.source_turn_no !== null
      ? t("masterSlave.question.source.turn", { no: question.source_turn_no })
      : t("masterSlave.question.source.origin");
  return (
    <button
      type="button"
      className={`${QUESTION_META_CLASS} ${CHAT_LINK_TEXT_CLASS} shrink-0 whitespace-nowrap`}
      title={question.source_excerpt ?? undefined}
      data-testid="question-source-link"
      onClick={() => revealSource(question, onUnlocatable)}
    >
      {turn}
    </button>
  );
}

function AnsweredBody({ question }: { question: KnownThreadQuestion }) {
  return (
    <p className={QUESTION_ANSWER_TEXT_CLASS}>
      {answerContent(question.answer_option, question.answer_text)}
    </p>
  );
}

/** 回传失败：回答已保存；可重试（同 revision 重答）或复制回答自行发送。 */
function DeliveryFailed({ question }: { question: KnownThreadQuestion }) {
  const { t } = useTranslation("chat");
  const retry = useQuestionStore((s) => s.retry);
  const [copied, setCopied] = useState(false);
  return (
    <InlineAlert
      tone="danger"
      data-testid="question-delivery-failed"
      actions={
        <>
          <button
            type="button"
            className={CHAT_BUTTON_SOFT_CLASS}
            onClick={() => void retry(question)}
          >
            {t("masterSlave.question.action.retry")}
          </button>
          <button
            type="button"
            className={CHAT_BUTTON_GHOST_CLASS}
            onClick={() =>
              void copyText(answerContent(question.answer_option, question.answer_text)).then(
                setCopied,
              )
            }
          >
            {t(copied ? "masterSlave.question.action.copied" : "masterSlave.question.action.copy")}
          </button>
        </>
      }
    >
      {t("masterSlave.question.card.deliveryFailed")}
    </InlineAlert>
  );
}

function DeliveredLink({ question }: { question: KnownThreadQuestion }) {
  const { t } = useTranslation("chat");
  if (!question.delivered_segment_id) {
    return <p className={QUESTION_META_CLASS}>{t("masterSlave.question.card.delivered")}</p>;
  }
  return (
    <button
      type="button"
      className={`${QUESTION_META_CLASS} ${CHAT_LINK_TEXT_CLASS}`}
      data-testid="question-delivered-link"
      onClick={() =>
        void revealInThread({
          threadId: question.answer_to_thread_id,
          segmentId: question.delivered_segment_id,
        })
      }
    >
      {t("masterSlave.question.card.deliveredJump")}
    </button>
  );
}

/** 卡头「已填」：草稿可提交、会进顶部「一起提交」时出现，与批量条同一口径。 */
function FilledTag({ question }: { question: KnownThreadQuestion }) {
  const { t } = useTranslation("chat");
  const draft = useQuestionStore((s) => s.drafts[question.id]);
  if (!isFilledForBatch(question, draft)) return null;
  return (
    <span className={QUESTION_FILLED_TAG_CLASS} data-testid="question-filled-tag">
      <Check size={QUESTION_FILLED_TAG_ICON_SIZE} aria-hidden />
      {t(BATCH_I18N.FILLED_TAG)}
    </span>
  );
}

/** 问题卡。卡片镜像只读、不能在表里作答：兜底不渲染（镜像由 `MirrorRow` 负责）。 */
export function QuestionCard({ question }: { question: KnownThreadQuestion }) {
  if (isMirrorQuestion(question)) return null;
  return <AnswerableCard question={question} />;
}

function AnswerableCard({ question }: { question: KnownThreadQuestion }) {
  const { t } = useTranslation("chat");
  const focus = useQuestionCardFocus(question.id);
  const [mode, setMode] = useState<CardMode>("view");
  const [unlocatable, setUnlocatable] = useState(false);
  const state = displayState(question);
  const markUnlocatable = () => setUnlocatable(true);
  const status = question.status;
  const answerable = status === QUESTION_STATUS.PENDING || mode === "edit";

  return (
    <article
      ref={focus.ref}
      className={`${QUESTION_CARD_CLASS} ${focus.focused ? QUESTION_CARD_FOCUSED_CLASS : ""}`}
      data-testid="question-card"
      data-question-id={question.id}
      data-focused={focus.focused ? "" : undefined}
      data-state={state}
    >
      <header className={QUESTION_CARD_HEAD_CLASS}>
        <span className={CHAT_NUMBER_BADGE_CLASS}>{questionNo(question)}</span>
        <SourceFrom question={question} onUnlocatable={markUnlocatable} />
        <span className={QUESTION_CARD_HEAD_SEP_CLASS} aria-hidden>
          {QUESTION_CARD_HEAD_SEP}
        </span>
        <SourceLink question={question} onUnlocatable={markUnlocatable} />
        <span className={QUESTION_CARD_HEAD_TRAIL_CLASS}>
          <FilledTag question={question} />
          <StatusTag tone={QUESTION_STATE_TONE[state]}>
            {t(`masterSlave.question.state.${state}`)}
          </StatusTag>
        </span>
      </header>
      <div className={QUESTION_CARD_BODY_CLASS}>
        {unlocatable ? (
          <InlineAlert tone="warning" data-testid="question-source-gone">
            <p>{t("masterSlave.question.card.sourceGone")}</p>
            {question.source_excerpt ? <p>{question.source_excerpt}</p> : null}
          </InlineAlert>
        ) : null}
        <BatchFeedbackNote questionId={question.id} />
        <QuestionInlineText text={question.title} className={QUESTION_TITLE_CLASS} />
        {question.body ? (
          <QuestionInlineText text={question.body} className={QUESTION_TEXT_CLASS} />
        ) : null}
        {mode === "void" ? (
          <QuestionVoidForm question={question} onCancel={() => setMode("view")} />
        ) : answerable ? (
          <QuestionAnswerForm
            question={question}
            onCancel={mode === "edit" ? () => setMode("view") : undefined}
            onVoid={() => setMode("void")}
            onDone={() => setMode("view")}
          />
        ) : (
          <>
            {status !== QUESTION_STATUS.VOID ? <AnsweredBody question={question} /> : null}
            {state === "failed" ? <DeliveryFailed question={question} /> : null}
            {state === QUESTION_STATUS.ANSWERED ? (
              <div className={QUESTION_ACTIONS_CLASS}>
                <span className={`${QUESTION_META_CLASS} mr-auto`}>
                  {t("masterSlave.question.card.waitingDelivery")}
                </span>
                <button
                  type="button"
                  className={CHAT_BUTTON_GHOST_CLASS}
                  onClick={() => setMode("edit")}
                >
                  {t("masterSlave.question.action.edit")}
                </button>
              </div>
            ) : null}
            {status === QUESTION_STATUS.DELIVERED ? <DeliveredLink question={question} /> : null}
            {status === QUESTION_STATUS.VOID ? (
              <p className={QUESTION_META_CLASS}>
                {t("masterSlave.question.card.voided", { reason: question.void_reason ?? "" })}
              </p>
            ) : null}
          </>
        )}
      </div>
    </article>
  );
}
