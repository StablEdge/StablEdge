/**
 * 保留原文登记册（scripts/i18n-keep-original.json）的常量。
 * 规则 B（same-as-zh-CN / same-as-en-US）只认这份登记册逐条放行，不按类别、不按词、不用 "*"。
 * reason_category 的取值以翻译会话逐条交来的数据为准：新增类别只在 KEEP_ORIGINAL_REASON
 * 里加一项、在 KEEP_ORIGINAL_REASON_LABEL 里补中文说明，校验与报错提示都从这里取。
 */
export const KEEP_ORIGINAL_FILE = "i18n-keep-original.json";

/** 规则 B 的两种命中；i18n-complete-allow.json 不再接受这两种 rule。 */
export const SAME_AS_RULES = Object.freeze({
  SAME_AS_ZH_CN: "same-as-zh-CN",
  SAME_AS_EN_US: "same-as-en-US",
});

/** basis：登记的 value 必须等于这个基准语种的当前值。 */
export const KEEP_ORIGINAL_BASIS = Object.freeze({ ZH_CN: "zh-CN", EN_US: "en-US" });

/** 保留原文的理由类别（reason_category）。 */
export const KEEP_ORIGINAL_REASON = Object.freeze({
  BRAND: "brand",
  PRODUCT: "product",
  CODE_LITERAL: "code-literal",
  PROTOCOL_FORMAT: "protocol-format",
  UNIT_SYMBOL: "unit-symbol",
  LANGUAGE_ENDONYM: "language-endonym",
  PROPER_NOUN: "proper-noun",
  COGNATE: "cognate",
});

export const KEEP_ORIGINAL_REASON_LABEL = Object.freeze({
  [KEEP_ORIGINAL_REASON.BRAND]: "品牌名",
  [KEEP_ORIGINAL_REASON.PRODUCT]: "产品名",
  [KEEP_ORIGINAL_REASON.CODE_LITERAL]: "代码或命令字面量",
  [KEEP_ORIGINAL_REASON.PROTOCOL_FORMAT]: "协议或格式记号",
  [KEEP_ORIGINAL_REASON.UNIT_SYMBOL]: "单位符号",
  [KEEP_ORIGINAL_REASON.LANGUAGE_ENDONYM]: "语言自称",
  [KEEP_ORIGINAL_REASON.PROPER_NOUN]: "专有名词",
  [KEEP_ORIGINAL_REASON.COGNATE]: "本族语同形（该语种正确写法与原文同形）",
});

/** 登记册自身的问题：① 译文与登记值不一致；② 登记过期；④ 结构不合格（含 reason_category）。 */
export const KEEP_ORIGINAL_ISSUE = Object.freeze({
  MISMATCH: "keep-original-mismatch",
  STALE: "keep-original-stale",
  INVALID: "keep-original-invalid",
});

/** 无法归到某个语种的登记册问题（如顶层不是数组）在 issue.locale 里的标签。 */
export const KEEP_ORIGINAL_SCOPE = "keep-original";

export const KEEP_ORIGINAL_REQUIRED_FIELDS = Object.freeze([
  "locale",
  "ns",
  "key",
  "value",
  "basis",
  "reason_category",
]);
export const KEEP_ORIGINAL_OPTIONAL_FIELDS = Object.freeze(["note"]);
