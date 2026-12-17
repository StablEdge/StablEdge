/** 快捷面板的纯逻辑：把待接入与「要我处理」的任务分成七类，每类取前几条。不碰 store 与 IPC。 */
import type { IntakeItem, IssueRecord } from "../../../generated/commands";
import { isDeclinedBack } from "../colleague/assignerStatus";
import { isHandedBackDelivery, isReceivedAwaitingCheck } from "../colleague/inProgress";
import type { PendingOffer } from "../colleague/pendingOffers";
import { ASSIGNEE_KEY } from "../colleague/taskActionConstants";
import { isNotifyQuiet } from "../intake/notifyQuiet";
import { groupIssues } from "../issueLogic";
import { calendarDayDiff } from "../issueTime";
import { QUESTION_GROUP } from "../questions/constants";
import { replacedIssueIds, type IssueListQuestionRow } from "../questions/pendingQuestionRows";
import { QUICK_GROUP_LIMIT, QUICK_GROUPS, QUICK_I18N_PREFIX, type QuickGroupId } from "./constants";

/** 面板里的一行：待接入、同事派来待接受的任务（Q-135）、任务或跨对话的待答问题（Q175 ②）。 */
export type QuickRow =
  | { kind: "intake"; item: IntakeItem }
  | { kind: "offer"; offer: PendingOffer }
  | { kind: "issue"; issue: IssueRecord }
  | { kind: "question"; question: IssueListQuestionRow };

export function quickRowId(row: QuickRow): string {
  switch (row.kind) {
    case "intake":
      return row.item.id;
    case "offer":
      return row.offer.shareUuid;
    case "issue":
      return row.issue.id;
    case "question":
      return row.question.id;
  }
}

export interface QuickGroup {
  id: QuickGroupId;
  /** 这一类的总件数（标题里显示），`rows` 只是前几条。 */
  total: number;
  rows: QuickRow[];
}

/**
 * 任务落在哪一类：没送到 / 等你回答（含卡住，要你去看一眼）/ 等你批准（越档）/ 被拒绝 / 待检查 / 待验收。
 * 被拒绝：我派给同事、对方拒绝后回到我手上的（宿主派生状态是空闲，先于状态判断）。
 * 不是「要我处理」的返回 null。同事派给我、Agent 已交付、我还没交回的归「待检查」（v13）；我已交回的
 *（Q-161）：交回即认可，Agent 的交付不再算「待验收」，返回 null（列表与看板归「进行中」，等对方
 * 验收）。
 */
export function quickGroupOf(issue: IssueRecord): QuickGroupId | null {
  if (isDeclinedBack(issue)) return "declined";
  switch (issue.status) {
    case "delivery_failed":
      return "failed";
    case "awaiting_answer":
    case "stuck":
      return "answer";
    case "awaiting_review":
      if (issue.escalationTier) return "approve";
      if (isReceivedAwaitingCheck(issue)) return "check";
      return isHandedBackDelivery(issue) ? null : "review";
    default:
      return null;
  }
}

/**
 * 七类按固定顺序返回，空的类不返回；任务组内沿用待办页「要我处理」的排序（优先级高在前）。
 * 「等你回答」里问题行在前（等得最久的最上），被问题行替代的等回答任务不再列。
 * 折叠的外部待接入（Q332）不列，面板另显示「另有 N 条已折叠」。
 * 同事派来待接受的任务（Q-135）排在「待接入」这一类的最前面，与待办页同一顺序。
 */
export function quickGroups(
  intake: readonly IntakeItem[],
  issues: readonly IssueRecord[],
  limit: number = QUICK_GROUP_LIMIT,
  questions: readonly IssueListQuestionRow[] = [],
  offers: readonly PendingOffer[] = [],
): QuickGroup[] {
  const replaced = replacedIssueIds(questions);
  const buckets: Record<QuickGroupId, QuickRow[]> = {
    intake: [
      ...offers.map((offer): QuickRow => ({ kind: "offer", offer })),
      ...intake
        .filter((item) => item.state === "pending" && !isNotifyQuiet(item))
        .map((item): QuickRow => ({ kind: "intake", item })),
    ],
    answer: [],
    approve: [],
    failed: [],
    declined: [],
    check: [],
    review: [],
  };
  for (const question of questions) buckets[QUESTION_GROUP].push({ kind: "question", question });
  for (const issue of groupIssues(issues).needsMe) {
    if (replaced.has(issue.id)) continue;
    const id = quickGroupOf(issue);
    if (id) buckets[id].push({ kind: "issue", issue });
  }
  return QUICK_GROUPS.filter((id) => buckets[id].length > 0).map((id) => ({
    id,
    total: buckets[id].length,
    rows: buckets[id].slice(0, limit),
  }));
}

/**
 * 行右侧那个按钮的文案键（pages 命名空间）：按类给；同事派来待接受的任务虽然排在「待接入」这一类，
 * 按钮和弹窗里任务卡上的用同一份文案（接受，Q-157），不写「接入」。
 */
export function quickActionKey(group: QuickGroupId, row: QuickRow): string {
  if (row.kind === "offer") return ASSIGNEE_KEY.accept;
  return `${QUICK_I18N_PREFIX}.action.${group}`;
}

/** 这一件已逾期：截止日早于今天（按本地日历日）。 */
export function isOverdue(dueAt: number | null, now: number): boolean {
  return dueAt !== null && calendarDayDiff(dueAt, now) < 0;
}

/**
 * 面板件数要不要用强调色（Q336）：有「等你批准」，或「要我处理」的任务里有已逾期的。
 * 不只看面板列出的前几条，按全部「要我处理」的任务算。
 */
export function quickCountUrgent(
  groups: readonly QuickGroup[],
  issues: readonly IssueRecord[],
  now: number,
): boolean {
  if (groups.some((group) => group.id === "approve")) return true;
  return groupIssues(issues).needsMe.some(
    (issue) => quickGroupOf(issue) !== null && isOverdue(issue.dueAt, now),
  );
}

/** 面板的展示状态：首次还没读到 → 加载中；读失败且没有旧数据 → 失败；什么都没有 → 空。 */
export type QuickPanelPhase = "loading" | "error" | "empty" | "ready";

export function quickPanelPhase(input: {
  loaded: boolean;
  hasError: boolean;
  groupCount: number;
}): QuickPanelPhase {
  if (input.groupCount > 0) return "ready";
  if (input.hasError) return "error";
  if (!input.loaded) return "loading";
  return "empty";
}
