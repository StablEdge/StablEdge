/**
 * 谷时段的时段换算（P-024 ②：结束时间要能填 24:00）。
 *
 * MH 只认 00:00–23:59，左闭右开，end ≤ start 表示跨零点，start == end 报 422。界面上结束时间多收一个 24:00：
 * - 写出：结束 24:00 写成 00:00（到当天结束，MH 按跨零点算）；整天 00:00–24:00 拆成 00:00–12:00 和 12:00–00:00；
 * - 读回：结束 00:00 显示成 24:00；上面拆出来的那一对（同样的星期）合回一段 00:00–24:00。
 */

/** 一个时段：`days` 是 ISO 星期（1 = 周一），null = 每天。 */
export interface MeWindowForm {
  start: string;
  end: string;
  days: number[] | null;
}

export const ME_DAY_END = "24:00";
const MIDNIGHT = "00:00";
const NOON = "12:00";
const DAY_MINUTES = 1440;
const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7];
const START_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export const isStartTime = (value: string) => START_RE.test(value);
export const isEndTime = (value: string) => value === ME_DAY_END || START_RE.test(value);

const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const sameDays = (a: number[] | null, b: number[] | null) =>
  (a ?? ALL_DAYS).join() === (b ?? ALL_DAYS).join();
const withDays = (start: string, end: string, days: number[] | null) =>
  days ? { start, end, weekdays: days } : { start, end };

/** 表单时段 → MH 的 `windows[]`。先过 `isStartTime` / `isEndTime` 再调。 */
export function windowsToWire(windows: MeWindowForm[]): Record<string, unknown>[] {
  return windows.flatMap((w) => {
    if (w.end !== ME_DAY_END) return [withDays(w.start, w.end, w.days)];
    if (w.start === MIDNIGHT) {
      return [withDays(MIDNIGHT, NOON, w.days), withDays(NOON, MIDNIGHT, w.days)];
    }
    return [withDays(w.start, MIDNIGHT, w.days)];
  });
}

/** MH 的 `windows[]`（已转成表单形状，end 还是 00:00）→ 界面时段。 */
export function windowsFromWire(windows: MeWindowForm[]): MeWindowForm[] {
  const shown = windows.map((w) =>
    w.end === MIDNIGHT && w.start !== MIDNIGHT ? { ...w, end: ME_DAY_END } : w,
  );
  const out: MeWindowForm[] = [];
  for (const w of shown) {
    const head = out[out.length - 1];
    if (
      head &&
      head.start === MIDNIGHT &&
      head.end === w.start &&
      w.end === ME_DAY_END &&
      sameDays(head.days, w.days)
    ) {
      out[out.length - 1] = { ...head, end: ME_DAY_END };
    } else {
      out.push(w);
    }
  }
  return out;
}

/**
 * 同一时刻落进两个时段（MH 回 422，不做「先写的优先」）。按分钟铺满一周；跨零点的部分算到第二天，
 * `days` 指时段开始的那一天。
 */
export function windowsOverlap(windows: MeWindowForm[]): boolean {
  const week = new Uint8Array(7 * DAY_MINUTES);
  for (const w of windows) {
    const start = minutesOf(w.start);
    const end = minutesOf(w.end);
    const length = end > start ? end - start : end + DAY_MINUTES - start;
    for (const day of w.days ?? ALL_DAYS) {
      const base = (day - 1) * DAY_MINUTES + start;
      for (let i = 0; i < length; i += 1) {
        const at = (base + i) % week.length;
        if (week[at]) return true;
        week[at] = 1;
      }
    }
  }
  return false;
}
