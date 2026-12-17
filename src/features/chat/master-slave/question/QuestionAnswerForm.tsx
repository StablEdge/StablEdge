import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  CHAT_BUTTON_GHOST_CLASS,
  CHAT_FIELD_CLASS,
  CHAT_OPTION_CLASS,
  CHAT_OPTION_SELECTED_CLASS,
} from "../../surface/chatSurfaceStyles";
import type { KnownThreadQuestion } from "./questionApi";
import { canSubmitAnswer } from "./questionModel";
import { useQuestionStore, voidDraftKey, type QuestionDraft } from "./questionStore";
import { isFilledForBatch, useQuestionBatchStore } from "./questionBatch";
import {
  QUESTION_ACTIONS_CLASS,
  QUESTION_BODY_MAX_CHARS,
  QUESTION_NOTE_TOGGLE_CLASS,
  QUESTION_OPTION_BUTTON_CLASS,
  QUESTION_OPTIONS_CLASS,
  QUESTION_SUBMIT_CLASS,
} from "./constants";

export interface QuestionAnswerFormProps {
  question: KnownThreadQuestion;
  /** 改答时有「取消」；首次回答时没有。 */
  onCancel?: () => void;
  onVoid: () => void;
  onDone?: () => void;
}

/**
 * 回答 / 改答：选项单选 + 补充说明；草稿存在 store 里，失败不丢。
 * 有选项时补充说明默认收起成一个文字按钮（已有说明则直接展开）；没有选项时直接是回答输入框。
 * 填了内容就自动算进顶部「一起提交」，不再有勾选。
 */
export function QuestionAnswerForm({
  question,
  onCancel,
  onVoid,
  onDone,
}: QuestionAnswerFormProps) {
  const { t } = useTranslation("chat");
  const stored = useQuestionStore((s) => s.drafts[question.id]);
  const setDraft = useQuestionStore((s) => s.setDraft);
  const answer = useQuestionStore((s) => s.answer);
  // 批量提交途中，已填、正在一起提交的卡暂时不能编辑。
  const submitting = useQuestionBatchStore((s) =>
    Boolean(s.submittingByMaster[question.master_thread_id]),
  );
  const locked = submitting && isFilledForBatch(question, stored);
  const draft: QuestionDraft = stored ?? {
    option: question.answer_option,
    text: question.answer_text ?? "",
  };
  const hasOptions = question.options.length > 0;
  const [noteOpen, setNoteOpen] = useState(false);
  const showField = !hasOptions || noteOpen || draft.text.length > 0;
  const update = (patch: Partial<QuestionDraft>) => {
    setDraft(question.id, { ...draft, ...patch });
  };
  const submit = () => {
    void answer(question, draft).then((ok) => ok && onDone?.());
  };
  const editing = Boolean(onCancel);

  return (
    <div className="space-y-2" data-testid="question-answer-form">
      {hasOptions ? (
        <div
          className={QUESTION_OPTIONS_CLASS}
          role="radiogroup"
          aria-label={t("masterSlave.question.card.options")}
        >
          {question.options.map((option) => {
            // 扩展点：宿主数据日后带上「建议」选项标记时，在这里给对应按钮加建议样式与一键回答。
            const selected = draft.option === option;
            return (
              <button
                key={option}
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={locked}
                className={`${QUESTION_OPTION_BUTTON_CLASS} ${
                  selected ? CHAT_OPTION_SELECTED_CLASS : CHAT_OPTION_CLASS
                }`}
                onClick={() => update({ option: selected ? null : option })}
              >
                {option}
              </button>
            );
          })}
        </div>
      ) : null}
      {showField ? (
        <textarea
          className={CHAT_FIELD_CLASS}
          rows={2}
          maxLength={QUESTION_BODY_MAX_CHARS}
          value={draft.text}
          disabled={locked}
          autoFocus={hasOptions && noteOpen && draft.text.length === 0}
          placeholder={t(
            hasOptions
              ? "masterSlave.question.card.notePlaceholder"
              : "masterSlave.question.card.answerPlaceholder",
          )}
          aria-label={t("masterSlave.question.card.answerPlaceholder")}
          onChange={(event) => update({ text: event.target.value })}
        />
      ) : null}
      <div className={QUESTION_ACTIONS_CLASS}>
        {showField ? null : (
          <button
            type="button"
            className={`${CHAT_BUTTON_GHOST_CLASS} ${QUESTION_NOTE_TOGGLE_CLASS}`}
            disabled={locked}
            data-testid="question-note-toggle"
            onClick={() => setNoteOpen(true)}
          >
            {t("masterSlave.question.card.addNote")}
          </button>
        )}
        <button type="button" className={CHAT_BUTTON_GHOST_CLASS} onClick={onVoid}>
          {t("masterSlave.question.action.void")}
        </button>
        {onCancel ? (
          <button type="button" className={CHAT_BUTTON_GHOST_CLASS} onClick={onCancel}>
            {t("masterSlave.question.action.cancel")}
          </button>
        ) : null}
        <button
          type="button"
          className={QUESTION_SUBMIT_CLASS}
          disabled={locked || !canSubmitAnswer(draft.option, draft.text)}
          onClick={submit}
        >
          {t(
            editing ? "masterSlave.question.action.reanswer" : "masterSlave.question.action.answer",
          )}
        </button>
      </div>
    </div>
  );
}

export interface QuestionVoidFormProps {
  question: KnownThreadQuestion;
  onCancel: () => void;
}

/** 作废：原因必填。 */
export function QuestionVoidForm({ question, onCancel }: QuestionVoidFormProps) {
  const { t } = useTranslation("chat");
  const voidOne = useQuestionStore((s) => s.voidOne);
  const key = voidDraftKey(question.id);
  const reason = useQuestionStore((s) => s.drafts[key]?.text ?? "");
  const setDraft = useQuestionStore((s) => s.setDraft);
  return (
    <div className="space-y-2" data-testid="question-void-form">
      <textarea
        className={CHAT_FIELD_CLASS}
        rows={2}
        maxLength={QUESTION_BODY_MAX_CHARS}
        value={reason}
        placeholder={t("masterSlave.question.card.voidPlaceholder")}
        aria-label={t("masterSlave.question.card.voidPlaceholder")}
        onChange={(event) => setDraft(key, { option: null, text: event.target.value })}
      />
      <div className={QUESTION_ACTIONS_CLASS}>
        <button type="button" className={CHAT_BUTTON_GHOST_CLASS} onClick={onCancel}>
          {t("masterSlave.question.action.cancel")}
        </button>
        <button
          type="button"
          className={QUESTION_SUBMIT_CLASS}
          disabled={reason.trim().length === 0}
          onClick={() => void voidOne(question, reason)}
        >
          {t("masterSlave.question.action.confirmVoid")}
        </button>
      </div>
    </div>
  );
}
