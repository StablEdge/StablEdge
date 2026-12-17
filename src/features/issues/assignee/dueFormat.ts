/**
 * 截止的完整写法与对外时间格式。
 *
 * - 显示：「11月5日 18:00 · 明天」——日期时间走 i18n 格式化（`formatDateTime`），后面的相对说法
 *   直接取 `describeDue` 的档位，不另算一遍。
 * - 存储：本机任务库照旧存毫秒时间戳（`issue.due_at INTEGER`），这里不改。
 * - 对外（发给 UB 等服务端）：用 `toOffsetIso` 按本机时区写成带偏移的 ISO，
 *   如 `2026-11-05T18:00:00+08:00`，不用 `toISOString()` 的 Z。
 */
import type { TFunction } from "i18next";
import { formatDateTime } from "../../../i18n";
import type { AppLocale } from "../../../i18n/constants";
import { describeDue, type IssueTimeLabel } from "../issueTime";
import {
  DATE_INPUT_PAD,
  DUE_FULL_FORMAT_OPTIONS,
  DUE_FULL_FORMAT_WITH_YEAR_OPTIONS,
  MINUTES_PER_HOUR,
} from "./constants";

function pad(value: number): string {
  return String(value).padStart(DATE_INPUT_PAD, "0");
}

/** 「11月5日 18:00」；跨年时带年份。 */
export function formatDueAbsolute(dueAt: number, now: number, locale: AppLocale): string {
  const sameYear = new Date(dueAt).getFullYear() === new Date(now).getFullYear();
  return formatDateTime(
    dueAt,
    locale,
    sameYear ? DUE_FULL_FORMAT_OPTIONS : DUE_FULL_FORMAT_WITH_YEAR_OPTIONS,
  );
}

/** 相对说法；七天以外（`describeDue` 给出 date 档）不加。 */
export function dueRelativeText(label: IssueTimeLabel, t: TFunction<"pages">): string | null {
  switch (label.kind) {
    case "today":
      return t("issues.due.rel.today");
    case "tomorrow":
      return t("issues.due.rel.tomorrow");
    case "inDays":
      return t("issues.due.rel.inDays", { count: label.days });
    case "overdue":
      return t("issues.due.rel.overdue", { count: label.days });
    default:
      return null;
  }
}

/** 截止的完整显示：没有截止时为「不设」。 */
export function formatDueFull(
  dueAt: number | null,
  now: number,
  locale: AppLocale,
  t: TFunction<"pages">,
): string {
  if (dueAt === null) return t("issues.due.none");
  const absolute = formatDueAbsolute(dueAt, now, locale);
  const relative = dueRelativeText(describeDue(dueAt, now), t);
  return relative ? t("issues.due.full", { absolute, relative }) : absolute;
}

/** 毫秒时间戳 → 本机时区的带偏移 ISO 时间（到秒），如 `2026-11-05T18:00:00+08:00`。 */
export function toOffsetIso(ms: number): string {
  const date = new Date(ms);
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  const abs = Math.abs(offset);
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  const zone = `${sign}${pad(Math.floor(abs / MINUTES_PER_HOUR))}:${pad(abs % MINUTES_PER_HOUR)}`;
  return `${day}T${time}${zone}`;
}
