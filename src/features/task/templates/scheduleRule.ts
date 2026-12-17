/**
 * 调度规则的前端镜像：monthly 前缀解析 / 构造，以及「接下来 N 次触发时间」预览。
 *
 * 语义逐条对齐 Rust `task_sched::scheduler::next_due_after` 与 `task_sched::monthly`：
 * 时区非法时按本机时区兜底；DST 空洞的本地时刻视为不存在（Rust `earliest()` 返回 None），
 * 重叠时刻取较早的那个。两端共用 `__fixtures__/scheduleCases.json` 对拍。
 */
import type { TaskSchedule } from "../types";
import {
  DAILY_SEARCH_DAYS,
  MIN_INTERVAL_MINUTES,
  MONTHLY_EXPR_PREFIX,
  MONTHLY_FIELD_SEPARATOR,
  MONTHLY_MAX_DAY,
  MONTHLY_MAX_LEAD_DAYS,
  MONTHLY_SEARCH_MONTHS,
} from "./constants";

export interface MonthlyRule {
  day: number;
  leadDays: number;
  hour: number;
  minute: number;
}

/** 从「每天」切到「每月」时的初值：每月 1 号、不提前、09:00。 */
export const DEFAULT_MONTHLY_RULE: MonthlyRule = { day: 1, leadDays: 0, hour: 9, minute: 0 };

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 60 * MS_PER_MINUTE;
/** 求时区偏移时向两侧探测的跨度，覆盖所有 DST 调整幅度。 */
const OFFSET_PROBE_MS = 12 * MS_PER_HOUR;
const MONTHS_PER_YEAR = 12;
const HOURS_PER_DAY = 24;
const MINUTES_PER_HOUR = 60;
const DECIMAL_RE = /^\d+$/;

function parseHhmm(text: string): { hour: number; minute: number } | null {
  const cut = text.indexOf(":");
  if (cut < 0) return null;
  const h = text.slice(0, cut);
  const m = text.slice(cut + 1);
  if (!DECIMAL_RE.test(h) || !DECIMAL_RE.test(m)) return null;
  const hour = Number(h);
  const minute = Number(m);
  if (hour >= HOURS_PER_DAY || minute >= MINUTES_PER_HOUR) return null;
  return { hour, minute };
}

export function isMonthlyExpr(expr: string): boolean {
  return expr.trim().startsWith(MONTHLY_EXPR_PREFIX);
}

export function parseMonthlyExpr(expr: string): MonthlyRule | null {
  const trimmed = expr.trim();
  if (!trimmed.startsWith(MONTHLY_EXPR_PREFIX)) return null;
  const parts = trimmed.slice(MONTHLY_EXPR_PREFIX.length).split(MONTHLY_FIELD_SEPARATOR);
  if (parts.length !== 3 || !DECIMAL_RE.test(parts[0]) || !DECIMAL_RE.test(parts[1])) return null;
  const day = Number(parts[0]);
  const leadDays = Number(parts[1]);
  if (day < 1 || day > MONTHLY_MAX_DAY || leadDays > MONTHLY_MAX_LEAD_DAYS) return null;
  const time = parseHhmm(parts[2]);
  return time ? { day, leadDays, ...time } : null;
}

const pad2 = (value: number): string => String(value).padStart(2, "0");

export function formatHhmm(hour: number, minute: number): string {
  return `${pad2(hour)}:${pad2(minute)}`;
}

export function buildMonthlyExpr(rule: MonthlyRule): string {
  return (
    MONTHLY_EXPR_PREFIX +
    [rule.day, rule.leadDays, formatHhmm(rule.hour, rule.minute)].join(MONTHLY_FIELD_SEPARATOR)
  );
}

// ── 时区换算（Intl，无第三方依赖） ──

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  const options: Intl.DateTimeFormatOptions = {
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  };
  try {
    return new Intl.DateTimeFormat("en-US", { ...options, timeZone });
  } catch {
    // 与 Rust 一致：非法 / 缺省时区按本机时区兜底。
    return new Intl.DateTimeFormat("en-US", options);
  }
}

interface WallTime {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

function wallTimeAt(fmt: Intl.DateTimeFormat, utcMs: number): WallTime & { second: number } {
  const parts: Record<string, number> = {};
  for (const part of fmt.formatToParts(new Date(utcMs))) {
    if (part.type !== "literal") parts[part.type] = Number(part.value);
  }
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour: parts.hour,
    minute: parts.minute,
    second: parts.second,
  };
}

function offsetAt(fmt: Intl.DateTimeFormat, utcMs: number): number {
  const w = wallTimeAt(fmt, utcMs);
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

/** 本地墙钟 → UTC 毫秒；DST 空洞返回 null，重叠取较早的那个。 */
function zonedToUtc(fmt: Intl.DateTimeFormat, wall: WallTime): number | null {
  const naive = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute);
  const offsets = new Set([
    offsetAt(fmt, naive - OFFSET_PROBE_MS),
    offsetAt(fmt, naive),
    offsetAt(fmt, naive + OFFSET_PROBE_MS),
  ]);
  const matches = [...offsets]
    .map((offset) => naive - offset)
    .filter((candidate) => {
      const w = wallTimeAt(fmt, candidate);
      return (
        w.year === wall.year &&
        w.month === wall.month &&
        w.day === wall.day &&
        w.hour === wall.hour &&
        w.minute === wall.minute
      );
    });
  return matches.length === 0 ? null : Math.min(...matches);
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** 纯日期加减（UTC 日历运算，不受时区影响）。 */
function shiftDate(year: number, month: number, day: number, deltaDays: number) {
  const date = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}

function nextMonthly(fmt: Intl.DateTimeFormat, rule: MonthlyRule, nowMs: number): number | null {
  const local = wallTimeAt(fmt, nowMs);
  let { year, month } = local;
  for (let i = 0; i < MONTHLY_SEARCH_MONTHS; i += 1) {
    const target = Math.min(rule.day, daysInMonth(year, month));
    const remind = shiftDate(year, month, target, -rule.leadDays);
    const utc = zonedToUtc(fmt, { ...remind, hour: rule.hour, minute: rule.minute });
    if (utc !== null && utc > nowMs) return utc;
    if (month === MONTHS_PER_YEAR) {
      year += 1;
      month = 1;
    } else {
      month += 1;
    }
  }
  return null;
}

function nextDaily(
  fmt: Intl.DateTimeFormat,
  hour: number,
  minute: number,
  nowMs: number,
): number | null {
  const local = wallTimeAt(fmt, nowMs);
  for (let i = 0; i < DAILY_SEARCH_DAYS; i += 1) {
    const date = shiftDate(local.year, local.month, local.day, i);
    const utc = zonedToUtc(fmt, { ...date, hour, minute });
    if (utc !== null && utc > nowMs) return utc;
  }
  return null;
}

/** 严格晚于 `nowMs` 的下一次触发；表达式非法返回 null（对齐 Rust `next_due_after`）。 */
export function nextDueAfter(schedule: TaskSchedule, nowMs: number): number | null {
  const expr = schedule.expr.trim();
  if (schedule.kind === "interval") {
    if (!DECIMAL_RE.test(expr)) return null;
    return nowMs + Math.max(Number(expr), MIN_INTERVAL_MINUTES) * MS_PER_MINUTE;
  }
  const fmt = formatterFor(schedule.timezone);
  if (isMonthlyExpr(expr)) {
    const rule = parseMonthlyExpr(expr);
    return rule ? nextMonthly(fmt, rule, nowMs) : null;
  }
  const time = parseHhmm(expr);
  return time ? nextDaily(fmt, time.hour, time.minute, nowMs) : null;
}

/** 从 `nowMs` 起连续 `count` 次触发时间（UTC 毫秒）。 */
export function nextTriggers(schedule: TaskSchedule, nowMs: number, count: number): number[] {
  const result: number[] = [];
  let cursor = nowMs;
  for (let i = 0; i < count; i += 1) {
    const next = nextDueAfter(schedule, cursor);
    if (next === null) break;
    result.push(next);
    cursor = next;
  }
  return result;
}
