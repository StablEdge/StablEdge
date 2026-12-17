/**
 * 任务详情标题右边的两样（详情稿 v13）：状态标签（图标 + 状态名，说明句放在悬停提示里，逾期接在后面），
 * 以及这条任务是谁派发的（「X 派发」/「自建」）。截止时间只放右栏，这里不重复。
 */
import { useTranslation } from "react-i18next";
import type { IssueRecord } from "../../../generated/commands";
import { taskStatusView } from "../colleague/assignerStatus";
import { ISSUE_STATUS_HINT_OVERDUE_KEY, issueStatusHintKey } from "../colleague/statusHint";
import { ISSUE_I18N_NS } from "../constants";
import { StatusGlyph } from "../IssueGlyphs";
import { overdueDays } from "../issueTime";
import {
  DETAIL_KEY,
  DETAIL_ORIGIN_CLASS,
  DETAIL_STATUS_CLASS,
  DETAIL_STATUS_TONE,
  DETAIL_STATUS_TONE_CLASS,
  DETAIL_TEST_ID,
} from "./detailConstants";
import { detailOrigin } from "./detailLogic";

export function DetailHeadline({ issue, now }: { issue: IssueRecord; now: number }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const view = taskStatusView(issue);
  const origin = detailOrigin(issue);
  const hint = t(issueStatusHintKey(issue));
  const days = overdueDays(issue.dueAt, issue.status === "ended", now);
  const title =
    days === null
      ? hint
      : t(ISSUE_STATUS_HINT_OVERDUE_KEY, {
          hint,
          overdue: t("issues.due.rel.overdue", { count: days }),
        });
  return (
    <>
      <span
        className={`${DETAIL_STATUS_CLASS} ${DETAIL_STATUS_TONE_CLASS[DETAIL_STATUS_TONE[view.glyph]]}`}
        data-testid={DETAIL_TEST_ID.status}
        title={title}
      >
        <StatusGlyph status={view.glyph} />
        {t(view.labelKey)}
      </span>
      {origin && (
        <span className={DETAIL_ORIGIN_CLASS} data-testid={DETAIL_TEST_ID.origin}>
          {origin.kind === "assigned"
            ? t(DETAIL_KEY.originAssigned, { name: origin.name || t(DETAIL_KEY.someone) })
            : t(DETAIL_KEY.originOwn)}
        </span>
      )}
    </>
  );
}
