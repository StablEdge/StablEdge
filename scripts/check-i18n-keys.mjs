#!/usr/bin/env node
/**
 * i18n key parity 门禁：以 zh-CN 为基准，各 locale 的 namespace key 集合必须一致。
 * 比对逻辑与 check-i18n-complete 的 A 规则是同一份（i18n-complete.mjs 的 keyParityReport），
 * 本脚本只负责按原有格式打印；另外报出 locales 下不在 I18N_ALL_LOCALES 里的多余目录。
 * 用法：npm run check:i18n-keys
 */
import { readdirSync } from "node:fs";
import { KEYS_OK, RULE, keyParityReport } from "./i18n-complete.mjs";
import { LOCALES_DIR, loadLocale } from "./i18n-locale-io.mjs";
import { I18N_ALL_LOCALES } from "./i18n-locale-manifest.mjs";

const TAG = "[i18n]";

/** @type {Record<string, (r: { locale: string, ns: string, key: string }) => string>} */
const MESSAGES = {
  [RULE.MISSING_LOCALE_DIR]: (r) => `missing locale directory: ${r.locale}`,
  [RULE.EXTRA_LOCALE_DIR]: (r) => `extra locale directory: ${r.locale}`,
  [RULE.MISSING_FILE]: (r) => `${r.locale} missing file: ${r.ns}.json`,
  [RULE.EXTRA_FILE]: (r) => `${r.locale} extra file: ${r.ns}.json`,
  [RULE.MISSING_KEY]: (r) => `${r.locale}/${r.ns}.json missing key: ${r.key}`,
  [RULE.EXTRA_KEY]: (r) => `${r.locale}/${r.ns}.json extra key: ${r.key}`,
};

const localeDirs = readdirSync(LOCALES_DIR, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name);

const report = keyParityReport({
  files: Object.fromEntries(I18N_ALL_LOCALES.map((l) => [l, loadLocale(l)])),
  localeDirs,
});

let failed = false;

for (const r of report) {
  if (r.rule === KEYS_OK) {
    console.log(`${TAG} ${r.locale}/${r.ns}: ${r.count} keys OK`);
  } else {
    console.error(`${TAG} ${MESSAGES[r.rule](r)}`);

    failed = true;
  }
}

if (failed) {
  process.exit(1);
}

console.log(`${TAG} key parity check passed`);
