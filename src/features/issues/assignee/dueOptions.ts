/** 截止选择的纯函数：快捷项与原生日期框的值都换算成本地时间当天 `DUE_DEFAULT_HOUR` 点的毫秒数。 */
import { DATE_INPUT_PAD, DATE_INPUT_SEPARATOR, DUE_DEFAULT_HOUR } from "./constants";

const DATE_INPUT_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function atDefaultHour(year: number, monthIndex: number, day: number): number {
  return new Date(year, monthIndex, day, DUE_DEFAULT_HOUR, 0, 0, 0).getTime();
}

/** 今天起第 `days` 个日历日的截止时刻（按日历日加，夏令时那天也落在同一钟点）。 */
export function dueAtInDays(days: number, now: number): number {
  const date = new Date(now);
  return atDefaultHour(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

/** 毫秒数 → `<input type="date">` 的值；没有截止时为空串。 */
export function dateInputValue(dueAt: number | null): string {
  if (dueAt === null) return "";
  const date = new Date(dueAt);
  const pad = (value: number) => String(value).padStart(DATE_INPUT_PAD, "0");
  return [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join(
    DATE_INPUT_SEPARATOR,
  );
}

/** `<input type="date">` 的值 → 截止时刻；空串或格式不对时为 null。 */
export function dueAtFromDateInput(value: string): number | null {
  const match = DATE_INPUT_PATTERN.exec(value);
  if (!match) return null;
  const [, year, month, day] = match;
  const monthIndex = Number(month) - 1;
  const ms = atDefaultHour(Number(year), monthIndex, Number(day));
  // 2026-02-31 这类会被 Date 顺延到下月，顺延了就当无效。
  return new Date(ms).getMonth() === monthIndex ? ms : null;
}
