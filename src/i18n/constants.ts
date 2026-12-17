import zhCN from "antd/locale/zh_CN";
import zhTW from "antd/locale/zh_TW";
import zhHK from "antd/locale/zh_HK";
import enUS from "antd/locale/en_US";
import esES from "antd/locale/es_ES";
import frFR from "antd/locale/fr_FR";
import ptBR from "antd/locale/pt_BR";
import deDE from "antd/locale/de_DE";
import ruRU from "antd/locale/ru_RU";
import arEG from "antd/locale/ar_EG";
import koKR from "antd/locale/ko_KR";
import jaJP from "antd/locale/ja_JP";
import bnBD from "antd/locale/bn_BD";
import msMY from "antd/locale/ms_MY";
import thTH from "antd/locale/th_TH";
import type { Locale } from "antd/es/locale";

/** ui_prefs.db 键：界面语言。 */
export const PREF_KEY_UI_LOCALE = "ui.locale";

export const DEFAULT_LOCALE = "zh-CN" as const;

/** 已上线 locale。 */
export const SUPPORTED_LOCALES = [
  "zh-CN",
  "zh-TW",
  "zh-HK",
  "en-US",
  "es-ES",
  "fr-FR",
  "pt-BR",
  "de-DE",
  "ru-RU",
  "ar-EG",
  "ko-KR",
  "ja-JP",
  "bn-BD",
  "ms-MY",
  "th-TH",
] as const;

export type AppLocale = (typeof SUPPORTED_LOCALES)[number];

/** 界面 RTL 布局（阿拉伯语等）。 */
export const RTL_APP_LOCALES: readonly AppLocale[] = ["ar-EG"];

export function isRtlLocale(locale: AppLocale): boolean {
  return (RTL_APP_LOCALES as readonly string[]).includes(locale);
}

/** ui.locale pref 值：跟随操作系统语言。 */
export const LOCALE_PREF_SYSTEM = "system" as const;

export type UiLocalePref = AppLocale | typeof LOCALE_PREF_SYSTEM;

export const UI_LOCALE_OPTIONS = [...SUPPORTED_LOCALES, LOCALE_PREF_SYSTEM] as const;

export const LOCALE_DISPLAY_NAMES: Record<AppLocale, string> = {
  "zh-CN": "简体中文",
  "zh-TW": "繁體中文",
  "zh-HK": "香港繁體",
  "en-US": "English",
  "es-ES": "Español",
  "fr-FR": "Français",
  "pt-BR": "Português",
  "de-DE": "Deutsch",
  "ru-RU": "Русский",
  "ar-EG": "العربية",
  "ko-KR": "한국어",
  "ja-JP": "日本語",
  "bn-BD": "বাংলা",
  "ms-MY": "Bahasa Melayu",
  "th-TH": "ไทย",
};

/**
 * 各语言的英文名，只用 ASCII。语言菜单里本族文字画不出来（系统缺这种文字的字体）时退回这里，
 * 见 `localeLabel.ts`；字体齐全时用不到。
 */
export const LOCALE_ENGLISH_NAMES: Record<AppLocale, string> = {
  "zh-CN": "Chinese (Simplified)",
  "zh-TW": "Chinese (Traditional)",
  "zh-HK": "Chinese (Hong Kong)",
  "en-US": "English",
  "es-ES": "Spanish",
  "fr-FR": "French",
  "pt-BR": "Portuguese",
  "de-DE": "German",
  "ru-RU": "Russian",
  "ar-EG": "Arabic",
  "ko-KR": "Korean",
  "ja-JP": "Japanese",
  "bn-BD": "Bengali",
  "ms-MY": "Malay",
  "th-TH": "Thai",
};

export const ANTD_LOCALE_MAP: Record<AppLocale, Locale> = {
  "zh-CN": zhCN,
  "zh-TW": zhTW,
  "zh-HK": zhHK,
  "en-US": enUS,
  "es-ES": esES,
  "fr-FR": frFR,
  "pt-BR": ptBR,
  "de-DE": deDE,
  "ru-RU": ruRU,
  "ar-EG": arEG,
  "ko-KR": koKR,
  "ja-JP": jaJP,
  "bn-BD": bnBD,
  "ms-MY": msMY,
  "th-TH": thTH,
};

/** M1+ 已注册的 namespace；按切片扩展。 */
export const I18N_NAMESPACES = [
  "common",
  "shell",
  "settings",
  "help",
  "usage-intro",
  "announcements",
  "artifacts",
  "workspace",
  "chat",
  "editor",
  "auth",
  "onboarding",
  "diagnostics",
  "kb",
  "skills",
  "pages",
  "tasks",
  "colleagueShare",
  "screenshot",
] as const;

export function isAppLocale(value: string): value is AppLocale {
  return (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

export function isUiLocalePref(value: string): value is UiLocalePref {
  return isAppLocale(value) || value === LOCALE_PREF_SYSTEM;
}
