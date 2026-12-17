import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useChatStore } from "../../stores/chatStore";
import { resolveThreadDisplayTitle } from "../../stores/chatActions/threadTitle";
import { QUESTION_STATUS } from "../chat/master-slave/question/constants";
import {
  EMPTY_MASTER_QUESTIONS,
  useQuestionStore,
} from "../chat/master-slave/question/questionStore";
import {
  QUESTION_SOURCE_I18N,
  formatQuestionSource,
  questionSourceLabel,
} from "../chat/master-slave/question/questionSource";
import type { KnownThreadQuestion } from "../chat/master-slave/question/questionApi";
import { useMasterPendingCount } from "../chat/master-slave/question/useMasterPendingCount";
import {
  ARTIFACT_NEW_QUESTION_NOTICE_CLASS,
  ARTIFACT_NEW_QUESTION_NOTICE_MS,
} from "./drawerConstants";
import { useRiseCounter } from "./useRiseCounter";

export interface ArtifactNewQuestionNoticeProps {
  masterId: string;
  /** 点横条：窗口切到「待确定」。 */
  onOpen: () => void;
}

/**
 * 产物窗口开着时来了新问题：标题栏下方一条细横条「新问题 · 来自 … · 去回答」，
 * 点它切到待确定（切走后本组件卸载，横条随之消失）；没人理会时
 * `ARTIFACT_NEW_QUESTION_NOTICE_MS` 后自动消失。只提醒，不替用户切面板。
 */
export function ArtifactNewQuestionNotice({ masterId, onOpen }: ArtifactNewQuestionNoticeProps) {
  const { t } = useTranslation("chat");
  const pending = useMasterPendingCount(masterId);
  // 待答数拿到之前暂为 0：首次拿到只当基线，不当成新问题。
  const known = useQuestionStore((s) => s.byMaster[masterId] !== undefined);
  const questions = useQuestionStore(
    (s) => (s.byMaster[masterId] ?? EMPTY_MASTER_QUESTIONS).questions,
  );
  const threads = useChatStore((s) => s.threads);
  const rises = useRiseCounter(pending, { ready: known });
  const [expired, setExpired] = useState(0);

  useEffect(() => {
    if (rises === 0) return;
    // 每来一条新问题重新计时。
    const timer = window.setTimeout(() => setExpired(rises), ARTIFACT_NEW_QUESTION_NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [rises]);

  const source = useMemo(() => {
    let latest: KnownThreadQuestion | null = null;
    for (const question of questions) {
      if (question.status !== QUESTION_STATUS.PENDING) continue;
      if (!latest || question.created_at_ms > latest.created_at_ms) latest = question;
    }
    if (!latest) return t(QUESTION_SOURCE_I18N.SLAVE);
    return formatQuestionSource(
      questionSourceLabel(latest, masterId, (id) =>
        resolveThreadDisplayTitle(threads.find((thread) => thread.id === id)?.title ?? ""),
      ),
      t,
    );
  }, [questions, masterId, threads, t]);

  if (rises === 0 || expired === rises) return null;
  const text = t("masterSlave.question.newNotice.text", { source });
  const action = t("masterSlave.question.newNotice.action");
  return (
    <div role="status" className="flex shrink-0 flex-col">
      <button
        type="button"
        className={ARTIFACT_NEW_QUESTION_NOTICE_CLASS}
        data-testid="artifact-new-question-notice"
        onClick={onOpen}
      >
        <span className="min-w-0 flex-1 truncate" title={text}>
          {text}
        </span>
        <span className="shrink-0 font-semibold">{action}</span>
      </button>
    </div>
  );
}
