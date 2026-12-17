/**
 * 收件箱的「全部未读」：第一页之外还有未读时，翻页（`unreadOnly`）取齐，供消息中心的
 * 定时条目与「消息」按钮的件数按全部未读算。页数有上限（`UNREAD_RUNS_MAX_PAGES`），超出停翻并告警，不无限翻。
 *
 * 同一账号代号下同时只有一次在途翻页，重复调用拿同一个 Promise；换号时 `inboxStore.reset`
 * 调 `resetUnreadRunsFetch` 丢掉在途的那次（晚到的结果由调用方按代号丢弃）。
 */
import type { ThreadScheduleRunDto } from "../../../generated/commands";
import { currentAccountScopeGeneration } from "../../../platform/accountScope";
import { logger } from "../../../platform/log";
import { listRuns } from "../../../platform/threadSchedule";
import { UNREAD_RUNS_MAX_PAGES, UNREAD_RUNS_PAGE_SIZE } from "./constants";

/** 第一页（`runs`）与另取的未读（`extra`）合起来的全部未读：同一条以 `runs` 为准。 */
export function allUnreadRuns(
  runs: readonly ThreadScheduleRunDto[],
  extra: readonly ThreadScheduleRunDto[],
): ThreadScheduleRunDto[] {
  const known = new Set(runs.map((run) => run.id));
  return [...runs.filter((run) => run.unread), ...extra.filter((run) => !known.has(run.id))];
}

async function fetchAllUnread(): Promise<ThreadScheduleRunDto[]> {
  const byId = new Map<string, ThreadScheduleRunDto>();
  let before: number | null = null;
  for (let page = 0; page < UNREAD_RUNS_MAX_PAGES; page += 1) {
    const result = await listRuns(true, UNREAD_RUNS_PAGE_SIZE, before);
    for (const run of result.items) if (run.unread) byId.set(run.id, run);
    if (result.next_before === null) return [...byId.values()];
    before = result.next_before;
  }
  logger.warn(
    `thread_schedule unread runs exceed ${UNREAD_RUNS_MAX_PAGES} pages; badge counts the first ${byId.size}`,
  );
  return [...byId.values()];
}

let inFlight: { generation: number; promise: Promise<ThreadScheduleRunDto[]> } | null = null;

/** 取齐全部未读；同一账号代号下的重复调用共用在途的那一次。 */
export function fetchUnreadRunsOnce(): Promise<ThreadScheduleRunDto[]> {
  const generation = currentAccountScopeGeneration();
  if (inFlight && inFlight.generation === generation) return inFlight.promise;
  const promise = fetchAllUnread().finally(() => {
    if (inFlight?.promise === promise) inFlight = null;
  });
  inFlight = { generation, promise };
  return promise;
}

/** 换号 / 测试：丢掉在途的翻页。 */
export function resetUnreadRunsFetch(): void {
  inFlight = null;
}
