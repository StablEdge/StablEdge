/**
 * 详情右栏的「负责人」：显示这条任务现在由谁负责，点开是负责人面板（`AssigneePanel`），按「确定」才
 * 改；选「新对话 / 已有对话」即交给 Agent，走现有的 `issue_reassign`。负责的是已有对话时，按钮下方
 * 一行小字写明那条对话所在的工作区和它用的模型（v13 稿）。
 *
 * 同事派给我的任务不给「同事」（不能再转派），并在下面说明交给 Agent 后最多做到哪、谁验收、谁交回。
 * 已结束、已停止或执行区只读的任务只显示、不能改。
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { IssueDetail } from "../../../generated/commands";
import { resolveThreadModelKey, useModelStore } from "../../../stores/modelStore";
import type { AssigneeValue } from "../assigneeValue";
import { DISPATCH_FAILED_I18N_KEY } from "../colleague/constants";
import { dispatchErrorKey, logDispatchFailure } from "../colleague/dispatchError";
import { sentChipNote } from "../colleague/assignerStatus";
import { rowAssigneeGroups, rowReassignInput } from "../colleague/reassignInput";
import { ISSUE_I18N_NS } from "../constants";
import { issueErrorDetail, issueErrorKey } from "../issueLogic";
import { useIssuesStore } from "../issuesStore";
import { assigneeValueOf } from "../list/rowActions";
import { todoInfoOf } from "../todoInfo";
import { AssigneePanel } from "./AssigneePanel";
import {
  colleagueLeftOf,
  issueContextThreadIds,
  modelNameOf,
  threadWorkspaceName,
} from "./assigneePanelLogic";
import {
  DETAIL_ASSIGNEE_RECEIVED_HINT_KEY,
  DETAIL_ASSIGNEE_TEST_ID,
  assigneeEditable,
  isSameAssignee,
  showsReceivedHint,
} from "./detailAssigneeLogic";
import { ASSIGNEE_PANEL_KEY, ASSIGNEE_PANEL_TEST_ID } from "./panelConstants";
import { DETAIL_CELL_CLASS, PANEL_PLACEMENT_CLASS } from "./panelStyles";
import { usePanelSources } from "./usePanelSources";

/** 改负责人失败；`dispatch` 表示是「派给同事」失败（Q266 统一文案，技术原因只进日志）。 */
interface AssigneeFailure {
  error: unknown;
  dispatch: boolean;
}

/** 已有对话所在的工作区与模型；对话不在已登记工作区里写「未归入工作区」，模型不认识时写「默认模型」。 */
function AssigneePlacement({ threadId }: { threadId: string }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const sources = usePanelSources();
  const modelKey = useModelStore((state) => resolveThreadModelKey(state, threadId));
  const workspace =
    threadWorkspaceName(threadId, sources.threads, sources.workspaces) ??
    t(ASSIGNEE_PANEL_KEY.unassignedGroup);
  const model = modelNameOf(sources.models, modelKey) ?? t(ASSIGNEE_PANEL_KEY.defaultModel);
  return (
    <span className={PANEL_PLACEMENT_CLASS} data-testid={ASSIGNEE_PANEL_TEST_ID.placement}>
      {t(ASSIGNEE_PANEL_KEY.placement, { workspace, model })}
    </span>
  );
}

export function DetailAssignee({ detail }: { detail: IssueDetail }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const { issue } = detail;
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<AssigneeFailure | null>(null);
  const editable = assigneeEditable(issue, todoInfoOf(detail)?.readOnly === true);
  const value = assigneeValueOf(issue);
  const placementThread =
    !value.colleague && value.assignee === "existingThread" ? value.assigneeThread : "";

  const change = async (next: AssigneeValue) => {
    // 选的还是现在这位：只关面板，不调命令（见 `isSameAssignee`）。
    if (isSameAssignee(issue, next)) return;
    const dispatch = Boolean(next.colleague);
    setBusy(true);
    setFailure(null);
    try {
      await useIssuesStore.getState().reassign(issue.id, rowReassignInput(issue, next));
    } catch (error) {
      if (dispatch) logDispatchFailure(error);
      setFailure({ error, dispatch });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="space-y-1.5" data-testid={DETAIL_ASSIGNEE_TEST_ID}>
      {/* 行标题「负责人」由详情右栏的人员组给，这里只放 chip 和下方的「工作区 · 模型」。 */}
      <div className={DETAIL_CELL_CLASS}>
        <AssigneePanel
          value={value}
          onConfirm={(next) => void change(next)}
          groups={rowAssigneeGroups(issue)}
          contextThreadIds={issueContextThreadIds(issue, detail.links)}
          disabled={busy || !editable}
          showLabel={false}
          colleagueLeft={colleagueLeftOf(issue)}
          chipNote={sentChipNote(issue)}
        />
        {placementThread ? <AssigneePlacement threadId={placementThread} /> : null}
      </div>
      {showsReceivedHint(issue, editable) ? (
        <p className="text-micro text-fg-subtle">{t(DETAIL_ASSIGNEE_RECEIVED_HINT_KEY)}</p>
      ) : null}
      {failure !== null && (
        <p role="alert" className="break-words text-caption text-danger">
          {failure.dispatch
            ? t(dispatchErrorKey(failure.error, DISPATCH_FAILED_I18N_KEY.reselect))
            : t(issueErrorKey(failure.error), { detail: issueErrorDetail(failure.error) })}
        </p>
      )}
    </section>
  );
}
