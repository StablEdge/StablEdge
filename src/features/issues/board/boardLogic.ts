/**
 * 看板的纯逻辑：列表的分组 → 五列（「要我处理」按小节）、详情里 ↑↓ 的顺序、拖动规则。
 * 不碰 store 与 IPC；拖动落到哪个命令由 `useBoardMove` 执行。
 *
 * 拖动规则是一张表（`moveRules.MOVE_RULES`，唯一一份），这里只按表判断（`moveVerdict`）。
 */
import type { IssueCreateInput, IssueRecord } from "../../../generated/commands";
import { pickedAssigneeKind, type AssigneeValue } from "../assigneeValue";
import { COLLEAGUE_ROLE, PICKED_ASSIGNEE_KIND } from "../colleague/constants";
import {
  colleagueInfoOf,
  isAssignedToMe,
  isColleagueAssignee,
  isSelfAssignee,
} from "../colleague/kindGuards";
import { isTaskInFlight } from "../colleague/taskStatus";
import { DEFAULT_PRIORITY } from "../constants";
import { SELF_ASSIGNEE, TEAM_TASK_LANES, type IssueListView } from "../list/constants";
import type { IssueListGroup, IssueListIssueRow, IssueListRow } from "../list/groupRows";
import { BOARD_COLUMNS, GROUP_COLUMN, NEEDS_SECTIONS, type BoardColumnKey } from "./constants";
import {
  MOVE_RULES,
  type BoardMoveCommand,
  type MoveRuleDef,
  type MoveRuleOwner,
} from "./moveRules";

export { MOVE_RULES, type BoardMoveCommand, type MoveRuleDef } from "./moveRules";

export interface BoardSection {
  /** 小节的组 key；只有「要我处理」列分小节，其余列只有一节（key 同组）。 */
  key: IssueListGroup["key"];
  rows: IssueListRow[];
}

export interface BoardColumn {
  key: BoardColumnKey;
  sections: BoardSection[];
  /** 列头上的件数：待接入只数待处理的（同列表组头）。 */
  count: number;
}

/** 各视图有哪几列：总览五列（已完成单独取；Me 没有待接入列）；我派出去的没有待接入；已完成只有一列。 */
export const VIEW_COLUMNS: Readonly<Record<IssueListView, readonly BoardColumnKey[]>> = {
  overview: TEAM_TASK_LANES ? BOARD_COLUMNS : BOARD_COLUMNS.filter((key) => key !== "intake"),
  sent: BOARD_COLUMNS.filter((key) => key !== "intake"),
  done: ["done"],
};

/**
 * 列表分组（筛选后、含空组）→ 看板列。总览的分组里没有「已完成」，由 `doneGroup`
 *（同一份筛选后的行按「已完成」视图分组）补上；其余视图忽略它。
 */
export function boardColumns(
  groups: readonly IssueListGroup[],
  view: IssueListView,
  doneGroup: IssueListGroup | null,
): BoardColumn[] {
  const all = view === "overview" && doneGroup ? [...groups, doneGroup] : [...groups];
  return VIEW_COLUMNS[view].map((key) => {
    const members = all.filter((group) => GROUP_COLUMN[group.key] === key);
    const ordered =
      key === "needs"
        ? NEEDS_SECTIONS.flatMap((section) => members.filter((group) => group.key === section))
        : members;
    return {
      key,
      sections: ordered.map((group) => ({ key: group.key, rows: group.rows })),
      count: ordered.reduce((sum, group) => sum + group.count, 0),
    };
  });
}

export function columnRows(column: BoardColumn): IssueListRow[] {
  return column.sections.flatMap((section) => section.rows);
}

/** 详情弹窗 ↑↓ 的顺序：从左到右、每列从上到下的任务卡片（已完成收起的也算，同列表）。 */
export function boardOrder(columns: readonly BoardColumn[]): string[] {
  return columns.flatMap((column) =>
    columnRows(column)
      .filter((row) => row.kind === "issue")
      .map((row) => row.id),
  );
}

export type MoveVerdict =
  | { ok: true; command: BoardMoveCommand; labelKey: string }
  | { ok: false; labelKey: string };

export function columnOfRow(row: IssueListRow): BoardColumnKey {
  return GROUP_COLUMN[row.groupKey];
}

/** 这张卡片归哪类负责人（三类互不重叠，见 `MoveRuleOwner`）。 */
export function moveOwnerOf(issue: IssueRecord): MoveRuleOwner {
  if (!isSelfAssignee(issue)) return "others";
  return isAssignedToMe(issue) ? "received" : "self";
}

function ownerMatches(rule: MoveRuleDef, issue: IssueRecord): boolean {
  return !rule.owner || rule.owner === moveOwnerOf(issue);
}

/** 规则表里管这张卡片、这对列的那一条；没有为 undefined。 */
export function findMoveRule(
  from: BoardColumnKey,
  to: BoardColumnKey,
  issue: IssueRecord,
): MoveRuleDef | undefined {
  return MOVE_RULES.find(
    (rule) => rule.from === from && rule.to === to && ownerMatches(rule, issue),
  );
}

/** 能不能拿起来拖：只有任务卡片，且不在「要我处理」「待接入」。 */
export function isDraggable(row: IssueListRow): row is IssueListIssueRow {
  const column = columnOfRow(row);
  return row.kind === "issue" && column !== "needs" && column !== "intake";
}

/** 把这张卡片放到 `to` 列行不行；同一列返回 null（不提示）。 */
export function moveVerdict(row: IssueListRow, to: BoardColumnKey): MoveVerdict | null {
  const from = columnOfRow(row);
  if (from === to) return null;
  // 待接受列里的任务卡只有被拒绝退回的：不是点接受 / 拒绝的事，提示同「要我处理」（点开处理，不能拖）。
  if (from === "intake" && row.kind !== "issue") {
    return { ok: false, labelKey: "drop.intakeLocked" };
  }
  if (from === "intake" || from === "needs" || row.kind !== "issue") {
    return { ok: false, labelKey: "drop.needsLocked" };
  }
  if (to === "needs") return { ok: false, labelKey: "drop.needsTarget" };
  if (to === "intake") return { ok: false, labelKey: "drop.intakeTarget" };
  const rule = findMoveRule(from, to, row.issue);
  if (!rule)
    return { ok: false, labelKey: from === "done" ? "drop.doneOnlyTodo" : "drop.notAllowed" };
  if (!rule.enabled || (rule.allows && !rule.allows(row.issue))) {
    return { ok: false, labelKey: rule.blockedKey };
  }
  return { ok: true, command: rule.command, labelKey: rule.okKey };
}

/**
 * Alt+←/→ 移到哪一列：往这个方向最近的、能放下这张卡片的列（中间隔着「要我处理」这类放不进的列时
 * 跳过去，比如已完成 ← 未开始）。一列都放不下时返回相邻那一列，由它给出不能放的原因；到头为 null。
 */
export function keyboardTarget(
  row: IssueListRow,
  columns: readonly BoardColumnKey[],
  delta: -1 | 1,
): BoardColumnKey | null {
  const adjacent = adjacentColumn(columns, columnOfRow(row), delta);
  let next = adjacent;
  while (next) {
    if (moveVerdict(row, next)?.ok) return next;
    next = adjacentColumn(columns, next, delta);
  }
  return adjacent;
}

/**
 * 「开始」时选了原负责人、且 reassign 什么都不会改变时：不调命令，返回顶部提示的 key。
 * - 本人负责又选「我自己」：宿主 `to_self` 把进展写回 Idle，仍是未开始。
 * - 我派给同一位同事、派任务还在途（非终态）：宿主 `prepare` 返回 `Prepared::Already`，原样返回记录、
 *   不报错也不重派（`issue_colleague_dispatch.rs`）。
 * 放行的：
 * - 上次派给同事失败：宿主只记 `dispatch_failed` 历史、不落 `record_assigned`，任务仍归本人；
 *   选同事就是重派（Q266）。
 * - 同一位同事但派任务已到终态（如 `gone` 只改映射、负责人仍是同事）：宿主会真的重新派出。
 * - Agent 负责再选同一条对话：宿主 `to_agent` 重新投递、进展转为排队，卡片会移到进行中。
 */
export function sameOwnerNotice(issue: IssueRecord, next: AssigneeValue): string | null {
  const picked = pickedAssigneeKind(next);
  if (picked === PICKED_ASSIGNEE_KIND.self && isSelfAssignee(issue)) return "notice.alreadySelf";
  if (picked !== PICKED_ASSIGNEE_KIND.colleague || !isColleagueAssignee(issue)) return null;
  const info = colleagueInfoOf(issue);
  const pending =
    !!info &&
    info.role === COLLEAGUE_ROLE.assigner &&
    info.assigneeUserUuid === next.colleague?.userUuid &&
    isTaskInFlight(info.status);
  return pending ? "notice.alreadyColleague" : null;
}

/** 「未开始」列快速新建：只有标题的本人任务，来源记为手动新建。 */
export function quickAddInput(title: string): IssueCreateInput {
  return {
    title,
    description: "",
    acceptance: "",
    priority: DEFAULT_PRIORITY,
    dueAt: null,
    assigneeKind: SELF_ASSIGNEE,
    assigneeThreadId: null,
    workspaceUuid: null,
    reviewerKind: null,
    reviewerThreadId: null,
    maxTier: null,
    mergeOnAccept: false,
    links: [],
    source: null,
    type: null,
  };
}

/** Alt+←/→：当前视图里左 / 右相邻的列；到头为 null。 */
export function adjacentColumn(
  columns: readonly BoardColumnKey[],
  from: BoardColumnKey,
  delta: -1 | 1,
): BoardColumnKey | null {
  const index = columns.indexOf(from);
  if (index < 0) return null;
  return columns[index + delta] ?? null;
}
