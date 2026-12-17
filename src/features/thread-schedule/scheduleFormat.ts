/**
 * 定时项在界面上的时间与规则文案。所有显示定时任务的地方共用一套写法（用户 12-01 定，
 * 设计稿 schedule-card-slim 总说明 T1–T8），一处只写一个时间：
 * - 完整写法 `nextRunLabel` / `formatScheduleTime`（确认卡、悬停提示）：月日 + 周X + 时刻，
 *   跨年才写年，距今 ≥1 年再加「（X 年后）」；
 * - 短写法 `scheduleWhenShort`（停靠条泡泡、任务中心列表、运行记录）：今天 / 明天 / 昨天、
 *   7 天内写周X、更远写月日（跨年带年），都带时刻；标题里已写了同一时刻时只写日子（T6）；
 * - 相对时间 `relativeLabel` 只用在停靠条胶囊和悬停提示（T4）。
 * 规则简述只有这一份：宿主给 i18n 键与参数，文案在 `tasks` namespace 的 `thread_schedule.rule.*`；
 * 「今天 / 明天」与「日子 + 时刻」在同一 namespace 的 `thread_schedule.when.*`，排版交给 Intl。
 */
import type { RuleSummary, ScheduleNextRun } from "../../generated/commands";
import { formatDateTime, getLocale } from "../../i18n";
import {
  DAY_MS,
  HOUR_MS,
  MINUTE_MS,
  MINUTE_PAD_LENGTH,
  RULE_DAYS_SEPARATOR,
  RULE_PARAM,
  RULE_WEEKDAY_SEPARATOR_KEY,
  SCHEDULE_RULE_I18N_NS,
  WEEKDAY_NAME_ISO,
} from "./constants";

type Translate = (key: string, options?: Record<string, unknown>) => string;

/** 宿主已换算到定时项时区的墙钟字段：按 UTC 拼成 Date、再按 UTC 格式化，字段原样不动。 */
const WALL_CLOCK_ZONE = "UTC";
const TIME_OPTIONS: Intl.DateTimeFormatOptions = {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
};
const MONTH_DAY_OPTIONS: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };
const WEEKDAY_OPTIONS: Intl.DateTimeFormatOptions = { weekday: "short" };
const YEAR_OPTION: Intl.DateTimeFormatOptions = { year: "numeric" };
/** 短写法用「周X」的窗口：2–6 天后（今天、明天另有说法），再远写月日。 */
const WEEKDAY_WINDOW_DAYS = 7;
/** 2024-01-01 是周一：这一周的第 N 天即 ISO 星期 N。 */
const MONDAY_YEAR = 2024;
const MONDAY_MONTH_INDEX = 0;
const ISO_MONDAY = 1;
const ISO_SUNDAY = 7;

const WHEN_KEY = {
  TODAY: "thread_schedule.when.today",
  TOMORROW: "thread_schedule.when.tomorrow",
  YESTERDAY: "thread_schedule.when.yesterday",
  DAY_TIME: "thread_schedule.when.dayTime",
  /** 完整写法的拼法：zh-CN「12月1日 周二 23:00」，en-US「Tue, Dec 1, 23:00」。 */
  FULL: "thread_schedule.when.full",
} as const;
/** 单次规则：完整的「{{at}} 运行一次」，和有独立时间的地方用的「运行一次」（T5）。 */
const RULE_KEY_ONCE = "thread_schedule.rule.once";
const RULE_KEY_ONCE_SHORT = "thread_schedule.rule.onceShort";
const RULE_NS = { ns: SCHEDULE_RULE_I18N_NS };

function withYear(options: Intl.DateTimeFormatOptions, show: boolean): Intl.DateTimeFormatOptions {
  return show ? { ...YEAR_OPTION, ...options } : options;
}

function localYear(ms: number): number {
  return new Date(ms).getFullYear();
}

function startOfLocalDay(ms: number): number {
  const date = new Date(ms);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** 相差几个本地日历日（夏令时那天不是 24 小时，四舍五入）。 */
function localDayOffset(atMs: number, nowMs: number): number {
  return Math.round((startOfLocalDay(atMs) - startOfLocalDay(nowMs)) / DAY_MS);
}

function wallMs(run: ScheduleNextRun): number {
  return Date.UTC(run.year, run.month - 1, run.day, run.hour, run.minute);
}

function wallOptions(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormatOptions {
  return { ...options, timeZone: WALL_CLOCK_ZONE };
}

/** 月日（跨年带年）、周X、时刻三段按 `when.full` 拼起来；`zone` 给了就按该时区读墙钟。 */
function fullLabel(t: Translate, ms: number, showYear: boolean, zone?: string): string {
  const locale = getLocale();
  const inZone = (options: Intl.DateTimeFormatOptions) =>
    zone === undefined ? options : { ...options, timeZone: zone };
  return t(WHEN_KEY.FULL, {
    ...RULE_NS,
    day: formatDateTime(ms, locale, inZone(withYear(MONTH_DAY_OPTIONS, showYear))),
    weekday: formatDateTime(ms, locale, inZone(WEEKDAY_OPTIONS)),
    time: formatDateTime(ms, locale, inZone(TIME_OPTIONS)),
  });
}

/** 完整写法（本地时区）：单次规则的 `at_ms`、悬停提示里的计划时间；跨年才写年（T2）。 */
export function formatScheduleTime(t: Translate, ms: number, nowMs: number = Date.now()): string {
  return fullLabel(t, ms, localYear(ms) !== localYear(nowMs));
}

/** ISO 星期号（1–7）按界面语言的短星期名；不在范围内时原样返回。 */
export function weekdayLabel(isoWeekday: number): string {
  const valid =
    Number.isInteger(isoWeekday) && isoWeekday >= ISO_MONDAY && isoWeekday <= ISO_SUNDAY;
  if (!valid) return String(isoWeekday);
  const date = new Date(Date.UTC(MONDAY_YEAR, MONDAY_MONTH_INDEX, isoWeekday));
  return formatDateTime(date, getLocale(), wallOptions(WEEKDAY_OPTIONS));
}

/** 完整写法（定时项时区）：「12月4日 周五 17:00」，跨年带年，≥1 年后接「（X 年后）」。 */
export function nextRunLabel(
  t: Translate,
  run: ScheduleNextRun,
  nowMs: number = Date.now(),
): string {
  const label = fullLabel(t, wallMs(run), run.year !== localYear(nowMs), WALL_CLOCK_ZONE);
  if (!run.show_years_from_now) return label;
  return `${label}${t("thread_schedule.yearsLater", { count: run.years_from_now })}`;
}

/** 规则里已写了时刻（每天 / 每周 / 每月 / 每年）：「下次」只需写日子（T5）。 */
export function ruleHasTime(summary: RuleSummary): boolean {
  return summary.params[RULE_PARAM.TIME] !== undefined;
}

/**
 * 确认卡重复任务「规则 · 下次 X」里的 X：规则已含时刻时只写月日（「12月4日」），
 * 否则今天的只写时刻（「17:10」），其余写月日 + 时刻。
 */
export function nextRunBrief(
  t: Translate,
  run: ScheduleNextRun,
  timeInRule: boolean,
  nowMs: number = Date.now(),
): string {
  const locale = getLocale();
  const day = formatDateTime(
    wallMs(run),
    locale,
    wallOptions(withYear(MONTH_DAY_OPTIONS, run.year !== localYear(nowMs))),
  );
  if (timeInRule) return day;
  const time = formatDateTime(wallMs(run), locale, wallOptions(TIME_OPTIONS));
  if (localDayOffset(run.at_ms, nowMs) === 0) return time;
  return t(WHEN_KEY.DAY_TIME, { ...RULE_NS, day, time });
}

function shortDay(t: Translate, atMs: number, nowMs: number): string {
  const offset = localDayOffset(atMs, nowMs);
  if (offset === 0) return t(WHEN_KEY.TODAY, RULE_NS);
  if (offset === 1) return t(WHEN_KEY.TOMORROW, RULE_NS);
  if (offset === -1) return t(WHEN_KEY.YESTERDAY, RULE_NS);
  if (offset > 1 && offset < WEEKDAY_WINDOW_DAYS) {
    return formatDateTime(atMs, getLocale(), WEEKDAY_OPTIONS);
  }
  const options = withYear(MONTH_DAY_OPTIONS, localYear(atMs) !== localYear(nowMs));
  return formatDateTime(atMs, getLocale(), options);
}

/** 标题里已写了这一刻（「23:00 夜间渲染」「9:00 站会」）：时间只写日子（T6）。 */
export function titleHasTime(title: string, atMs: number): boolean {
  const at = new Date(atMs);
  const minute = String(at.getMinutes()).padStart(MINUTE_PAD_LENGTH, "0");
  return new RegExp(`(^|\\D)0?${at.getHours()}[:：]${minute}(?!\\d)`).test(title);
}

/**
 * 短写法（本地时区）：「今天 23:00」「明天 09:00」「周五 17:00」「12月18日 17:00」；
 * 给了 `title` 且标题里已有同一时刻时只写日子（「今天」）。
 */
export function scheduleWhenShort(
  t: Translate,
  atMs: number,
  nowMs: number,
  title?: string,
): string {
  const day = shortDay(t, atMs, nowMs);
  if (title !== undefined && titleHasTime(title, atMs)) return day;
  const time = formatDateTime(atMs, getLocale(), TIME_OPTIONS);
  return t(WHEN_KEY.DAY_TIME, { ...RULE_NS, day, time });
}

/** 距现在多久：不到 1 分钟「即将」，其后按分钟 / 小时 / 天取整。 */
export function relativeLabel(t: Translate, atMs: number, nowMs: number): string {
  const diff = atMs - nowMs;
  if (diff < MINUTE_MS) return t("thread_schedule.relative.soon");
  const count = (unit: number) => ({ count: Math.round(diff / unit) });
  if (diff < HOUR_MS) return t("thread_schedule.relative.minutes", count(MINUTE_MS));
  if (diff < DAY_MS) return t("thread_schedule.relative.hours", count(HOUR_MS));
  return t("thread_schedule.relative.days", count(DAY_MS));
}

function isoWeekdayOf(day: string): number {
  const token = day.trim().toLowerCase();
  return WEEKDAY_NAME_ISO[token] ?? Number(token);
}

export interface RuleSummaryOptions {
  /** 旁边另有时间（确认卡时间行、任务中心「下次运行」列）：单次规则只写「运行一次」（T5）。 */
  onceShort?: boolean;
}

/**
 * 规则简述：宿主给的键与参数（文案在 `tasks` namespace，调用方的 `t` 是哪个 namespace 都行），
 * 星期换成星期名、分钟补零、单次规则的 `at_ms` 换成本地时刻；未知 key 按 i18next 回落到 key 本身。
 */
export function ruleSummaryLabel(
  t: Translate,
  summary: RuleSummary,
  options: RuleSummaryOptions = {},
): string {
  if (options.onceShort && summary.key === RULE_KEY_ONCE) return t(RULE_KEY_ONCE_SHORT, RULE_NS);
  const params: Record<string, unknown> = { ...summary.params, ...RULE_NS };
  const days = summary.params[RULE_PARAM.DAYS];
  if (days) {
    params[RULE_PARAM.DAYS] = days
      .split(RULE_DAYS_SEPARATOR)
      .filter(Boolean)
      .map((day) => weekdayLabel(isoWeekdayOf(day)))
      .join(t(RULE_WEEKDAY_SEPARATOR_KEY, RULE_NS));
  }
  const minute = summary.params[RULE_PARAM.MINUTE];
  if (minute) params[RULE_PARAM.MINUTE] = minute.padStart(MINUTE_PAD_LENGTH, "0");
  const atMs = Number(summary.params[RULE_PARAM.AT_MS]);
  if (Number.isFinite(atMs) && atMs > 0) params[RULE_PARAM.AT] = formatScheduleTime(t, atMs);
  return t(summary.key, params);
}
