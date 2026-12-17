/**
 * 列表上方的一行快筛（待办历史 F1，界面稿 1 ②、2 ④）：「已结束」按结论（全部 / 已完成 / 已取消 /
 * 不做了·关闭），「总览」按截止（全部 / 已逾期 / 今天到期）。和筛选弹层里同名的项是同一个状态，两边联动。
 * 已结束里竖线右边还有「派出未成」（F3b）。「我派出去的」不画。件数是这一视图筛选前的（`facetCounts`）。
 */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { PageFilterChips, PageToolbarDivider } from "../../../shared/ui/PageHeader";
import { ISSUE_I18N_NS } from "../constants";
import { ISSUE_LIST_I18N_PREFIX, ISSUE_LIST_WIDTH_CLASS, type IssueListView } from "./constants";
import { FILTER_ALL, type FilterAll } from "./filterConstants";
import {
  DUE_FILTER_KEYS,
  HISTORY_CHIP_COUNT_CLASS,
  HISTORY_CHIPS_BAR_CLASS,
  HISTORY_FACET_KEY,
  HISTORY_FACET_TEST_ID,
  OUTCOME_FILTER_KEYS,
  RECORD_FILTER_KEYS,
  type DueFilterKey,
  type OutcomeFilterKey,
  type RecordFilterKey,
} from "./historyFacetConstants";
import type { FacetCounts } from "./historyFacets";
import type { IssueFilterState } from "./issueFilter";

export interface HistoryChipsProps {
  view: IssueListView;
  value: IssueFilterState;
  onChange: (next: IssueFilterState) => void;
  counts: FacetCounts;
  /** 看板撑满全宽时，筛选条跟着左对齐，不按列表的居中宽度缩进。 */
  fullWidth?: boolean;
}

function withCount(label: string, count: number): ReactNode {
  return (
    <>
      {label}
      <span className={HISTORY_CHIP_COUNT_CLASS}>{count}</span>
    </>
  );
}

export function HistoryChips({ view, value, onChange, counts, fullWidth }: HistoryChipsProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const allLabel = t(`${ISSUE_LIST_I18N_PREFIX}.filter.all`);
  let chips: ReactNode = null;
  if (view === "done") {
    // 竖线左边是本机任务的结局，右边是派出记录（F3b）；两组共用一个单选。
    chips = (
      <>
        <PageFilterChips<OutcomeFilterKey | RecordFilterKey | FilterAll>
          label={t(HISTORY_FACET_KEY.outcomeTitle)}
          items={[
            { id: FILTER_ALL, label: withCount(allLabel, counts.total) },
            ...OUTCOME_FILTER_KEYS.map((id) => ({
              id,
              label: withCount(t(HISTORY_FACET_KEY.outcome(id)), counts.outcome[id]),
            })),
          ]}
          value={value.outcome}
          onChange={(outcome) => onChange({ ...value, outcome })}
        />
        <PageToolbarDivider />
        <PageFilterChips<OutcomeFilterKey | RecordFilterKey | FilterAll>
          label={t(HISTORY_FACET_KEY.recordTitle)}
          items={RECORD_FILTER_KEYS.map((id) => ({
            id,
            label: withCount(t(HISTORY_FACET_KEY.record(id)), counts.record[id]),
          }))}
          value={value.outcome}
          onChange={(outcome) => onChange({ ...value, outcome })}
        />
      </>
    );
  } else if (view === "overview") {
    chips = (
      <PageFilterChips<DueFilterKey | FilterAll>
        label={t(HISTORY_FACET_KEY.chipsLabel)}
        items={[
          { id: FILTER_ALL, label: allLabel },
          ...DUE_FILTER_KEYS.map((id) => ({
            id,
            label: withCount(t(HISTORY_FACET_KEY.due(id)), counts.due[id]),
          })),
        ]}
        value={value.due}
        onChange={(due) => onChange({ ...value, due })}
      />
    );
  }
  if (!chips) return null;
  return (
    <div
      data-testid={HISTORY_FACET_TEST_ID.chips}
      className={`${fullWidth ? "" : ISSUE_LIST_WIDTH_CLASS} ${HISTORY_CHIPS_BAR_CLASS}`}
    >
      {chips}
    </div>
  );
}
