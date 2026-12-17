/**
 * 待接受组「显示全部」时多出的两个外部子段（S08，Q3-A）：「我已拒绝」（本人拒绝、本机不接收，
 * 平台不变）和「自动收起」（宿主收起：被替换、已结束、已在待办里处理）。数据来自
 * `issue_intake_voided_list`，只看待处理时不读也不画；`issue_intake_changed` 时重读。
 * 画法沿用 `GroupSubSection`（与「已自动接收」「已折叠（外部）」同一种子段）。
 */
import { useEffect, useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { IntakeItem } from "../../../generated/commands";
import { EVENT } from "../../../platform/events";
import { listenHostEvent } from "../../../platform/listen";
import { ISSUE_I18N_NS } from "../constants";
import { useIntakeStore } from "../intake/intakeStore";
import { isExtUserRejected, isHostVoided, useExtVoidedStore } from "./extVoidedStore";
import { intakeRow, type IssueListRow } from "./groupRows";
import { GroupSubSection } from "./GroupSubSection";

const K = "issues.ext.list.sub";

export interface ExtVoidedSectionsProps {
  activeId: string | null;
  renderRow: (row: IssueListRow) => ReactNode;
}

function useVoidedItems(enabled: boolean): IntakeItem[] {
  const items = useExtVoidedStore((state) => state.items);
  useEffect(() => {
    if (!enabled) return;
    void useExtVoidedStore.getState().refresh();
    const off = listenHostEvent(EVENT.HOST.ISSUE_INTAKE_CHANGED, () => {
      void useExtVoidedStore.getState().refresh();
    });
    return () => void off.then((unlisten) => unlisten());
  }, [enabled]);
  return enabled ? items : [];
}

export function ExtVoidedSections({ activeId, renderRow }: ExtVoidedSectionsProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const showAll = useIntakeStore((state) => !state.pendingOnly);
  const items = useVoidedItems(showAll);
  const { rejected, voided } = useMemo(
    () => ({
      rejected: items.filter(isExtUserRejected).map(intakeRow),
      voided: items.filter(isHostVoided).map(intakeRow),
    }),
    [items],
  );
  return (
    <>
      <GroupSubSection
        rows={rejected}
        activeId={activeId}
        renderRow={renderRow}
        label={t(`${K}.rejected`)}
        note={t(`${K}.rejectedHint`)}
        defaultOpen
        testId="intake-ext-rejected"
        listTestId="intake-ext-rejected-list"
      />
      <GroupSubSection
        rows={voided}
        activeId={activeId}
        renderRow={renderRow}
        label={t(`${K}.voided`)}
        note={t(`${K}.voidedHint`)}
        defaultOpen
        testId="intake-ext-voided"
        listTestId="intake-ext-voided-list"
      />
    </>
  );
}

/**
 * 「显示全部」时主列表里不再重复列已在「我已拒绝」子段里的行；只去掉子段里真有的那些
 *（超过 7 天或子段没读到时照旧留在主列表）。
 */
export function useWithoutExtRejected(rows: IssueListRow[]): IssueListRow[] {
  const items = useExtVoidedStore((state) => state.items);
  const showAll = useIntakeStore((state) => !state.pendingOnly);
  return useMemo(() => {
    if (!showAll) return rows;
    const ids = new Set(items.filter(isExtUserRejected).map((item) => item.id));
    if (ids.size === 0) return rows;
    return rows.filter((row) => row.kind !== "intake" || !ids.has(row.item.id));
  }, [rows, items, showAll]);
}
