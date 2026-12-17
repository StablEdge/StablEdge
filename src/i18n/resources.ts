import type { AppLocale } from "./constants";
import { I18N_NAMESPACES } from "./constants";

type LocaleJson = Record<string, string>;

/**
 * `tui.json` 是终端版（`tui/`）编译期嵌入的语言包，图形版用不到，不打进前端包
 * （docs/tui/终端版多语言约定.md §1）。
 */
const jsonModules = import.meta.glob<LocaleJson>(["./locales/*/*.json", "!./locales/*/tui.json"], {
  eager: true,
  import: "default",
});

function parseLocalePath(path: string): { locale: string; ns: string } | null {
  const match = path.match(/^\.\/locales\/([^/]+)\/(.+)\.json$/);
  if (!match) return null;
  return { locale: match[1], ns: match[2] };
}

/** 由 Vite glob 装配各 locale namespace；新增语言只需加 `locales/<tag>/` 目录。 */
export function buildI18nResources(): Record<AppLocale, Record<string, LocaleJson>> {
  const resources: Record<string, Record<string, LocaleJson>> = {};

  for (const [path, data] of Object.entries(jsonModules)) {
    const parsed = parseLocalePath(path);
    if (!parsed) continue;
    if (!resources[parsed.locale]) resources[parsed.locale] = {};
    resources[parsed.locale][parsed.ns] = data;
  }

  for (const ns of I18N_NAMESPACES) {
    for (const locale of Object.keys(resources)) {
      if (!resources[locale][ns]) {
        throw new Error(`[i18n] missing namespace ${locale}/${ns}.json`);
      }
    }
  }

  return resources as Record<AppLocale, Record<string, LocaleJson>>;
}
