/**
 * 派任务卡底部的接收方操作（Q175-D9，消息中心详情 / 联系人会话共用）：
 * - UB 状态 pending：「接受」「拒绝」（拒绝要填原因，前端先校验）；
 * - 其他状态：状态标签，再按宿主回的本机映射（`useLocalTaskMapping`，动作 `lookup`）二选一：
 *   有映射 →「去待办」（任务已结束、已归档也一样）；没有映射且 UB accepted（接受时 UB 成功、本机落库失败）
 *   →「补建待办」，只走本机（动作 `repair`），不再发 UB；本机待办已删除 → 提示，宿主说能恢复时
 *   再给「去恢复」（`DeletedTaskRestore`）；其余（还在查、没有映射且不是 accepted）只有标签。
 *
 * 只看 UB 回的 `task.status`，不看本机「加入待办」的状态：修复前已加入待办、UB 仍是 pending 的
 * 旧单照样显示「接受 / 拒绝」，接受后复用那条待接入，不出第二条任务。自己派出的不显示。
 *
 * 接受 / 拒绝成功后顺手把这一条从「待接受」里去掉（`pendingOffersStore.resolve`）：不管在消息中心、
 * 联系人会话还是待办页的弹窗里点的，待办「待接入」、角标和消息中心人员行的标签一起消（Q-139）。
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ActionButton } from "../../../shared/ui/ActionButton";
import type { IssueColleagueActionResultLocal } from "../../../platform/issueCommands";
import { ACTION_BUTTON_VARIANT } from "../../../shared/ui/actionButtonConstants";
import { ISSUE_I18N_NS } from "../constants";
import { useIssuesPageRequestStore } from "../issuesPageRequestStore";
import {
  ASSIGNEE_ACTION,
  ASSIGNEE_KEY,
  ASSIGNEE_TEST_ID,
  COLLEAGUE_TASK_STATUS,
  LOCAL_MAPPING,
  TASK_REASON_MAX_CHARS,
} from "./taskActionConstants";
import { DeletedTaskRestore } from "./DeletedTaskRestore";
import { usePendingOffersStore } from "./pendingOffersStore";
import { ColleagueTaskStatusTag, TaskActionError } from "./TaskStatusParts";
import { TaskTextForm } from "./TaskTextForm";
import { useAssigneeTaskAction } from "./useAssigneeTaskAction";
import { useLocalTaskMapping } from "./useLocalTaskMapping";

export interface TaskAssigneeActionsProps {
  shareUuid: string;
  /** UB 详情上的 `task.status`；没有（老版本 UB）时不显示。 */
  status: string | null | undefined;
  /** 这条派任务是我派出的。 */
  mine: boolean;
  /**
   * 动作成功后重拉详情。接受 / 拒绝 / 补建成功时带上宿主的结果（待办页的弹窗据此打开新建的任务）；
   * 恢复已删除的待办后不带。
   */
  onChanged?: (result?: IssueColleagueActionResultLocal) => void;
}

/** UB 上还在等接手、或已拒绝时不查本机映射（卡上用不到）。 */
function needsMapping(status: string | null | undefined, mine: boolean): boolean {
  return (
    !mine &&
    !!status &&
    status !== COLLEAGUE_TASK_STATUS.pending &&
    status !== COLLEAGUE_TASK_STATUS.declined
  );
}

export function TaskAssigneeActions({
  shareUuid,
  status,
  mine,
  onChanged,
}: TaskAssigneeActionsProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const [declining, setDeclining] = useState(false);
  const { mapping, setMapped, reload } = useLocalTaskMapping(
    shareUuid,
    status,
    needsMapping(status, mine),
  );
  const action = useAssigneeTaskAction(shareUuid, (result) => {
    if (result.issue) setMapped(result.issue);
    setDeclining(false);
    if (status === COLLEAGUE_TASK_STATUS.pending) {
      void usePendingOffersStore.getState().resolve(shareUuid);
    }
    onChanged?.(result);
  });
  if (mine || !status) return null;

  let body;
  if (status !== COLLEAGUE_TASK_STATUS.pending) {
    let next = null;
    if (mapping.kind === LOCAL_MAPPING.mapped && status !== COLLEAGUE_TASK_STATUS.declined) {
      const { issueId } = mapping;
      next = (
        <ActionButton onClick={() => useIssuesPageRequestStore.getState().open({ issueId })}>
          {t(ASSIGNEE_KEY.openTodo)}
        </ActionButton>
      );
    } else if (mapping.kind === LOCAL_MAPPING.deleted) {
      next = (
        <DeletedTaskRestore
          issueId={mapping.issueId}
          restorable={mapping.restorable}
          onRestored={() => {
            reload();
            onChanged?.();
          }}
        />
      );
    } else if (mapping.kind === LOCAL_MAPPING.none && status === COLLEAGUE_TASK_STATUS.accepted) {
      next = (
        <ActionButton
          variant={ACTION_BUTTON_VARIANT.PRIMARY}
          disabled={action.busy}
          onClick={() => void action.run(ASSIGNEE_ACTION.repair)}
        >
          {t(ASSIGNEE_KEY.repair)}
        </ActionButton>
      );
    }
    body = (
      <>
        <ColleagueTaskStatusTag
          status={status}
          startedAt={mapping.kind === LOCAL_MAPPING.mapped ? mapping.startedAt : null}
          localOpen={mapping.kind !== LOCAL_MAPPING.mapped || mapping.localOpen}
        />
        {next}
      </>
    );
  } else if (declining) {
    body = (
      <TaskTextForm
        placeholder={t(ASSIGNEE_KEY.reasonPlaceholder)}
        confirmLabel={t(ASSIGNEE_KEY.confirmDecline)}
        maxChars={TASK_REASON_MAX_CHARS}
        busy={action.busy}
        danger
        onConfirm={(text) => void action.run(ASSIGNEE_ACTION.decline, text)}
        onCancel={() => {
          setDeclining(false);
          action.clearError();
        }}
      />
    );
  } else {
    body = (
      <>
        <ActionButton
          variant={ACTION_BUTTON_VARIANT.PRIMARY}
          disabled={action.busy}
          onClick={() => void action.run(ASSIGNEE_ACTION.accept)}
        >
          {t(ASSIGNEE_KEY.accept)}
        </ActionButton>
        <ActionButton disabled={action.busy} onClick={() => setDeclining(true)}>
          {t(ASSIGNEE_KEY.decline)}
        </ActionButton>
      </>
    );
  }

  return (
    <div
      data-testid={ASSIGNEE_TEST_ID.actions}
      data-task-status={status}
      className="flex w-full flex-wrap items-center gap-1"
    >
      {body}
      <TaskActionError error={action.error} />
    </div>
  );
}
