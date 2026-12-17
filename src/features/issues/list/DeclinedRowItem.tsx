/**
 * 「已结束」里一条「我拒绝的」（待办历史 F4，界面稿 1 ④）：列和任务行对齐（`tableColumns`），状态列是
 * 中性色实心圆点；标题后是「我拒绝的」标签和来源，第二句「张三 派来，我已拒绝：原因 · 只读」；负责列写
 * 派发人，时间列是拒绝的时间，优先级、截止空着。点一行打开只读卡（`DeclinedOfferModal`）。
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
  DECLINED_OFFER_KEY,
  DECLINED_OFFER_TEST_ID,
  DECLINED_ROW_DOT_CLASS,
  DECLINED_TAG_TONE,
} from "../colleague/declinedOfferConstants";
import { declinedLine, declinedPeerLabel } from "../colleague/declinedOfferText";
import { ISSUE_I18N_NS } from "../constants";
import { HISTORY_TEXT_JOINER } from "../historyText";
import { describeCreated } from "../issueTime";
import { issueTimeText } from "../issueTimeText";
import { declinedIssueLike, type DeclinedOfferRow } from "./declinedRows";
import type { IssueListRow } from "./groupRows";
import { TypeCell } from "./RowColumnCells";
import { ISSUE_TABLE_COLUMNS, issueColumnClass, type IssueTableColumnKey } from "./tableColumns";

export interface DeclinedRowItemProps {
  row: DeclinedOfferRow;
  now: number;
  onOpen: (row: DeclinedOfferRow) => void;
  /** 来源标签（同任务行的 `RowSourceTags`），按「同事派来的任务」画。 */
  renderSource?: (row: IssueListRow) => ReactNode;
}

function TitleCell({ row, source }: { row: DeclinedOfferRow; source: ReactNode }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const hint = [declinedLine(row.offer, t), t(DECLINED_OFFER_KEY.readOnly)].join(
    HISTORY_TEXT_JOINER,
  );
  return (
    <span className={issueColumnClass("title", DATA_LIST_CELL_INLINE_CLASS)}>
      <span className={DATA_LIST_CELL_TITLE_CLASS}>{row.offer.title}</span>
      <ToneTag tone={DECLINED_TAG_TONE}>{t(DECLINED_OFFER_KEY.tag)}</ToneTag>
      {source}
      <span className={DATA_LIST_CELL_HINT_CLASS} data-col="hint" title={hint}>
        {hint}
      </span>
    </span>
  );
}

export function DeclinedRowItem({ row, now, onOpen, renderSource }: DeclinedRowItemProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const issueLike = declinedIssueLike(row);
  const cell = (key: IssueTableColumnKey): ReactNode => {
    switch (key) {
      case "priority":
        return <span key={key} className={issueColumnClass("priority")} />;
      case "status":
        return (
          <span key={key} className={issueColumnClass("status")}>
            <span aria-hidden className={DECLINED_ROW_DOT_CLASS} />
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
            {declinedPeerLabel(row.offer, t)}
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
      data-testid={DECLINED_OFFER_TEST_ID.row}
      selected={false}
      onActivate={() => onOpen(row)}
      activateProps={{ "data-issue-id": row.id }}
    >
      {ISSUE_TABLE_COLUMNS.map((column) => cell(column.key))}
    </DataListRow>
  );
}
