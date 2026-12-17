/**
 * 消息中心统一的时间文案（列表行、时间线分隔条、任务卡截止时间共用，打磨 11-08 三档）：
 * - 今天 → 「今天 时:分」（「今天」取 Intl.RelativeTimeFormat 的说法）；
 * - 过去 7 天内 → 星期（「周五」）；
 * - 更早 / 将来 → 「11月6日」，不是今年再带年份。
 * `withTime` 为 true 时后两档也带时:分（分隔条、截止时间：「11月10日 12:00」，不带秒）。
 * 字段顺序、分隔符、各档说法都交给 Intl 按 locale 决定，不另写文案。
 */
import { getLocale } from "../../i18n";

const MS_PER_SECOND = 1000;
const DAY_MS = 86_400_000;
/** 「本周内」：今天往前 6 天（含今天共 7 天）显示星期。 */
const WEEKDAY_RANGE_DAYS = 6;

const TIME_OPTIONS: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit" };
const WEEKDAY_OPTIONS: Intl.DateTimeFormatOptions = { weekday: "short" };
const MONTH_DAY_OPTIONS: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };

/** 宿主给秒级时间戳（字符串或数字）或 ISO 串；解析不了返回 null。 */
export function parseHostTime(value: string | number | null | undefined): Date | null {
  if (value === null || value === undefined || value === "") return null;
  const numeric = Number(value);
  const date = Number.isFinite(numeric) ? new Date(numeric * MS_PER_SECOND) : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** 本地日历日差（date 当天减 now 当天）；夏令时那天不是整 24 小时，取整消掉。 */
function dayDiff(date: Date, now: Date): number {
  return Math.round((startOfDay(date) - startOfDay(now)) / DAY_MS);
}

function capitalize(text: string, locale: string): string {
  const [first = "", ...rest] = Array.from(text);
  return first.toLocaleUpperCase(locale) + rest.join("");
}

export interface MessageTimeOptions {
  /** 星期 / 日期两档也带时:分（今天一档总是带）。 */
  withTime?: boolean;
  now?: Date;
  locale?: string;
}

/** 只有时:分（时间线同一天里的分隔条用）。 */
export function formatClockTime(date: Date, locale: string = getLocale()): string {
  return new Intl.DateTimeFormat(locale, TIME_OPTIONS).format(date);
}

export function formatMessageTime(date: Date, options: MessageTimeOptions = {}): string {
  const locale = options.locale ?? getLocale();
  const now = options.now ?? new Date();
  const diff = dayDiff(date, now);
  const clock = formatClockTime(date, locale);
  if (diff === 0) {
    const today = new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(0, "day");
    return `${capitalize(today, locale)} ${clock}`;
  }
  if (diff < 0 && diff >= -WEEKDAY_RANGE_DAYS) {
    const weekday = new Intl.DateTimeFormat(locale, WEEKDAY_OPTIONS).format(date);
    return options.withTime ? `${weekday} ${clock}` : weekday;
  }
  const dateOptions: Intl.DateTimeFormatOptions =
    date.getFullYear() === now.getFullYear()
      ? MONTH_DAY_OPTIONS
      : { ...MONTH_DAY_OPTIONS, year: "numeric" };
  const timeOptions = options.withTime ? TIME_OPTIONS : {};
  return new Intl.DateTimeFormat(locale, { ...dateOptions, ...timeOptions }).format(date);
}

/** 列表行的短时间（宿主时间值）：解析不了返回 null。 */
export function formatShortTime(
  value: string | number | null | undefined,
  now: Date = new Date(),
  localeOverride?: string,
): string | null {
  const date = parseHostTime(value);
  if (!date) return null;
  // 解析成功才取 locale：与 formatNotificationTime 一致，空时间不碰 i18n。
  return formatMessageTime(date, { now, locale: localeOverride ?? getLocale() });
}
