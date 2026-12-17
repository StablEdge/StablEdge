/**
 * 对话定时（`thread_schedule_*`）宿主命令的唯一前端封装：输入框上方的定时行与投递器（F1）、
 * 任务中心「对话定时」页与收件箱（F2）、消息中心的定时条目都从这里调，业务代码不直接 invoke。
 *
 * - 参数 / 返回类型来自 `threadScheduleCommands.ts` 登记进 `CommandContracts` 的契约（生成签名推导）；
 * - 写操作（取消、删除、暂停 / 恢复、认领、结算、标已读）的 `scopeToken` 一律在这里取 `requireAccountScopeToken()`，
 *   调用方不传、也不自己取。
 */
import type { RunOutcome } from "../generated/commands";
import { requireAccountScopeToken } from "./accountScope";
import { CMD, type CommandContracts } from "./commands";
import { invokeCmd } from "./invoke";

type ResultOf<K extends keyof CommandContracts> = CommandContracts[K]["result"];
type ArgsOf<K extends keyof CommandContracts> = CommandContracts[K] extends { args: infer A }
  ? A
  : never;

export type ScheduleListResult = ResultOf<typeof CMD.THREAD_SCHEDULE_LIST>;
export type RunsPageResult = ResultOf<typeof CMD.THREAD_SCHEDULE_RUNS_LIST>;
type ListArgs = ArgsOf<typeof CMD.THREAD_SCHEDULE_LIST>;
type RunsArgs = ArgsOf<typeof CMD.THREAD_SCHEDULE_RUNS_LIST>;

/** 定时项（`threadId` 为空 = 所有对话；`includeInactive` 带上已取消的）。 */
export function listSchedules(
  threadId: ListArgs["threadId"],
  includeInactive: ListArgs["includeInactive"],
): Promise<ScheduleListResult> {
  return invokeCmd(CMD.THREAD_SCHEDULE_LIST, { threadId, includeInactive });
}

/** 取消一个定时项（幂等）；宿主随后发 `thread_schedule_changed`。 */
export function cancelSchedule(
  id: ArgsOf<typeof CMD.THREAD_SCHEDULE_CANCEL>["id"],
): Promise<ResultOf<typeof CMD.THREAD_SCHEDULE_CANCEL>> {
  return invokeCmd(CMD.THREAD_SCHEDULE_CANCEL, { id, scopeToken: requireAccountScopeToken() });
}

/**
 * 删除一个定时项（幂等，生效中的也直接删）：连同它名下的运行记录一起删，对话消息不动；
 * 还在运行的那条记录留到结束。宿主随后发 `thread_schedule_changed`（reason `deleted`）。
 */
export function deleteSchedule(
  id: ArgsOf<typeof CMD.THREAD_SCHEDULE_DELETE>["id"],
): Promise<ResultOf<typeof CMD.THREAD_SCHEDULE_DELETE>> {
  return invokeCmd(CMD.THREAD_SCHEDULE_DELETE, { id, scopeToken: requireAccountScopeToken() });
}

/**
 * 暂停 / 恢复一个定时项（幂等）；返回改后的定时项。单次任务恢复时已过原定时刻：宿主记一条
 * 已错过的运行并删掉该项（返回的快照 `status = cancelled`）。
 */
export function setSchedulePaused(
  id: ArgsOf<typeof CMD.THREAD_SCHEDULE_SET_PAUSED>["id"],
  paused: ArgsOf<typeof CMD.THREAD_SCHEDULE_SET_PAUSED>["paused"],
): Promise<ResultOf<typeof CMD.THREAD_SCHEDULE_SET_PAUSED>> {
  return invokeCmd(CMD.THREAD_SCHEDULE_SET_PAUSED, {
    id,
    paused,
    scopeToken: requireAccountScopeToken(),
  });
}

/** 已到点、等前端投递的运行。 */
export function fetchPendingRuns(): Promise<ResultOf<typeof CMD.THREAD_SCHEDULE_PENDING>> {
  return invokeCmd(CMD.THREAD_SCHEDULE_PENDING);
}

/** 认领一条待投运行（去处是新对话时宿主在此建对话）。 */
export function claimRun(runId: string): Promise<ResultOf<typeof CMD.THREAD_SCHEDULE_CLAIM>> {
  return invokeCmd(CMD.THREAD_SCHEDULE_CLAIM, { runId, scopeToken: requireAccountScopeToken() });
}

/** 一次运行的结局；可选字段缺省写 null。`released` 只放回队列，不算终态。 */
export interface RunSettlement {
  outcome: RunOutcome;
  errorCode?: string | null;
  attentionReason?: string[] | null;
  summary?: string | null;
}

export function settleRun(
  runId: string,
  settlement: RunSettlement,
): Promise<ResultOf<typeof CMD.THREAD_SCHEDULE_SETTLE>> {
  return invokeCmd(CMD.THREAD_SCHEDULE_SETTLE, {
    runId,
    outcome: settlement.outcome,
    errorCode: settlement.errorCode ?? null,
    attentionReason: settlement.attentionReason ?? null,
    summary: settlement.summary ?? null,
    scopeToken: requireAccountScopeToken(),
  });
}

/** 运行记录一页：按 `due_at` 降序，`before` 传上一页的 `next_before`。 */
export function listRuns(
  unreadOnly: RunsArgs["unreadOnly"],
  limit: RunsArgs["limit"],
  before: RunsArgs["before"],
): Promise<RunsPageResult> {
  return invokeCmd(CMD.THREAD_SCHEDULE_RUNS_LIST, { unreadOnly, limit, before });
}

/** 标为已读；空数组 = 全部。返回实际改动的条数。 */
export function markRunsRead(
  runIds: ArgsOf<typeof CMD.THREAD_SCHEDULE_MARK_READ>["runIds"],
): Promise<ResultOf<typeof CMD.THREAD_SCHEDULE_MARK_READ>> {
  return invokeCmd(CMD.THREAD_SCHEDULE_MARK_READ, {
    runIds,
    scopeToken: requireAccountScopeToken(),
  });
}
