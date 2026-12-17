/**
 * 同事负责的任务：节流地让宿主向 UB 拉一次远端状态（`issue_colleague_task_sync`，Q175-D6）。
 *
 * 两个触发点：打开详情时只拉这一条；收到 `ISSUE_CHANGED`、或同事转发的同步域有变化（对方接受、交回、
 * 拒绝、验收、取消时 UB 会推进它），且列表里有在途的派任务时拉全部在途。拉到变化后宿主会广播
 * `ISSUE_CHANGED`，节流同时挡住这条回环。
 *
 * 「在途」两头都算：我派给同事、还没结束的（负责人是同事）；同事派给我、我已接受还没到终态的
 *（本机负责人是我或 Agent，见 `isReceivedInTransit`）。只看前一种时，手上没有派出任务的接收方
 * 永远拉不到对方的验收结果，任务一直停在「已交回，等对方验收」（11-22 F0）。
 * 总开关（与宿主 `COLLEAGUE_TASK_ENABLED` 对照）关着时一律不调用，宿主那边也会拒绝。
 */
import type { IssueRecord } from "../../../generated/commands";
import {
  captureAccountScopeToken,
  currentAccountScopeGeneration,
} from "../../../platform/accountScope";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { logger } from "../../../platform/log";
import { COLLEAGUE_ASSIGN_ENABLED } from "../assignee/constants";
import { COLLEAGUE_SYNC_ALL_KEY, COLLEAGUE_SYNC_THROTTLE_MS } from "./constants";
import { isReceivedInTransit } from "./inProgress";
import { colleagueInfoOf, isColleagueAssignee } from "./kindGuards";

const ENDED_STATUS: IssueRecord["status"] = "ended";

/** 键 = 账号作用域代号 + share（或「全部」）→ 上次发起的时间；切账号后旧键自然不再命中。 */
const lastSyncAt = new Map<string, number>();

/** 节流放行就记下时间并返回 true（发起前就记，避免并发的同一次事件各拉一遍）。 */
function admit(scope: string, now: number): boolean {
  const key = `${currentAccountScopeGeneration()}:${scope}`;
  const last = lastSyncAt.get(key);
  if (last !== undefined && now - last < COLLEAGUE_SYNC_THROTTLE_MS) return false;
  lastSyncAt.set(key, now);
  return true;
}

async function syncNow(shareUuid: string | null, now: number): Promise<boolean> {
  if (!COLLEAGUE_ASSIGN_ENABLED) return false;
  const scopeToken = captureAccountScopeToken();
  if (!scopeToken) return false;
  if (!admit(shareUuid ?? COLLEAGUE_SYNC_ALL_KEY, now)) return false;
  try {
    await invokeCmd(CMD.ISSUE_COLLEAGUE_TASK_SYNC, { shareUuid, scopeToken });
  } catch (error) {
    logger.warn("[issues] colleague task sync failed", error);
  }
  return true;
}

/** 派出或接收的派任务还在途：派出方看负责人是不是同事，接收方看 UB 状态。 */
function isColleagueTaskInFlight(issue: IssueRecord): boolean {
  if (isColleagueAssignee(issue)) return issue.status !== ENDED_STATUS;
  return isReceivedInTransit(issue);
}

/** 打开详情时：同事负责的、或同事派给我还在途的（有 share）只拉这一条。返回是否真的发起了调用。 */
export function syncColleagueTaskOnOpen(issue: IssueRecord, now = Date.now()): Promise<boolean> {
  if (!isColleagueAssignee(issue) && !isReceivedInTransit(issue)) return Promise.resolve(false);
  const shareUuid = colleagueInfoOf(issue)?.shareUuid;
  if (!shareUuid) return Promise.resolve(false);
  return syncNow(shareUuid, now);
}

/** 收到 `ISSUE_CHANGED` 或同事转发的同步域变化时：列表里有在途的派任务（派出或接收）才拉全部在途。 */
export function syncColleagueTasksOnChange(
  issues: readonly IssueRecord[],
  now = Date.now(),
): Promise<boolean> {
  if (!issues.some(isColleagueTaskInFlight)) return Promise.resolve(false);
  return syncNow(null, now);
}

/** 仅测试用：清空节流表。 */
export function resetColleagueSyncThrottle(): void {
  lastSyncAt.clear();
}
