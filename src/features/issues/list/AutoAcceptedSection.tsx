/**
 * 待接入组里的「已自动接收」子段：命中待接入规则、宿主已经建成任务的单，只留最近几天的。默认展开，
 * 只展示：行上没有接受 / 拒绝，只有「查看任务」；不计入组件数、页签数和角标。
 * 这些单是静默执行的结果，这里不改它们的任何状态。
 */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ISSUE_I18N_NS } from "../constants";
import { AUTO_ACCEPTED_KEEP_DAYS } from "../pending/pendingItemConstants";
import { AUTO_ACCEPTED_KEY, AUTO_ACCEPTED_TEST_ID } from "./autoAcceptedConstants";
import type { IssueListRow } from "./groupRows";
import { GroupSubSection } from "./GroupSubSection";

export interface AutoAcceptedSectionProps {
  rows: readonly IssueListRow[];
  activeId: string | null;
  renderRow: (row: IssueListRow) => ReactNode;
}

export function AutoAcceptedSection({ rows, activeId, renderRow }: AutoAcceptedSectionProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  return (
    <GroupSubSection
      rows={rows}
      activeId={activeId}
      renderRow={renderRow}
      label={t(AUTO_ACCEPTED_KEY.title)}
      note={t(AUTO_ACCEPTED_KEY.note, { days: AUTO_ACCEPTED_KEEP_DAYS })}
      defaultOpen
      testId={AUTO_ACCEPTED_TEST_ID.section}
      listTestId={AUTO_ACCEPTED_TEST_ID.list}
    />
  );
}
