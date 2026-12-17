import { formatDate, getLocale } from "../../i18n";

/** 通知时间：宿主给秒级时间戳字符串或 ISO 串；解析不了返回 null。 */
export function formatNotificationTime(value: string | null): string | null {
  if (!value) return null;
  const numeric = Number(value);
  const date = Number.isFinite(numeric) ? new Date(numeric * 1000) : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return formatDate(date, getLocale(), { dateStyle: "medium", timeStyle: "short" });
}
