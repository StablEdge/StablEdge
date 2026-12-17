import i18next from "i18next";
import type { AppLocale } from "./constants";

/** 聊天气泡等场景：年月日 + 时分秒；字段顺序 / 12·24 小时制 / 数字字形由 locale 决定。 */
export const DATE_TIME_SECONDS_OPTIONS: Intl.DateTimeFormatOptions = {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
};

export function formatDate(
  date: Date,
  locale: AppLocale,
  options?: Intl.DateTimeFormatOptions,
): string {
  return new Intl.DateTimeFormat(locale, options).format(date);
}

export function formatDateTime(
  date: Date | number,
  locale: AppLocale,
  options: Intl.DateTimeFormatOptions = DATE_TIME_SECONDS_OPTIONS,
): string {
  const value = typeof date === "number" ? new Date(date) : date;
  return formatDate(value, locale, options);
}

const LIST_FALLBACK_SEPARATOR = ", ";

/**
 * 并列罗列几项（名称、标签等）：分隔符和连接词由 locale 决定，不在代码里写死「、」。
 * 用 narrow conjunction：zh-CN 得「甲、乙、丙」，en-US 得「a, b, c」。
 * `locale` 缺省取当前界面语言（直接读 i18next 默认实例，不经 `./index`，免得被测试里对它的 mock 挡住）；
 * 运行环境没有 Intl.ListFormat 时退回逗号。
 */
export function formatList(
  items: readonly string[],
  locale: string | undefined = i18next.resolvedLanguage ?? i18next.language,
): string {
  if (typeof Intl.ListFormat !== "function") return items.join(LIST_FALLBACK_SEPARATOR);
  return new Intl.ListFormat(locale, { style: "narrow", type: "conjunction" }).format(items);
}

export function formatNumber(
  value: number,
  locale: AppLocale,
  options?: Intl.NumberFormatOptions,
): string {
  return new Intl.NumberFormat(locale, options).format(value);
}
