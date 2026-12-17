import type { MeUsageGroup } from "./meUsageApi";
import { EMPTY_USAGE_METRICS, usageMetricsOf, type MeUsageMetrics } from "./meUsageMetrics";

/** 热力图一共几天（含今天）。最早一格是 364 天前，MH 默认保留 365 天，不会被清理切掉。 */
export const ME_USAGE_YEAR_DAYS = 365;
const DAYS_PER_WEEK = 7;
const SUNDAY = 0;
const MONDAY = 1;
const SATURDAY = 6;
/** 弹出层只标周一、周三、周五（每周从周一开始时是第 1、3、5 行，从周日开始时是第 2、4、6 行）。 */
const LABELED_WEEKDAYS: ReadonlySet<number> = new Set([1, 3, 5]);

/** 一天的用量（各维度见 `MeUsageMetrics`）。 */
export interface MeUsageDay extends MeUsageMetrics {
  /** 本地日期 `YYYY-MM-DD`，与 MH 的 `key.day` 对得上。 */
  key: string;
  date: Date;
  /** 距今天几天，今天是 0。 */
  ago: number;
  /** 早于 `server.usage_retention_days`：数据已被清理，画空位、不弹提示，不当 0。 */
  outside: boolean;
}

/** 格子：`null` 是第一周里早于 365 天的位置和今天以后的位置，留空。 */
export type MeUsageCell = MeUsageDay | null;

const pad2 = (value: number) => String(value).padStart(2, "0");

export function localDayKey(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** `YYYY-MM-DD` → 本地那天 0 点；空串或格式不对时用现在。 */
export function dateFromDayKey(key: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!match) return new Date();
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

/** 空档用前景色的浅灰，1～4 档用品牌蓝的不同浓度（都是现有主题 token，深浅色跟主题）。 */
export const ME_USAGE_LEVEL_CLASS = [
  "bg-fg/[0.08]",
  "bg-brand/25",
  "bg-brand/45",
  "bg-brand/70",
  "bg-brand",
] as const;

/** 本地 `ago` 天前的 0 点（按日历走，夏令时那天也不会错位）。 */
export function daysAgo(today: Date, ago: number): Date {
  return new Date(today.getFullYear(), today.getMonth(), today.getDate() - ago);
}

function dayOf(date: Date, ago: number, group: MeUsageGroup | undefined, outside: boolean) {
  const metrics = outside || !group ? EMPTY_USAGE_METRICS : usageMetricsOf(group);
  return { ...metrics, key: localDayKey(date), date, ago, outside } satisfies MeUsageDay;
}

/** 365 天，从最早一天到今天。没有记录的日子按 0。`retentionDays` 为 null 表示不知道，不画空位。 */
export function buildUsageYear(
  today: Date,
  groups: ReadonlyMap<string, MeUsageGroup>,
  retentionDays: number | null,
): MeUsageDay[] {
  const days: MeUsageDay[] = [];
  for (let ago = ME_USAGE_YEAR_DAYS - 1; ago >= 0; ago -= 1) {
    const date = daysAgo(today, ago);
    const outside = retentionDays !== null && ago >= retentionDays;
    days.push(dayOf(date, ago, groups.get(localDayKey(date)), outside));
  }
  return days;
}

/** 通用分档：非零日子按 total_tokens 的四分位数切成 4 档，不写死阈值。 */
export function usageLevelCuts(days: readonly MeUsageDay[]): number[] {
  const values = days
    .map((day) => day.tokens)
    .filter((tokens) => tokens > 0)
    .sort((a, b) => a - b);
  if (values.length === 0) return [];
  const at = (share: number) =>
    values[Math.min(values.length - 1, Math.floor(share * values.length))];
  return [at(0.25), at(0.5), at(0.75)];
}

/** 0 是空档；1～4 越来越深。 */
export function usageLevel(tokens: number, cuts: readonly number[]): number {
  if (tokens <= 0) return 0;
  const index = cuts.findIndex((cut) => tokens <= cut);
  return index === -1 ? cuts.length + 1 : index + 1;
}

/** CLDR 里每周从周日或周六开始的语言；其余从周一开始。只在取不到 `Intl.Locale` 周信息时兜底。 */
const SUNDAY_FIRST_LOCALES: ReadonlySet<string> = new Set([
  "en-US",
  "ja-JP",
  "ko-KR",
  "pt-BR",
  "th-TH",
  "zh-TW",
  "zh-HK",
]);
const SATURDAY_FIRST_LOCALES: ReadonlySet<string> = new Set(["ar-EG"]);

type LocaleWithWeekInfo = Intl.Locale & {
  getWeekInfo?: () => { firstDay?: number };
  weekInfo?: { firstDay?: number };
};

/** 每周第一天跟界面语言走，返回 `Date#getDay` 的值（0 = 周日）。 */
export function weekStartOf(locale: string): number {
  try {
    const intl = new Intl.Locale(locale) as LocaleWithWeekInfo;
    const firstDay = (intl.getWeekInfo?.() ?? intl.weekInfo)?.firstDay;
    if (typeof firstDay === "number" && firstDay >= 1 && firstDay <= 7) return firstDay % 7;
  } catch {
    // 落到下面按语言兜底。
  }
  if (SUNDAY_FIRST_LOCALES.has(locale)) return SUNDAY;
  if (SATURDAY_FIRST_LOCALES.has(locale)) return SATURDAY;
  return MONDAY;
}

/** 按周排成列，每列 7 格；第一列从最早那天所在周的周首开始。 */
export function usageWeekColumns(days: readonly MeUsageDay[], weekStart: number): MeUsageCell[][] {
  if (days.length === 0) return [];
  const lead = (days[0].date.getDay() - weekStart + DAYS_PER_WEEK) % DAYS_PER_WEEK;
  const cells: MeUsageCell[] = [...Array<MeUsageCell>(lead).fill(null), ...days];
  while (cells.length % DAYS_PER_WEEK !== 0) cells.push(null);
  const columns: MeUsageCell[][] = [];
  for (let index = 0; index < cells.length; index += DAYS_PER_WEEK) {
    columns.push(cells.slice(index, index + DAYS_PER_WEEK));
  }
  return columns;
}

/** 月份标签：哪一列里有某月 1 号，就在这一列上方标这个月（不完整的头一个月不标）。 */
export function usageMonthMarks(columns: readonly MeUsageCell[][]): { col: number; date: Date }[] {
  const marks: { col: number; date: Date }[] = [];
  columns.forEach((column, col) => {
    const first = column.find((cell) => cell !== null && cell.date.getDate() === 1);
    if (first) marks.push({ col, date: first.date });
  });
  return marks;
}

/** 第 `row` 行是星期几（0 = 周日），以及这一行要不要标。 */
export function usageWeekdayRow(weekStart: number, row: number): { dow: number; labeled: boolean } {
  const dow = (weekStart + row) % DAYS_PER_WEEK;
  return { dow, labeled: LABELED_WEEKDAYS.has(dow) };
}

/** 最近一笔有定价的币种（同一天几种币种时取金额最大的）；一笔都没有时返回 null。 */
export function latestUsageCurrency(days: readonly MeUsageDay[]): string | null {
  for (let index = days.length - 1; index >= 0; index -= 1) {
    const amounts = days[index].amounts;
    if (amounts.length === 0) continue;
    return amounts.reduce((top, item) => (Number(item.amount) > Number(top.amount) ? item : top))
      .currency;
  }
  return null;
}
