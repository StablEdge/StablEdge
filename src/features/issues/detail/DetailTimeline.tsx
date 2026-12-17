/**
 * 任务详情正文里的时间线（待办历史 F2，界面稿 3）：原来藏在标题栏「变更历史」按钮的浮层里，
 * 现在直接放在正文卡片下面。标题后是条数，右侧「全部 / 只看状态」；先显示最近一页，
 * 更早的点「查看更早的 N 条」再加一页。数据就是现有的 issue_history，不迁移。
 * `anchorId`（从派出记录点进来）：切回「全部」、画到那一条、高亮展开并滚到眼前。
 */
import { ChevronDown } from "../../../shared/ui/icons";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { IssueDetail } from "../../../generated/commands";
import { PageFilterChips } from "../../../shared/ui/PageHeader";
import { ISSUE_I18N_NS } from "../constants";
import { IssueHistoryList } from "../IssueHistoryList";
import { isRevokedIssue } from "../revokedTask";
import { todoInfoOf } from "../todoInfo";
import { DETAIL_NOTE_TIME_CLASS, DETAIL_SECTION_TITLE_CLASS } from "./detailConstants";
import {
  TIMELINE_EMPTY_CLASS,
  TIMELINE_HEAD_CLASS,
  TIMELINE_KEY,
  TIMELINE_MODES,
  TIMELINE_MORE_CLASS,
  TIMELINE_MORE_ICON_SIZE,
  TIMELINE_PAGE,
  TIMELINE_TEST_ID,
  TIMELINE_TITLE_GROW_CLASS,
  type TimelineMode,
} from "./timelineConstants";
import { shownCount, timelineEntries } from "./timelineLogic";

export interface DetailTimelineProps {
  detail: IssueDetail;
  anchorId?: string | null;
  /** 每点一次定位加一：同一条再点也重新滚过去（`timelineAnchorStore`）。 */
  anchorSeq?: number;
}

export function DetailTimeline({ detail, anchorId = null, anchorSeq = 0 }: DetailTimelineProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const [mode, setMode] = useState<TimelineMode>("all");
  const [pages, setPages] = useState(1);
  // 定位的那条可能是过程记录，切回「全部」才一定看得到。在渲染时就切（不等 effect），
  // 那一条和定位一起画出来，列表里的滚动才找得到它。
  const [seenSeq, setSeenSeq] = useState(anchorSeq);
  if (anchorId !== null && seenSeq !== anchorSeq) {
    setSeenSeq(anchorSeq);
    setMode("all");
  }
  const entries = timelineEntries(detail.history, mode);
  const shown = shownCount(entries, pages, anchorId);
  const rest = entries.length - shown;
  const title = t(TIMELINE_KEY.title);

  return (
    <section data-testid={TIMELINE_TEST_ID.section} aria-label={title}>
      <div className={TIMELINE_HEAD_CLASS}>
        <h4 className={`${DETAIL_SECTION_TITLE_CLASS} ${TIMELINE_TITLE_GROW_CLASS}`}>
          <span>{title}</span>
          <span className={DETAIL_NOTE_TIME_CLASS}>
            {t(TIMELINE_KEY.count, { count: detail.history.length })}
          </span>
        </h4>
        {detail.history.length > 0 && (
          <PageFilterChips<TimelineMode>
            label={t(TIMELINE_KEY.modeLabel)}
            items={TIMELINE_MODES.map((id) => ({ id, label: t(TIMELINE_KEY.mode(id)) }))}
            value={mode}
            onChange={setMode}
          />
        )}
      </div>
      {entries.length === 0 ? (
        detail.history.length > 0 && <p className={TIMELINE_EMPTY_CLASS}>{t(TIMELINE_KEY.empty)}</p>
      ) : (
        <IssueHistoryList
          history={entries.slice(0, shown)}
          issue={detail.issue}
          revoked={isRevokedIssue(detail.issue.title, todoInfoOf(detail))}
          anchorId={anchorId}
          anchorSeq={anchorSeq}
        />
      )}
      {rest > 0 && (
        <button
          type="button"
          data-testid={TIMELINE_TEST_ID.more}
          className={TIMELINE_MORE_CLASS}
          onClick={() => setPages(Math.ceil(shown / TIMELINE_PAGE) + 1)}
        >
          <ChevronDown size={TIMELINE_MORE_ICON_SIZE} aria-hidden />
          {t(TIMELINE_KEY.more, { count: Math.min(rest, TIMELINE_PAGE) })}
        </button>
      )}
    </section>
  );
}
