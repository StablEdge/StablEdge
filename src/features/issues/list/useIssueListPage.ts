/**
 * 待办页统一列表的数据层：读任务、待接入和同事派来待接受的任务（Q-135），按当前视图分组、
 * 算页签件数和详情里 ↑↓ 的顺序。命中待接入规则已经建成任务的单另列在「已自动接收」子段，只留
 * 最近几天的，不计入任何件数。
 * 页面只管选中与弹窗。
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { resolveThreadDisplayTitle } from "../../../stores/chatActions/threadTitle";
import { useChatStore } from "../../../stores/chatStore";
import { useDispatchRecordsStore } from "../colleague/dispatchRecordsStore";
import { usePendingOffers, usePendingOffersStore } from "../colleague/pendingOffersStore";
import { ISSUE_I18N_NS } from "../constants";
import { useIntakeStore } from "../intake/intakeStore";
import { notifyPendingCount } from "../intake/notifyQuiet";
import { useIssuesStore } from "../issuesStore";
import { recentAutoAccepted } from "../pending/autoAccepted";
import { QUESTION_THREAD_LABEL_KEY } from "../questions/constants";
import { questionRows } from "../questions/pendingQuestionRows";
import { usePendingQuestionsStore } from "../questions/pendingQuestionsStore";
import { useActorNamesStore } from "./actorNamesStore";
import {
  DEFAULT_ISSUE_LIST_VIEW,
  VIEW_GROUPS,
  normalizeIssueListView,
  type IssueListView,
} from "./constants";
import { declinedIssueLike, declinedRows } from "./declinedRows";
import {
  dispatchRecordRows,
  recordMatchesFilter,
  sortRecordRows,
  withRecordCounts,
} from "./dispatchRecordRows";
import { FILTER_ALL } from "./filterConstants";
import {
  buildRows,
  groupRows,
  issueOrder,
  issueRow,
  rowInView,
  shownGroups,
  viewCounts,
  viewIsEmpty,
  type IssueListRow,
} from "./groupRows";
import { facetCounts, facetsForView, rowMatchesFacets } from "./historyFacets";
import { EMPTY_ISSUE_FILTER, filterIssueRows, type IssueFilterState } from "./issueFilter";
import { rowSearchText } from "./rowSearchText";

/** 派出记录行搜索时只要来源名，不查对话名。 */
const NO_THREAD_TITLE = () => undefined;

/** 空态「看全部任务」去哪：总览去已完成，其余回总览。 */
function viewAllTarget(view: IssueListView): IssueListView {
  return view === DEFAULT_ISSUE_LIST_VIEW ? "done" : DEFAULT_ISSUE_LIST_VIEW;
}

/** `now` 是页面的当前时间（毫秒，页面定时刷新）：用来算「已自动接收」的单还在不在保留期内。 */
export function useIssueListPage(now: number) {
  const issues = useIssuesStore((state) => state.issues);
  const loaded = useIssuesStore((state) => state.loaded);
  const loadError = useIssuesStore((state) => state.loadError);
  const listing = useIntakeStore((state) => state.listing);
  const autoAcceptedAll = useIntakeStore((state) => state.autoAccepted);
  const threads = useChatStore((state) => state.threads);
  const pendingQuestions = usePendingQuestionsStore((state) => state.items);
  const offers = usePendingOffers();
  const actorNames = useActorNamesStore((state) => state.names);
  const dispatchRecords = useDispatchRecordsStore((state) => state.records);
  const declined = usePendingOffersStore((state) => state.declined);
  const { t } = useTranslation(ISSUE_I18N_NS);
  const [view, setRawView] = useState<IssueListView>(DEFAULT_ISSUE_LIST_VIEW);
  // 所有入口（页签、「打开待办页」请求、打开任务）都过一遍本形态的视图表：Me 没有 "sent"。
  const setView = useCallback(
    (next: IssueListView) => setRawView(normalizeIssueListView(next)),
    [],
  );
  const [filter, setFilter] = useState<IssueFilterState>(EMPTY_ISSUE_FILTER);

  // 待接入、待接受的派任务随宿主事件刷新（`useIssueHostEvents`）；进页时补读一次。
  useEffect(() => {
    void useIntakeStore.getState().refresh();
    void usePendingOffersStore.getState().refresh();
  }, []);
  // 发起人名字只在接入记录里：从待接入转来的任务那一组变了（含进页、换号）就重读。
  const intakeIssueKey = useMemo(
    () =>
      issues
        .filter((issue) => issue.intakeId)
        .map((issue) => issue.id)
        .join(),
    [issues],
  );
  useEffect(() => {
    void useActorNamesStore.getState().refresh();
  }, [intakeIssueKey]);
  // 派出记录（F3b）：进页读一次；和同事有关的任务（映射在，被拒绝改回自己后也还在）有变化再重读，
  // 只跑 Agent 的任务进度刷新不触发。
  const colleagueIssueKey = useMemo(
    () =>
      issues
        .filter((issue) => issue.colleague !== null)
        .map((issue) => `${issue.id}@${issue.updatedAt}`)
        .join(),
    [issues],
  );
  useEffect(() => {
    void useDispatchRecordsStore.getState().refresh();
  }, [colleagueIssueKey]);
  // 记录行：派出未成（F3b）和我拒绝的（F4，和待接受的派任务同一份收件箱列表）。
  const recordRows = useMemo(
    () =>
      sortRecordRows([...dispatchRecordRows(dispatchRecords, issues), ...declinedRows(declined)]),
    [dispatchRecords, issues, declined],
  );

  const autoAccepted = useMemo(
    () => recentAutoAccepted(autoAcceptedAll, now),
    [autoAcceptedAll, now],
  );
  const rows = useMemo<IssueListRow[]>(
    () =>
      buildRows(
        listing?.items ?? [],
        issues,
        questionRows(pendingQuestions, issues, t(QUESTION_THREAD_LABEL_KEY)),
        offers,
        autoAccepted,
      ),
    [listing, issues, pendingQuestions, offers, autoAccepted, t],
  );
  // 筛选在分组之前；页签件数与空态仍按筛选前算，筛选只影响画出来的行与 ↑↓ 顺序。
  // 切到不含所选状态组的视图时，状态筛选视为「全部」，免得整页空着却看不到是哪一项在生效。
  // 待办历史的几个维度同理：结论 / 方向 / 对方只在已结束，截止只在总览（`facetsForView`）。
  const effective = useMemo<IssueFilterState>(
    () =>
      facetsForView(
        filter.group === FILTER_ALL || VIEW_GROUPS[view].includes(filter.group)
          ? filter
          : { ...filter, group: FILTER_ALL },
        view,
      ),
    [filter, view],
  );
  const filtered = useMemo(() => {
    const titles = new Map(
      threads.map((thread) => [thread.id, resolveThreadDisplayTitle(thread.title)]),
    );
    return filterIssueRows(rows, effective, (row) =>
      rowSearchText(
        row,
        t,
        (id) => titles.get(id),
        (id) => actorNames.get(id),
      ),
    ).filter((row) => rowMatchesFacets(row, effective, now));
  }, [rows, effective, threads, actorNames, t, now]);
  // 派出未成的记录只在已结束页签画，过同一份筛选（来源名同任务行一样翻译后参与搜索）。
  const records = useMemo(() => {
    if (view !== "done") return [];
    return recordRows.filter((row) =>
      recordMatchesFilter(
        row,
        effective,
        rowSearchText(
          row.kind === "dispatch" ? issueRow(row.issue) : declinedIssueLike(row),
          t,
          NO_THREAD_TITLE,
        ),
      ),
    );
  }, [recordRows, view, effective, t]);
  // chips 与对方名单的件数：这一视图筛选前的行，数字不随筛选跳。
  const facets = useMemo(() => {
    const counts = facetCounts(
      rows.filter((row) => rowInView(row, view)),
      now,
    );
    return view === "done" ? withRecordCounts(counts, recordRows) : counts;
  }, [rows, view, now, recordRows]);
  const groups = useMemo(() => groupRows(rows, view), [rows, view]);
  const filteredGroups = useMemo(() => groupRows(filtered, view), [filtered, view]);
  // 看板总览另有「已完成」列：同一份筛选后的行按「已完成」视图取那一组，不影响列表与页签计数。
  const boardDone = useMemo(() => groupRows(filtered, "done")[0] ?? null, [filtered]);
  // 「已结束」页签的数和「全部」chip 一致：含派出未成的记录。
  const counts = useMemo(() => {
    const base = viewCounts(rows, notifyPendingCount(listing));
    return { ...base, done: base.done + recordRows.length };
  }, [rows, listing, recordRows]);
  const viewAll = useCallback(() => setRawView((current) => viewAllTarget(current)), []);
  const retry = useCallback(() => void useIssuesStore.getState().refresh(), []);

  return {
    view,
    setView,
    rows,
    filter: effective,
    setFilter,
    groups: shownGroups(filteredGroups, view),
    /** 看板用：筛选后这一视图的全部组（含空组，空列也要画出来）。 */
    boardGroups: filteredGroups,
    /** 看板总览的「已完成」列（筛选后）；列表不用。 */
    boardDone,
    empty: viewIsEmpty(groups) && (view !== "done" || recordRows.length === 0),
    /** 筛选后这一视图还剩几行（筛选条上显示）。 */
    matched: filteredGroups.reduce((sum, group) => sum + group.rows.length, records.length),
    /** 已结束页签里穿插的派出未成记录（筛选后）；其余页签为空。 */
    records,
    counts,
    /** 待办历史的 chips 与对方名单件数（筛选前）。 */
    facets,
    order: issueOrder(filteredGroups),
    loading: !loaded && issues.length === 0,
    /** 读取失败、手里也没有上一次的数据：列表画错误行和「重试」（P-027）。 */
    failed: loaded && loadError != null && issues.length === 0,
    retry,
    viewAll,
  };
}
