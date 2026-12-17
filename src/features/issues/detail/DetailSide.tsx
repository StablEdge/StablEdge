/**
 * 任务详情右栏的滚动区（详情稿 v13）：四组，组与组之间一条分割线，不设标题——
 * ① 类型 / 优先级 / 发起时间 / 截止；② 派发人 / 负责人 / 验收人，派给过同事的再接一组「派出记录」；③ 授权上限（只读）和「运行命令」，
 * 负责人不是我自己时才有（Q267），「运行命令」另要本机任务还没结束；④ 同步、私密、删除待办。
 * 负责人、同步两处会调宿主，由弹窗注入；单独渲染详情主体的测试不带它们。
 */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { IssueDetail } from "../../../generated/commands";
import { ToneTag } from "../../../shared/ui/ToneTag";
import { isLocalOpen } from "../colleague/inProgress";
import { isSelfAssignee } from "../colleague/kindGuards";
import { ISSUE_I18N_NS } from "../constants";
import { IssueExecCapRow } from "../intake/ExecCapRow";
import { IssueProperties } from "../IssueProperties";
import { useIssuesStore } from "../issuesStore";
import { IssueTodoActions } from "../IssueTodoActions";
import { todoInfoOf } from "../todoInfo";
import {
  DETAIL_GROUP_CLASS,
  DETAIL_KEY,
  DETAIL_ROW_CLASS,
  DETAIL_ROW_LABEL_CLASS,
  DETAIL_ROW_VALUE_CLASS,
  DETAIL_SIDE_SCROLL_CLASS,
  DETAIL_TEST_ID,
} from "./detailConstants";
import { DetailDispatchRecords } from "./DetailDispatchRecords";
import { DetailPeople } from "./DetailPeople";

export interface DetailSideProps {
  detail: IssueDetail;
  now: number;
  assignee?: ReactNode;
  sync?: ReactNode;
  busy: boolean;
  /** 删除 / 恢复 / 私密走操作区同一套提交中与失败提示。 */
  runTodo: (action: () => Promise<void>) => void;
}

export function DetailSide({ detail, now, assignee, sync, busy, runTodo }: DetailSideProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const { issue, mandate } = detail;
  const todo = todoInfoOf(detail);
  const store = useIssuesStore.getState();
  return (
    <div className={DETAIL_SIDE_SCROLL_CLASS}>
      <div className={DETAIL_GROUP_CLASS}>
        <IssueProperties issue={issue} now={now} />
      </div>
      <DetailPeople issue={issue} assignee={assignee} />
      <DetailDispatchRecords detail={detail} />
      {!isSelfAssignee(issue) && (
        <div className={DETAIL_GROUP_CLASS} data-testid={DETAIL_TEST_ID.mandate}>
          <div className={DETAIL_ROW_CLASS}>
            <span className={DETAIL_ROW_LABEL_CLASS}>{t(DETAIL_KEY.tier)}</span>
            <span className={DETAIL_ROW_VALUE_CLASS}>
              {mandate ? t(`issues.tier.${mandate.maxTier}`) : t(DETAIL_KEY.noMandate)}
              {mandate?.revoked && <ToneTag tone="warning">{t(DETAIL_KEY.revoked)}</ToneTag>}
            </span>
          </div>
          {isLocalOpen(issue) && <IssueExecCapRow issue={issue} now={now} />}
        </div>
      )}
      {(sync || todo) && (
        <div className={DETAIL_GROUP_CLASS}>
          {sync}
          {todo && (
            <IssueTodoActions
              todo={todo}
              busy={busy}
              onDelete={() => runTodo(() => store.remove(issue.id))}
              onRestore={() => runTodo(() => store.restore(issue.id))}
              onTogglePrivate={() => runTodo(() => store.setPrivate(issue.id, !todo.private))}
            />
          )}
        </div>
      )}
    </div>
  );
}
