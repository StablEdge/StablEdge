/**
 * 免打扰的时间计算（纯函数）：时段下拉的选项、「暂停 1 小时」「暂停到明早 8 点」到哪个时刻、
 * 暂停到的钟点怎么写。时间一律按本机时区。
 */
import {
  DND_MORNING_HOUR,
  DND_PAUSE_HOURS,
  DND_TIME_STEP_MINUTES,
  MS_PER_HOUR,
} from "./osNotifyConstants";

const MINUTES_PER_HOUR = 60;
const HOURS_PER_DAY = 24;
const CLOCK_SEPARATOR = ":";
const CLOCK_PAD = 2;
const CLOCK_PAD_CHAR = "0";

function pad(value: number): string {
  return String(value).padStart(CLOCK_PAD, CLOCK_PAD_CHAR);
}

export function clockText(hours: number, minutes: number): string {
  return `${pad(hours)}${CLOCK_SEPARATOR}${pad(minutes)}`;
}

/** 一天里每隔 `DND_TIME_STEP_MINUTES` 一项的 `HH:MM`。 */
export function dndClockOptions(): string[] {
  const options: string[] = [];
  for (let total = 0; total < HOURS_PER_DAY * MINUTES_PER_HOUR; total += DND_TIME_STEP_MINUTES) {
    options.push(clockText(Math.floor(total / MINUTES_PER_HOUR), total % MINUTES_PER_HOUR));
  }
  return options;
}

export function pauseForHoursUntil(now: number): number {
  return now + DND_PAUSE_HOURS * MS_PER_HOUR;
}

/** 下一个早上 8 点：现在还没到今天 8 点就是今天的，否则是明天的。 */
export function nextMorningUntil(now: number): number {
  const date = new Date(now);
  const today = new Date(date.getFullYear(), date.getMonth(), date.getDate(), DND_MORNING_HOUR);
  if (today.getTime() > now) return today.getTime();
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() + 1,
    DND_MORNING_HOUR,
  ).getTime();
}

export function morningClockText(): string {
  return clockText(DND_MORNING_HOUR, 0);
}

export function untilClockText(until: number): string {
  const date = new Date(until);
  return clockText(date.getHours(), date.getMinutes());
}
