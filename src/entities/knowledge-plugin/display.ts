import { pickI18nEntry } from "./i18n";
import type { KnowledgePlugin } from "./model";

type DisplayFields = Pick<KnowledgePlugin, "name" | "displayName" | "description" | "i18n">;

/** 展示名解析链：当前语言条目 → 根 `display_name` → manifest `name`（不跨语言借词）。 */
export function pluginDisplayName(plugin: DisplayFields, appLocale: string): string {
  const entry = pickI18nEntry(plugin.i18n, appLocale);
  return entry?.display_name?.trim() || plugin.displayName?.trim() || plugin.name;
}

export function pluginDescription(plugin: DisplayFields, appLocale: string): string {
  const entry = pickI18nEntry(plugin.i18n, appLocale);
  return entry?.description?.trim() || plugin.description?.trim() || "";
}

/** Unix 秒 → 本地日期时间；无值或非法时返回空串，由调用方决定是否隐藏该行。 */
export function formatPluginTimestamp(seconds: number | undefined, appLocale: string): string {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) return "";
  const date = new Date(seconds * 1000);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(appLocale, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}
