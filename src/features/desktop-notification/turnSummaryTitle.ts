/**
 * 一轮结束通知的标题。
 *
 * 一轮正常结束只说明 Agent 这一轮答完了，不等于任务做完了，所以标题分三种：
 * - 有等用户确认的事项：「等你确认」；
 * - 本轮用 `todo_write` 写过待办清单，且结束时每一项都是 completed：「任务完成」；
 * - 其余（本轮没写清单、清单被清空、还有没做完的项）：「已回复」。
 *
 * 专注模式的标题由调用方给，不走这里；出错和用户中止的一轮不发这条通知。
 *
 * 桌面系统通知在流收尾时判定（{@link turnTodosAllCompleted} + 挂起的方案确认）；
 * 手机推送没有流上下文，只凭对话的段判定（{@link lastTurnTitleKey}）。两边同一套规则、同一组文案。
 */
import type { ChatSegment } from "../../entities/chat/types";
import { isTurnOfStream, streamRootTurnId } from "../../entities/chat/userSteer";
import { getSegmentPlan, isPlanExecutable } from "../../stores/planHelpers";

export const TURN_TITLE_KEY = {
  replied: "notify.turnReplied.title",
  pending: "notify.turnSummary.titlePending",
  completed: "notify.turnCompleted.title",
} as const;
export type TurnTitleKey = (typeof TURN_TITLE_KEY)[keyof typeof TURN_TITLE_KEY];

const TODO_LIST_SEG_TYPE = "todo_list";
const PLAN_SEG_TYPE = "plan";
const ASSISTANT_ROLE = "assistant";
/** `todo_write` 里「已完成」的 status。 */
const TODO_STATUS_COMPLETED = "completed";

function isCompletedTodo(todo: unknown): boolean {
  return (
    typeof todo === "object" &&
    todo !== null &&
    "status" in todo &&
    todo.status === TODO_STATUS_COMPLETED
  );
}

/**
 * 本轮的待办清单是否全部完成。
 *
 * 清单取这条流（root 回合和插话后的续答回合）名下最后一个 `todo_list` 段：`todo_update` 只在 Agent
 * 调 `todo_write` 时才发，本轮没写过清单就没有这个段，之前轮次留下的清单不算。
 * 没有清单、清单为空、还有没做完的项都返回 false。子代理自己的清单不写父对话的段，不参与。
 */
export function turnTodosAllCompleted(
  segments: readonly ChatSegment[],
  assistantTurnId: string,
): boolean {
  let latest: ChatSegment | undefined;
  for (const segment of segments) {
    if (segment.segType !== TODO_LIST_SEG_TYPE) continue;
    if (!isTurnOfStream(segment.turnId, assistantTurnId)) continue;
    if (!latest || segment.seqNo > latest.seqNo) latest = segment;
  }
  const todos = latest?.metadata?.todos;
  if (!Array.isArray(todos) || todos.length === 0) return false;
  return todos.every(isCompletedTodo);
}

/** 标题用哪条文案：待确认优先，其次看本轮清单是否全部完成。 */
export function turnSummaryTitleKey(pending: boolean, todosCompleted: boolean): TurnTitleKey {
  if (pending) return TURN_TITLE_KEY.pending;
  return todosCompleted ? TURN_TITLE_KEY.completed : TURN_TITLE_KEY.replied;
}

/** 对话里最后一个助手回合所属的流（root 回合 id）；没有助手段时为 null。 */
export function lastStreamRootTurnId(segments: readonly ChatSegment[]): string | null {
  let latest: ChatSegment | undefined;
  for (const segment of segments) {
    if (segment.role !== ASSISTANT_ROLE) continue;
    if (!latest || segment.seqNo > latest.seqNo) latest = segment;
  }
  return streamRootTurnId(latest?.turnId);
}

/** 这一轮产出的方案是否还在等用户确认（桌面通知里挂起的「方案确认」是同一件事）。 */
function turnAwaitsPlanConfirmation(
  segments: readonly ChatSegment[],
  assistantTurnId: string,
): boolean {
  return segments.some((segment) => {
    if (segment.segType !== PLAN_SEG_TYPE) return false;
    if (!isTurnOfStream(segment.turnId, assistantTurnId)) return false;
    const plan = getSegmentPlan(segment);
    return plan !== undefined && isPlanExecutable(plan);
  });
}

/**
 * 没有流上下文的调用方（手机推送）用：只凭对话的段，判定最后一轮结束时的标题。
 * 段还没加载、对话里没有助手回合时按「已回复」。出错的一轮由调用方另行处理，不走这里。
 */
export function lastTurnTitleKey(segments: readonly ChatSegment[] | undefined): TurnTitleKey {
  const all = segments ?? [];
  const root = lastStreamRootTurnId(all);
  if (!root) return TURN_TITLE_KEY.replied;
  return turnSummaryTitleKey(
    turnAwaitsPlanConfirmation(all, root),
    turnTodosAllCompleted(all, root),
  );
}
