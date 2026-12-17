/**
 * N3 逾期汇总（系统通知方案第 4 节，用户定 D6：每天一条、前端算）：本机任务里已逾期、今天到期的，
 * 每天第一次算到时提醒一条「N 条待办已逾期，M 条今天到期」，点击去待办页。
 *
 * 口径和消息中心的逾期条目一致：已结束的不算，点过「知道了」的（`overdueAckStore`，同一截止时间）
 * 不算逾期。今天提醒过的日期记在本机（按账号隔离），重启后同一天不再提醒；零点和唤醒时重算。
 * 「逾期每日提醒」子开关关了不提醒。
 */
import type { IssueRecord } from "../../generated/commands";
import { logger } from "../../platform/log";
import { scopedLocalStorage } from "../../platform/scopedStorage";
import { overdueNotifyTarget } from "../collab/colleague-notify/issueNotifyTarget";
import {
  COLLEAGUE_NOTIFY_EVENT,
  colleagueNotifyRule,
} from "../collab/colleague-notify/notifyRules";
import { colleagueToastOptions } from "../collab/colleague-notify/toastOptions";
import { calendarDayDiff } from "../issues/issueTime";
import { useIssuesStore } from "../issues/issuesStore";
import { ENDED_STATUSES } from "../issues/list/constants";
import { isOverdueDigestEnabled } from "./notifyPrefs";
import { type OverdueAck, useOverdueAckStore } from "./overdueAckStore";
import { NOTIFY_PAGE, NOTIFY_PLACE_KIND } from "./notifyPlaces";
import {
  DAY_KEY_PAD,
  DAY_KEY_SEPARATOR,
  MIDNIGHT_RECHECK_DELAY_MS,
  OS_NOTIFY_TAG,
  OVERDUE_DIGEST_DAY_STORAGE_KEY,
} from "./osNotifyConstants";
import { OS_NOTIFY_I18N, osNotifyText } from "./osNotifyText";
import { remindOnce, shouldRemindHere } from "./remindOnce";

const EVENT = COLLEAGUE_NOTIFY_EVENT.TODO_OVERDUE;
const MONTH_OFFSET = 1;

export interface OverdueCounts {
  overdue: number;
  dueToday: number;
}

/** 本机日期 `YYYY-MM-DD`。 */
export function localDayKey(now: number): string {
  const date = new Date(now);
  const pad = (value: number) => String(value).padStart(DAY_KEY_PAD, "0");
  return [date.getFullYear(), pad(date.getMonth() + MONTH_OFFSET), pad(date.getDate())].join(
    DAY_KEY_SEPARATOR,
  );
}

export function countOverdue(
  issues: readonly IssueRecord[],
  acks: OverdueAck,
  now: number,
): OverdueCounts {
  let overdue = 0;
  let dueToday = 0;
  for (const issue of issues) {
    const { dueAt } = issue;
    if (dueAt === null || ENDED_STATUSES.includes(issue.status)) continue;
    const diff = calendarDayDiff(dueAt, now);
    if (diff === 0) dueToday += 1;
    else if (diff < 0 && acks[issue.id] !== dueAt) overdue += 1;
  }
  return { overdue, dueToday };
}

export function overdueTitle({ overdue, dueToday }: OverdueCounts): string {
  if (overdue > 0 && dueToday > 0) {
    return osNotifyText(OS_NOTIFY_I18N.OVERDUE_BOTH, { overdue, dueToday });
  }
  if (overdue > 0) return osNotifyText(OS_NOTIFY_I18N.OVERDUE_ONLY, { overdue });
  return osNotifyText(OS_NOTIFY_I18N.OVERDUE_DUE_TODAY, { dueToday });
}

function remindedDay(): string | null {
  try {
    return scopedLocalStorage.getItem(OVERDUE_DIGEST_DAY_STORAGE_KEY);
  } catch (error) {
    logger.debug("[os-notify] 逾期汇总日期读不出来，按没提醒过处理:", error);
    return null;
  }
}

function markRemindedDay(day: string): void {
  try {
    scopedLocalStorage.setItem(OVERDUE_DIGEST_DAY_STORAGE_KEY, day);
  } catch (error) {
    logger.debug("[os-notify] 逾期汇总日期写不进去:", error);
  }
}

let running = false;

/** 今天还没提醒过、又有逾期或今天到期的，提醒一条。 */
export async function remindOverdueDigest(
  issues: readonly IssueRecord[],
  acks: OverdueAck,
  now: number,
): Promise<void> {
  if (running || !shouldRemindHere() || !colleagueNotifyRule(EVENT).toast) return;
  if (!isOverdueDigestEnabled()) return;
  const day = localDayKey(now);
  if (remindedDay() === day) return;
  const counts = countOverdue(issues, acks, now);
  if (counts.overdue + counts.dueToday === 0) return;
  running = true;
  try {
    const tag = OS_NOTIFY_TAG.todoOverdue(day);
    const target = overdueNotifyTarget();
    const title = overdueTitle(counts);
    await remindOnce({
      place: { kind: NOTIFY_PLACE_KIND.PAGE, page: NOTIFY_PAGE.ISSUES },
      title,
      body: "",
      target,
      options: colleagueToastOptions(EVENT, { dedupeKey: tag, tag }),
      strip: { key: tag, kind: EVENT, source: "", text: title, at: now, stamp: tag },
    });
    // 不管走了哪条路（含正停在待办页、宿主因关了待办或免打扰挡下）都算今天处理过，不在明天之前重试。
    markRemindedDay(day);
  } finally {
    running = false;
  }
}

/** 距下一个本机零点（再等一小会）的毫秒数。 */
export function msUntilNextDay(now: number): number {
  const date = new Date(now);
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime();
  return next - now + MIDNIGHT_RECHECK_DELAY_MS;
}

function check(): void {
  const { issues, loaded } = useIssuesStore.getState();
  if (!loaded) return;
  void remindOverdueDigest(issues, useOverdueAckStore.getState().acks, Date.now());
}

/**
 * 任务列表第一次读到、之后每次变化、本机零点、窗口重新可见（睡眠唤醒后）时各算一次；同一天只提醒一次。
 * 返回取消函数。
 */
export function watchOverdueDigest(): () => void {
  useOverdueAckStore.getState().load();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const scheduleMidnight = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      check();
      scheduleMidnight();
    }, msUntilNextDay(Date.now()));
  };
  const onVisible = () => {
    if (document.visibilityState !== "visible") return;
    // 睡眠时计时器不走，唤醒后重排零点并补算一次。
    scheduleMidnight();
    check();
  };
  const offIssues = useIssuesStore.subscribe((state, previous) => {
    if (state.issues !== previous.issues || state.loaded !== previous.loaded) check();
  });
  document.addEventListener("visibilitychange", onVisible);
  scheduleMidnight();
  check();
  return () => {
    offIssues();
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", onVisible);
  };
}
