/** 详情右栏第一组：类型、优先级、发起时间、截止（详情稿 v13）。状态在标题旁（`detail/DetailHeadline`）。 */
import { useTranslation } from "react-i18next";
import type { IssueRecord } from "../../generated/commands";
import { formatDateTime, getLocale } from "../../i18n";
import {
  ISSUE_DETAIL_TIME_OPTIONS,
  ISSUE_I18N_NS,
  ISSUE_NORMAL_TEXT_CLASS,
  ISSUE_URGENT_TEXT_CLASS,
} from "./constants";
import { formatDueFull } from "./assignee/dueFormat";
import { TypeValue } from "./IssueTypeValue";
import { ISSUE_TYPE_LABEL_KEY } from "./list/columnConstants";
import { PriorityLabel } from "./PriorityLabel";
import { describeCreated, dueTone } from "./issueTime";
import { issueTimeText } from "./issueTimeText";

const ROW_CLASS = "flex min-h-7 items-center gap-3";
const LABEL_CLASS = "w-20 shrink-0 text-caption text-fg-muted";
const VALUE_CLASS = "flex min-w-0 items-center gap-2 text-caption tabular-nums";

export function IssueProperties({ issue, now }: { issue: IssueRecord; now: number }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const locale = getLocale();
  const tone = dueTone(issue.dueAt, issue.status === "ended", now);
  return (
    <dl className="space-y-0.5" data-testid="issue-properties">
      <div className={ROW_CLASS}>
        <dt className={LABEL_CLASS}>{t(ISSUE_TYPE_LABEL_KEY)}</dt>
        <dd className={VALUE_CLASS} data-testid="issue-property-type">
          <TypeValue type={issue.type ?? null} />
        </dd>
      </div>
      <div className={ROW_CLASS}>
        <dt className={LABEL_CLASS}>{t("issues.column.priority")}</dt>
        <dd className={VALUE_CLASS}>
          <PriorityLabel priority={issue.priority} />
        </dd>
      </div>
      <div className={ROW_CLASS}>
        <dt className={LABEL_CLASS}>{t("issues.column.created")}</dt>
        <dd
          className={`${VALUE_CLASS} text-fg-secondary`}
          title={formatDateTime(issue.createdAt, locale, ISSUE_DETAIL_TIME_OPTIONS)}
        >
          {issueTimeText(describeCreated(issue.createdAt, now), t)}
        </dd>
      </div>
      <div className={ROW_CLASS}>
        <dt className={LABEL_CLASS}>{t("issues.column.due")}</dt>
        <dd
          data-due-tone={tone}
          className={`${VALUE_CLASS} ${
            tone === "urgent" ? ISSUE_URGENT_TEXT_CLASS : ISSUE_NORMAL_TEXT_CLASS
          }`}
          title={
            issue.dueAt === null
              ? undefined
              : formatDateTime(issue.dueAt, locale, ISSUE_DETAIL_TIME_OPTIONS)
          }
        >
          {formatDueFull(issue.dueAt, now, locale, t)}
        </dd>
      </div>
    </dl>
  );
}
