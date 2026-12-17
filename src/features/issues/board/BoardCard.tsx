/**
 * 看板上的一张卡片（设计稿「卡片」）：标题、来源、负责人、截止；各列另有内容——
 * 进行中：状态 + 进度条 +「正在：步骤」；要我处理：一句原文（问题 / 越档说明）+ 主按钮；
 * 待接入：研判 / 说明 + 拒绝 / 接入（同事派来待接受的任务也在这一列，Q-135；被拒绝退回的任务也在，
 * 标红色「被拒绝 · 拒绝的同事」+ 拒绝原因或一句说明 +「处理」）；已完成：划线标题 + 结束时间。
 *
 * 点卡片（或 Enter）打开详情；未开始 / 进行中 / 已完成的任务卡可以拖，也可以 Alt+←/→ 移列。
 */
import { Check } from "../../../shared/ui/icons";
import type { KeyboardEvent, PointerEvent, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ISSUE_I18N_NS } from "../constants";
import { describeCreated } from "../issueTime";
import { issueTimeText } from "../issueTimeText";
import { useIssueTitle } from "../revokedTask";
import type { IssueListIssueRow, IssueListRow } from "../list/groupRows";
import { rowHintOf } from "../list/rowColumns";
import { RowSourceTags } from "../list/SourceTag";
import { rowUpdatedAt } from "../list/tableColumns";
import { columnOfRow, isDraggable } from "./boardLogic";
import {
  CardActions,
  CardAssignee,
  CardDue,
  CardPriority,
  CardProgress,
  CardStatus,
} from "./BoardCardParts";
import {
  BOARD_CARD_ACTIVE_CLASS,
  BOARD_CARD_ATTR,
  BOARD_CARD_CLASS,
  BOARD_CARD_DRAGGING_CLASS,
  BOARD_CARD_QUOTE_CLASS,
  BOARD_CARD_ROW_CLASS,
  BOARD_CARD_STATIC_CLASS,
  BOARD_CARD_TITLE_CLASS,
  BOARD_CARD_TITLE_DONE_CLASS,
} from "./constants";

const STAMP_SIZE = 14;
const OPEN_KEYS = ["Enter", " "];
const ARROW_DELTA: Readonly<Record<string, -1 | 1>> = { ArrowLeft: -1, ArrowRight: 1 };

export interface BoardCardProps {
  row: IssueListRow;
  now: number;
  active: boolean;
  dragging: boolean;
  onOpen: (row: IssueListRow) => void;
  onDragStart: (row: IssueListIssueRow, event: PointerEvent<HTMLElement>) => void;
  /** Alt+←/→：往左 / 右一列。 */
  onStep: (row: IssueListRow, delta: -1 | 1) => void;
  /** 卡片底部的临时内容（拖到进行中后弹出的负责人选择）。 */
  children?: ReactNode;
}

/** 卡片中间那句原文：要我处理的问题 / 越档说明，待接入的研判。没有原文的不画。 */
function CardQuote({ row }: { row: IssueListRow }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const hint = rowHintOf(row);
  if (!hint) return null;
  const text = "text" in hint ? hint.text : t(hint.key, { ...hint.values });
  return (
    <div className={BOARD_CARD_QUOTE_CLASS} title={text}>
      {text}
    </div>
  );
}

function CardBody({ row, now }: { row: IssueListRow; now: number }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const column = columnOfRow(row);
  const meta = (
    <span className="ml-auto flex shrink-0 items-center gap-2">
      <CardPriority priority={row.priority} />
      {column !== "done" && <CardDue row={row} now={now} />}
      <CardAssignee row={row} />
    </span>
  );
  if (row.kind === "intake" || row.kind === "offer") {
    return (
      <>
        <div className={BOARD_CARD_ROW_CLASS}>
          <RowSourceTags row={row} />
          {meta}
        </div>
        <CardQuote row={row} />
      </>
    );
  }
  if (column === "done") {
    return (
      <div className={BOARD_CARD_ROW_CLASS}>
        <RowSourceTags row={row} />
        <span className="truncate text-fg-subtle">
          {issueTimeText(describeCreated(rowUpdatedAt(row), now), t)}
        </span>
        {meta}
      </div>
    );
  }
  // 待接受列里的任务卡只有被拒绝退回的：红色「被拒绝」已经标在来源标签那一组里，不再重复画状态。
  const status = column === "todo" || column === "intake" ? null : <CardStatus row={row} />;
  return (
    <>
      {(column === "needs" || column === "intake") && <CardQuote row={row} />}
      <div className={BOARD_CARD_ROW_CLASS}>
        {status}
        <RowSourceTags row={row} />
        {meta}
      </div>
      {column === "doing" && row.kind === "issue" && <CardProgress row={row} />}
    </>
  );
}

export function BoardCard({
  row,
  now,
  active,
  dragging,
  onOpen,
  onDragStart,
  onStep,
  children,
}: BoardCardProps) {
  const title = useIssueTitle(row.title);
  const column = columnOfRow(row);
  const draggable = isDraggable(row);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    const delta = ARROW_DELTA[event.key];
    if (event.altKey && delta) {
      event.preventDefault();
      onStep(row, delta);
      return;
    }
    if (OPEN_KEYS.includes(event.key)) {
      event.preventDefault();
      onOpen(row);
    }
  };
  const className = [
    BOARD_CARD_CLASS,
    draggable ? "" : BOARD_CARD_STATIC_CLASS,
    active ? BOARD_CARD_ACTIVE_CLASS : "",
    dragging ? BOARD_CARD_DRAGGING_CLASS : "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={title}
      aria-current={active || undefined}
      data-card-kind={row.kind}
      data-draggable={draggable || undefined}
      {...(row.kind === "issue" ? { [BOARD_CARD_ATTR]: row.id } : { "data-row-id": row.id })}
      className={className}
      onClick={() => onOpen(row)}
      onKeyDown={onKeyDown}
      onPointerDown={draggable ? (event) => onDragStart(row, event) : undefined}
    >
      {column === "done" && (
        <Check size={STAMP_SIZE} aria-hidden className="absolute right-2.5 top-3 text-fg-subtle" />
      )}
      <div
        className={`${BOARD_CARD_TITLE_CLASS} ${column === "done" ? `${BOARD_CARD_TITLE_DONE_CLASS} pr-5` : ""}`}
      >
        {title}
      </div>
      <CardBody row={row} now={now} />
      {(column === "needs" || column === "intake") && <CardActions row={row} onOpen={onOpen} />}
      {children}
    </div>
  );
}
