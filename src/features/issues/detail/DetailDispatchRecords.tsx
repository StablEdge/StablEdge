/**
 * 详情右栏的「派出记录」（待办历史 F3b，界面稿 4 ②）：这条任务每一次派给同事一张小卡，新的在上——
 * 对方、结局、时间，下面一行原因。点一张卡，左边时间线定位到那一次（`timelineAnchorStore`）。
 * 没派给过同事的任务整块不画。数据来自 `dispatchRecordsStore`，历史里有派出、派发失败时才去读。
 */
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import type { IssueDetail } from "../../../generated/commands";
import { formatDateTime, getLocale } from "../../../i18n";
import { ToneTag } from "../../../shared/ui/ToneTag";
import {
  DISPATCH_HISTORY_KINDS,
  DISPATCH_OUTCOME_TONE,
  DISPATCH_RECORD_KEY,
  DISPATCH_RECORD_TEST_ID,
  DISPATCH_SIDE_CARD_CLASS,
  DISPATCH_SIDE_CARD_HEAD_CLASS,
  DISPATCH_SIDE_LIST_CLASS,
  DISPATCH_SIDE_NAME_CLASS,
  DISPATCH_SIDE_REASON_CLASS,
  DISPATCH_SIDE_TIME_CLASS,
  DISPATCH_SIDE_TITLE_CLASS,
} from "../colleague/dispatchRecordConstants";
import { recordEndedAt, recordPeerLabel, recordReason } from "../colleague/dispatchRecordLogic";
import { recordsOfIssue, useDispatchRecordsStore } from "../colleague/dispatchRecordsStore";
import { ISSUE_I18N_NS } from "../constants";
import {
  DETAIL_GROUP_CLASS,
  DETAIL_ROW_LABEL_CLASS,
  DETAIL_NOTE_TIME_CLASS,
} from "./detailConstants";
import { useTimelineAnchorStore } from "./timelineAnchorStore";

export function DetailDispatchRecords({ detail }: { detail: IssueDetail }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const all = useDispatchRecordsStore((state) => state.records);
  const { issue, history } = detail;
  const dispatched = history.some((entry) => DISPATCH_HISTORY_KINDS.has(entry.kind));
  // 历史变了（对方拒绝、我收回、又派了一次）就重读；没派出过的任务不读。
  useEffect(() => {
    if (dispatched) void useDispatchRecordsStore.getState().refresh();
  }, [dispatched, issue.id, history.length]);
  const records = recordsOfIssue(all, issue.id);
  if (!dispatched || records.length === 0) return null;
  const locale = getLocale();
  const title = t(DISPATCH_RECORD_KEY.sideTitle);
  return (
    <section
      className={DETAIL_GROUP_CLASS}
      aria-label={title}
      data-testid={DISPATCH_RECORD_TEST_ID.side}
    >
      <div className={DISPATCH_SIDE_TITLE_CLASS}>
        <span className={DETAIL_ROW_LABEL_CLASS}>{title}</span>
        <span className={DETAIL_NOTE_TIME_CLASS}>{records.length}</span>
      </div>
      <div className={DISPATCH_SIDE_LIST_CLASS}>
        {records.map((record) => {
          const name = recordPeerLabel(record, t);
          const reason = recordReason(record, t);
          const outcome = t(DISPATCH_RECORD_KEY.outcome(record.outcome));
          return (
            <button
              key={record.anchorHistoryId}
              type="button"
              data-testid={DISPATCH_RECORD_TEST_ID.card}
              title={t(DISPATCH_RECORD_KEY.sideOpen)}
              className={DISPATCH_SIDE_CARD_CLASS}
              onClick={() =>
                useTimelineAnchorStore.getState().focus(issue.id, record.anchorHistoryId)
              }
            >
              <span className={DISPATCH_SIDE_CARD_HEAD_CLASS}>
                <span className={DISPATCH_SIDE_NAME_CLASS}>{name}</span>
                <ToneTag tone={DISPATCH_OUTCOME_TONE[record.outcome]}>{outcome}</ToneTag>
                <time className={DISPATCH_SIDE_TIME_CLASS}>
                  {formatDateTime(recordEndedAt(record), locale)}
                </time>
              </span>
              {reason && <span className={DISPATCH_SIDE_REASON_CLASS}>{reason}</span>}
            </button>
          );
        })}
      </div>
    </section>
  );
}
