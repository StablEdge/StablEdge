/**
 * 看板的一列（设计稿 `.col`）：列头（圆点、名称、件数、操作）、卡片区、拖动时的落点提示。
 * 「要我处理」按小节分开；「已完成」默认只显示最近 `DONE_PREVIEW` 条，可以收窄成竖栏；
 * 「未开始」底部是快速新建；「待接入」底部是已自动接收的单和折叠的外部单（Q332），都默认收起、不计入列头件数。
 */
import { ChevronRight } from "../../../shared/ui/icons";
import { useState, type PointerEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { STATUS_DOT_BASE_CLASS, STATUS_DOT_TONE_CLASS } from "../../../shared/ui/statusDot";
import { ISSUE_I18N_NS } from "../constants";
import { AUTO_ACCEPTED_KEY, AUTO_ACCEPTED_TEST_ID } from "../list/autoAcceptedConstants";
import { ISSUE_LIST_I18N_PREFIX } from "../list/constants";
import { splitQuietRows, type IssueListIssueRow, type IssueListRow } from "../list/groupRows";
import { columnRows, type BoardColumn, type MoveVerdict } from "./boardLogic";
import { BoardCard } from "./BoardCard";
import {
  BOARD_CARDS_CLASS,
  BOARD_COLUMN_ATTR,
  BOARD_COLUMN_CLASS,
  BOARD_COLUMN_COUNT_CLASS,
  BOARD_COLUMN_COUNT_NEEDS_CLASS,
  BOARD_COLUMN_HEAD_CLASS,
  BOARD_COLUMN_NARROW_CLASS,
  BOARD_DROP_LABEL_BASE_CLASS,
  BOARD_DROP_LABEL_NO_CLASS,
  BOARD_DROP_LABEL_OK_CLASS,
  BOARD_DROP_NO_CLASS,
  BOARD_DROP_OK_CLASS,
  BOARD_DROP_OVER_CLASS,
  BOARD_EMPTY_CLASS,
  BOARD_I18N_PREFIX,
  BOARD_ICON_BUTTON_CLASS,
  BOARD_SECTION_CLASS,
  BOARD_TEXT_BUTTON_CLASS,
  COLUMN_TONE,
  DONE_PREVIEW,
} from "./constants";

const P = BOARD_I18N_PREFIX;
const L = ISSUE_LIST_I18N_PREFIX;
const ICON_SIZE = 14;

export interface BoardColumnViewProps {
  column: BoardColumn;
  now: number;
  activeId: string | null;
  draggingId: string | null;
  /** 正在拖时这一列能不能放（null = 没在拖或就是起点列）。 */
  verdict: MoveVerdict | null;
  /** 指针正停在这一列上。 */
  over: boolean;
  /** 「已完成」可以收窄成竖栏（只在多列时给）。 */
  narrowable: boolean;
  /** 列底部的额外内容（「未开始」的快速新建）。 */
  footer?: ReactNode;
  onOpen: (row: IssueListRow) => void;
  onDragStart: (row: IssueListIssueRow, event: PointerEvent<HTMLElement>) => void;
  onHover: () => void;
  onStep: (row: IssueListRow, delta: -1 | 1) => void;
  /** 某张卡片底部的负责人选择（拖到进行中后）；没有时返回 null。 */
  renderAssign?: (row: IssueListRow) => ReactNode;
}

function ColumnDot({ column }: { column: BoardColumn }) {
  const tone = COLUMN_TONE[column.key];
  return <span aria-hidden className={`${STATUS_DOT_BASE_CLASS} ${STATUS_DOT_TONE_CLASS[tone]}`} />;
}

export function BoardColumnView(props: BoardColumnViewProps) {
  const { column, verdict, over, narrowable, footer, onHover } = props;
  const { t } = useTranslation(ISSUE_I18N_NS);
  const [doneOpen, setDoneOpen] = useState(false);
  const [narrow, setNarrow] = useState(false);
  const [quietOpen, setQuietOpen] = useState(false);
  const [autoOpen, setAutoOpen] = useState(false);
  const name = t(`${P}.column.${column.key}`);
  const dropClass = verdict
    ? verdict.ok
      ? over
        ? BOARD_DROP_OVER_CLASS
        : BOARD_DROP_OK_CLASS
      : BOARD_DROP_NO_CLASS
    : "";
  const dropAttrs = {
    [BOARD_COLUMN_ATTR]: column.key,
    "data-drop": verdict ? (verdict.ok ? "ok" : "no") : undefined,
    onPointerMove: onHover,
  };

  if (narrowable && narrow) {
    return (
      <button
        type="button"
        {...dropAttrs}
        title={t(`${P}.done.widen`)}
        aria-label={t(`${P}.done.widen`)}
        onClick={() => setNarrow(false)}
        className={`${BOARD_COLUMN_NARROW_CLASS} ${dropClass}`}
      >
        <ColumnDot column={column} />
        <span>{name}</span>
        <span className={BOARD_COLUMN_COUNT_CLASS}>{column.count}</span>
      </button>
    );
  }

  const { shown: rows, autoAccepted, quiet } = splitQuietRows(columnRows(column));
  const isDone = column.key === "done";
  const hidden = isDone && !doneOpen ? Math.max(0, rows.length - DONE_PREVIEW) : 0;
  const card = (row: IssueListRow) => (
    <BoardCard
      key={`${row.kind}:${row.id}`}
      row={row}
      now={props.now}
      active={row.kind === "issue" && row.id === props.activeId}
      dragging={row.id === props.draggingId}
      onOpen={props.onOpen}
      onDragStart={props.onDragStart}
      onStep={props.onStep}
    >
      {props.renderAssign?.(row)}
    </BoardCard>
  );
  let body: ReactNode;
  if (rows.length === 0 && (autoAccepted.length > 0 || quiet.length > 0)) {
    body = null;
  } else if (rows.length === 0) {
    body = <div className={BOARD_EMPTY_CLASS}>{t(`${P}.empty.${column.key}`)}</div>;
  } else if (column.key === "needs") {
    body = column.sections
      .filter((section) => section.rows.length > 0)
      .map((section) => (
        <div key={section.key} className="flex flex-col gap-1.5" data-board-section={section.key}>
          <div className={BOARD_SECTION_CLASS}>
            {t(`${L}.group.${section.key}`)}
            <span className="font-mono tabular-nums">{section.rows.length}</span>
          </div>
          {section.rows.map(card)}
        </div>
      ));
  } else {
    body = (hidden > 0 ? rows.slice(0, DONE_PREVIEW) : rows).map(card);
  }

  return (
    <section {...dropAttrs} aria-label={name} className={`${BOARD_COLUMN_CLASS} ${dropClass}`}>
      <header className={BOARD_COLUMN_HEAD_CLASS}>
        <ColumnDot column={column} />
        <span className="whitespace-nowrap text-fg-secondary">{name}</span>
        <span
          className={
            column.key === "needs" && column.count > 0
              ? BOARD_COLUMN_COUNT_NEEDS_CLASS
              : BOARD_COLUMN_COUNT_CLASS
          }
        >
          {column.count}
        </span>
        {narrowable && isDone && (
          <button
            type="button"
            title={t(`${P}.done.narrow`)}
            aria-label={t(`${P}.done.narrow`)}
            onClick={() => setNarrow(true)}
            className={BOARD_ICON_BUTTON_CLASS}
          >
            <ChevronRight size={ICON_SIZE} aria-hidden />
          </button>
        )}
      </header>
      <div className={BOARD_CARDS_CLASS} data-testid={`board-column-${column.key}`}>
        {body}
        {isDone && rows.length > DONE_PREVIEW && (
          <button
            type="button"
            className={BOARD_TEXT_BUTTON_CLASS}
            onClick={() => setDoneOpen((value) => !value)}
          >
            {doneOpen
              ? t(`${P}.done.less`, { count: DONE_PREVIEW })
              : t(`${P}.done.more`, { count: hidden })}
          </button>
        )}
        {autoAccepted.length > 0 && (
          <button
            type="button"
            data-testid={AUTO_ACCEPTED_TEST_ID.boardToggle}
            aria-expanded={autoOpen}
            className={BOARD_TEXT_BUTTON_CLASS}
            onClick={() => setAutoOpen((value) => !value)}
          >
            {t(AUTO_ACCEPTED_KEY.boardFold, { count: autoAccepted.length })}
          </button>
        )}
        {autoOpen && autoAccepted.map(card)}
        {quiet.length > 0 && (
          <button
            type="button"
            data-testid="board-quiet-toggle"
            aria-expanded={quietOpen}
            className={BOARD_TEXT_BUTTON_CLASS}
            onClick={() => setQuietOpen((value) => !value)}
          >
            {t(`${P}.quietFolded`, { count: quiet.length })}
          </button>
        )}
        {quietOpen && quiet.map(card)}
        {footer}
      </div>
      {over && verdict && (
        <div
          role="status"
          className={`${BOARD_DROP_LABEL_BASE_CLASS} ${
            verdict.ok ? BOARD_DROP_LABEL_OK_CLASS : BOARD_DROP_LABEL_NO_CLASS
          }`}
        >
          {verdict.ok
            ? t(`${P}.drop.release`, { action: t(`${P}.${verdict.labelKey}`) })
            : t(`${P}.${verdict.labelKey}`)}
        </div>
      )}
    </section>
  );
}
