/**
 * 任务详情右栏的人员一组（详情稿 v13）：派发人（只有同事派来的任务有）、负责人、验收人。
 * 负责人那一行由调用方给（`DetailAssignee`，点开可改）；同事派来的任务由派发人验收，其余是我自己
 * 或另一个 Agent。我派给同事的任务多一行对方那边的状态。最后一行是来源（`DetailSource`）。
 */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { IssueRecord } from "../../../generated/commands";
import { ASSIGNER_KEY } from "../colleague/assignerConstants";
import { isAssignedByMe } from "../colleague/assignerRules";
import { COLLEAGUE_ROLE } from "../colleague/constants";
import { colleagueInfoOf, isAssignedToMe } from "../colleague/kindGuards";
import { ColleagueTaskStatusTag } from "../colleague/TaskStatusParts";
import { ISSUE_I18N_NS } from "../constants";
import {
  DETAIL_AVATAR_CLASS,
  DETAIL_GROUP_CLASS,
  DETAIL_KEY,
  DETAIL_ROW_CLASS,
  DETAIL_ROW_LABEL_CLASS,
  DETAIL_ROW_VALUE_CLASS,
  DETAIL_TEST_ID,
} from "./detailConstants";
import { DetailSource } from "./DetailSource";

const AGENT_REVIEWER: IssueRecord["reviewerKind"] = "agent";

/** 头像（名字第一个字）+ 名字。 */
function Person({ name }: { name: string }) {
  return (
    <span className={DETAIL_ROW_VALUE_CLASS}>
      <span aria-hidden className={DETAIL_AVATAR_CLASS}>
        {Array.from(name)[0] ?? ""}
      </span>
      <span className="min-w-0 truncate">{name}</span>
    </span>
  );
}

export interface DetailPeopleProps {
  issue: IssueRecord;
  /** 「负责人」一行；不给时不显示。 */
  assignee?: ReactNode;
}

export function DetailPeople({ issue, assignee }: DetailPeopleProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const info = colleagueInfoOf(issue);
  // 同事派给我的：映射里的显示名就是派发人。
  const assignerName =
    info && isAssignedToMe(issue) ? info.assigneeDisplay || t(DETAIL_KEY.someone) : null;
  return (
    <div className={DETAIL_GROUP_CLASS} data-testid={DETAIL_TEST_ID.people}>
      {assignerName !== null && (
        <div className={DETAIL_ROW_CLASS} data-testid={DETAIL_TEST_ID.assigner}>
          <span className={DETAIL_ROW_LABEL_CLASS}>{t(DETAIL_KEY.assigner)}</span>
          <Person name={assignerName} />
        </div>
      )}
      {assignee}
      {info && isAssignedByMe(issue) && (
        <div className={DETAIL_ROW_CLASS}>
          <span className={DETAIL_ROW_LABEL_CLASS}>{t(ASSIGNER_KEY.panelTitle)}</span>
          <span className={DETAIL_ROW_VALUE_CLASS}>
            <ColleagueTaskStatusTag status={info.status} role={COLLEAGUE_ROLE.assigner} />
          </span>
        </div>
      )}
      <div className={DETAIL_ROW_CLASS} data-testid={DETAIL_TEST_ID.reviewer}>
        <span className={DETAIL_ROW_LABEL_CLASS}>{t(DETAIL_KEY.reviewer)}</span>
        {assignerName !== null ? (
          <Person name={assignerName} />
        ) : (
          <span className={DETAIL_ROW_VALUE_CLASS}>
            {t(
              issue.reviewerKind === AGENT_REVIEWER
                ? DETAIL_KEY.reviewerAgent
                : DETAIL_KEY.reviewerSelf,
            )}
          </span>
        )}
      </div>
      <DetailSource issue={issue} />
    </div>
  );
}
