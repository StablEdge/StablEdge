/**
 * 列表「发起时间 / 截止」的相对写法。纯函数：只按本地时区算日历日差，不碰 i18n，
 * 返回描述对象，由组件挑 i18n key 渲染，便于单测。
 */
import {
  DAY_MS,
  DUE_RELATIVE_MAX_DAYS,
  DUE_TOMORROW_DAYS,
  ISSUE_TIME_PAD,
  ISSUE_TIME_YESTERDAY_DAYS,
} from "./constants";
import { MINUTE_MS } from "./progress/constants";

export type IssueTimeLabel =
  | { kind: "none" }
  | { kind: "today"; time: string }
  | { kind: "tomorrow"; time: string }
  | { kind: "yesterday" }
  | { kind: "inDays"; days: number }
  | { kind: "overdue"; days: number }
  | { kind: "date"; text: string };

/** 截止的显示色：紧急（红）或普通（灰）。 */
export type IssueDueTone = "urgent" | "normal";

function pad(value: number): string {
  return String(value).padStart(ISSUE_TIME_PAD, "0");
}

function startOfDay(ms: number): number {
  const date = new Date(ms);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** 本地日历日差：target 当天减 now 当天。夏令时那天不是整 24 小时，取整消掉。 */
export function calendarDayDiff(target: number, now: number): number {
  return Math.round((startOfDay(target) - startOfDay(now)) / DAY_MS);
}

function clock(ms: number): string {
  const date = new Date(ms);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 同年写「MM-DD」，跨年写「YYYY-MM-DD」。 */
function shortDate(ms: number, now: number): string {
  const date = new Date(ms);
  const monthDay = `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return date.getFullYear() === new Date(now).getFullYear()
    ? monthDay
    : `${date.getFullYear()}-${monthDay}`;
}

/** 截止：未定 / 已逾期 N 天 / 今天 HH:mm / 明天 HH:mm / N 天后 / 日期。 */
export function describeDue(dueAt: number | null, now: number): IssueTimeLabel {
  if (dueAt === null) return { kind: "none" };
  const diff = calendarDayDiff(dueAt, now);
  if (diff < 0) return { kind: "overdue", days: -diff };
  if (diff === 0) return { kind: "today", time: clock(dueAt) };
  if (diff === DUE_TOMORROW_DAYS) return { kind: "tomorrow", time: clock(dueAt) };
  if (diff < DUE_RELATIVE_MAX_DAYS) return { kind: "inDays", days: diff };
  return { kind: "date", text: shortDate(dueAt, now) };
}

/** 发起时间：今天 HH:mm / 昨天 / 日期。 */
export function describeCreated(createdAt: number, now: number): IssueTimeLabel {
  const diff = calendarDayDiff(createdAt, now);
  if (diff === 0) return { kind: "today", time: clock(createdAt) };
  if (diff === -ISSUE_TIME_YESTERDAY_DAYS) return { kind: "yesterday" };
  return { kind: "date", text: shortDate(createdAt, now) };
}

/** 距 `at` 过去的整分钟数（不足一分钟为 0；时钟回拨导致 at 在未来时也按 0）。 */
export function minutesSince(at: number, now: number): number {
  return Math.max(0, Math.floor((now - at) / MINUTE_MS));
}

/** 没结束、已过截止日的任务逾期了几天；没逾期、没设截止或已结束为 null。 */
export function overdueDays(dueAt: number | null, ended: boolean, now: number): number | null {
  if (ended) return null;
  const label = describeDue(dueAt, now);
  return label.kind === "overdue" ? label.days : null;
}

/** 没结束、且今天截止或已逾期的标红；已结束的一律灰。 */
export function dueTone(dueAt: number | null, ended: boolean, now: number): IssueDueTone {
  if (ended || dueAt === null) return "normal";
  return calendarDayDiff(dueAt, now) <= 0 ? "urgent" : "normal";
}
