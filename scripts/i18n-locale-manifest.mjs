/**
 * i18n 已注册 locale 清单（与 src/i18n/constants.ts SUPPORTED_LOCALES 对齐）。
 * 供 check-i18n-* 门禁共用，避免多处硬编码。
 */
export const I18N_BASELINE_LOCALE = "zh-CN";

/** @type {readonly string[]} */
export const I18N_PARITY_LOCALES = [
  "en-US",
  "zh-TW",
  "zh-HK",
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
];

/** @type {readonly string[]} */
export const I18N_ALL_LOCALES = [I18N_BASELINE_LOCALE, ...I18N_PARITY_LOCALES];

/**
 * 非中文、非英文的翻译语种（全部手写）。check-i18n-forbidden 默认扫描这些语种；
 * ja-JP 同样手写，但禁用词表没有日文词条，不在此列。
 * @type {readonly string[]}
 */
export const I18N_TRANSLATED_LOCALES = [
  "es-ES",
  "fr-FR",
  "pt-BR",
  "de-DE",
  "ru-RU",
  "ar-EG",
  "ko-KR",
  "bn-BD",
  "ms-MY",
  "th-TH",
];
