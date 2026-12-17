#!/usr/bin/env node
/**
 * 占位符一致性检查：每个非 en-US 的 locale（含 zh-CN、zh-TW），每个 key 的占位符多重集
 * （`{{x}}`、`{x}`、`<0>` / `</0>` / `<0/>`、`%s` / `%d` / `%1$s`）必须与 en-US 同 key 一致。
 * 只报告不修改；有问题时 exit 1。暂未串进 check:i18n-keys。
 * 用法：node scripts/check-i18n-placeholders.mjs [<locale>...]
 */
import { I18N_ALL_LOCALES } from "./i18n-locale-manifest.mjs";
import { SOURCE_LOCALE, loadLocale, placeholderMismatches } from "./i18n-locale-io.mjs";

const TAG = "[i18n-placeholders]";
const fmt = (list) => (list.length > 0 ? list.join(" ") : "-");

const requested = process.argv.slice(2);
const locales = (requested.length > 0 ? requested : I18N_ALL_LOCALES).filter(
  (l) => l !== SOURCE_LOCALE,
);
const enFiles = loadLocale(SOURCE_LOCALE);
let problemCount = 0;

for (const locale of locales) {
  const files = loadLocale(locale);
  if (files === null) {
    console.error(`${TAG} missing locale directory: ${locale}`);
    problemCount++;
    continue;
  }
  const found = placeholderMismatches(locale, enFiles, files);
  for (const m of found) {
    console.error(`${TAG} ${m.locale} ${m.id} missing: ${fmt(m.missing)} extra: ${fmt(m.extra)}`);
  }
  console.log(`${TAG} ${locale}: ${found.length} mismatch(es)`);
  problemCount += found.length;
}

if (problemCount > 0) {
  console.error(`${TAG} ${problemCount} problem(s) found`);
  process.exit(1);
}
console.log(`${TAG} placeholder check passed`);
