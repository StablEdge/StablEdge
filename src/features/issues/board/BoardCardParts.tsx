/**
 * 看板卡片的小部件：负责人、截止、状态标签、执行进度、要我处理 / 待接入的按钮。
 * 取值全部复用列表的纯逻辑（`rowColumns`、`rowActions`），不另推一套。
 */
import { CalendarDays } from "../../../shared/ui/icons";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { getLocale } from "../../../i18n";
import { StatusTag } from "../../../shared/ui/StatusTag";
import { resolveThreadDisplayTitle } from "../../../stores/chatActions/threadTitle";
import { useLiveThreadTitle, usePeerThreadName } from "../../peer-inbox/usePeerThreadName";
import { formatDueAbsolute } from "../assignee/dueFormat";
import {
  ISSUE_I18N_NS,
  ISSUE_NORMAL_TEXT_CLASS,
  ISSUE_URGENT_TEXT_CLASS,
  STATUS_TONE,
} from "../constants";
import { issueErrorDetail, issueErrorKey } from "../issueLogic";
import { dueTone } from "../issueTime";
import { isHighPriority, priorityLabelKey } from "../issuePriority";
import { ISSUE_LIST_I18N_PREFIX, DONE_GROUP } from "../list/constants";
import type { IssueListIssueRow, IssueListRow, IssueListStatusRow } from "../list/groupRows";
import { runInline } from "../list/rowInlineCommands";
import { opensDetail, primaryRowAction, rowActionLabelKey, rowActionsOf } from "../list/rowActions";
import { rowAssigneeOf, rowStatusView } from "../list/rowColumns";
import { progressPercent, showsProgress } from "../progress/progressLogic";
import { useIssueProgress } from "../progress/useIssueProgress";
import { TODO_QUICK_ACTION_CLASS, TODO_QUICK_PRIMARY_ACTION_CLASS } from "../quick/constants";
import {
  BOARD_CARD_ACTIONS_CLASS,
  BOARD_CARD_STEP_CLASS,
  BOARD_I18N_PREFIX,
  BOARD_PROGRESS_FILL_CLASS,
  BOARD_PROGRESS_TRACK_CLASS,
} from "./constants";

const L = ISSUE_LIST_I18N_PREFIX;
const P = BOARD_I18N_PREFIX;
const DUE_ICON_SIZE = 12;
const CURRENT_STEP = "in_progress";

function ThreadName({ threadId }: { threadId: string }) {
  const { name, reserved } = usePeerThreadName(threadId);
  const live = useLiveThreadTitle(threadId);
  return <>{live !== undefined && !reserved ? resolveThreadDisplayTitle(live) : name}</>;
}

/** 负责人：自己 / 同事 / 负责对话名（同列表「负责」列的取值）。 */
export function CardAssignee({ row }: { row: IssueListRow }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const who = rowAssigneeOf(row);
  let label;
  switch (who.kind) {
    case "self":
      label = t(`${L}.assignee.self`);
      break;
    case "colleague":
      label = who.name;
      break;
    case "thread":
      label = <ThreadName threadId={who.threadId} />;
      break;
    case "newThread":
      label = t(`${L}.assignee.newThread`);
      break;
    case "none":
      return null;
    case "label":
      label = t(who.key);
      break;
  }
  return (
    <span className="max-w-24 truncate" data-card="assignee">
      {label}
    </span>
  );
}

/** 截止：只有设了才显示；逾期 / 今天到期用红字（同列表口径）。 */
export function CardDue({ row, now }: { row: IssueListRow; now: number }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  if (row.dueAt === null) return null;
  const urgent = dueTone(row.dueAt, row.groupKey === DONE_GROUP, now) === "urgent";
  return (
    <span
      data-card="due"
      title={t("issues.due.label")}
      className={`inline-flex shrink-0 items-center gap-1 ${
        urgent ? `${ISSUE_URGENT_TEXT_CLASS} font-medium` : ISSUE_NORMAL_TEXT_CLASS
      }`}
    >
      <CalendarDays size={DUE_ICON_SIZE} aria-hidden />
      {formatDueAbsolute(row.dueAt, now, getLocale())}
    </span>
  );
}

/** 高优先级才标出来（红字「高」），其余不占位。 */
export function CardPriority({ priority }: { priority: number }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  if (!isHighPriority(priority)) return null;
  return (
    <span className="shrink-0 text-micro font-semibold text-danger">
      {t(priorityLabelKey(priority))}
    </span>
  );
}

export function CardStatus({ row }: { row: IssueListStatusRow }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const view = rowStatusView(row);
  return <StatusTag tone={STATUS_TONE[view.glyph]}>{t(view.labelKey)}</StatusTag>;
}

/** 进行中的 Agent 任务：进度条 +「正在：当前步骤」。宿主没报计划时什么都不画。 */
export function CardProgress({ row }: { row: IssueListIssueRow }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const { progress } = useIssueProgress(row.issue);
  if (!showsProgress(row.issue) || !progress || progress.total === 0) return null;
  const current = progress.steps.find((step) => step.status === CURRENT_STEP);
  const label = t(`${P}.progress`, { done: progress.done, total: progress.total });
  return (
    <>
      <div className={BOARD_PROGRESS_TRACK_CLASS} title={label} aria-label={label} role="img">
        <div
          className={BOARD_PROGRESS_FILL_CLASS}
          style={{ width: `${progressPercent(progress.done, progress.total)}%` }}
        />
      </div>
      {current && (
        <div className={BOARD_CARD_STEP_CLASS} title={current.title}>
          {t(`${P}.currentStep`, { step: current.title })}
        </div>
      )}
    </>
  );
}

/**
 * 要我处理 / 待接入卡片底部的按钮：同列表的行内操作。要先看内容或要填字的打开详情
 *（待接入的接入、拒绝都打开接入弹窗），其余就地执行；失败在卡片里用红字说明。
 */
export function CardActions({
  row,
  onOpen,
}: {
  row: IssueListRow;
  onOpen: (row: IssueListRow) => void;
}) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const actions = rowActionsOf(row).filter((action) => action !== "complete");
  if (actions.length === 0) return null;
  const act = async (action: (typeof actions)[number]) => {
    if (opensDetail(action) || row.kind !== "issue") {
      onOpen(row);
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      await runInline(action, row.issue);
    } catch (error) {
      setFailure(error);
    } finally {
      setBusy(false);
    }
  };
  // 待接入（含同事派来待接受的任务）：次要的「拒绝」在前、主按钮「接入」（同事派来的写「接受」）在后（设计稿）；
  // 其余第一个操作是主按钮。已自动接收的单只有「查看任务」，不用主按钮（见 `primaryRowAction`）。
  const incoming = row.kind === "intake" || row.kind === "offer";
  const ordered = incoming ? [...actions].reverse() : actions;
  const primary = primaryRowAction(actions);
  return (
    <>
      {failure !== null && (
        <div
          role="alert"
          className="mt-2 text-caption text-danger"
          title={issueErrorDetail(failure)}
        >
          {t(issueErrorKey(failure), { detail: issueErrorDetail(failure) })}
        </div>
      )}
      <div className={BOARD_CARD_ACTIONS_CLASS}>
        {ordered.map((action) => (
          <button
            key={action}
            type="button"
            disabled={busy}
            data-row-action={action}
            onClick={(event) => {
              event.stopPropagation();
              void act(action);
            }}
            className={`flex-1 ${
              action === primary
                ? TODO_QUICK_PRIMARY_ACTION_CLASS
                : `${TODO_QUICK_ACTION_CLASS} bg-chat-block`
            }`}
          >
            {t(rowActionLabelKey(row, action))}
          </button>
        ))}
      </div>
    </>
  );
}
