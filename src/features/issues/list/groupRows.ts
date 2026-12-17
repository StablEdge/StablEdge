/**
 * 统一列表的纯逻辑（设计稿 v3 第二节）：待接入与任务转成同一种行，按「现在在等谁」归 9 组，
 * 按视图过滤，算各视图与各组的件数。不碰 store 与 IPC。
 *
 * 「要我处理」的归组直接用 `quickGroupOf`（被拒绝退回的并进「待接受」），组内顺序沿用 `groupIssues`
 *（优先级高在前、已完成按结束时间），所以列表、消息中心、标题栏三处口径一致。
 *「待接受」组里要我处理的行另按等了多久排（见 `waitOrder`）。
 */
import type { AssigneeKind, IntakeItem, IssueRecord } from "../../../generated/commands";
import { isDeclinedBack } from "../colleague/assignerStatus";
import { isColleagueUnderway } from "../colleague/inProgress";
import { offerRow, type IssueListOfferRow, type PendingOffer } from "../colleague/pendingOffers";
import { intakeHeadline } from "../intake/intakeLogic";
import { isNotifyQuiet } from "../intake/notifyQuiet";
import { groupIssues } from "../issueLogic";
import { quickGroupOf } from "../quick/quickPanelLogic";
import { replacedIssueIds, type IssueListQuestionRow } from "../questions/pendingQuestionRows";
import {
  ALWAYS_SHOWN_GROUPS,
  DOING_GROUP,
  DONE_GROUP,
  ENDED_STATUSES,
  IDLE_STATUSES,
  INTAKE_GROUP,
  MERGED_QUICK_GROUP,
  NEEDS_ME_LIST_GROUPS,
  SELF_ASSIGNEE,
  TEAM_TASK_LANES,
  TODO_GROUP,
  VIEW_GROUPS,
  type IssueListGroupKey,
  type IssueListView,
} from "./constants";
import type { IssueListRowBase } from "./rowTypes";
import { waitingFirst } from "./waitOrder";

export interface IssueListIssueRow extends IssueListRowBase {
  kind: "issue";
  assigneeKind: AssigneeKind;
  issue: IssueRecord;
}

export interface IssueListIntakeRow extends IssueListRowBase {
  kind: "intake";
  item: IntakeItem;
  /**
   * 命中待接入规则、宿主已经建成任务的单：列在组内的「已自动接收」子段，只展示、不用点接受，
   * 不计入件数和角标。
   */
  autoAccepted?: true;
}

/** 带着「已自动接收」标记的待接入行。 */
export type IssueListAutoAcceptedRow = IssueListIntakeRow & { autoAccepted: true };

export type { IssueListOfferRow, IssueListQuestionRow };

/**
 * 第三种行是问题表里的待答问题（Q175 ②，只在「等你回答」组），见 `questions/pendingQuestionRows`；
 * 第四种行是同事派来、还没接受的任务（Q-135，只在「待接入」组），见 `colleague/pendingOffers`。
 */
export type IssueListRow =
  | IssueListIssueRow
  | IssueListIntakeRow
  | IssueListQuestionRow
  | IssueListOfferRow;

/** 有任务状态可画的行（任务、问题）；待接入和待接受的派任务画「待接入」图标，没有状态标签。 */
export type IssueListStatusRow = IssueListIssueRow | IssueListQuestionRow;

export interface IssueListGroup {
  key: IssueListGroupKey;
  rows: IssueListRow[];
  /** 组头上的件数：待接入只数待处理的（「显示全部」时已接入 / 已拒绝也列出，但不计数）。 */
  count: number;
}

/**
 * 一条任务落在哪组：「要我处理」的同 `quickGroupOf`，其中我派给同事、被拒绝后退回的并进「待接受」
 *（用户 11-19 定）；空闲 →「未开始」；结束 →「已完成」；其余 →「进行中」。
 * 同事派给我的任务宿主一直算空闲（「开始做」记在派任务映射上），我已开始做、或已交回等对方验收时
 * 归「进行中」，和状态标签对得上。
 */
export function issueGroupKey(issue: IssueRecord): IssueListGroupKey {
  const needsMe = quickGroupOf(issue);
  if (needsMe === MERGED_QUICK_GROUP) return INTAKE_GROUP;
  if (needsMe) return needsMe;
  if (ENDED_STATUSES.includes(issue.status)) return DONE_GROUP;
  if (IDLE_STATUSES.includes(issue.status)) {
    return isColleagueUnderway(issue) ? DOING_GROUP : TODO_GROUP;
  }
  return DOING_GROUP;
}

export function issueRow(issue: IssueRecord): IssueListIssueRow {
  return {
    kind: "issue",
    id: issue.id,
    title: issue.title,
    source: issue.source,
    groupKey: issueGroupKey(issue),
    assigneeKind: issue.assigneeKind,
    priority: issue.priority,
    dueAt: issue.dueAt,
    createdAt: issue.createdAt,
    updatedAt: issue.updatedAt,
    sourceLink: issue.sourceLink,
    issue,
  };
}

export function intakeRow(item: IntakeItem): IssueListIntakeRow {
  return {
    kind: "intake",
    id: item.id,
    title: intakeHeadline(item),
    source: item.source,
    groupKey: INTAKE_GROUP,
    priority: item.agent?.priority ?? 0,
    dueAt: item.agent?.dueAt ?? null,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    // Agent 来源的 link 是来源对话 id，不是可以回去的原处。
    sourceLink: item.agent ? null : item.link || null,
    item,
  };
}

function autoAcceptedRow(item: IntakeItem): IssueListAutoAcceptedRow {
  return { ...intakeRow(item), autoAccepted: true };
}

/**
 * 全部行：同事派来待接受的任务最前（等得最久的在前），再是待接入（宿主给的顺序）、已自动接收的单
 *（调用方给的顺序）、问题行（等得最久的在前），任务按 `groupIssues` 的组内顺序。
 * 在等回答、且执行对话有待答问题的任务只留问题行，不再单列。
 *
 * `autoAccepted` 是要列进「已自动接收」子段的单（见 `pending/autoAccepted.ts` 的 `recentAutoAccepted`）；
 * 「显示全部」时同一条也在 `intake` 里，只留子段那一行，不重复列。
 */
export function buildRows(
  intake: readonly IntakeItem[],
  issues: readonly IssueRecord[],
  questions: readonly IssueListQuestionRow[] = [],
  offers: readonly PendingOffer[] = [],
  autoAccepted: readonly IntakeItem[] = [],
): IssueListRow[] {
  const grouped = groupIssues(issues);
  const replaced = replacedIssueIds(questions);
  const autoIds = new Set(autoAccepted.map((item) => item.id));
  return [
    ...offers.map(offerRow),
    ...intake.filter((item) => !autoIds.has(item.id)).map(intakeRow),
    ...autoAccepted.map(autoAcceptedRow),
    ...questions,
    ...[...grouped.needsMe, ...grouped.dispatched, ...grouped.ended]
      .filter((issue) => !replaced.has(issue.id))
      .map(issueRow),
  ];
}

/**
 * 「我派出去的」：按派发人判断（宿主读时推导的 `dispatchedBySelf`：历史里有本人的派发），不在前端另推。
 * 本人新建后派出去的、本人点「接入」后交给 Agent 的外部任务都算；自动接入的外部任务没有本人派发，不算。
 * D6 派给同事时宿主同样记本人派发。没完成的还要求负责人不是自己；已结束的（同事已完成、被拒、被取消、
 * 收回后再结束的，负责人可能已改回自己）只看派发人，落在「已完成」组，派出方能看到结果。
 */
export function isSentByMe(row: IssueListRow): boolean {
  if (row.kind !== "issue" || !row.issue.dispatchedBySelf) return false;
  return row.groupKey === DONE_GROUP || row.assigneeKind !== SELF_ASSIGNEE;
}

/** 视图过滤：总览 = 没完成的全部；我派出去的见 `isSentByMe`；已完成 = 最后一组。 */
export function rowInView(row: IssueListRow, view: IssueListView): boolean {
  switch (view) {
    case "overview":
      return row.groupKey !== DONE_GROUP;
    case "sent":
      return isSentByMe(row);
    case "done":
      return row.groupKey === DONE_GROUP;
  }
}

/**
 * 待接受组里要我处理的行：待接受的派任务、被拒绝退回的任务，和待处理的待接入（Q332：折叠的外部单、
 * 已处理和已自动接收的不算）。组头只数这些，也只有这些按等待时长排。
 */
function needsDecision(row: IssueListRow): boolean {
  return row.kind !== "intake" || (row.item.state === "pending" && !isQuietRow(row));
}

function groupCount(key: IssueListGroupKey, rows: readonly IssueListRow[]): number {
  return key === INTAKE_GROUP ? rows.filter(needsDecision).length : rows.length;
}

/** 我派给同事、被拒绝后退回的任务行：并在「待接受」组里，不是接受 / 拒绝的事，行上只给「处理」。 */
export function isDeclinedBackRow(row: IssueListRow): boolean {
  return row.kind === "issue" && isDeclinedBack(row.issue);
}

/** 折叠的外部待接入行（Q332）：列表与看板把它们收进组内的「已折叠」子段。 */
export function isQuietRow(row: IssueListRow): boolean {
  return row.kind === "intake" && isNotifyQuiet(row.item);
}

/** 列在「已自动接收」子段的行：只展示，没有接受 / 拒绝。 */
export function isAutoAcceptedRow(row: IssueListRow): row is IssueListAutoAcceptedRow {
  return row.kind === "intake" && row.autoAccepted === true;
}

/** 已自动接收的行对应的本地任务；不是这种行、或宿主没带出任务 id 时为 null。 */
export function autoAcceptedIssueId(row: IssueListRow): string | null {
  return isAutoAcceptedRow(row) ? (row.item.issueId ?? null) : null;
}

/**
 * 一组的行拆成三份，各自保持原顺序：照常显示的、已自动接收的、折叠的。
 * 已自动接收的不会同时是折叠的（折叠的外部单不进那个子段）。
 */
export function splitQuietRows(rows: readonly IssueListRow[]): {
  shown: IssueListRow[];
  autoAccepted: IssueListRow[];
  quiet: IssueListRow[];
} {
  const autoAccepted = rows.filter(isAutoAcceptedRow);
  const rest = rows.filter((row) => !isAutoAcceptedRow(row));
  return {
    shown: rest.filter((row) => !isQuietRow(row)),
    autoAccepted,
    quiet: rest.filter(isQuietRow),
  };
}

/** 某视图的全部组（含空组），顺序固定为 9 组的顺序；「待接受」组里要我处理的行等得最久的在最前。 */
export function groupRows(rows: readonly IssueListRow[], view: IssueListView): IssueListGroup[] {
  const inView = rows.filter((row) => rowInView(row, view));
  return VIEW_GROUPS[view].map((key) => {
    const inGroup = inView.filter((row) => row.groupKey === key);
    const members = key === INTAKE_GROUP ? waitingFirst(inGroup, needsDecision) : inGroup;
    return { key, rows: members, count: groupCount(key, members) };
  });
}

/** 要画出来的组：空组不画，`ALWAYS_SHOWN_GROUPS` 里的除外（总览的待接入组头挂着拉取入口）。 */
export function shownGroups(
  groups: readonly IssueListGroup[],
  view: IssueListView,
): IssueListGroup[] {
  return groups.filter(
    (group) => group.rows.length > 0 || ALWAYS_SHOWN_GROUPS[view].includes(group.key),
  );
}

/** 这一视图里一行都没有（用来显示空态）。 */
export function viewIsEmpty(groups: readonly IssueListGroup[]): boolean {
  return groups.every((group) => group.rows.length === 0);
}

/**
 * 三个视图页签上的数字。总览只数「要我处理」的前六组（v3：计数也只算这几组），待接入用宿主的
 * `pendingCount` 扣掉折叠的（`notifyPendingCount`），再加上行里待接受的派任务（Q-135）和被拒绝退回的任务
 * ——与标题栏 `todoCount` 同一个数。
 */
export function viewCounts(
  rows: readonly IssueListRow[],
  intakePending: number,
): Record<IssueListView, number> {
  // 问题行也算：被它替代的任务已不在行里，与标题栏角标的去重口径一致。待接受组里的任务行（被拒绝退回的）
  // 数在这里；待接入和待接受的派任务另算。
  const issueNeedsMe = rows.filter(
    (row) =>
      (row.kind === "issue" || row.kind === "question") &&
      NEEDS_ME_LIST_GROUPS.includes(row.groupKey),
  ).length;
  const offers = rows.filter((row) => row.kind === "offer").length;
  return {
    // Me 没有「待接受」：待接入和派任务都不算。
    overview: TEAM_TASK_LANES ? Math.max(0, intakePending) + offers + issueNeedsMe : issueNeedsMe,
    // 只数没完成的：页签数字表示「还在别人手上、要盯着的」，已结束的只是结果可查，数进去会一直涨。
    sent: rows.filter((row) => isSentByMe(row) && row.groupKey !== DONE_GROUP).length,
    done: rows.filter((row) => row.groupKey === DONE_GROUP).length,
  };
}

/** 一条任务该落在哪个视图（打开已有任务、新建后跳过去用）。 */
export function viewOfIssue(issue: IssueRecord | undefined): IssueListView {
  return issue && issueGroupKey(issue) === DONE_GROUP ? "done" : "overview";
}

/** 详情弹窗里 ↑↓ 切换的顺序：当前视图里画出来的任务行（收起的组也算，顺序同列表）。 */
export function issueOrder(groups: readonly IssueListGroup[]): string[] {
  return groups.flatMap((group) =>
    group.rows.filter((row) => row.kind === "issue").map((row) => row.id),
  );
}
