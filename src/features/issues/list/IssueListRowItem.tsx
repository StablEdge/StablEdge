/**
 * 统一列表的一行（待接入与任务同一种行），表格形态：列顺序与列宽见 `tableColumns`
 *（优先级 | 状态图标 | 标题 + 来源 + 一句提示 | 类型 | 负责 | 更新时间 | 截止）。行内操作浮在行右端，
 * 悬停、行内聚焦、选中时出现。点一行调 `onOpen(row)`，由页面决定打开哪个详情。
 */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { IntakeItem } from "../../../generated/commands";
import { getLocale } from "../../../i18n";
import {
  DATA_LIST_CELL_INLINE_CLASS,
  DATA_LIST_CELL_META_CLASS,
  DATA_LIST_CELL_SUBTLE_CLASS,
  DATA_LIST_CELL_TITLE_CLASS,
  DataListRow,
} from "../../../shared/ui/dataList";
import { ToneTag } from "../../../shared/ui/ToneTag";
import { usePeerThreadName } from "../../peer-inbox/usePeerThreadName";
import { ISSUE_I18N_NS, ISSUE_NORMAL_TEXT_CLASS, ISSUE_URGENT_TEXT_CLASS } from "../constants";
import { formatDueFull } from "../assignee/dueFormat";
import { StatusGlyph } from "../IssueGlyphs";
import { PriorityLabel } from "../PriorityLabel";
import { sourceI18nId } from "../platformSource";
import { describeCreated, dueTone } from "../issueTime";
import { issueTimeText } from "../issueTimeText";
import { SUGGESTION_TONE } from "../intake/constants";
import { useIntakeActor } from "../intake/useIntakeActor";
import { ExternalActorTag } from "../intake/ExternalActorTag";
import { WritebackAttentionTag } from "../writeback/WritebackAttentionTag";
import { useIssueTitle } from "../revokedTask";
import { DONE_GROUP } from "./constants";
import type { IssueListRow } from "./groupRows";
import { IntakeGlyph } from "./ListGlyphs";
import { AssigneeCell, RowHintText, TypeCell } from "./RowColumnCells";
import { rowStatusView } from "./rowColumns";
import {
  ISSUE_TABLE_ACTIONS_OVERLAY_CLASS,
  ISSUE_TABLE_COLUMNS,
  issueColumnClass,
  rowUpdatedAt,
  type IssueTableColumnKey,
} from "./tableColumns";

/** 给 D1b 的两个插槽：来源标签（`SourceTag`）与行内操作（`IssueRowActions`）。 */
export interface IssueListRowSlots {
  /** 标题旁的来源标签；不给时待接入行显示原来的来源 / 状态 / 建议标签，任务行不显示。 */
  renderSource?: (row: IssueListRow) => ReactNode;
  /** 行尾的行内操作；不给时不占位。 */
  renderActions?: (row: IssueListRow) => ReactNode;
}

export interface IssueListRowItemProps extends IssueListRowSlots {
  row: IssueListRow;
  active: boolean;
  now: number;
  onOpen: (row: IssueListRow) => void;
}

/** 发起人：Agent 来源显示来源对话名，其余显示名字（同 `IntakeList`）。 */
function IntakeActor({ item }: { item: IntakeItem }) {
  const origin = usePeerThreadName(item.agent?.originThreadId ?? null);
  const actor = useIntakeActor(item);
  return <>{item.agent ? origin.name : actor.name}</>;
}

/** 待接入行原有的标签：来源、已处理状态或研判建议，加发起人（D1b 换成 `SourceTag`）。 */
function IntakeTags({ item }: { item: IntakeItem }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  return (
    <span className={DATA_LIST_CELL_INLINE_CLASS}>
      <ToneTag tone="info">{t(`issues.intake.source.${sourceI18nId(item.source)}`)}</ToneTag>
      <ExternalActorTag subject={item} />
      {item.state !== "pending" && (
        <ToneTag tone="neutral">{t(`issues.intake.state.${item.state}`)}</ToneTag>
      )}
      {item.state === "pending" && !item.agent && (
        <ToneTag tone={SUGGESTION_TONE[item.suggestion]}>
          {t(`issues.intake.suggestion.${item.suggestion}`)}
        </ToneTag>
      )}
      <span className={`${DATA_LIST_CELL_META_CLASS} ${DATA_LIST_CELL_SUBTLE_CLASS}`}>
        <IntakeActor item={item} />
      </span>
    </span>
  );
}

function StatusCell({ row }: { row: IssueListRow }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  // 同事派来待接受的任务（Q-135）还不是任务，和待接入同一个图标。
  if (row.kind === "intake" || row.kind === "offer") {
    return (
      <span className={issueColumnClass("status")}>
        <IntakeGlyph />
      </span>
    );
  }
  const view = rowStatusView(row);
  return (
    <span className={issueColumnClass("status")} title={t(view.labelKey)}>
      <StatusGlyph status={view.glyph} />
    </span>
  );
}

function TitleCell({ row, source }: { row: IssueListRow; source: ReactNode }) {
  const title = useIssueTitle(row.title);
  return (
    <span className={issueColumnClass("title", DATA_LIST_CELL_INLINE_CLASS)}>
      <span className={DATA_LIST_CELL_TITLE_CLASS}>{title}</span>
      {source}
      {row.kind === "issue" && <ExternalActorTag subject={row.issue} />}
      {row.kind === "issue" && <WritebackAttentionTag issueId={row.id} />}
      <RowHintText row={row} />
    </span>
  );
}

function UpdatedCell({ row, now }: { row: IssueListRow; now: number }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  return (
    <span
      data-col="updated"
      className={issueColumnClass(
        "updated",
        DATA_LIST_CELL_META_CLASS,
        DATA_LIST_CELL_SUBTLE_CLASS,
      )}
    >
      {issueTimeText(describeCreated(rowUpdatedAt(row), now), t)}
    </span>
  );
}

function DueCell({ row, now }: { row: IssueListRow; now: number }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const tone = dueTone(row.dueAt, row.groupKey === DONE_GROUP, now);
  const dueText = formatDueFull(row.dueAt, now, getLocale(), t);
  const toneClass = tone === "urgent" ? ISSUE_URGENT_TEXT_CLASS : ISSUE_NORMAL_TEXT_CLASS;
  return (
    <span
      data-due-tone={tone}
      data-col="due"
      title={dueText}
      className={issueColumnClass("due", DATA_LIST_CELL_META_CLASS, toneClass)}
    >
      {dueText}
    </span>
  );
}

function renderCell(
  key: IssueTableColumnKey,
  row: IssueListRow,
  now: number,
  source: ReactNode,
): ReactNode {
  switch (key) {
    case "priority":
      return (
        <span key={key} className={issueColumnClass("priority")}>
          <PriorityLabel priority={row.priority} />
        </span>
      );
    case "status":
      return <StatusCell key={key} row={row} />;
    case "title":
      return <TitleCell key={key} row={row} source={source} />;
    case "type":
      return <TypeCell key={key} row={row} />;
    case "assignee":
      return <AssigneeCell key={key} row={row} />;
    case "updated":
      return <UpdatedCell key={key} row={row} now={now} />;
    case "due":
      return <DueCell key={key} row={row} now={now} />;
  }
}

export function IssueListRowItem({
  row,
  active,
  now,
  onOpen,
  renderSource,
  renderActions,
}: IssueListRowItemProps) {
  const source =
    renderSource?.(row) ?? (row.kind === "intake" ? <IntakeTags item={row.item} /> : null);
  return (
    <DataListRow
      data-row-kind={row.kind}
      selected={active}
      onActivate={() => onOpen(row)}
      activateProps={{ "data-issue-id": row.id, "aria-current": active }}
      trailing={renderActions?.(row)}
      trailingPlacement="overlay"
      trailingClassName={ISSUE_TABLE_ACTIONS_OVERLAY_CLASS}
    >
      {ISSUE_TABLE_COLUMNS.map((column) => renderCell(column.key, row, now, source))}
    </DataListRow>
  );
}
