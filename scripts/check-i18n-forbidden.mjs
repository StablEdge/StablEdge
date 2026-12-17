#!/usr/bin/env node
/**
 * Q163 禁用词检查：按 scripts/i18n-forbidden-words.json 的 scopeKeys 扫描 10 个语种的撤回相关 key、
 * 导航 key 和冻结的 E 类 key，列出被误译成「记得 / 向前 / 问题」的词。
 * 只报告不修改；有命中时 exit 1。已串进 check:i18n-keys。
 * 用法：node scripts/check-i18n-forbidden.mjs [<locale>...]
 */
import { I18N_TRANSLATED_LOCALES } from "./i18n-locale-manifest.mjs";
import { loadForbidden, scanLocale } from "./i18n-forbidden.mjs";
import { SOURCE_LOCALE, loadLocale } from "./i18n-locale-io.mjs";

const TAG = "[i18n-forbidden]";

const requested = process.argv.slice(2);
const locales = requested.length > 0 ? requested : I18N_TRANSLATED_LOCALES;
const forbidden = loadForbidden();
const enFiles = loadLocale(SOURCE_LOCALE);
let problemCount = 0;

for (const locale of locales) {
  const localeFiles = loadLocale(locale);
  if (localeFiles === null) {
    console.error(`${TAG} missing locale directory: ${locale}`);
    problemCount++;
    continue;
  }
  const hits = scanLocale({ forbidden, locale, enFiles, localeFiles });
  /** @type {Record<string, number>} */
  const byCategory = {};
  for (const h of hits) {
    byCategory[h.category] = (byCategory[h.category] ?? 0) + 1;
    console.error(`${TAG} ${h.locale} ${h.id} [${h.category}] 「${h.term}」 | ${h.value}`);
  }
  const summary = Object.entries(byCategory)
    .map(([c, n]) => `${c} ${n}`)
    .join(", ");
  console.log(`${TAG} ${locale}: ${hits.length} hit(s)${summary ? ` (${summary})` : ""}`);
  problemCount += hits.length;
}

if (problemCount > 0) {
  console.error(`${TAG} ${problemCount} hit(s) found`);
  process.exit(1);
}
console.log(`${TAG} forbidden-word check passed`);
