/**
 * 看板「未开始 → 进行中」（开始）：不调宿主命令，在这张卡片上直接打开负责人面板（与列表行内、
 * 详情同一个 `AssigneePanel`，复用 `rowAssigneeGroups`、`rowReassignInput`），按「确定」后走现有的 `issue_reassign`。
 *
 * 卡片不乐观移动：仍留在「未开始」，等 reassign 回来的记录让分组把它移到「进行中」。
 * 打开时把卡片滚进可见区、默认选中「Agent · 新对话」（回车或「确定」即派出）。
 * Esc、点外面、点「取消」收起面板 = 取消：不调命令，顶部提示「没选负责人，任务仍在未开始」。
 * 选了原负责人且 reassign 不会让它开始时（`sameOwnerNotice`，如本人任务再选「我自己」），
 * 不调命令，在看板顶部给出提示。
 * 选「我自己」时（Q322）：先改派给本人，成功后再 `issue_self_start`，让它真的到「进行中」；
 * 任一步失败都交给顶部提示条，改派失败就不再开始。
 */
import { useEffect, useRef, type SyntheticEvent } from "react";
import type { IssueRecord } from "../../../generated/commands";
import { AssigneePanel } from "../assignee/AssigneePanel";
import { colleagueLeftOf } from "../assignee/assigneePanelLogic";
import type { AssigneeValue } from "../assigneeValue";
import { sentChipNote } from "../colleague/assignerStatus";
import { rowAssigneeGroups } from "../colleague/reassignInput";
import { assigneeValueOf } from "../list/rowActions";
import { sameOwnerNotice } from "./boardLogic";
import { reassignThenStart } from "./reassignThenStart";
import { BOARD_ASSIGN_CANCELLED_NOTICE, BOARD_CARD_ATTR } from "./constants";

export interface BoardAssignPickerProps {
  issue: IssueRecord;
  /** 面板收起（选好了或取消了）；调用方据此卸载本组件。 */
  onDone: () => void;
  /** reassign 失败：交给看板顶部的提示条。 */
  onError: (error: unknown) => void;
  /** 选了原负责人或没选就取消、没有调命令：把提示 key（`issues.board.*`）交给看板顶部的提示条。 */
  onNotice: (key: string) => void;
}

/** 面板 portal 到 body，但 React 事件仍沿组件树冒到卡片上：拦住，免得点选项变成「打开详情」或起拖。 */
const stop = (event: SyntheticEvent) => event.stopPropagation();

/** 滚到卡片的方式：只在看不全时滚最少的距离（列内纵向、看板横向）。 */
const CARD_SCROLL: ScrollIntoViewOptions = { block: "nearest", inline: "nearest" };

export function BoardAssignPicker({ issue, onDone, onError, onNotice }: BoardAssignPickerProps) {
  const settled = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);

  // 选人框挂在留在「未开始」的卡片底部：先把卡片滚进可见区，免得用户以为卡片弹回去了。
  // 面板本身由 overlay 的 flip / shift / size 保证落在视口内，滚动后 autoUpdate 重新定位。
  useEffect(() => {
    rootRef.current?.closest(`[${BOARD_CARD_ATTR}]`)?.scrollIntoView?.(CARD_SCROLL);
  }, []);

  const finish = () => {
    if (settled.current) return false;
    settled.current = true;
    onDone();
    return true;
  };
  /** 没选就收起（Esc / 点外面 / 「取消」）：告诉用户任务还在未开始。 */
  const cancel = () => {
    if (finish()) onNotice(BOARD_ASSIGN_CANCELLED_NOTICE);
  };
  const choose = (next: AssigneeValue) => {
    finish();
    const notice = sameOwnerNotice(issue, next);
    if (notice) {
      onNotice(notice);
      return;
    }
    void reassignThenStart(issue, next).catch(onError);
  };
  return (
    <div
      ref={rootRef}
      className="mt-2"
      data-board-assign={issue.id}
      onClick={stop}
      onPointerDown={stop}
      onKeyDown={stop}
    >
      <AssigneePanel
        value={assigneeValueOf(issue)}
        onConfirm={choose}
        onCancel={cancel}
        groups={rowAssigneeGroups(issue)}
        defaultOpen
        initialKind="newThread"
        colleagueLeft={colleagueLeftOf(issue)}
        chipNote={sentChipNote(issue)}
      />
    </div>
  );
}
