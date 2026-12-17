/**
 * 截止时间在桌面与 UB 之间的线上形态（D6 同事派单 / UB 任务客户端用）。
 *
 * UB 口径（docs/messaging/api.md「task 的截止时间」）：存储与返回一律 UTC；请求里不带偏移的
 * 按 UTC+8 解析。所以：
 * - 发出：必须带偏移，走 `toOffsetIso`（本机偏移，如 `2026-11-05T18:00:00+08:00`），不发裸时间；
 * - 收到：UB 返回的一律是 UTC，`parseDueWire` 遇到不带偏移的按 UTC 解析，再交给
 *   `formatDueFull` 按本机时区显示。
 *
 * 宿主（本机任务库）边界仍是毫秒时间戳（`IssueRecord.dueAt`），本身就是 UTC 时刻，不经这里。
 */
import {
  DUE_WIRE_ISO_PATTERN,
  DUE_WIRE_MIDNIGHT,
  DUE_WIRE_MS_PATTERN,
  DUE_WIRE_UTC_SUFFIX,
  DUE_WIRE_ZONE_HOUR_END,
  DUE_WIRE_ZONE_SEPARATOR,
} from "./constants";
import { toOffsetIso } from "./dueFormat";

/** 毫秒时间戳 → 发给 UB 的带本机偏移 ISO；没有截止时为 null。 */
export function toDueWire(dueAt: number | null): string | null {
  return dueAt === null ? null : toOffsetIso(dueAt);
}

function finiteOrNull(ms: number): number | null {
  return Number.isFinite(ms) ? ms : null;
}

/** 日期段本身要是真实存在的日历日（`Date.parse` 会把 2 月 31 日滚成 3 月 3 日）。 */
function realCalendarDay(day: string): boolean {
  const parsed = new Date(`${day}${DUE_WIRE_MIDNIGHT}${DUE_WIRE_UTC_SUFFIX}`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().startsWith(day);
}

/** 偏移统一成 `Z` 或 `±HH:MM`，不依赖引擎对 `+0800` 这类写法的宽容。 */
function normalizeZone(zone: string | undefined): string {
  if (!zone || zone.toUpperCase() === DUE_WIRE_UTC_SUFFIX) return DUE_WIRE_UTC_SUFFIX;
  return zone.includes(DUE_WIRE_ZONE_SEPARATOR)
    ? zone
    : `${zone.slice(0, DUE_WIRE_ZONE_HOUR_END)}${DUE_WIRE_ZONE_SEPARATOR}${zone.slice(DUE_WIRE_ZONE_HOUR_END)}`;
}

/**
 * UB 返回的截止 → 毫秒时间戳。接受带 `Z` / 带偏移 / 不带偏移（按 UTC）的 ISO 与纯毫秒数；
 * 空值与非法输入返回 null，不抛异常。
 */
export function parseDueWire(value: unknown): number | null {
  if (typeof value === "number") return finiteOrNull(value);
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (DUE_WIRE_MS_PATTERN.test(raw)) return finiteOrNull(Number(raw));
  const match = DUE_WIRE_ISO_PATTERN.exec(raw);
  if (!match) return null;
  const [, day, time, zone] = match;
  if (!realCalendarDay(day)) return null;
  const clock = time ? time.toUpperCase() : DUE_WIRE_MIDNIGHT;
  return finiteOrNull(Date.parse(`${day}${clock}${normalizeZone(zone)}`));
}
