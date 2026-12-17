/**
 * 行内操作的纯逻辑（Q175 D1b，设计稿 v3 第二节「悬停直接出操作」）：每行给哪些按钮、哪些就地
 * 执行、哪些打开详情；以及给负责人 / 截止插槽的值。不碰 store 与 IPC。
 */
import { extOf, isDecisionKind } from "../../../entities/issues/extSource";
import type { IssueRecord } from "../../../generated/commands";
import type { AssigneeValue } from "../assigneeValue";
import { colleagueInfoOf, isColleagueAssignee, isSelfAssignee } from "../colleague/kindGuards";
import { ASSIGNEE_KEY } from "../colleague/taskActionConstants";
import { issueActions } from "../issueLogic";
import { DONE_GROUP, ISSUE_LIST_I18N_PREFIX, SELF_ASSIGNEE } from "./constants";
import { autoAcceptedIssueId, isDeclinedBackRow, type IssueListRow } from "./groupRows";

/**
 * v3 的悬停操作：接入 / 拒绝、去回答、批准 / 不批准、重试派发、检查（v13）、验收；另加本人负责时的「完成」与
 * 已完成的「恢复」，已自动接收的单去看建好的任务（「查看任务」），以及被拒绝退回的任务的「处理」。
 */
export const ROW_ACTION_KEYS = [
  "accept",
  "reject",
  "handle",
  "answer",
  "approve",
  "deny",
  "retry",
  "check",
  "review",
  "complete",
  "resume",
  "openTask",
] as const;
export type RowActionKey = (typeof ROW_ACTION_KEYS)[number];

/**
 * 要先看清内容或要填东西的操作，点了打开详情弹窗：接入要选交给谁和授权、拒绝要写原因、
 * 回答要写字、批准越档要先看想做什么（同快捷面板）、检查 / 验收要对着清单看交付物（检查后在
 * 详情里交回）、处理被拒绝退回的任务（改派、交给 Agent 或自己做，都在任务详情里）。
 */
export const OPEN_DETAIL_ACTIONS: readonly RowActionKey[] = [
  "accept",
  "reject",
  "handle",
  "answer",
  "approve",
  "check",
  "review",
];

/** 每行第一个操作用主按钮。 */
const PRIMARY_ROW_ACTION_INDEX = 0;

/** 只是去看一眼、不是等我处理的操作：排在第一个也不用主按钮。 */
const PLAIN_ROW_ACTIONS: readonly RowActionKey[] = ["openTask"];

/** 一行的操作里哪个用主按钮（列表行和看板卡片共用）；没有时为 null。 */
export function primaryRowAction(actions: readonly RowActionKey[]): RowActionKey | null {
  const first = actions[PRIMARY_ROW_ACTION_INDEX];
  return first && !PLAIN_ROW_ACTIONS.includes(first) ? first : null;
}

/** 「完成」按现有关闭命令的结局记为已完成。 */
export const COMPLETE_OUTCOME = "completed" as const;

const GROUP_ACTIONS: Readonly<Partial<Record<IssueListRow["groupKey"], RowActionKey[]>>> = {
  answer: ["answer"],
  approve: ["approve", "deny"],
  failed: ["retry"],
  check: ["check"],
  review: ["review"],
};

/** 本人负责、还没结束、宿主允许关闭的任务给「完成」。 */
export function canComplete(issue: IssueRecord): boolean {
  return isSelfAssignee(issue) && issue.status !== "ended" && issueActions(issue).close;
}

export function rowActionsOf(row: IssueListRow): RowActionKey[] {
  if (row.kind === "intake") {
    // 已自动接收的单没有接受 / 拒绝：宿主已经建成任务，只给「查看任务」（点了打开那条任务）。
    if (autoAcceptedIssueId(row)) return ["openTask"];
    // 外部审批 / 合并请求不在行上放操作（Q5-A）：点行打开详情先看原文再决定。
    if (isDecisionKind(extOf(row.item)?.kind)) return [];
    return row.item.state === "pending" ? ["accept", "reject"] : [];
  }
  // 同事派来待接受的任务（Q-135）：两个按钮都打开弹窗，在任务卡上接受 / 写原因拒绝；按钮文案见 `rowActionLabelKey`。
  if (row.kind === "offer") return ["accept", "reject"];
  // 问题行只有「去回答」：定位到对话里的问题卡（与点行同一入口）。
  if (row.kind === "question") return ["answer"];
  // 被拒绝退回的任务（并在「待接受」组）：不是接受 / 拒绝的事，只给「处理」，点了打开任务详情（用户 11-19 定）。
  if (isDeclinedBackRow(row)) return ["handle"];
  if (row.groupKey === DONE_GROUP) return issueActions(row.issue).resume ? ["resume"] : [];
  const actions = [...(GROUP_ACTIONS[row.groupKey] ?? [])];
  if (canComplete(row.issue)) actions.push("complete");
  return actions;
}

export function opensDetail(action: RowActionKey): boolean {
  return OPEN_DETAIL_ACTIONS.includes(action);
}

/**
 * 同事派来待接受的任务：行上的按钮和弹窗里任务卡上的用同一份文案（接受 / 拒绝，Q-157），
 * 不写「接入」——「接入」是外部单据进待办的说法。改文案只改任务卡那一处，两边一起变。
 */
const OFFER_ACTION_LABEL_KEY: Readonly<Partial<Record<RowActionKey, string>>> = {
  accept: ASSIGNEE_KEY.accept,
  reject: ASSIGNEE_KEY.decline,
};

/** 行内按钮的文案键（pages 命名空间）；列表行和看板卡片共用。 */
export function rowActionLabelKey(row: IssueListRow, action: RowActionKey): string {
  const offerKey = row.kind === "offer" ? OFFER_ACTION_LABEL_KEY[action] : undefined;
  return offerKey ?? `${ISSUE_LIST_I18N_PREFIX}.action.${action}`;
}

/** 任务当前的负责人 / 验收人，换成负责人弹出层用的值（已有对话 = 负责对话）。 */
export function assigneeValueOf(issue: IssueRecord): AssigneeValue {
  // 同事负责时 chip 显示同事（Q175-D6），不显示成「选择会话」。
  const info = isColleagueAssignee(issue) ? colleagueInfoOf(issue) : null;
  if (info?.assigneeUserUuid) {
    return {
      assignee: "self",
      assigneeThread: "",
      reviewer: issue.reviewerKind,
      reviewerThread: "",
      colleague: { userUuid: info.assigneeUserUuid, display: info.assigneeDisplay },
    };
  }
  return {
    assignee: issue.assigneeKind === SELF_ASSIGNEE ? "self" : "existingThread",
    assigneeThread: issue.assigneeThreadId ?? "",
    reviewer: issue.reviewerKind,
    reviewerThread: issue.reviewerThreadId ?? "",
  };
}

/**
 * 负责人 / 截止插槽能不能出现：没结束的任务行才有，待接入在详情里选；被拒绝退回的任务行上只给「处理」，
 * 改派和改截止在详情里做。
 */
export function rowEditable(row: IssueListRow): row is Extract<IssueListRow, { kind: "issue" }> {
  return row.kind === "issue" && row.groupKey !== DONE_GROUP && !isDeclinedBackRow(row);
}
