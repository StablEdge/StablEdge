/**
 * 派出方「收回」（Q274）：确认「收回后对方那边这条任务会取消」后发 `recall`（UB 取消 + 本机负责人改回
 * 自己、删映射）。只在本人是派出方、派任务还没结束时出现；没有原因框。
 *
 * - {@link RecallDialog}：确认框本身，失败时留在框里显示原因；成功后关闭并刷新列表。
 * - {@link RecallButton}：按钮 + 确认框（详情右栏用）。负责人弹出层里由调用方先关弹出层再开确认框，
 *   免得确认框跟着弹出层一起卸载。
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { IssueRecord } from "../../../generated/commands";
import { ActionButton } from "../../../shared/ui/ActionButton";
import { PreviewConfirmDialog } from "../../../shared/ui/PreviewConfirmDialog";
import { ISSUE_I18N_NS } from "../constants";
import { useIssuesStore } from "../issuesStore";
import { ASSIGNER_ACTION, ASSIGNER_KEY, ASSIGNER_TEST_ID } from "./assignerConstants";
import { canRecall } from "./assignerRules";
import { colleagueInfoOf } from "./kindGuards";
import { ASSIGNEE_KEY } from "./taskActionConstants";
import { TaskActionError } from "./TaskStatusParts";
import { useAssignerTaskAction } from "./useAssignerTaskAction";

export function RecallDialog({ issue, onClose }: { issue: IssueRecord; onClose: () => void }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const shareUuid = colleagueInfoOf(issue)?.shareUuid ?? "";
  const action = useAssignerTaskAction(shareUuid, () => {
    void useIssuesStore.getState().refresh();
    onClose();
  });
  return (
    <PreviewConfirmDialog
      title={t(ASSIGNER_KEY.recallTitle)}
      cancelLabel={t(ASSIGNEE_KEY.cancel)}
      confirmLabel={t(ASSIGNER_KEY.action[ASSIGNER_ACTION.recall])}
      danger
      confirming={action.busy}
      onCancel={onClose}
      onConfirm={() => void action.run(ASSIGNER_ACTION.recall)}
    >
      <p className="text-body text-fg-secondary">{t(ASSIGNER_KEY.recallBody)}</p>
      <TaskActionError error={action.error} />
    </PreviewConfirmDialog>
  );
}

/** 触发收回的按钮（详情右栏、负责人弹出层共用一个样子）。 */
export function RecallTrigger({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  return (
    <ActionButton data-testid={ASSIGNER_TEST_ID.recall} onClick={onClick}>
      {t(ASSIGNER_KEY.action[ASSIGNER_ACTION.recall])}
    </ActionButton>
  );
}

export function RecallButton({ issue }: { issue: IssueRecord }) {
  const [confirming, setConfirming] = useState(false);
  if (!canRecall(issue)) return null;
  return (
    <>
      <RecallTrigger onClick={() => setConfirming(true)} />
      {confirming ? <RecallDialog issue={issue} onClose={() => setConfirming(false)} /> : null}
    </>
  );
}
