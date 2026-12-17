/**
 * 保留原文登记册（scripts/i18n-keep-original.json）：结构校验、逐条核对与 same-as 放行判定。
 * 登记册是数组，每条 `{ locale, ns, key, value, basis, reason_category, note? }`，只放行规则 B
 * （same-as-zh-CN / same-as-en-US），且只按「locale + ns + key + 完整 value」逐条匹配：
 * ① 当前译文必须完全等于 value，被翻译或被改动都报 keep-original-mismatch；
 * ② zh-CN 已没有这个 key，或 basis 语种的当前值不再等于 value，报 keep-original-stale；
 * ③ 没登记的 same-as 照常由 i18n-complete.mjs 报出；
 * ④ 结构不合格（含缺 reason_category、取值不在枚举里）报 keep-original-invalid，该条不生效。
 * 有问题的条目一律不放行。除 loadKeepOriginal 外都是纯函数，不写任何文件。
 */
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { readJson } from "./i18n-locale-io.mjs";
import { I18N_BASELINE_LOCALE, I18N_PARITY_LOCALES } from "./i18n-locale-manifest.mjs";
import {
  KEEP_ORIGINAL_BASIS,
  KEEP_ORIGINAL_FILE,
  KEEP_ORIGINAL_ISSUE,
  KEEP_ORIGINAL_OPTIONAL_FIELDS,
  KEEP_ORIGINAL_REASON,
  KEEP_ORIGINAL_REASON_LABEL,
  KEEP_ORIGINAL_REQUIRED_FIELDS,
  KEEP_ORIGINAL_SCOPE,
} from "./i18n-keep-original-constants.mjs";

export const KEEP_ORIGINAL_PATH = join(dirname(fileURLToPath(import.meta.url)), KEEP_ORIGINAL_FILE);

const NS_RE = /^[\w-]+$/u;
const KEY_WILDCARD = "*";
const KNOWN_FIELDS = [...KEEP_ORIGINAL_REQUIRED_FIELDS, ...KEEP_ORIGINAL_OPTIONAL_FIELDS];
const BASIS_VALUES = Object.values(KEEP_ORIGINAL_BASIS);
const REASON_VALUES = Object.values(KEEP_ORIGINAL_REASON);
const REASON_CHOICES = REASON_VALUES.map((r) => `${r}（${KEEP_ORIGINAL_REASON_LABEL[r]}）`).join(
  " / ",
);

const isObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const isFilledString = (v) => typeof v === "string" && v.trim() !== "";
const show = (v) => (v === undefined ? "（不存在）" : JSON.stringify(v));
const textOr = (v, fallback = "") => (typeof v === "string" ? v : fallback);

function issue(rule, index, hint, where = {}) {
  return {
    rule,
    locale: textOr(where.locale, KEEP_ORIGINAL_SCOPE) || KEEP_ORIGINAL_SCOPE,
    ns: textOr(where.ns),
    key: textOr(where.key),
    value: textOr(where.value),
    hint: `${KEEP_ORIGINAL_FILE}${index === null ? "" : `[${index}]`} ${hint}`,
  };
}

/** 一条登记的结构问题（字符串数组，空数组表示合格）。 */
export function keepEntryProblems(e) {
  if (!isObject(e)) return ["必须是对象"];
  const problems = Object.keys(e)
    .filter((f) => !KNOWN_FIELDS.includes(f))
    .map((f) => `未知字段 ${f}`);
  if (!I18N_PARITY_LOCALES.includes(e.locale)) {
    problems.push(`locale ${show(e.locale)} 不在 I18N_PARITY_LOCALES 中`);
  }
  if (typeof e.ns !== "string" || !NS_RE.test(e.ns)) problems.push("ns 必须是 namespace 名");
  if (!isFilledString(e.key) || e.key !== e.key.trim()) {
    problems.push("key 必须是非空字符串，首尾不能有空白");
  } else if (e.key.includes(KEY_WILDCARD)) problems.push("key 不允许通配");
  if (!isFilledString(e.value)) problems.push("value 必须是非空的完整值");
  if (!BASIS_VALUES.includes(e.basis)) problems.push(`basis 只能是 ${BASIS_VALUES.join(" / ")}`);
  else if (e.basis === e.locale) problems.push("basis 不能是 locale 自己");
  if (e.reason_category === undefined) {
    problems.push(`缺少 reason_category，取值：${REASON_CHOICES}`);
  } else if (!REASON_VALUES.includes(e.reason_category)) {
    problems.push(`reason_category ${show(e.reason_category)} 不在枚举里，取值：${REASON_CHOICES}`);
  }
  if (e.note !== undefined && typeof e.note !== "string") problems.push("note 必须是字符串");
  return problems;
}

const idOf = (locale, ns, key) => JSON.stringify([locale, ns, key]);

/** 结构检查：返回 keep-original-invalid 问题与通过检查的条目（带 index）。 */
export function inspectKeepOriginal(doc) {
  const issues = [];
  const entries = [];
  if (!Array.isArray(doc)) {
    issues.push(issue(KEEP_ORIGINAL_ISSUE.INVALID, null, "顶层必须是数组"));
    return { issues, entries };
  }
  const seen = new Set();
  for (const [i, e] of doc.entries()) {
    const problems = keepEntryProblems(e);
    const id = problems.length === 0 ? idOf(e.locale, e.ns, e.key) : null;
    if (id !== null && seen.has(id)) problems.push("与前面的条目重复（locale + ns + key 相同）");
    const where = isObject(e) ? e : {};
    for (const p of problems) issues.push(issue(KEEP_ORIGINAL_ISSUE.INVALID, i, p, where));
    if (problems.length > 0) continue;
    seen.add(id);
    entries.push({ index: i, ...e });
  }
  return { issues, entries };
}

const valueAt = (flat, locale, ns, key) => flat?.[locale]?.[ns]?.get(key);

/** 一条结构合格的登记与当前语言包对照：② 过期、① 译文不一致。 */
function entryDataIssues(e, flat) {
  const { index, locale, ns, key, value, basis } = e;
  const where = { locale, ns, key, value };
  if (valueAt(flat, I18N_BASELINE_LOCALE, ns, key) === undefined) {
    const hint = "登记过期：key 在 zh-CN 中已不存在，删除这条登记";
    return [issue(KEEP_ORIGINAL_ISSUE.STALE, index, hint, where)];
  }
  const out = [];
  const base = valueAt(flat, basis, ns, key);
  if (base !== value) {
    const hint = `登记过期：basis ${basis} 当前值 ${show(base)} 与登记的 value ${show(value)} 不一致，重新逐条审过后更新或删除`;
    out.push(issue(KEEP_ORIGINAL_ISSUE.STALE, index, hint, where));
  }
  const current = valueAt(flat, locale, ns, key);
  if (current !== value) {
    const hint = `当前译文 ${show(current)} 与登记的保留原文 ${show(value)} 不一致：已改为翻译就删除这条登记，误改就恢复原文`;
    out.push(issue(KEEP_ORIGINAL_ISSUE.MISMATCH, index, hint, { ...where, value: current }));
  }
  return out;
}

/**
 * 登记册门禁：issues 为结构、过期、不一致问题；covers(locale, ns, key, value) 只对
 * 结构合格、未过期、且 value 与当前译文完全相等的条目返回 true。
 * @param {unknown} doc 登记册（数组）
 * @param {Record<string, Record<string, Map<string, unknown>> | null>} flat 展平后的全部语种
 */
export function keepOriginalGate(doc, flat) {
  const { issues, entries } = inspectKeepOriginal(doc);
  const healthy = new Map();
  for (const e of entries) {
    const problems = entryDataIssues(e, flat);
    issues.push(...problems);
    if (problems.length === 0) healthy.set(idOf(e.locale, e.ns, e.key), e.value);
  }
  return {
    issues,
    covers: (locale, ns, key, value) => healthy.get(idOf(locale, ns, key)) === value,
  };
}

export function loadKeepOriginal(path = KEEP_ORIGINAL_PATH) {
  return readJson(path);
}
