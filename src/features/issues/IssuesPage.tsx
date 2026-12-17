/**
 * 一级页面「待办任务」：统一列表（Q175 ①，v3 第二节）。三个视图：总览 / 我派出去的 / 已完成；
 * 总览按「现在在等谁」分组，待接入是第一组。点任务行弹窗看详情，点待接入行弹窗接入 / 拒绝，
 * 点同事派来待接受的任务弹窗接受 / 拒绝（Q-135）。
 * 显示方式有列表和看板（uiux-1105），按账号记住；第一次进来先给选择卡片（见 `board/`）。
 *
 * 数据由 `useIssueHostEvents`（全局挂载）随宿主事件刷新；分组见 `list/useIssueListPage`。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import { PagePrimaryButton, PageSegmented } from "../../shared/ui/PageHeader";
import { PAGE_HEADER_BAR_CLASS } from "../../shared/ui/pageHeaderStyles";
import { ISSUE_I18N_NS, ISSUE_NOW_REFRESH_MS } from "./constants";
import { IssueCreateDialog } from "./IssueCreateDialog";
import { IssueDetailModal } from "./IssueDetailModal";
import type { IssueDraft } from "./issueDraft";
import { isSameAssignee } from "./assignee/detailAssigneeLogic";
import { RowAssigneePanel } from "./assignee/RowAssigneePanel";
import { boardColumns, boardOrder } from "./board/boardLogic";
import { IssueBoardView } from "./board/IssueBoardView";
import { LayoutChooser } from "./board/LayoutChooser";
import { LayoutSwitch } from "./board/LayoutSwitch";
import { useIssuesLayoutStore } from "./board/layoutStore";
import { useBoardFits } from "./board/useBoardFits";
import { usePendingOffersStore } from "./colleague/pendingOffersStore";
import { rowReassignInput } from "./colleague/reassignInput";
import { useIssueDraftRequestStore } from "./issueDraftRequestStore";
import { useIntakeStore } from "./intake/intakeStore";
import { issueErrorDetail, issueErrorKey } from "./issueLogic";
import { ISSUE_LIST_VIEWS } from "./list/constants";
import { autoAcceptedIssueId, viewOfIssue, type IssueListRow } from "./list/groupRows";
import { IntakeItemModal } from "./list/IntakeItemModal";
import { IntakeSettingsLink } from "./list/IntakeSettingsLink";
import { HistoryChips } from "./list/HistoryChips";
import { IssueFilterBar } from "./list/IssueFilterBar";
import { IssueListView } from "./list/IssueListView";
import { IssueRowActions } from "./list/IssueRowActions";
import { TEAM_SHARE_VIEWS } from "../../flavor/teamShareViews";
import { RowSourceTags } from "./list/SourceTag";
import { useIssueListPage } from "./list/useIssueListPage";
import { useIssuesStore } from "./issuesStore";
import { useTimelineAnchorStore } from "./detail/timelineAnchorStore";
import type { DispatchRecordRow } from "./list/dispatchRecordRows";
import { openPendingQuestion } from "./questions/openPendingQuestion";
import { IssueSyncConflictList } from "./sync/IssueSyncConflictList";
import { useIssuesPageRequest } from "./useIssuesPageRequest";

export function IssuesPage() {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const issues = useIssuesStore((state) => state.issues);
  const openId = useIssuesStore((state) => state.openId);
  const detail = useIssuesStore((state) => state.detail);
  const loadError = useIssuesStore((state) => state.loadError);
  const [now, setNow] = useState(() => Date.now());
  const list = useIssueListPage(now);
  const { view, setView } = list;
  const saved = useIssuesLayoutStore((state) => state.layout);
  const columns = useMemo(
    () => boardColumns(list.boardGroups, view, list.boardDone),
    [list.boardGroups, view, list.boardDone],
  );
  // 窗口窄到放不下所有栏目时，看板临时改用列表（不改记住的显示方式）。
  const pageRef = useRef<HTMLElement>(null);
  const boardFits = useBoardFits(pageRef, columns.length);
  const layout = saved === "board" && !boardFits ? "list" : saved;
  // 详情里 ↑↓ 的顺序跟着画出来的样子走：看板从左到右、从上到下。
  const order = layout === "board" ? boardOrder(columns) : list.order;
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState<IssueDraft | null>(null);
  const draftSeq = useIssueDraftRequestStore((state) => state.seq);
  const listRef = useRef<HTMLDivElement>(null);
  const lastOpenRef = useRef<string | null>(null);

  // 相对时间（今天 / 明天 / 已逾期）和「已自动接收」的保留期随时间推移刷新。
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), ISSUE_NOW_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, []);

  // 弹窗关掉后把焦点放回最后看的那一行（用 ↑/↓ 切换过时不是最初点的那行）。
  useEffect(() => {
    if (openId) {
      lastOpenRef.current = openId;
      return;
    }
    const last = lastOpenRef.current;
    lastOpenRef.current = null;
    if (!last) return;
    const row = Array.from(
      listRef.current?.querySelectorAll<HTMLElement>("[data-issue-id]") ?? [],
    ).find((element) => element.dataset.issueId === last);
    row?.focus();
  }, [openId]);

  // 离开页面时关掉详情，回来不会凭空弹出上次的弹窗。
  useEffect(
    () => () => {
      void useIssuesStore
        .getState()
        .open(null)
        .catch(() => undefined);
    },
    [],
  );

  // 选区横条 / 系统提醒带来的草稿：取走并打开新建对话框。
  useEffect(() => {
    const pending = useIssueDraftRequestStore.getState().draft;
    if (!pending) return;
    useIssueDraftRequestStore.getState().clear();
    setDraft(pending);
    setCreating(true);
  }, [draftSeq]);

  const closeCreate = () => {
    setCreating(false);
    setDraft(null);
  };

  const select = useCallback((id: string | null) => {
    // 照常打开（点任务行、↑↓、别处跳过来）不定位时间线；派出记录行在 select 之后再记定位。
    useTimelineAnchorStore.getState().clear();
    void useIssuesStore
      .getState()
      .open(id)
      .catch(() => undefined);
  }, []);

  // 别处投递的「打开待办页」请求（消息中心的待办条目、「查看全部待办」等）：落到视图 / 条目 / 新建。
  const startCreate = useCallback(() => setCreating(true), []);
  useIssuesPageRequest({ setView, select, startCreate });

  const openIndex = openId ? order.indexOf(openId) : -1;
  const step = useCallback(
    (delta: number) => {
      const target = order[openIndex + delta];
      if (openIndex >= 0 && target) select(target);
    },
    [order, openIndex, select],
  );

  // 打开 / 新建 / 接入后的任务：切到它所在的视图（已完成去「已完成」，其余回总览）再打开。
  const openExisting = (id: string) => {
    closeCreate();
    setView(viewOfIssue(issues.find((issue) => issue.id === id)));
    select(id);
  };
  const openRow = (row: IssueListRow) => {
    // 已自动接收的单没有要处理的：点行或「查看任务」都直接打开建好的那条任务。
    const taskId = autoAcceptedIssueId(row);
    if (taskId) openExisting(taskId);
    else if (row.kind === "question") openPendingQuestion(row.item);
    else if (row.kind === "issue") select(row.id);
    else if (row.kind === "offer") usePendingOffersStore.getState().select(row.id);
    else useIntakeStore.getState().select(row.id);
  };
  // 派出未成的记录（F3b）：打开那条任务，时间线定位到那一次。
  const openRecord = (row: DispatchRecordRow) => {
    select(row.issue.id);
    useTimelineAnchorStore.getState().focus(row.issue.id, row.record.anchorHistoryId);
  };

  // 顶栏一行：视图页签 → 搜索（放大镜）/ 筛选（清除与计数随筛选栏）→ 新建。
  // 「返回对话」已去掉：左侧导航本就能回对话（用户 11-05 F6）。标题留在区域的无障碍名称上。
  return (
    <section
      ref={pageRef}
      aria-label={t("issues.title")}
      className="sd-system-ui flex min-h-0 min-w-0 flex-1 flex-col text-fg"
    >
      <header className={PAGE_HEADER_BAR_CLASS} data-testid="issues-page-header">
        <PageSegmented
          items={ISSUE_LIST_VIEWS.map((id) => ({
            id,
            label: t(`issues.list.view.${id}`, { count: list.counts[id] }),
          }))}
          value={view}
          onChange={setView}
        />
        <IssueFilterBar
          value={list.filter}
          onChange={list.setFilter}
          view={view}
          matched={list.matched}
          peers={list.facets.peers}
        />
        <LayoutSwitch />
        <PagePrimaryButton onClick={() => setCreating(true)}>
          {t("issues.create.open")}
        </PagePrimaryButton>
      </header>
      {loadError !== null && (
        <div className="px-4 pt-3">
          <InlineAlert tone="danger" role="alert">
            {t(issueErrorKey(loadError), { detail: issueErrorDetail(loadError) })}
          </InlineAlert>
        </div>
      )}
      {view === "overview" && <IssueSyncConflictList onOpenIssue={openExisting} />}
      {layout !== null && (
        <HistoryChips
          view={view}
          value={list.filter}
          onChange={list.setFilter}
          counts={list.facets}
          fullWidth={layout === "board"}
        />
      )}
      {layout === null && <LayoutChooser />}
      {layout === "board" && (
        <div ref={listRef} className="flex min-h-0 flex-1 flex-col">
          <IssueBoardView
            view={view}
            columns={columns}
            activeId={openId}
            now={now}
            onOpen={openRow}
          />
        </div>
      )}
      {layout === "list" && (
        <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto">
          {/* 改负责人接 issue_reassign（Q175-D6）；截止插槽（renderDue）等宿主有 issue_update 再接。 */}
          <IssueListView
            renderSource={(row) => <RowSourceTags row={row} />}
            renderActions={(row) => (
              <IssueRowActions
                row={row}
                onOpen={openRow}
                now={now}
                renderAssignee={(props) => <RowAssigneePanel {...props} />}
                onAssigneeChange={async (issue, next) => {
                  // 面板预选当前负责人：不改直接「确定」不重新投递。
                  if (isSameAssignee(issue, next)) return;
                  await useIssuesStore.getState().reassign(issue.id, rowReassignInput(issue, next));
                }}
              />
            )}
            view={view}
            groups={list.groups}
            empty={list.empty}
            loading={list.loading}
            failed={list.failed}
            onRetry={list.retry}
            activeId={openId}
            now={now}
            onOpen={openRow}
            onCreate={startCreate}
            onViewAll={list.viewAll}
            records={list.records}
            onOpenRecord={openRecord}
          />
        </div>
      )}
      {layout !== null && <IntakeSettingsLink />}
      <IntakeItemModal onAccepted={openExisting} />
      <TEAM_SHARE_VIEWS.OfferItemModal onAccepted={openExisting} />
      <TEAM_SHARE_VIEWS.DeclinedOfferModal />
      {openId && !creating && (
        <IssueDetailModal
          issueId={openId}
          detail={detail}
          now={now}
          onStep={step}
          canPrev={openIndex > 0}
          canNext={openIndex >= 0 && openIndex < order.length - 1}
          onClose={() => select(null)}
        />
      )}
      {creating && (
        <IssueCreateDialog
          key={draftSeq}
          initial={draft}
          onClose={closeCreate}
          onOpenExisting={openExisting}
          onCreated={openExisting}
        />
      )}
    </section>
  );
}
