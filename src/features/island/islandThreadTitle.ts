/**
 * 岛对话的显示标题（胶囊头部与切换列表共用）。
 *
 * 有标题（模型命名 / 首句兜底 / 用户改名）就走全局的 `resolveThreadDisplayTitle`；还是默认名的
 * 空对话显示「新对话 · 时间」——同一列表里可能有好几条，只显示「新对话」分不清是哪条。
 */
import type { Thread } from "../../entities/chat/types";
import { getLocale } from "../../i18n";
import type { AppLocale } from "../../i18n/constants";
import { formatDateTime } from "../../i18n/formatters";
import { tNs } from "../../i18n/t";
import { DEFAULT_THREAD_TITLE } from "../../stores/chatActions/threadConstants";
import {
  isDefaultThreadTitle,
  resolveThreadDisplayTitle,
} from "../../stores/chatActions/threadTitle";

/** 当天建的只显示时分，更早的带上月日。 */
export const ISLAND_TITLE_TIME_TODAY: Intl.DateTimeFormatOptions = {
  hour: "2-digit",
  minute: "2-digit",
};
export const ISLAND_TITLE_TIME_EARLIER: Intl.DateTimeFormatOptions = {
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
};

export const ISLAND_UNTITLED_KEY = "island.switcher.untitledAt";

function sameLocalDay(a: number, b: number): boolean {
  return new Date(a).toDateString() === new Date(b).toDateString();
}

export function islandThreadDisplayTitle(
  thread: Pick<Thread, "title" | "createdAt">,
  now: number = Date.now(),
  locale: AppLocale = getLocale(),
): string {
  const title = thread.title.trim();
  if (title && !isDefaultThreadTitle(title)) return resolveThreadDisplayTitle(title);
  const options = sameLocalDay(thread.createdAt, now)
    ? ISLAND_TITLE_TIME_TODAY
    : ISLAND_TITLE_TIME_EARLIER;
  return tNs("shell", ISLAND_UNTITLED_KEY, {
    title: resolveThreadDisplayTitle(DEFAULT_THREAD_TITLE),
    time: formatDateTime(thread.createdAt, locale, options),
  });
}
