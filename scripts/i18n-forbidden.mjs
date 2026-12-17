/**
 * Q163 禁用词（scripts/i18n-forbidden-words.json）的纯逻辑：扫描范围判定与命中查找，
 * 供 check-i18n-forbidden 与 vitest 使用。
 */
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { keyInScope } from "./i18n-shared.mjs";
import { readJson } from "./i18n-locale-io.mjs";

export const FORBIDDEN_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  "i18n-forbidden-words.json",
);
const WILDCARD = "*";
const MATCH_WORD = "word";
// 阿拉伯语变音符（tanween、shadda、sukun、上标 alif）不影响词义，比较前去掉，تذكّر 与 تذكر 视为同词。
const ARABIC_DIACRITICS_RE = /[\u064B-\u065F\u0670]/g;
const NOT_LETTER_BEFORE = "(?<![\\p{L}\\p{M}\\p{N}])";
const NOT_LETTER_AFTER = "(?![\\p{L}\\p{M}\\p{N}])";

export function loadForbidden(path = FORBIDDEN_PATH) {
  return readJson(path);
}

/** 小写、去阿拉伯语变音符、ё→е：配置里写 вперёд，译文写 вперед 也算命中。 */
export function normalizeForMatch(text) {
  return String(text).toLowerCase().replace(ARABIC_DIACRITICS_RE, "").replaceAll("ё", "е");
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** word 模式：整词；`stem*` 只要求左边界；`*sub*` 是子串。substring 模式一律子串。 */
function termRegExp(term, mode) {
  const startsWild = term.startsWith(WILDCARD);
  const endsWild = term.endsWith(WILDCARD);
  const core = escapeRegExp(normalizeForMatch(term.replaceAll(WILDCARD, "")));
  if (mode !== MATCH_WORD) return new RegExp(core, "u");
  const before = startsWild ? "" : NOT_LETTER_BEFORE;
  const after = endsWild ? "" : NOT_LETTER_AFTER;
  return new RegExp(`${before}${core}${after}`, "u");
}

/**
 * 该 key 是否在禁用词扫描范围：只看配置里的 scopeKeys（A 类撤回 + 导航，以及冻结的 E 类 key）。
 * @param {{ forbidden: object, ns: string, key: string }} p
 */
export function inForbiddenScope({ forbidden, ns, key }) {
  // keyInScope 对空模式表返回 true（全量），这里空表应当是「不扫」，所以先判长度。
  const scope = forbidden.scopeKeys ?? [];
  return scope.length > 0 && keyInScope(ns, key, scope);
}

/**
 * 一个值里命中的禁用词（不判断范围，调用方先用 inForbiddenScope 过滤）。
 * @returns {{ category: string, term: string }[]}
 */
export function forbiddenHits({ forbidden, locale, ns, key, value }) {
  /** @type {{ category: string, term: string }[]} */
  const hits = [];
  const conf = forbidden.locales?.[locale];
  if (conf) {
    let text = normalizeForMatch(value);
    for (const ex of conf.exceptions ?? []) text = text.replaceAll(normalizeForMatch(ex), " ");
    for (const [category, terms] of Object.entries(conf.terms ?? {})) {
      // 每类只记第一处命中：استذكر 本身含 تذكر，逐词都记会把同一处误译算成两条。
      const term = terms.find((t) => termRegExp(t, conf.match).test(text));
      if (term !== undefined) hits.push({ category, term });
    }
  }
  for (const rule of forbidden.extra ?? []) {
    const keys = rule.keys ?? [];
    if (rule.locale !== locale || keys.length === 0 || !keyInScope(ns, key, keys)) continue;
    // 人称类规则区分大小写：「Sie hat」与句首的「sie hat」不同义。
    for (const term of rule.terms) {
      if (String(value).includes(term)) hits.push({ category: rule.category, term });
    }
  }
  return hits;
}

/**
 * 扫描一个 locale 的全部 namespace。
 * @returns {{ locale: string, id: string, category: string, term: string, value: string }[]}
 */
export function scanLocale({ forbidden, locale, enFiles, localeFiles }) {
  const out = [];
  for (const [ns, source] of Object.entries(enFiles)) {
    const target = localeFiles?.[ns];
    if (!target) continue;
    for (const key of Object.keys(source)) {
      const value = target[key];
      if (typeof value !== "string") continue;
      if (!inForbiddenScope({ forbidden, ns, key })) continue;
      for (const hit of forbiddenHits({ forbidden, locale, ns, key, value })) {
        out.push({ locale, id: `${ns}:${key}`, ...hit, value });
      }
    }
  }
  return out;
}
