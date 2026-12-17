#!/usr/bin/env node
/**
 * 括号配对门禁：每个 locale 每个值的括号（半角 / 全角）必须自身配对——不能有多出的右括号
 * （含「)(」顺序颠倒）、不能半角配全角、不能有没闭合的左括号。拦截括号被拆开后错位拼接出的
 * 「…(separat). Verzeichnis)」类残尾。只看值本身，不和基准语言比数量。
 *
 * `--strict`：额外列出与基准语言括号数（左右分别计数）不一致的 key，只输出清单、不影响退出码。
 * 其余语种与 en-US 比，zh-TW / zh-HK 与 zh-CN 比，en-US 与 zh-CN 比；ja-JP 和 zh 系一样用全角括号 / 标点、
 * 由 zh-CN 翻译，也与 zh-CN 比。
 *
 * 用法：node scripts/check-i18n-parens.mjs [--strict] [<locale>...]（npm run check:i18n-keys 会接着跑它）
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { I18N_ALL_LOCALES, I18N_BASELINE_LOCALE } from "./i18n-locale-manifest.mjs";
import { classifyMismatch, parenMismatches, parenPairIssues } from "./i18n-parens.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const LOCALES_DIR = join(ROOT, "src/i18n/locales");
const STRICT_FLAG = "--strict";

/** 与 zh-CN 比对括号数的语种：中文繁体（台湾 / 香港）、日文（全角括号，译自 zh-CN）和 en-US。 */
const ZH_BASED_LOCALES = ["zh-TW", "zh-HK", "ja-JP", "en-US"];

/** --strict 的比对基准：zh-CN 自身不比。 */
function strictBaseline(locale) {
  if (locale === I18N_BASELINE_LOCALE) return null;
  return ZH_BASED_LOCALES.includes(locale) ? I18N_BASELINE_LOCALE : "en-US";
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
}

function flatten(obj, prefix = "", out = {}) {
  for (const [key, value] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === "object" && !Array.isArray(value)) flatten(value, full, out);
    else out[full] = value;
  }
  return out;
}

function loadLocale(locale) {
  const dir = join(LOCALES_DIR, locale);
  if (!existsSync(dir)) return null;
  return Object.fromEntries(
    readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => [f, flatten(readJson(join(dir, f)))]),
  );
}

function checkPairs(locale, files) {
  let problems = 0;
  for (const [file, entries] of Object.entries(files)) {
    for (const [key, value] of Object.entries(entries)) {
      if (typeof value !== "string") continue;
      const issues = parenPairIssues(value);
      if (issues.length === 0) continue;
      console.error(`[i18n-parens] ${locale}/${file} ${key}: ${issues.join(", ")} | ${value}`);
      problems++;
    }
  }
  console.log(`[i18n-parens] ${locale}: ${problems} unpaired value(s)`);
  return problems;
}

const fmt = ({ open, close }) => `(${open} )${close}`;

function reportStrict(locale, files, cache) {
  const baseLocale = strictBaseline(locale);
  if (baseLocale === null) return;
  cache[baseLocale] ??= loadLocale(baseLocale);
  const counts = { dangling: 0, fewer: 0, more: 0 };
  for (const [file, entries] of Object.entries(files)) {
    const base = cache[baseLocale]?.[file];
    if (!base) continue;
    for (const m of parenMismatches(base, entries)) {
      const kind = classifyMismatch(m);
      counts[kind]++;
      console.log(
        `[i18n-parens:strict] ${locale}/${file} ${m.key}: ${kind} ${baseLocale} ${fmt(m.base)} / ${locale} ${fmt(m.target)}`,
      );
    }
  }
  const total = counts.dangling + counts.fewer + counts.more;
  console.log(
    `[i18n-parens:strict] ${locale} vs ${baseLocale}: ${total} (dangling ${counts.dangling}, fewer ${counts.fewer}, more ${counts.more})`,
  );
}

const args = process.argv.slice(2);
const strict = args.includes(STRICT_FLAG);
const requested = args.filter((a) => a !== STRICT_FLAG);
const locales = requested.length > 0 ? requested : I18N_ALL_LOCALES;
/** @type {Record<string, Record<string, Record<string, unknown>> | null>} */
const cache = {};
let problemCount = 0;

for (const locale of locales) {
  cache[locale] ??= loadLocale(locale);
  const files = cache[locale];
  if (files === null) {
    console.error(`[i18n-parens] missing locale directory: ${locale}`);
    problemCount++;
    continue;
  }
  problemCount += checkPairs(locale, files);
  if (strict) reportStrict(locale, files, cache);
}

if (problemCount > 0) {
  console.error(`[i18n-parens] ${problemCount} unpaired value(s) found`);
  process.exit(1);
}
console.log("[i18n-parens] paren pairing check passed");
