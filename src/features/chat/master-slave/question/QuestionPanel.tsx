import { useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Inbox } from "../../../../shared/ui/icons";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";
import { ARTIFACT_STATUS_ICON_SIZE } from "../../../agent-outputs/drawerConstants";
import { QuestionFilterBar } from "./QuestionFilterBar";
import { countWithMirrors, matchesFilterWithMirrors } from "./timelineModel";
import { useStickyQuestionList } from "./useStickyQuestionList";
import {
  EMPTY_MASTER_QUESTIONS,
  selectFilter,
  startQuestionSync,
  useQuestionStore,
} from "./questionStore";
import { QuestionTimeline } from "./QuestionTimeline";
import { ApprovalNavStrip } from "./ApprovalNavStrip";
import { BatchAnswerBar } from "./BatchAnswerBar";
import {
  QUESTION_EMPTY_CLASS,
  QUESTION_ERROR_I18N_PARAMS,
  QUESTION_META_CLASS,
  QUESTION_PANEL_CLASS,
  QUESTION_PANEL_SCROLL_CLASS,
} from "./constants";

export interface QuestionPanelProps {
  masterId: string;
}

/**
 * 主对话的待确定：顶部常驻批量作答条（不随列表滚动），下方滚动区是逐条确认导航、筛选，
 * 以及按轮次混排的问题与卡片镜像。子对话状态看对话顶部子对话下拉与左侧栏，这里不再重复。
 */
export function QuestionPanel({ masterId }: QuestionPanelProps) {
  const { t } = useTranslation("chat");
  const entry = useQuestionStore((s) => s.byMaster[masterId] ?? EMPTY_MASTER_QUESTIONS);
  const filter = useQuestionStore((s) => selectFilter(s, masterId));
  const setFilter = useQuestionStore((s) => s.setFilter);
  const notice = useQuestionStore((s) => s.notice);
  const dismissNotice = useQuestionStore((s) => s.dismissNotice);

  useEffect(() => startQuestionSync(), []);
  useEffect(() => {
    void useQuestionStore.getState().load(masterId);
  }, [masterId]);

  const counts = useMemo(() => countWithMirrors(entry.questions), [entry.questions]);
  // 答完的卡片留在原位只换状态，不从「待回答」里瞬间抽走、让整列跳动。
  const visible = useStickyQuestionList(
    entry.questions,
    filter,
    masterId,
    matchesFilterWithMirrors,
  );

  return (
    <div className={QUESTION_PANEL_CLASS} data-testid="question-panel">
      <BatchAnswerBar masterId={masterId} />
      <div className={QUESTION_PANEL_SCROLL_CLASS} data-testid="question-panel-scroll">
        <ApprovalNavStrip questions={entry.questions} />
        <QuestionFilterBar
          value={filter}
          counts={counts}
          onChange={(next) => setFilter(masterId, next)}
        />
        {notice ? (
          <InlineAlert
            tone="danger"
            className="mx-2 mb-2"
            role="status"
            actions={
              <button type="button" className={QUESTION_META_CLASS} onClick={dismissNotice}>
                {t("masterSlave.notice.dismiss")}
              </button>
            }
          >
            {t(notice.messageKey, QUESTION_ERROR_I18N_PARAMS)}
          </InlineAlert>
        ) : null}
        {entry.loaded && visible.length === 0 ? (
          <div className={QUESTION_EMPTY_CLASS} data-testid="question-empty">
            <Inbox size={ARTIFACT_STATUS_ICON_SIZE} className="shrink-0 text-fg-subtle" />
            <p>{t("masterSlave.question.panel.empty")}</p>
          </div>
        ) : (
          <QuestionTimeline masterId={masterId} questions={visible} />
        )}
      </div>
    </div>
  );
}
