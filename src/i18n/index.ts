import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import dayjs from "dayjs";
import "dayjs/locale/zh-cn";
import "dayjs/locale/zh-tw";
import "dayjs/locale/zh-hk";
import "dayjs/locale/en";
import "dayjs/locale/es";
import "dayjs/locale/fr";
import "dayjs/locale/pt-br";
import "dayjs/locale/de";
import "dayjs/locale/ru";
import "dayjs/locale/ar";
import "dayjs/locale/ko";
import "dayjs/locale/ja";
import "dayjs/locale/bn-bd";
import "dayjs/locale/ms-my";
import "dayjs/locale/th";
import { logger } from "../platform/log";
import { applyLocaleFontStack } from "../shared/theme/harmonyFont";
import {
  DEFAULT_LOCALE,
  I18N_NAMESPACES,
  isAppLocale,
  isRtlLocale,
  PREF_KEY_UI_LOCALE,
  type AppLocale,
  type UiLocalePref,
} from "./constants";
import { modKeyDefaultVariables } from "./modKey";
import { buildI18nResources } from "./resources";
import { resolveSystemLocale } from "./detectLocale";

let initialized = false;

const EXTENDED_LOCALE_FALLBACK = ["en-US", "zh-CN"] as const;

function dayjsLocaleFor(locale: AppLocale): string {
  switch (locale) {
    case "zh-CN":
      return "zh-cn";
    case "zh-TW":
      return "zh-tw";
    case "zh-HK":
      return "zh-hk";
    case "en-US":
      return "en";
    case "es-ES":
      return "es";
    case "fr-FR":
      return "fr";
    case "pt-BR":
      return "pt-br";
    case "de-DE":
      return "de";
    case "ru-RU":
      return "ru";
    case "ar-EG":
      return "ar";
    case "ko-KR":
      return "ko";
    case "ja-JP":
      return "ja";
    case "bn-BD":
      return "bn-bd";
    case "ms-MY":
      return "ms-my";
    case "th-TH":
      return "th";
  }
}

function syncDocumentAndDayjs(locale: AppLocale) {
  if (typeof document !== "undefined") {
    document.documentElement.lang = locale;
    document.documentElement.dir = isRtlLocale(locale) ? "rtl" : "ltr";
    // 默认界面字体按语言取：鸿蒙 SC 只用于简体中文和英文（见 shared/theme/harmonyFont）。
    applyLocaleFontStack(document.documentElement, locale);
  }
  dayjs.locale(dayjsLocaleFor(locale));
}

function warnMissingKey(lng: readonly string[], ns: string, key: string) {
  if (!import.meta.env.DEV) return;
  logger.warn(`[i18n] missing key: ${ns}:${key} (lng=${lng.join(",")})`);
}

function buildFallbackLng(): Record<string, readonly string[]> {
  const extended: Record<string, readonly string[]> = {
    "es-ES": EXTENDED_LOCALE_FALLBACK,
    "fr-FR": EXTENDED_LOCALE_FALLBACK,
    "pt-BR": EXTENDED_LOCALE_FALLBACK,
    "de-DE": EXTENDED_LOCALE_FALLBACK,
    "ru-RU": EXTENDED_LOCALE_FALLBACK,
    "ar-EG": EXTENDED_LOCALE_FALLBACK,
    "ko-KR": EXTENDED_LOCALE_FALLBACK,
    "ja-JP": EXTENDED_LOCALE_FALLBACK,
    "bn-BD": EXTENDED_LOCALE_FALLBACK,
    "ms-MY": EXTENDED_LOCALE_FALLBACK,
    "th-TH": EXTENDED_LOCALE_FALLBACK,
    "en-US": ["zh-CN"],
    "zh-TW": ["zh-CN"],
    "zh-HK": ["zh-CN"],
    default: ["zh-CN"],
  };
  return extended;
}

/** 初始化 i18next；重复调用时仅切换语言。 */
export async function initI18n(locale: AppLocale): Promise<void> {
  const resolved = isAppLocale(locale) ? locale : DEFAULT_LOCALE;

  if (!initialized) {
    await i18n.use(initReactI18next).init({
      lng: resolved,
      fallbackLng: buildFallbackLng(),
      ns: [...I18N_NAMESPACES],
      defaultNS: "common",
      resources: buildI18nResources(),
      interpolation: { escapeValue: false, defaultVariables: modKeyDefaultVariables() },
      returnEmptyString: false,
      parseMissingKeyHandler: (key, defaultValue) => {
        warnMissingKey([resolved], "unknown", key);
        return defaultValue ?? key;
      },
    });
    initialized = true;
    syncDocumentAndDayjs(resolved);
    return;
  }

  if (i18n.language !== resolved) {
    await i18n.changeLanguage(resolved);
    syncDocumentAndDayjs(resolved);
  }
}

/**
 * 切换界面语言并写 ui.locale pref（可为 `system`）。
 *
 * `pref === "system"` 时用 [`resolveSystemLocale`] 做**真实**的 OS 系统语言
 * 查询（而非信任 `navigator.language`）——用户在设置页点"跟随系统"必须立即
 * 反映系统当前语言，不是一句不做实际查询的占位文案。
 */
export async function changeLocale(
  pref: UiLocalePref,
  persist: (key: string, value: string) => void,
): Promise<void> {
  const resolved =
    pref === "system" ? await resolveSystemLocale() : isAppLocale(pref) ? pref : DEFAULT_LOCALE;
  await initI18n(resolved);
  await i18n.changeLanguage(resolved);
  syncDocumentAndDayjs(resolved);
  persist(PREF_KEY_UI_LOCALE, pref);
}

export function getLocale(): AppLocale {
  const current = i18n.language;
  return isAppLocale(current) ? current : DEFAULT_LOCALE;
}

export { i18n };

export { DATE_TIME_SECONDS_OPTIONS, formatDate, formatDateTime, formatNumber } from "./formatters";
export { tNs, tWorkspace, tEditor, tChat, tSettings, tAuth, tKb, tSkills } from "./t";
