#!/usr/bin/env node
/**
 * 汉字残留检查（Q163，《i18n重译验收与抽查规则-11-04》第四节第 4 条）：除 zh-CN / zh-TW / zh-HK 外，
 * 每个 locale 的全部 key 都不得含汉字；ja-JP 例外地允许日文汉字，只拦简体中文专用字形
 * （判定见 i18n-cjk.mjs 的 isSimplifiedOnly）。例外只认唯一例外表 scripts/i18n-complete-allow.json 里
 * rule = cjk-residue、locales 覆盖该语种、且 value 含汉字的条目（「key + 完整值」，见 cjkAllowView）。
 * 例外表的结构问题这里也报；条目失效（不再被命中）由 check-i18n-complete 报。
 * 只报告不修改；有命中时 exit 1。npm run check:i18n-keys 末尾会跑它。
 * 用法：node scripts/check-i18n-cjk.mjs [<locale>...]
 */
import { I18N_ALL_LOCALES } from "./i18n-locale-manifest.mjs";
import { isCjkLocale, scanLocaleCjk } from "./i18n-cjk.mjs";
import { allowSchemaIssues, cjkAllowView, loadCompleteAllow } from "./i18n-complete-allow.mjs";
import { loadLocale } from "./i18n-locale-io.mjs";

const TAG = "[i18n-cjk]";

const requested = process.argv.slice(2);
const locales = (requested.length > 0 ? requested : I18N_ALL_LOCALES).filter(
  (l) => !isCjkLocale(l),
);
const allowDoc = loadCompleteAllow();
let problemCount = 0;

for (const issue of allowSchemaIssues(allowDoc)) {
  console.error(`${TAG} ${issue.hint}`);
  problemCount++;
}

for (const locale of locales) {
  const localeFiles = loadLocale(locale);
  if (localeFiles === null) {
    console.error(`${TAG} missing locale directory: ${locale}`);
    problemCount++;
    continue;
  }
  const hits = scanLocaleCjk({ allow: cjkAllowView(allowDoc, locale), locale, localeFiles });
  for (const h of hits) {
    console.error(`${TAG} ${h.locale} ${h.id} 「${h.runs.join("」「")}」 | ${h.value}`);
  }
  console.log(`${TAG} ${locale}: ${hits.length} hit(s)`);
  problemCount += hits.length;
}

if (problemCount > 0) {
  console.error(`${TAG} ${problemCount} problem(s) found`);
  process.exit(1);
}
console.log(`${TAG} CJK residue check passed`);
