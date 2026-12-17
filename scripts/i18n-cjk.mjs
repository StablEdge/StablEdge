/**
 * 汉字残留（《i18n重译验收与抽查规则-11-04》第四节第 4 条）的纯逻辑，按语种分三类：
 * - zh-CN / zh-TW / zh-HK：中文本身，不扫；
 * - ja-JP：汉字是日文的正常书写，只拦「简体中文专用字形」残留（见 isSimplifiedOnly）；
 * - 其余 locale：不得含 CJK 统一表意文字（基本区 U+4E00–U+9FFF、扩展 A 区 U+3400–U+4DBF）。
 * check-i18n-cjk 门禁用这一处判定和例外数据（scripts/i18n-cjk-allow.json）。
 * 例外只认「key + 完整值」都一致的条目，不按子串放行；ja-JP 同样适用这份例外。
 */
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { readJson } from "./i18n-locale-io.mjs";

const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url));
export const CJK_ALLOW_PATH = join(SCRIPTS_DIR, "i18n-cjk-allow.json");
/** 简体字静态表（来源与 sha256 算法见表内 $comment）。 */
export const HAN_TABLE_PATH = join(SCRIPTS_DIR, "i18n-han-simplified.json");
/** 允许含汉字的语种：中文本身。 */
export const CJK_LOCALES = ["zh-CN", "zh-TW", "zh-HK"];
/** 日文：允许假名与日文汉字，只拦简体中文专用字形。 */
export const JA_LOCALES = ["ja-JP"];
const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff]/u;
const CJK_ALL_RE = /[\u3400-\u4dbf\u4e00-\u9fff]+/gu;

/*
 * 「简体中文专用字形」的判定（ja-JP 用）：一个汉字同时满足下面两条才算简体残留——
 *   1. 它是简化字：在静态表 scripts/i18n-han-simplified.json 的 chars 里（简→繁会改写成别的字，
 *      t 为改写结果）；
 *   2. 它不在 JIS X 0208 汉字集里：表中该字 jis 为 false，即日文正常书写用不到它。
 * 第 2 条剔除的是中日共用的新字体 / 简化字同形字：国、学、声、数、写、点、当、状、号、来、会、
 * 区、医、体、万、与、并、条、断、旧 等是简化字，但日文就这样写，不能报；
 * 而 这、们、说、对（日文作「対」）、时、过、为、发（日文作「発」）、连、选、设、页、权、库、开、
 * 关、显、么 等都不在 JIS X 0208 里，日文不会出现，出现就是从中文漏过来的。
 * 已知局限（只漏报、不误报）：机、叶、云、个、干、后、里 这类字在日文里另有本义、属于 JIS X 0208，
 * 不会被报；这类残留靠人工审校。字表来源、版本与校验方法见静态表的 $comment。
 */

/** @type {{ count: number, sha256: string, chars: Record<string, { t: string, jis: boolean }> } | null} */
let hanTableCache = null;

/** 惰性读取并缓存简体字静态表。 */
export function loadHanTable() {
  hanTableCache ??= readJson(HAN_TABLE_PATH);
  return hanTableCache;
}

export function isJaLocale(locale) {
  return JA_LOCALES.includes(locale);
}

/** 单个汉字是否为日文不用的简体中文专用字形（判定规则见上方注释）。 */
export function isSimplifiedOnly(ch) {
  return loadHanTable().chars[ch]?.jis === false;
}

/** 值里是否含简化字（表中任何字，含 jis=true 的中日同形字），给 zh-TW / zh-HK 的完整性门禁用。 */
export function hasSimplified(text) {
  const { chars } = loadHanTable();
  for (const ch of String(text)) {
    if (Object.hasOwn(chars, ch)) return true;
  }
  return false;
}

/** 值里连续的简体专用字片段（去重，按出现顺序）。 */
export function simplifiedRuns(text) {
  const runs = [];
  let cur = "";
  for (const ch of String(text)) {
    if (isSimplifiedOnly(ch)) {
      cur += ch;
      continue;
    }
    if (cur) runs.push(cur);
    cur = "";
  }
  if (cur) runs.push(cur);
  return [...new Set(runs)];
}

export function loadCjkAllow(path = CJK_ALLOW_PATH) {
  return readJson(path);
}

export function isCjkLocale(locale) {
  return CJK_LOCALES.includes(locale);
}

export function hasCjk(text) {
  return CJK_RE.test(String(text));
}

/** 值里出现的汉字片段（去重，按出现顺序），报错时给人看。 */
export function cjkRuns(text) {
  return [...new Set(String(text).match(CJK_ALL_RE) ?? [])];
}

/** 该 `ns:key` 的这个完整值是否登记为例外。 */
export function isCjkAllowed(allow, ns, key, value) {
  const id = `${ns}:${key}`;
  return (allow?.entries ?? []).some((e) => e.key === id && e.value === value);
}

/**
 * 一个值的汉字残留：中文语种、无汉字或登记的完整值返回 null，否则返回残留的汉字片段。
 * ja-JP 只返回简体专用字片段，没有则为 null。
 * @returns {string[] | null}
 */
export function cjkResidue({ allow, locale, ns, key, value }) {
  if (isCjkLocale(locale) || typeof value !== "string" || !hasCjk(value)) return null;
  if (isCjkAllowed(allow, ns, key, value)) return null;
  if (isJaLocale(locale)) {
    const runs = simplifiedRuns(value);
    return runs.length > 0 ? runs : null;
  }
  return cjkRuns(value);
}

/**
 * 扫描一个 locale 的全部 namespace、全部 key（不限 A～E 范围）。
 * @returns {{ locale: string, id: string, runs: string[], value: string }[]}
 */
export function scanLocaleCjk({ allow, locale, localeFiles }) {
  const out = [];
  for (const [ns, target] of Object.entries(localeFiles ?? {})) {
    for (const [key, value] of Object.entries(target)) {
      const runs = cjkResidue({ allow, locale, ns, key, value });
      if (runs) out.push({ locale, id: `${ns}:${key}`, runs, value });
    }
  }
  return out;
}

/** 例外数据的结构问题：每条必须有 key（ns:key）、含汉字的完整 value 和非空 reason，且不重复。 */
export function cjkAllowIssues(allow) {
  /** @type {string[]} */
  const issues = [];
  const seen = new Set();
  for (const [i, e] of (allow?.entries ?? []).entries()) {
    const where = `entries[${i}]`;
    if (typeof e.key !== "string" || !/^[\w-]+:\S+$/.test(e.key)) {
      issues.push(`${where} key 必须是 ns:key`);
    }
    if (typeof e.value !== "string" || !hasCjk(e.value)) {
      issues.push(`${where} value 必须是含汉字的完整值`);
    }
    if (typeof e.reason !== "string" || e.reason.trim() === "") {
      issues.push(`${where} 缺少 reason`);
    }
    const sig = `${e.key}\u0000${e.value}`;
    if (seen.has(sig)) issues.push(`${where} 与前面的条目重复`);
    seen.add(sig);
  }
  return issues;
}
