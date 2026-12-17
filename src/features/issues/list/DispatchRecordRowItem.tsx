/**
 * 「已结束」里一条派出未成的记录（待办历史 F3b，界面稿 1 ③）：列和任务行对齐（`tableColumns`），
 * 状态列是空心的提醒色圆点；标题后是结局标签，第二句「派给 李四 · 被拒绝：原因 · 任务还在你手上」；
 * 负责列写对方，时间列是那一次结束的时间，截止列空着。点一行打开任务并定位到时间线上那一次。
 */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  DATA_LIST_CELL_HINT_CLASS,
  DATA_LIST_CELL_INLINE_CLASS,
  DATA_LIST_CELL_META_CLASS,
  DATA_LIST_CELL_SECONDARY_CLASS,
  DATA_LIST_CELL_SUBTLE_CLASS,
  DATA_LIST_CELL_TITLE_CLASS,
  DataListRow,
} from "../../../shared/ui/dataList";
import { ToneTag } from "../../../shared/ui/ToneTag";
import {
  DISPATCH_OUTCOME_TONE,
  DISPATCH_RECORD_KEY,
  DISPATCH_RECORD_TEST_ID,
  DISPATCH_ROW_DOT_CLASS,
} from "../colleague/dispatchRecordConstants";
import { recordLine, recordPeerLabel, recordStateText } from "../colleague/dispatchRecordLogic";
import { ISSUE_I18N_NS } from "../constants";
import { describeCreated } from "../issueTime";
import { issueTimeText } from "../issueTimeText";
import { PriorityLabel } from "../PriorityLabel";
import { HISTORY_TEXT_JOINER } from "../historyText";
import { useIssueTitle } from "../revokedTask";
import type { DispatchRecordRow } from "./dispatchRecordRows";
import { issueRow, type IssueListRow } from "./groupRows";
import { TypeCell } from "./RowColumnCells";
import { ISSUE_TABLE_COLUMNS, issueColumnClass, type IssueTableColumnKey } from "./tableColumns";

export interface DispatchRecordRowItemProps {
  row: DispatchRecordRow;
  now: number;
  onOpen: (row: DispatchRecordRow) => void;
  /** 来源标签（同任务行的 `RowSourceTags`），按对应任务画。 */
  renderSource?: (row: IssueListRow) => ReactNode;
}

function TitleCell({ row, source }: { row: DispatchRecordRow; source: ReactNode }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const title = useIssueTitle(row.issue.title);
  const hint = [recordLine(row.record, t), recordStateText(row.issue, t)].join(HISTORY_TEXT_JOINER);
  return (
    <span className={issueColumnClass("title", DATA_LIST_CELL_INLINE_CLASS)}>
      <span className={DATA_LIST_CELL_TITLE_CLASS}>{title}</span>
      <ToneTag tone={DISPATCH_OUTCOME_TONE[row.record.outcome]}>
        {t(DISPATCH_RECORD_KEY.outcome(row.record.outcome))}
      </ToneTag>
      {source}
      <span className={DATA_LIST_CELL_HINT_CLASS} data-col="hint" title={hint}>
        {hint}
      </span>
    </span>
  );
}

export function DispatchRecordRowItem({
  row,
  now,
  onOpen,
  renderSource,
}: DispatchRecordRowItemProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const issueLike = issueRow(row.issue);
  const cell = (key: IssueTableColumnKey): ReactNode => {
    switch (key) {
      case "priority":
        return (
          <span key={key} className={issueColumnClass("priority")}>
            <PriorityLabel priority={row.issue.priority} />
          </span>
        );
      case "status":
        return (
          <span key={key} className={issueColumnClass("status")}>
            <span aria-hidden className={DISPATCH_ROW_DOT_CLASS} />
          </span>
        );
      case "title":
        return <TitleCell key={key} row={row} source={renderSource?.(issueLike)} />;
      case "type":
        return <TypeCell key={key} row={issueLike} />;
      case "assignee":
        return (
          <span
            key={key}
            data-col="assignee"
            className={issueColumnClass("assignee", DATA_LIST_CELL_SECONDARY_CLASS)}
          >
            {recordPeerLabel(row.record, t)}
          </span>
        );
      case "updated":
        return (
          <span
            key={key}
            data-col="updated"
            className={issueColumnClass(
              "updated",
              DATA_LIST_CELL_META_CLASS,
              DATA_LIST_CELL_SUBTLE_CLASS,
            )}
          >
            {issueTimeText(describeCreated(row.endedAt, now), t)}
          </span>
        );
      case "due":
        return <span key={key} data-col="due" className={issueColumnClass("due")} />;
    }
  };
  return (
    <DataListRow
      data-row-kind={row.kind}
      data-testid={DISPATCH_RECORD_TEST_ID.row}
      selected={false}
      onActivate={() => onOpen(row)}
      activateProps={{ "data-issue-id": row.id }}
    >
      {ISSUE_TABLE_COLUMNS.map((column) => cell(column.key))}
    </DataListRow>
  );
}
