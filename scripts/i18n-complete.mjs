/**
 * 手写完整性门禁（check:i18n-complete）的纯逻辑：不读写文件，输入是已加载的语言包、白名单与保留原文登记册，
 * 输出 issues[]，每条为 { rule, locale, ns, key, value, hint }。规则（docs/i18n-手写语言包约定.md「完整性门禁」）：
 * - A 缺失：缺目录 / 多目录 / 缺文件 / 多文件 / 缺 key / 多 key；不读白名单。check-i18n-keys 也只用这一份实现；
 * - D 空值：非字符串、空串、只有空白；zh-CN 自身也查，不可豁免；
 * - B 未翻译：与 zh-CN 或 en-US 相同（按 norm 比较，skeleton 里没有字母的自动放行）；只认保留原文登记册
 *   逐条放行（i18n-keep-original.mjs）；en-US 只比 zh-CN；zh-TW / zh-HK 只报「与 zh-CN 相同且含简体字」；
 * - C 残留：全角中文标点、假名（ja-JP 除外）、扩展区汉字（ko-KR 的「」〈〉『』同样算）。
 *   基本区汉字由 check-i18n-cjk 负责，这里不重复报。
 * 简体字判定 hasSimplified(text) 由调用方注入（CLI 取自 i18n-cjk.mjs），测试用桩函数。
 */
import { PLACEHOLDER_RE } from "./i18n-shared.mjs";
import {
  I18N_ALL_LOCALES,
  I18N_BASELINE_LOCALE,
  I18N_PARITY_LOCALES,
} from "./i18n-locale-manifest.mjs";
import {
  ALLOWABLE_RULES,
  ALLOW_ISSUE,
  BASE_HAN_RE,
  allowDataIssues,
  allowSchemaIssues,
  createAllowIndex,
} from "./i18n-complete-allow.mjs";
import {
  KEEP_ORIGINAL_FILE,
  KEEP_ORIGINAL_ISSUE,
  SAME_AS_RULES,
} from "./i18n-keep-original-constants.mjs";
import { keepOriginalGate } from "./i18n-keep-original.mjs";

export const EN_US = "en-US";
export const JA_LOCALE = "ja-JP";
export const KO_LOCALE = "ko-KR";
/** 繁体中文：B 规则只报「与 zh-CN 相同且含简体字」。 */
export const TRAD_LOCALES = ["zh-TW", "zh-HK"];
/** 中文语种：不做 C 规则（与 i18n-cjk.mjs 的 CJK_LOCALES 一致）。 */
export const CHINESE_LOCALES = [I18N_BASELINE_LOCALE, ...TRAD_LOCALES];

export const RULE = Object.freeze({
  MISSING_LOCALE_DIR: "missing-locale-dir",
  EXTRA_LOCALE_DIR: "extra-locale-dir",
  MISSING_FILE: "missing-file",
  EXTRA_FILE: "extra-file",
  MISSING_KEY: "missing-key",
  EXTRA_KEY: "extra-key",
  EMPTY: "empty",
  NON_STRING: "non-string",
  ...SAME_AS_RULES,
  ...ALLOWABLE_RULES,
  ALLOW_INVALID: ALLOW_ISSUE.INVALID,
  ALLOW_STALE: ALLOW_ISSUE.STALE,
  KEEP_ORIGINAL_MISMATCH: KEEP_ORIGINAL_ISSUE.MISMATCH,
  KEEP_ORIGINAL_STALE: KEEP_ORIGINAL_ISSUE.STALE,
  KEEP_ORIGINAL_INVALID: KEEP_ORIGINAL_ISSUE.INVALID,
});
/** 汇总时的规则顺序。 */
export const RULE_ORDER = Object.freeze(Object.values(RULE));
/** keyParityReport 里「该 namespace 的 key 集合一致」的记录（不是问题）。 */
export const KEYS_OK = "keys-ok";

const WHITESPACE_RUN_RE = /\s+/gu;
const URL_RE = /\b(?:https?|wss?|file):\/\/\S+/giu;
const INLINE_CODE_RE = /`[^`]*`/gu;
const TAG_RE = /<\/?[A-Za-z][^<>]*>/gu;
const NUMBER_RE = /\p{N}+/gu;
const PUNCT_SYMBOL_RE = /[\p{P}\p{S}]+/gu;
const LETTER_RE = /\p{L}/u;
const REGEXP_SPECIAL_RE = /[.*+?^${}()|[\]\\]/g;
const TOKEN_BEFORE = "(?<![\\p{L}\\p{N}_])";
const TOKEN_AFTER = "(?![\\p{L}\\p{N}_])";
const STRIP = " ";

const FULLWIDTH_PUNCT_RE = /[\u3000-\u303F\uFF01-\uFF60\uFFE0-\uFFE6]/u;
const KANA_RE = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const HAN_RE = /\p{Script=Han}/u;
/** ko-KR 约定用 ‘…’，这几个中文括号出现即报（约定 §4、§5）。 */
export const KO_FORBIDDEN_BRACKETS = "「」〈〉『』";
export const RESIDUE_KIND = Object.freeze({
  FULLWIDTH: "全角中文标点",
  KANA: "假名",
  HAN_EXT: "扩展区汉字",
});

const KEEP_HINT = `确需保留原文才逐条登记 scripts/${KEEP_ORIGINAL_FILE}`;
const HINT = Object.freeze({
  [RULE.MISSING_LOCALE_DIR]: "语种目录缺失",
  [RULE.EXTRA_LOCALE_DIR]: "目录不在 I18N_ALL_LOCALES 中",
  [RULE.MISSING_FILE]: "zh-CN 有这个 namespace 文件，该语种没有",
  [RULE.EXTRA_FILE]: "zh-CN 没有这个 namespace 文件",
  [RULE.MISSING_KEY]: "zh-CN 有、该语种没有，需手写补齐",
  [RULE.EXTRA_KEY]: "zh-CN 没有这个 key",
  [RULE.SAME_AS_ZH_CN]: `与 zh-CN 相同，需手写该语种文案；${KEEP_HINT}`,
  [RULE.SAME_AS_EN_US]: `与 en-US 相同，需手写该语种文案；${KEEP_HINT}`,
});
const TRAD_HINT = "与 zh-CN 相同且含简体字，需按该地区用语手写";
const KO_BRACKET_HINT = `ko-KR 用 ‘…’，不用 ${KO_FORBIDDEN_BRACKETS}`;

function record(rule, locale, ns = "", key = "", value = "", hint = HINT[rule] ?? "") {
  return { rule, locale, ns, key, value, hint };
}

const isFilled = (v) => typeof v === "string" && v.trim() !== "";

function flattenInto(map, obj, prefix) {
  for (const [k, v] of Object.entries(obj ?? {})) {
    const full = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) flattenInto(map, v, full);
    else map.set(full, v);
  }
  return map;
}

/** 一个语种 `{ ns: json }` → `{ ns: Map<展平 key, 值> }`（嵌套对象按点号展平）；null 原样返回。 */
export function flattenLocale(raw) {
  if (!raw) return null;
  return Object.fromEntries(
    Object.entries(raw).map(([ns, obj]) => [ns, flattenInto(new Map(), obj, "")]),
  );
}

function flattenAll(files) {
  return Object.fromEntries(Object.entries(files ?? {}).map(([l, raw]) => [l, flattenLocale(raw)]));
}

function parityRecords(flat, localeDirs) {
  const out = [];
  const base = flat[I18N_BASELINE_LOCALE];
  if (!base) out.push(record(RULE.MISSING_LOCALE_DIR, I18N_BASELINE_LOCALE));
  for (const locale of base ? I18N_PARITY_LOCALES : []) {
    const target = flat[locale];
    if (!target) {
      out.push(record(RULE.MISSING_LOCALE_DIR, locale));
      continue;
    }
    for (const [ns, baseMap] of Object.entries(base)) {
      const map = target[ns];
      if (!map) {
        out.push(record(RULE.MISSING_FILE, locale, ns));
        continue;
      }
      const before = out.length;
      for (const key of baseMap.keys()) {
        if (!map.has(key)) out.push(record(RULE.MISSING_KEY, locale, ns, key));
      }
      for (const key of map.keys()) {
        if (!baseMap.has(key)) out.push(record(RULE.EXTRA_KEY, locale, ns, key));
      }
      if (out.length === before) out.push({ ...record(KEYS_OK, locale, ns), count: baseMap.size });
    }
    for (const ns of Object.keys(target)) {
      if (!Object.hasOwn(base, ns)) out.push(record(RULE.EXTRA_FILE, locale, ns));
    }
  }
  for (const dir of localeDirs ?? []) {
    if (!I18N_ALL_LOCALES.includes(dir)) out.push(record(RULE.EXTRA_LOCALE_DIR, dir));
  }
  return out;
}

/**
 * A 规则：以 zh-CN 为基准比对 key 集合，按 check-i18n-keys 的输出顺序给出记录
 * （含 rule = KEYS_OK 的「一致」记录）。files 为 `{ locale: { ns: json } | null }`，
 * localeDirs 为 locales 目录下实际存在的目录名（省略则不查多余目录）。
 */
export function keyParityReport({ files, localeDirs }) {
  return parityRecords(flattenAll(files), localeDirs);
}

function emptyIssues(flat) {
  const out = [];
  for (const locale of I18N_ALL_LOCALES) {
    for (const [ns, map] of Object.entries(flat[locale] ?? {})) {
      for (const [key, v] of map) {
        if (typeof v !== "string") {
          const type = v === null ? "null" : Array.isArray(v) ? "array" : typeof v;
          out.push(
            record(RULE.NON_STRING, locale, ns, key, JSON.stringify(v), `值的类型是 ${type}`),
          );
        } else if (v.trim() === "") {
          out.push(record(RULE.EMPTY, locale, ns, key, v, v === "" ? "空串" : "只有空白"));
        }
      }
    }
  }
  return out;
}

/** NFC 规范化、连续空白压成一个、去掉首尾空白。 */
export function norm(v) {
  return String(v).normalize("NFC").replace(WHITESPACE_RUN_RE, STRIP).trim();
}

const tokenReCache = new Map();
function tokenRe(token) {
  if (!tokenReCache.has(token)) {
    const body = token.replace(REGEXP_SPECIAL_RE, "\\$&");
    tokenReCache.set(token, new RegExp(`${TOKEN_BEFORE}${body}${TOKEN_AFTER}`, "gu"));
  }
  return tokenReCache.get(token);
}

/**
 * 骨架：去掉占位符、URL、反引号代码、标签、传入的 tokens（按词边界、区分大小写）、数字、标点与符号。
 * onToken(token) 在某个 token 被剥离时调用。门禁本身不传 tokens：白名单按词放行已停用。
 */
export function skeleton(v, tokens = [], onToken = () => {}) {
  let s = norm(v)
    .replace(PLACEHOLDER_RE, STRIP)
    .replace(URL_RE, STRIP)
    .replace(INLINE_CODE_RE, STRIP)
    .replace(TAG_RE, STRIP);
  for (const token of tokens) {
    const next = s.replace(tokenRe(token), STRIP);
    if (next !== s) onToken(token);
    s = next;
  }
  return s
    .replace(NUMBER_RE, STRIP)
    .replace(PUNCT_SYMBOL_RE, STRIP)
    .replace(WHITESPACE_RUN_RE, STRIP)
    .trim();
}

export const hasLetters = (text) => LETTER_RE.test(text);

/** B 规则的候选判定（不含骨架放行与保留原文登记册）：返回 same-as-zh-CN / same-as-en-US 或 null。 */
export function untranslatedRule({ locale, value, zh, en, hasSimplified }) {
  const v = norm(value);
  const sameZh = typeof zh === "string" && v === norm(zh);
  if (locale === EN_US) return sameZh ? RULE.SAME_AS_ZH_CN : null;
  if (TRAD_LOCALES.includes(locale))
    return sameZh && hasSimplified(value) ? RULE.SAME_AS_ZH_CN : null;
  if (sameZh) return RULE.SAME_AS_ZH_CN;
  return typeof en === "string" && v === norm(en) ? RULE.SAME_AS_EN_US : null;
}

function untranslatedIssues(flat, keep, hasSimplified) {
  const out = [];
  const base = flat[I18N_BASELINE_LOCALE] ?? {};
  for (const locale of I18N_PARITY_LOCALES) {
    for (const [ns, baseMap] of Object.entries(base)) {
      const map = flat[locale]?.[ns];
      for (const [key, zh] of map ? baseMap : []) {
        const value = map.get(key);
        if (!isFilled(value) || !isFilled(zh)) continue;
        const en = flat[EN_US]?.[ns]?.get(key);
        const rule = untranslatedRule({ locale, value, zh, en, hasSimplified });
        if (!rule || !hasLetters(skeleton(value)) || keep.covers(locale, ns, key, value)) continue;
        const hint = TRAD_LOCALES.includes(locale) ? TRAD_HINT : HINT[rule];
        out.push(record(rule, locale, ns, key, value, hint));
      }
    }
  }
  return out;
}

function residueKind(ch) {
  if (FULLWIDTH_PUNCT_RE.test(ch)) return RESIDUE_KIND.FULLWIDTH;
  if (KANA_RE.test(ch)) return RESIDUE_KIND.KANA;
  if (HAN_RE.test(ch) && !BASE_HAN_RE.test(ch)) return RESIDUE_KIND.HAN_EXT;
  return null;
}

/**
 * C 规则在一个值里的发现：`[{ kind, chars }]`，chars 为该类去重后的字符（按出现顺序）。
 * 中文语种与 ja-JP 返回空数组；基本区汉字不在此列（归 check-i18n-cjk）。
 */
export function residueFindings(locale, value) {
  if (CHINESE_LOCALES.includes(locale) || locale === JA_LOCALE || typeof value !== "string")
    return [];
  const found = new Map();
  for (const ch of value) {
    const kind = residueKind(ch);
    if (!kind) continue;
    if (!found.has(kind)) found.set(kind, new Set());
    found.get(kind).add(ch);
  }
  return [...found].map(([kind, chars]) => ({ kind, chars: [...chars].join("") }));
}

function residueHint(locale, findings) {
  const parts = findings.map((f) => `${f.kind}「${f.chars}」`);
  const koBracket = findings.some((f) =>
    [...f.chars].some((c) => KO_FORBIDDEN_BRACKETS.includes(c)),
  );
  if (locale === KO_LOCALE && koBracket) parts.push(KO_BRACKET_HINT);
  return parts.join("；");
}

/** 未注入时的基本区汉字判定（ja-JP 的简体专用字只有 i18n-cjk.mjs 能判，CLI 会注入）。 */
export function defaultCjkBaseResidue(locale, value) {
  return locale !== JA_LOCALE && BASE_HAN_RE.test(value);
}

function residueIssues(flat, index, cjkBaseResidue) {
  const out = [];
  const locales = I18N_ALL_LOCALES.filter((l) => !CHINESE_LOCALES.includes(l));
  for (const locale of locales) {
    for (const [ns, map] of Object.entries(flat[locale] ?? {})) {
      for (const [key, value] of map) {
        if (typeof value !== "string") continue;
        const id = `${ns}:${key}`;
        const findings = residueFindings(locale, value);
        if (findings.length === 0) {
          // check-i18n-cjk 报的基本区汉字：这里不报，只记白名单条目被用到。
          if (cjkBaseResidue(locale, value)) index.allows(RULE.CJK_RESIDUE, locale, id, value);
          continue;
        }
        if (index.allows(RULE.CJK_RESIDUE, locale, id, value)) continue;
        out.push(record(RULE.CJK_RESIDUE, locale, ns, key, value, residueHint(locale, findings)));
      }
    }
  }
  return out;
}

/**
 * 跑全部规则。files / localeDirs 同 keyParityReport；allow 是白名单文档；keepOriginal 是保留原文登记册（数组）；
 * hasSimplified(text) 必须注入；cjkBaseResidue(locale, value) 判定 check-i18n-cjk 是否会报该值。
 */
export function checkComplete(input) {
  const { files, localeDirs, allow, keepOriginal = [], hasSimplified, cjkBaseResidue } = input;
  if (typeof hasSimplified !== "function") throw new TypeError("需要注入 hasSimplified(text)");
  const baseResidue = cjkBaseResidue ?? defaultCjkBaseResidue;
  const flat = flattenAll(files);
  const index = createAllowIndex(allow);
  const keep = keepOriginalGate(keepOriginal, flat);
  return [
    ...parityRecords(flat, localeDirs).filter((r) => r.rule !== KEYS_OK),
    ...emptyIssues(flat),
    ...untranslatedIssues(flat, keep, hasSimplified),
    ...residueIssues(flat, index, baseResidue),
    ...allowSchemaIssues(allow),
    ...allowDataIssues({ index, flat }),
    ...keep.issues,
  ];
}

/** 按 RULE_ORDER 汇总：`[{ rule, total, byLocale: { locale: n } }]`（含计数为 0 的规则）。 */
export function summarizeIssues(issues) {
  return RULE_ORDER.map((rule) => {
    const byLocale = {};
    for (const i of issues) if (i.rule === rule) byLocale[i.locale] = (byLocale[i.locale] ?? 0) + 1;
    return { rule, total: Object.values(byLocale).reduce((a, b) => a + b, 0), byLocale };
  });
}
