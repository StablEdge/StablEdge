/**
 * 手写完整性门禁的白名单（scripts/i18n-complete-allow.json）：结构校验、命中匹配、失效条目检测。
 * 只登记规则 C「合法含中文字符」（cjk-residue），check-i18n-complete 与 check-i18n-cjk 都读它。
 * 规则 B（same-as）不在这里登记，只能逐条登记到保留原文登记册（i18n-keep-original.mjs）；
 * 这里再出现 same-as 条目或非空 tokens（按词放行）都判 allow-invalid。缺 key、空值（A / D）不可登记。
 * 匹配口径：rule、key（ns:key）、完整 value 三者都一致，且 locales 覆盖该语种；不按子串、不通配 key。
 * 本模块除 loadCompleteAllow 外都是纯函数，不写任何文件。
 */
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { readJson } from "./i18n-locale-io.mjs";
import { I18N_BASELINE_LOCALE, I18N_PARITY_LOCALES } from "./i18n-locale-manifest.mjs";
import { KEEP_ORIGINAL_FILE, SAME_AS_RULES } from "./i18n-keep-original-constants.mjs";

export const ALLOW_FILE = "i18n-complete-allow.json";
export const COMPLETE_ALLOW_PATH = join(dirname(fileURLToPath(import.meta.url)), ALLOW_FILE);

/** 可以在本白名单登记例外的规则（只有 C 残留；B 未翻译改走保留原文登记册）。 */
export const ALLOWABLE_RULES = Object.freeze({ CJK_RESIDUE: "cjk-residue" });
/** 白名单自身的问题：结构不合格 / 条目失效。 */
export const ALLOW_ISSUE = Object.freeze({ INVALID: "allow-invalid", STALE: "allow-stale" });
/** 白名单问题在 issue.locale 里的归属标签（不属于任何语种）。 */
export const ALLOW_SCOPE = "allow";
/** `locales: ["*"]`：覆盖全部语种，只允许用于 zh-CN 与 en-US 值相同的 key。 */
export const WILDCARD_LOCALE = "*";
export const REASON_MIN_CHARS = 6;
/** check-i18n-cjk 覆盖的汉字范围（与 i18n-cjk.mjs 的 CJK_RE 相同）。 */
export const BASE_HAN_RE = /[\u3400-\u4DBF\u4E00-\u9FFF]/u;

const EN_US = "en-US";
const TOP_LEVEL_FIELDS = ["$comment", "tokens", "entries"];
const ENTRY_FIELDS = ["rule", "locales", "key", "value", "reason", "approvedBy", "date"];
const ENTRY_KEY_RE = /^[\w-]+:\S+$/u;
const KEY_WILDCARD = "*";
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/u;
const REASON_STRIP_RE = /[\s\p{P}]+/gu;
const PLACEHOLDER_REASON_RE =
  /^(?:todo|tbd|fixme|xxx|待定|待补|待确认|待填|占位|暂无|无|略|na)+$/iu;
const PLACEHOLDER_REASON_PREFIX_RE = /^(?:todo|tbd|fixme|待定|待补|待确认)/iu;

/** `ns:key` → `{ ns, key }`；没有冒号时 ns 为空。 */
export function splitId(id) {
  const text = typeof id === "string" ? id : "";
  const at = text.indexOf(":");
  return at < 0 ? { ns: "", key: text } : { ns: text.slice(0, at), key: text.slice(at + 1) };
}

function allowIssue(rule, hint, { id = "", value = "", locale = ALLOW_SCOPE } = {}) {
  return { rule, locale, ...splitId(id), value: value ?? "", hint: `${ALLOW_FILE} ${hint}` };
}

const isObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const isFilledString = (v) => typeof v === "string" && v.trim() !== "";

function unknownFields(obj, allowed) {
  return Object.keys(obj).filter((k) => !allowed.includes(k));
}

/** reason 的问题：缺失、过短（不足 REASON_MIN_CHARS 个字符）或是 TODO / 待定 这类占位词。 */
export function reasonProblem(reason) {
  if (typeof reason !== "string" || reason.trim() === "") return "缺少 reason";
  const text = reason.trim();
  if (Array.from(text).length < REASON_MIN_CHARS) return `reason 至少 ${REASON_MIN_CHARS} 个字符`;
  const bare = text.replace(REASON_STRIP_RE, "");
  if (PLACEHOLDER_REASON_RE.test(bare) || PLACEHOLDER_REASON_PREFIX_RE.test(bare)) {
    return "reason 不能是 TODO / 待定 这类占位词";
  }
  return null;
}

function localesProblems(locales) {
  if (!Array.isArray(locales) || locales.length === 0) return ["locales 必须是非空数组"];
  const problems = [];
  if (locales.includes(WILDCARD_LOCALE) && locales.length > 1) {
    problems.push(`locales 用了 "${WILDCARD_LOCALE}" 就不能再列具体语种`);
  }
  for (const l of locales) {
    if (l !== WILDCARD_LOCALE && !I18N_PARITY_LOCALES.includes(l)) {
      problems.push(`locales 里的 ${JSON.stringify(l)} 不在 I18N_PARITY_LOCALES 中`);
    }
  }
  if (new Set(locales).size !== locales.length) problems.push("locales 有重复语种");
  return problems;
}

function entryProblems(e) {
  if (!isObject(e)) return ["必须是对象"];
  const problems = unknownFields(e, ENTRY_FIELDS).map((f) => `未知字段 ${f}`);
  if (Object.values(SAME_AS_RULES).includes(e.rule)) {
    problems.push(`rule ${e.rule} 不在这里登记：保留原文逐条登记到 ${KEEP_ORIGINAL_FILE}`);
  } else if (!Object.values(ALLOWABLE_RULES).includes(e.rule)) {
    problems.push(
      `rule 只能是 ${Object.values(ALLOWABLE_RULES).join(" / ")}（缺 key、空值等 A / D 规则不可豁免）`,
    );
  }
  problems.push(...localesProblems(e.locales));
  if (typeof e.key !== "string" || !ENTRY_KEY_RE.test(e.key)) problems.push("key 必须是 ns:key");
  else if (e.key.includes(KEY_WILDCARD)) problems.push("key 不允许通配");
  if (!isFilledString(e.value)) problems.push("value 必须是非空的完整值");
  const reason = reasonProblem(e.reason);
  if (reason) problems.push(reason);
  if (!isFilledString(e.approvedBy)) problems.push("缺少 approvedBy");
  if (typeof e.date !== "string" || !DATE_RE.test(e.date) || Number.isNaN(Date.parse(e.date))) {
    problems.push("date 必须是 YYYY-MM-DD");
  }
  return problems;
}

const TOKENS_RETIRED = `已停用：same-as 不再按词放行，保留原文逐条登记到 ${KEEP_ORIGINAL_FILE}`;

const overlaps = (a, b) =>
  a.includes(WILDCARD_LOCALE) || b.includes(WILDCARD_LOCALE) || a.some((l) => b.includes(l));

/**
 * 结构检查：返回结构问题（allow-invalid）与通过检查的条目。
 * 不合格的条目不生效，对应的命中照常报出；tokens 必须是空数组，每个 token 都报 allow-invalid。
 */
export function inspectAllow(doc) {
  const issues = [];
  const entries = [];
  if (!isObject(doc)) {
    issues.push(allowIssue(ALLOW_ISSUE.INVALID, "顶层必须是对象"));
    return { issues, entries };
  }
  for (const f of unknownFields(doc, TOP_LEVEL_FIELDS)) {
    issues.push(allowIssue(ALLOW_ISSUE.INVALID, `顶层未知字段 ${f}`));
  }
  for (const field of ["tokens", "entries"]) {
    if (!Array.isArray(doc[field]))
      issues.push(allowIssue(ALLOW_ISSUE.INVALID, `${field} 必须是数组`));
  }
  for (const [i, t] of (Array.isArray(doc.tokens) ? doc.tokens : []).entries()) {
    const where = { value: isObject(t) && typeof t.token === "string" ? t.token : "" };
    issues.push(allowIssue(ALLOW_ISSUE.INVALID, `tokens[${i}] ${TOKENS_RETIRED}`, where));
  }
  for (const [i, e] of (Array.isArray(doc.entries) ? doc.entries : []).entries()) {
    const problems = entryProblems(e);
    const dup =
      problems.length === 0 &&
      entries.some(
        (x) =>
          x.rule === e.rule &&
          x.key === e.key &&
          x.value === e.value &&
          overlaps(x.locales, e.locales),
      );
    if (dup) problems.push("与前面的条目重复（rule、key、value 相同且 locales 有交集）");
    const where = { id: isObject(e) ? e.key : "", value: isObject(e) ? e.value : "" };
    for (const p of problems)
      issues.push(allowIssue(ALLOW_ISSUE.INVALID, `entries[${i}] ${p}`, where));
    if (problems.length === 0) entries.push({ index: i, ...e });
  }
  return { issues, entries };
}

export function allowSchemaIssues(doc) {
  return inspectAllow(doc).issues;
}

/** 某条规则（可选：某个语种）下通过结构检查的条目。 */
export function entriesFor(doc, rule, locale) {
  return inspectAllow(doc).entries.filter(
    (e) =>
      e.rule === rule &&
      (locale === undefined || e.locales.includes(WILDCARD_LOCALE) || e.locales.includes(locale)),
  );
}

/**
 * 给 check-i18n-cjk（i18n-cjk.mjs 的 cjkResidue / scanLocaleCjk）用的例外视图：
 * 该语种生效、且 value 含基本区汉字的 cjk-residue 条目，形状为 `{ entries: [{ key, value, reason }] }`。
 * 这样汉字例外与 C 规则例外是同一批条目，不再有第二份表。
 */
export function cjkAllowView(doc, locale) {
  const entries = entriesFor(doc, ALLOWABLE_RULES.CJK_RESIDUE, locale)
    .filter((e) => BASE_HAN_RE.test(e.value))
    .map(({ key, value, reason }) => ({ key, value, reason }));
  return { entries };
}

/** 命中索引：allows() 判定并记录哪个条目在哪个语种被用到，失效检测靠这份记录。 */
export function createAllowIndex(doc) {
  const { entries } = inspectAllow(doc);
  const byId = new Map();
  for (const e of entries) byId.set(e.key, [...(byId.get(e.key) ?? []), e]);
  const used = new Map(entries.map((e) => [e, new Set()]));
  return {
    entries,
    used,
    allows(rule, locale, id, value) {
      const hit = (byId.get(id) ?? []).find(
        (e) =>
          e.rule === rule &&
          e.value === value &&
          (e.locales.includes(WILDCARD_LOCALE) || e.locales.includes(locale)),
      );
      if (hit) used.get(hit).add(locale);
      return Boolean(hit);
    },
  };
}

function valueAt(files, id) {
  const { ns, key } = splitId(id);
  return files?.[ns]?.get(key);
}

function wildcardIssues(e, flat, zh) {
  const where = { id: e.key, value: e.value };
  if (zh !== valueAt(flat[EN_US], e.key)) {
    const hint = `entries[${e.index}] "${WILDCARD_LOCALE}" 只能用于 zh-CN 与 en-US 值相同的 key`;
    return [allowIssue(ALLOW_ISSUE.INVALID, hint, where)];
  }
  if (e.value !== zh) {
    return [
      allowIssue(ALLOW_ISSUE.STALE, `entries[${e.index}] value 与 zh-CN 当前值不一致`, where),
    ];
  }
  return [];
}

/**
 * 失效检测（在扫描完全部命中之后调用）：key 已删除、value 与当前值不一致、
 * 条目不再被任何命中使用，都报 allow-stale，防止白名单只增不减。
 * @param {{ index: ReturnType<typeof createAllowIndex>, flat: Record<string, Record<string, Map<string, unknown>> | null> }} input
 */
export function allowDataIssues({ index, flat }) {
  const issues = [];
  for (const e of index.entries) {
    const where = { id: e.key, value: e.value };
    const zh = valueAt(flat[I18N_BASELINE_LOCALE], e.key);
    if (zh === undefined) {
      issues.push(
        allowIssue(ALLOW_ISSUE.STALE, `entries[${e.index}] key 在 zh-CN 中不存在`, where),
      );
      continue;
    }
    const used = index.used.get(e);
    if (e.locales.includes(WILDCARD_LOCALE)) {
      const problems = wildcardIssues(e, flat, zh);
      issues.push(...problems);
      if (problems.length === 0 && used.size === 0) {
        issues.push(allowIssue(ALLOW_ISSUE.STALE, `entries[${e.index}] 未被任何命中使用`, where));
      }
      continue;
    }
    for (const locale of e.locales) {
      const at = { ...where, locale };
      if (valueAt(flat[locale], e.key) !== e.value) {
        issues.push(
          allowIssue(ALLOW_ISSUE.STALE, `entries[${e.index}] ${locale} 当前值与 value 不一致`, at),
        );
      } else if (!used.has(locale)) {
        issues.push(
          allowIssue(ALLOW_ISSUE.STALE, `entries[${e.index}] ${locale} 未被任何命中使用`, at),
        );
      }
    }
  }
  return issues;
}

export function loadCompleteAllow(path = COMPLETE_ALLOW_PATH) {
  return readJson(path);
}
