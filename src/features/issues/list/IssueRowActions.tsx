/**
 * 行内操作（v3 第二节「悬停直接出操作」）：接入 / 拒绝（同事派来的任务写接受 / 拒绝）、去回答、批准 / 不批准、重试派发、验收，
 * 本人负责时另有「完成」，已完成的可「恢复」。要先看内容或要填字的打开详情弹窗（见 `rowActions.OPEN_DETAIL_ACTIONS`），
 * 其余就地调用现有的任务命令。
 *
 * 改负责人、改截止用插槽接负责人面板（`RowAssigneePanel`）/ `DueDatePopover`，本文件不另写弹出层；
 * 插槽或回调没给时整块不画，不留点了没反应的入口。
 */
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { IssueRecord } from "../../../generated/commands";
import { colleagueLeftOf } from "../assignee/assigneePanelLogic";
import type { PickerGroupKey } from "../assignee/constants";
import type { AssigneeValue } from "../assigneeValue";
import { sentChipNote, type AssigneeChipNote } from "../colleague/assignerStatus";
import { DISPATCH_FAILED_I18N_KEY } from "../colleague/constants";
import {
  dispatchErrorKey,
  logDispatchFailure,
  needsOtherColleague,
} from "../colleague/dispatchError";
import { rowAssigneeGroups } from "../colleague/reassignInput";
import { canRecall } from "../colleague/assignerRules";
import { RecallDialog } from "../colleague/RecallButton";
import { ISSUE_I18N_NS } from "../constants";
import { issueErrorDetail, issueErrorKey } from "../issueLogic";
import { TODO_QUICK_ACTION_CLASS, TODO_QUICK_PRIMARY_ACTION_CLASS } from "../quick/constants";
import type { IssueListRow } from "./groupRows";
import { runInline } from "./rowInlineCommands";
import {
  assigneeValueOf,
  opensDetail,
  primaryRowAction,
  rowActionLabelKey,
  rowActionsOf,
  rowEditable,
  type RowActionKey,
} from "./rowActions";

/** 悬停或键盘焦点进来时才显示（v3：悬停直接出操作）。 */
const ROW_ACTIONS_CLASS =
  "flex shrink-0 items-center gap-1 pr-3 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100";

/** 负责人插槽收到的 props：`onChange` 在负责人面板按「确定」时回调（见 `RowAssigneePanel`）。 */
export interface RowAssigneeSlotProps {
  value: AssigneeValue;
  onChange: (next: AssigneeValue) => void;
  /** 不出现在「已有对话」里的对话。 */
  excludeThreadIds?: readonly string[];
  /** 行内只改负责人，不出验收人 chip。 */
  withReviewer: boolean;
  /** 给哪几组；别人派给我的任务不给「同事」组（不能再转派）。 */
  groups: readonly PickerGroupKey[];
  disabled?: boolean;
  /** 我派给同事、还在途时给出：弹出层里的「收回」（Q274）。 */
  onRecall?: () => void;
  /** 刚派失败、换人才派得出去的那位（Q276），不再出现在同事组里。 */
  excludeColleagueUuids?: readonly string[];
  /** 负责的同事已离开企业（见 `colleagueLeftOf`）。 */
  colleagueLeft?: boolean;
  /** chip 名字后的派任务小字（见 `sentChipNote`）。 */
  chipNote?: AssigneeChipNote | null;
}

/** 截止插槽收到的 props：与 D2 `DueDatePopoverProps` 同名同形。 */
export interface RowDueSlotProps {
  value: number | null;
  onChange: (dueAt: number | null) => void;
  now?: number;
}

export interface IssueRowActionsProps {
  row: IssueListRow;
  /** 打开这一行的详情弹窗（与点行同一入口）。 */
  onOpen: (row: IssueListRow) => void;
  now?: number;
  /** 负责人面板（传 `(props) => <RowAssigneePanel {...props} />`）。 */
  renderAssignee?: (props: RowAssigneeSlotProps) => ReactNode;
  /** 改负责人怎么落到宿主；没给时不画负责人插槽。 */
  onAssigneeChange?: (issue: IssueRecord, next: AssigneeValue) => Promise<void>;
  /** 截止弹出层（合并时传 `(props) => <DueDatePopover {...props} />`）。 */
  renderDue?: (props: RowDueSlotProps) => ReactNode;
  /** 改截止怎么落到宿主；没给时不画截止插槽。 */
  onDueChange?: (issue: IssueRecord, dueAt: number | null) => Promise<void>;
}

/** 行内失败；`dispatch` 表示是「派给同事」失败（Q266 统一文案），其余操作照旧按任务错误码出文案。 */
interface RowError {
  error: unknown;
  dispatch: boolean;
  /** 派给这位同事失败（仅 dispatch 时）。 */
  colleague?: string;
}

export function IssueRowActions({
  row,
  onOpen,
  now,
  renderAssignee,
  onAssigneeChange,
  renderDue,
  onDueChange,
}: IssueRowActionsProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<RowError | null>(null);
  const [recalling, setRecalling] = useState(false);
  const actions = rowActionsOf(row);
  const primaryAction = primaryRowAction(actions);
  const editable = rowEditable(row) ? row.issue : null;
  const assigneeSlot = editable && renderAssignee && onAssigneeChange;
  const dueSlot = editable && renderDue && onDueChange;
  if (actions.length === 0 && !assigneeSlot && !dueSlot) return null;
  // 派给同事失败不把技术原因放进悬停提示（只进日志）；其余操作照旧带原始消息。
  const failureText = failure?.dispatch
    ? t(dispatchErrorKey(failure.error, DISPATCH_FAILED_I18N_KEY.reselect))
    : failure && t(issueErrorKey(failure.error), { detail: issueErrorDetail(failure.error) });
  const failureTitle = failure?.dispatch ? failureText : failure && issueErrorDetail(failure.error);

  const excluded =
    failure?.dispatch && failure.colleague && needsOtherColleague(failure.error)
      ? [failure.colleague]
      : [];

  const guard = async (work: () => Promise<void>, dispatch = false, colleague?: string) => {
    setBusy(true);
    setFailure(null);
    try {
      await work();
    } catch (e) {
      if (dispatch) logDispatchFailure(e);
      setFailure({ error: e, dispatch, colleague });
    } finally {
      setBusy(false);
    }
  };
  const act = (action: RowActionKey) => {
    if (opensDetail(action) || row.kind !== "issue") onOpen(row);
    else void guard(() => runInline(action, row.issue));
  };

  return (
    <div className={ROW_ACTIONS_CLASS} data-testid="issue-row-actions">
      {failure !== null && (
        <span
          role="alert"
          className="max-w-40 truncate text-caption text-danger"
          title={failureTitle ?? undefined}
        >
          {failureText}
        </span>
      )}
      {assigneeSlot &&
        renderAssignee({
          value: assigneeValueOf(editable),
          onChange: (next) =>
            void guard(
              () => onAssigneeChange(editable, next),
              Boolean(next.colleague),
              next.colleague?.userUuid,
            ),
          excludeThreadIds: [],
          excludeColleagueUuids: excluded,
          withReviewer: false,
          groups: rowAssigneeGroups(editable),
          disabled: busy,
          onRecall: canRecall(editable) ? () => setRecalling(true) : undefined,
          colleagueLeft: colleagueLeftOf(editable),
          chipNote: sentChipNote(editable),
        })}
      {recalling && editable && (
        <RecallDialog issue={editable} onClose={() => setRecalling(false)} />
      )}
      {dueSlot &&
        renderDue({
          value: editable.dueAt,
          onChange: (dueAt) => void guard(() => onDueChange(editable, dueAt)),
          now,
        })}
      {actions.map((action) => (
        <button
          key={action}
          type="button"
          disabled={busy}
          data-row-action={action}
          onClick={() => act(action)}
          className={
            action === primaryAction ? TODO_QUICK_PRIMARY_ACTION_CLASS : TODO_QUICK_ACTION_CLASS
          }
        >
          {t(rowActionLabelKey(row, action))}
        </button>
      ))}
    </div>
  );
}
