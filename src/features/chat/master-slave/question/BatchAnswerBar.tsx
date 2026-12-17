import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, Loader2 } from "../../../../shared/ui/icons";
import {
  CHAT_BUTTON_GHOST_CLASS,
  CHAT_BUTTON_PRIMARY_CLASS,
} from "../../surface/chatSurfaceStyles";
import { useChatStore } from "../../../../stores/chatStore";
import { resolveThreadDisplayTitle } from "../../../../stores/chatActions/threadTitle";
import { batchCandidatesOf, batchPreview, useQuestionBatchStore } from "./questionBatch";
import { EMPTY_MASTER_QUESTIONS, useQuestionStore } from "./questionStore";
import { BATCH_I18N, BATCH_NOS_SEPARATOR } from "./mirrorConstants";
import { QUESTION_ICON_SIZE } from "./constants";
import {
  BATCH_ACTIONS_CLASS,
  BATCH_BAR_CLASS,
  BATCH_FILLED_CLASS,
  BATCH_HINT_CLASS,
  BATCH_PREVIEW_BODY_CLASS,
  BATCH_PREVIEW_CHEVRON_CLASS,
  BATCH_PREVIEW_CHEVRON_OPEN_CLASS,
  BATCH_PREVIEW_CLASS,
  BATCH_PREVIEW_HANDOFF_CLASS,
  BATCH_PREVIEW_TARGET_CLASS,
  BATCH_SPINNER_CLASS,
} from "./mirrorStyles";

/**
 * 面板顶部常驻的批量条：已填数、预览合成消息（按目标对话分段，在条下展开）、一起提交；
 * 没有已填时只留同高的一行提示；提交后短暂显示汇总。有没交上的（仍留在草稿里）时汇总常驻，
 * 提交按钮改成「重试」；没交上的都已出列（如被作废）就回到提示。单条「回答」按钮保留，行为不变。
 */
export function BatchAnswerBar({ masterId }: { masterId: string }) {
  const { t } = useTranslation("chat");
  const questions = useQuestionStore(
    (s) => (s.byMaster[masterId] ?? EMPTY_MASTER_QUESTIONS).questions,
  );
  const drafts = useQuestionStore((s) => s.drafts);
  const threads = useChatStore((s) => s.threads);
  const submitting = useQuestionBatchStore((s) => Boolean(s.submittingByMaster[masterId]));
  const summary = useQuestionBatchStore((s) => s.summaryByMaster[masterId]);
  const submitBatch = useQuestionBatchStore((s) => s.submitBatch);
  const [previewing, setPreviewing] = useState(false);
  const candidates = useMemo(() => batchCandidatesOf(questions, drafts), [questions, drafts]);
  const count = candidates.length;
  const retrying = Boolean(summary && summary.failed > 0 && count > 0);
  const shownSummary = summary && (summary.failed === 0 || retrying) ? summary : undefined;
  const open = previewing && count > 0;
  const sections = useMemo(() => (open ? batchPreview(candidates) : []), [open, candidates]);
  const titleOf = (threadId: string) =>
    resolveThreadDisplayTitle(threads.find((thread) => thread.id === threadId)?.title ?? "");

  return (
    <div className={BATCH_BAR_CLASS} data-testid="question-batch-bar">
      <div className={BATCH_ACTIONS_CLASS}>
        {shownSummary ? (
          <span className={BATCH_FILLED_CLASS} role="status" data-testid="question-batch-summary">
            {shownSummary.failed > 0
              ? t(BATCH_I18N.SUMMARY, { ok: shownSummary.ok, failed: shownSummary.failed })
              : t(BATCH_I18N.SUMMARY_OK, { count: shownSummary.ok })}
          </span>
        ) : count > 0 ? (
          <span className={BATCH_FILLED_CLASS}>{t(BATCH_I18N.FILLED, { count })}</span>
        ) : (
          <span className={BATCH_HINT_CLASS} data-testid="question-batch-hint">
            {t(BATCH_I18N.EMPTY_HINT)}
          </span>
        )}
        {count > 0 ? (
          <>
            <button
              type="button"
              className={CHAT_BUTTON_GHOST_CLASS}
              aria-expanded={open}
              onClick={() => setPreviewing((value) => !value)}
            >
              {t(BATCH_I18N.PREVIEW)}
              <ChevronDown
                size={QUESTION_ICON_SIZE}
                aria-hidden
                className={`${BATCH_PREVIEW_CHEVRON_CLASS} ${
                  open ? BATCH_PREVIEW_CHEVRON_OPEN_CLASS : ""
                }`}
              />
            </button>
            <button
              type="button"
              className={CHAT_BUTTON_PRIMARY_CLASS}
              disabled={submitting}
              data-testid="question-batch-submit"
              onClick={() => void submitBatch(masterId)}
            >
              {submitting ? (
                <Loader2 size={QUESTION_ICON_SIZE} className={BATCH_SPINNER_CLASS} aria-hidden />
              ) : null}
              {t(retrying ? BATCH_I18N.RETRY : BATCH_I18N.SUBMIT, { count })}
            </button>
          </>
        ) : null}
      </div>
      {open ? (
        <div className={BATCH_PREVIEW_CLASS} data-testid="question-batch-preview">
          {sections.map((section) => (
            <div key={section.threadId} data-testid="question-batch-preview-section">
              <p className={BATCH_PREVIEW_TARGET_CLASS}>
                {t(BATCH_I18N.PREVIEW_TARGET, { title: titleOf(section.threadId) })}
              </p>
              {section.body ? <p className={BATCH_PREVIEW_BODY_CLASS}>{section.body}</p> : null}
              {section.handoffNos.length > 0 ? (
                <p className={BATCH_PREVIEW_HANDOFF_CLASS}>
                  {t(BATCH_I18N.PREVIEW_HANDOFF, {
                    nos: section.handoffNos.join(BATCH_NOS_SEPARATOR),
                  })}
                </p>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
