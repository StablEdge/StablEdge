/**
 * 待接入组里的「已折叠（外部）」子段（Q332）：公开仓库里不在提醒名单的外部单收在这里，默认收起，
 * 展开状态只在这次打开的页面里记着（不持久化）。正在看的那一条在里面时自动展开。
 * 画法在 `GroupSubSection`（和「已自动接收」子段共用）。
 */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ISSUE_I18N_NS } from "../constants";
import { ISSUE_LIST_I18N_PREFIX } from "./constants";
import type { IssueListRow } from "./groupRows";
import { GroupSubSection } from "./GroupSubSection";

const P = ISSUE_LIST_I18N_PREFIX;

export interface QuietFoldSectionProps {
  rows: readonly IssueListRow[];
  activeId: string | null;
  renderRow: (row: IssueListRow) => ReactNode;
}

export function QuietFoldSection({ rows, activeId, renderRow }: QuietFoldSectionProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  return (
    <GroupSubSection
      rows={rows}
      activeId={activeId}
      renderRow={renderRow}
      label={t(`${P}.quietFolded`)}
      defaultOpen={false}
      testId="intake-quiet-fold"
      listTestId="intake-quiet-list"
    />
  );
}
