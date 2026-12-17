import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { IssueDetail } from "../../generated/commands";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import { colleagueInfoOf } from "./colleague/kindGuards";
import { TaskCancelReason, TaskGoneNotice } from "./colleague/TaskStatusParts";
import { ISSUE_DETAIL_SIDE_WIDTH_CLASS, ISSUE_I18N_NS } from "./constants";
import { DetailActionBar } from "./detail/DetailActionBar";
import {
  DETAIL_KEY,
  DETAIL_MAIN_SCROLL_CLASS,
  DETAIL_SIDE_CLASS,
  DETAIL_TEST_ID,
} from "./detail/detailConstants";
import { DetailContentCard, DetailNote } from "./detail/DetailContentCard";
import { deliveryNote, returnReason } from "./detail/detailLogic";
import { DetailSide } from "./detail/DetailSide";
import { DetailTimeline } from "./detail/DetailTimeline";
import { anchorOfIssue, useTimelineAnchorStore } from "./detail/timelineAnchorStore";
import { useDetailActions } from "./detail/useDetailActions";
import { ESCALATION_TOO_LONG_HINT_KEY } from "./escalationConstants";
import { escalationTruncated } from "./issueLogic";
import { IssueProgressSection } from "./progress/IssueProgressSection";
import { isRevokedIssue, REVOKED_EMPTY_KEY } from "./revokedTask";
import { todoInfoOf } from "./todoInfo";

export interface IssueDetailPanelProps {
  detail: IssueDetail;
  /** 当前时间，测试可固定；默认渲染时取。 */
  now?: number;
  /** 右栏「负责人」一行（会调宿主，由弹窗给）。 */
  assignee?: ReactNode;
  /** 右栏最后一组里的同步、回写（订阅宿主事件，由弹窗给）。 */
  sync?: ReactNode;
}

/**
 * 任务详情的主体（详情稿 v13）。左边：执行者的问题 / 越档待批提示，一张卡片（描述 / 验收标准 / 关联），
 * 打回原因和交付说明，底部固定一条执行进度。右边：属性、人员、授权上限和运行命令、同步和待办，
 * 底部固定操作区。时间线直接放在正文里（待办历史 F2，`detail/DetailTimeline`），标题栏不再有「变更历史」按钮。
 *
 * 负责人是我自己时不显示「授权上限」和「运行命令」（Q267）：那是给执行者划的上限，自己做的事没有这一层。
 * 标题、状态和来源由外层弹窗（`IssueDetailModal`）的标题区显示。
 */
export function IssueDetailPanel({ detail, now, assignee, sync }: IssueDetailPanelProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const { issue } = detail;
  const actions = useDetailActions(detail);
  const info = colleagueInfoOf(issue);
  const reason = returnReason(issue);
  const delivery = deliveryNote(detail);
  const anchor = anchorOfIssue(
    useTimelineAnchorStore((state) => state.anchor),
    issue.id,
  );

  return (
    <div className="flex min-h-0 flex-1" data-testid="issue-detail">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className={DETAIL_MAIN_SCROLL_CLASS}>
          {issue.question && (
            <InlineAlert tone="warning">
              {t("issues.detail.question")}：{issue.question}
            </InlineAlert>
          )}
          {issue.escalationTier && (
            <InlineAlert tone="warning">
              {t("issues.detail.escalation", { tier: t(`issues.tier.${issue.escalationTier}`) })}
              {issue.escalationDetail ? `：${issue.escalationDetail}` : ""}
              {escalationTruncated(issue) && (
                <span className="block" data-testid="issue-escalation-too-long">
                  {t(ESCALATION_TOO_LONG_HINT_KEY)}
                </span>
              )}
            </InlineAlert>
          )}
          {isRevokedIssue(issue.title, todoInfoOf(detail)) && (
            <p className="text-caption text-fg-muted" data-testid="issue-revoked-empty">
              {t(REVOKED_EMPTY_KEY)}
            </p>
          )}
          <TaskGoneNotice status={info?.status} />
          <TaskCancelReason reasonCode={info?.reasonCode} />
          <DetailContentCard detail={detail} />
          {reason !== null && (
            <DetailNote
              title={t(DETAIL_KEY.returnReason)}
              text={reason}
              testId={DETAIL_TEST_ID.returnReason}
            />
          )}
          {delivery !== null && (
            <DetailNote
              title={t(DETAIL_KEY.delivery)}
              text={delivery.text}
              at={delivery.at}
              testId={DETAIL_TEST_ID.delivery}
            />
          )}
          <DetailTimeline
            detail={detail}
            anchorId={anchor?.historyId ?? null}
            anchorSeq={anchor?.seq ?? 0}
          />
        </div>
        <IssueProgressSection issue={issue} />
      </div>
      <aside
        className={`${ISSUE_DETAIL_SIDE_WIDTH_CLASS} ${DETAIL_SIDE_CLASS}`}
        data-testid={DETAIL_TEST_ID.side}
      >
        <DetailSide
          detail={detail}
          now={now ?? Date.now()}
          assignee={assignee}
          sync={sync}
          busy={actions.busy}
          runTodo={actions.runTodo}
        />
        <DetailActionBar detail={detail} actions={actions} />
      </aside>
    </div>
  );
}
