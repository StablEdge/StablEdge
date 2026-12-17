/**
 * i18n-complete*.test.mjs 共用的内存 fixture：不读真实语言包，hasSimplified 用桩函数。
 */
import { checkComplete } from "./i18n-complete.mjs";
import { ALLOWABLE_RULES } from "./i18n-complete-allow.mjs";
import { KEEP_ORIGINAL_BASIS, KEEP_ORIGINAL_REASON } from "./i18n-keep-original-constants.mjs";
import { I18N_ALL_LOCALES } from "./i18n-locale-manifest.mjs";

/** 桩：只认这几个简体字。 */
const STUB_SIMPLIFIED = new Set("设开关显这们说");
export const hasSimplified = (text) => [...text].some((ch) => STUB_SIMPLIFIED.has(ch));
export const NO_ALLOW = Object.freeze({ tokens: [], entries: [] });

/** 每个语种一份「已手写」的 common.json：值互不相同，默认零问题。 */
export function baseFiles() {
  return Object.fromEntries(
    I18N_ALL_LOCALES.map((l) => [
      l,
      { common: { save: `save-${l}`, nested: { title: `t-${l}` } } },
    ]),
  );
}

/** 在 baseFiles 上加一个 key：values 里给出的语种用指定值，其余语种用互不相同的手写值。 */
export function withValues(ns, key, values, files = baseFiles()) {
  for (const locale of I18N_ALL_LOCALES) {
    const value = Object.hasOwn(values, locale) ? values[locale] : `${key}-${locale}`;
    files[locale][ns] = { ...files[locale][ns], [key]: value };
  }
  return files;
}

/** 所有语种同一个值。 */
export const sameEverywhere = (value) =>
  Object.fromEntries(I18N_ALL_LOCALES.map((l) => [l, value]));

export const run = (files, opts = {}) =>
  checkComplete({
    files,
    allow: NO_ALLOW,
    keepOriginal: [],
    hasSimplified,
    localeDirs: I18N_ALL_LOCALES,
    ...opts,
  });

export const rulesOf = (issues) => issues.map((i) => `${i.rule}@${i.locale}`);

/** 一条结构合格的白名单条目（白名单只收 cjk-residue），按需覆盖字段。 */
export const entry = (over) => ({
  rule: ALLOWABLE_RULES.CJK_RESIDUE,
  locales: ["de-DE"],
  key: "common:term",
  value: "Terminal（Shell）",
  reason: "引用原版菜单上的全角括号写法",
  approvedBy: "maintainer",
  date: "2026-11-12",
  ...over,
});

/** 一条结构合格的保留原文登记，按需覆盖字段。 */
export const keepEntry = (over) => ({
  locale: "de-DE",
  ns: "common",
  key: "brand",
  value: "GitHub",
  basis: KEEP_ORIGINAL_BASIS.EN_US,
  reason_category: KEEP_ORIGINAL_REASON.BRAND,
  ...over,
});
