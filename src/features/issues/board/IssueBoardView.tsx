/**
 * 待办任务的看板显示方式（uiux-1105 设计稿）：按列表同一份筛选后的分组画成五列——
 * 待接入 / 未开始 / 进行中 / 要我处理 / 已完成（各视图的列见 `VIEW_COLUMNS`）。
 *
 * 移动卡片：拖动，或选中后 Alt+←/→。能放的列底色混主色、放不下的变淡，指针停在列上时
 * 底部给出「松手：…」或不能放的原因。只放行规则表里打开的移动（见 `boardLogic.MOVE_RULES`），
 * 命令失败或不允许时顶部给出提示。
 *
 * 拖到「进行中」（或 Alt+→）不调宿主命令：在这张卡片上弹出负责人选择（`BoardAssignPicker`），
 * 选好后走现有的 reassign；取消则什么都不做。
 */
import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { ISSUE_I18N_NS } from "../constants";
import { issueErrorDetail, issueErrorKey } from "../issueLogic";
import type { IssueListView } from "../list/constants";
import type { IssueListIssueRow, IssueListRow } from "../list/groupRows";
import { BoardAssignPicker } from "./BoardAssignPicker";
import { keyboardTarget, moveVerdict, type BoardColumn } from "./boardLogic";
import { BoardColumnView } from "./BoardColumnView";
import {
  BOARD_CARD_ATTR,
  BOARD_CARD_GHOST_CLASS,
  BOARD_CARD_TITLE_CLASS,
  BOARD_I18N_PREFIX,
  BOARD_SCROLL_CLASS,
  type BoardColumnKey,
} from "./constants";
import { useIssueTitle } from "../revokedTask";
import { QuickAdd } from "./QuickAdd";
import { useBoardDrag } from "./useBoardDrag";
import { useBoardMove } from "./useBoardMove";

const P = BOARD_I18N_PREFIX;

export interface IssueBoardViewProps {
  view: IssueListView;
  columns: BoardColumn[];
  activeId: string | null;
  now: number;
  onOpen: (row: IssueListRow) => void;
  /** 快速新建成功后（新卡片在「未开始」里，不打开详情）。 */
  onCreated?: (id: string) => void;
}

function MoveNotice({
  notice,
  onDismiss,
}: {
  notice: NonNullable<ReturnType<typeof useBoardMove>["notice"]>;
  onDismiss: () => void;
}) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const dismiss = (
    <button
      type="button"
      className="text-caption underline-offset-2 hover:underline"
      onClick={onDismiss}
    >
      {t(`${P}.notice.dismiss`)}
    </button>
  );
  if (notice.kind === "error") {
    return (
      <InlineAlert
        tone="danger"
        role="alert"
        actions={dismiss}
        title={issueErrorDetail(notice.error)}
      >
        {t(issueErrorKey(notice.error), { detail: issueErrorDetail(notice.error) })}
      </InlineAlert>
    );
  }
  return (
    <InlineAlert tone="neutral" role="status" actions={dismiss}>
      {t(`${P}.${notice.key}`)}
    </InlineAlert>
  );
}

function GhostTitle({ title }: { title: string }) {
  return <div className={BOARD_CARD_TITLE_CLASS}>{useIssueTitle(title)}</div>;
}

export function IssueBoardView({
  view,
  columns,
  activeId,
  now,
  onOpen,
  onCreated,
}: IssueBoardViewProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const boardRef = useRef<HTMLDivElement>(null);
  /** 正在选负责人的卡片（拖到进行中后）。 */
  const [assigningId, setAssigningId] = useState<string | null>(null);
  const assign = useCallback((row: IssueListRow) => setAssigningId(row.id), []);
  const { move, notice, dismiss, fail, inform, busyId } = useBoardMove(assign);
  const keys = columns.map((column) => column.key);

  /** 移过去以后卡片换了列（重新挂载），把焦点追到新位置。 */
  const refocus = useCallback((id: string) => {
    window.requestAnimationFrame(() => {
      const cards = boardRef.current?.querySelectorAll<HTMLElement>(`[${BOARD_CARD_ATTR}]`) ?? [];
      Array.from(cards)
        .find((card) => card.getAttribute(BOARD_CARD_ATTR) === id)
        ?.focus();
    });
  }, []);

  const drop = useCallback(
    (row: IssueListIssueRow, to: BoardColumnKey) => {
      void move(row, to);
    },
    [move],
  );
  const { drag, start, hover, leave, consumeClick } = useBoardDrag(drop);

  const open = useCallback(
    (row: IssueListRow) => {
      if (consumeClick()) return;
      onOpen(row);
    },
    [consumeClick, onOpen],
  );
  const step = (row: IssueListRow, delta: -1 | 1) => {
    const to = keyboardTarget(row, keys, delta);
    if (!to) return;
    void move(row, to).then((moved) => {
      if (moved) refocus(row.id);
    });
  };
  const renderAssign = (row: IssueListRow) =>
    row.kind === "issue" && row.id === assigningId ? (
      <BoardAssignPicker
        issue={row.issue}
        onDone={() => {
          setAssigningId(null);
          refocus(row.id);
        }}
        onError={fail}
        onNotice={inform}
      />
    ) : null;
  const dragStart = useCallback(
    (row: IssueListIssueRow, event: Parameters<typeof start>[1]) => {
      if (busyId) return;
      dismiss();
      start(row, event);
    },
    [busyId, dismiss, start],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="issue-board">
      {notice && (
        <div className="px-4 pt-3">
          <MoveNotice notice={notice} onDismiss={dismiss} />
        </div>
      )}
      <div
        ref={boardRef}
        className={BOARD_SCROLL_CLASS}
        aria-label={t(`${P}.layout.board`)}
        role="region"
        onPointerLeave={leave}
      >
        {columns.map((column) => (
          <BoardColumnView
            key={column.key}
            column={column}
            now={now}
            activeId={activeId}
            draggingId={drag?.row.id ?? null}
            verdict={drag ? moveVerdict(drag.row, column.key) : null}
            over={drag?.over === column.key}
            narrowable={view !== "done" && column.key === "done"}
            footer={column.key === "todo" ? <QuickAdd onCreated={onCreated} /> : undefined}
            onOpen={open}
            onDragStart={dragStart}
            onHover={() => hover(column.key)}
            onStep={step}
            renderAssign={renderAssign}
          />
        ))}
      </div>
      {drag && (
        <div
          aria-hidden
          className={BOARD_CARD_GHOST_CLASS}
          style={{ left: drag.x - drag.dx, top: drag.y - drag.dy, width: drag.width }}
        >
          <GhostTitle title={drag.row.title} />
        </div>
      )}
    </div>
  );
}
