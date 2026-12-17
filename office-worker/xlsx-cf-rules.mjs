/**
 * 条件格式规则的解析和逐格判定（Excel Canvas 会话，0.4.5.x）。
 *
 * - parseCfRules(tailXml)：读表 XML `<sheetData>` 之后的 conditionalFormatting，按 priority 升序。
 *   行列 0 基。iconSet 和不认的类型丢掉；样式类规则没有 dxfId 也丢掉。
 * - rangeStats(rule, ctx)：需要整片值的规则（前 N 项、平均值、重复 / 唯一值、色阶、数据条）先算一次统计；
 *   不需要的给 null，算不了（区域太大、没有数值）给 undefined，调用方跳过这条规则。
 * - ruleOutcome(rule, stats, text, r, c, ctx)：一格的结果 { dxf } / { fill } / { bar } / null。
 *
 * ctx = { maxRow, maxCol, cellText(r, c), evalFormula(formula), evalShifted(rule, index, r, c) }，由
 * xlsx-session-cf.mjs 给（公式引擎读的是含草稿的当前值）。颜色、公式读取和 cellIs / 文本类比较复用
 * xlsx-conditional-format.mjs（旧编辑器 inspect 路径的同一套语义）。
 */
import {
  colorFromXml,
  compareCellIs,
  ruleFormulas,
  textRuleHit,
  truthyResult,
} from "./xlsx-conditional-format.mjs";
import { attr, columnIndex, decodeXmlOnce, tagRe } from "./xlsx-xml.mjs";

export const CF_KIND = Object.freeze({ STYLE: "style", SCALE: "scale", BAR: "bar" });

const TEXT_TYPES = new Set(["containsText", "notContainsText", "beginsWith", "endsWith", "containsBlanks", "notContainsBlanks"]);
/** 要先看整片值的样式类规则。 */
const RANGE_TYPES = new Set(["top10", "aboveAverage", "duplicateValues", "uniqueValues"]);
const STYLE_TYPES = new Set([...TEXT_TYPES, ...RANGE_TYPES, "cellIs", "expression", "containsErrors", "notContainsErrors"]);
const ERROR_TEXT_RE = /^#(NULL!|DIV\/0!|VALUE!|REF!|NAME\?|NUM!|N\/A|GETTING_DATA|SPILL!|CALC!)$/;
const SQREF_RE = /^\$?([A-Z]{1,3})\$?(\d+)(?::\$?([A-Z]{1,3})\$?(\d+))?$/;
const TRUE_VALUES = new Set(["1", "true"]);
/** 统计时最多看这么多格（整列的规则只看到数据末行，仍超出就不显示这条规则）。 */
const MAX_STATS_CELLS = 200000;
const PERCENT = 100;
/** Excel 数据条默认最短 10%、最长 90%。 */
const DEFAULT_BAR_MIN_LENGTH = 10;
const DEFAULT_BAR_MAX_LENGTH = 90;
/** Excel 数据条没写颜色时的默认蓝。 */
const DEFAULT_BAR_COLOR = "#638EC6";
const DEFAULT_TOP_RANK = 10;
const HEX_RADIX = 16;
const CHANNEL_MAX = 255;

const flag = (xml, name, fallback) => {
  const value = attr(xml, name);
  return value === "" ? fallback : TRUE_VALUES.has(value);
};
const numberAttr = (xml, name, fallback) => {
  const value = Number(attr(xml, name));
  return attr(xml, name) !== "" && Number.isFinite(value) ? value : fallback;
};

/** 文本 → 数值；空、非数值给 null。 */
export function toNumber(text) {
  if (typeof text !== "string" || text.trim() === "") return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

/** "A1:B3 D5" → [{ r0, r1, c0, c1 }]（0 基、闭区间）。 */
export function parseSqref(sqref) {
  const boxes = [];
  for (const part of String(sqref ?? "").trim().split(/\s+/)) {
    const match = part.toUpperCase().match(SQREF_RE);
    if (!match) continue;
    const [, c1, r1, c2, r2] = match;
    const ca = columnIndex(c1);
    const cb = columnIndex(c2 ?? c1);
    const ra = Number(r1) - 1;
    const rb = Number(r2 ?? r1) - 1;
    boxes.push({ r0: Math.min(ra, rb), r1: Math.max(ra, rb), c0: Math.min(ca, cb), c1: Math.max(ca, cb) });
  }
  return boxes;
}

function cfvoList(xml) {
  return [...xml.matchAll(/<cfvo\b[^>]*\/?>/g)].map((match) => ({
    type: attr(match[0], "type"),
    val: decodeXmlOnce(attr(match[0], "val")),
  }));
}

function parseRule(xml, boxes) {
  const open = xml.match(/^<cfRule\b[^>]*>/)?.[0] ?? xml;
  const type = attr(open, "type");
  const base = {
    boxes,
    type,
    priority: numberAttr(open, "priority", Number.MAX_SAFE_INTEGER),
    stopIfTrue: flag(open, "stopIfTrue", false),
    anchor: { r: boxes[0].r0, c: boxes[0].c0 },
  };
  if (type === "colorScale") {
    const cfvos = cfvoList(xml);
    const colors = [...xml.matchAll(/<color\b[^>]*\/?>/g)].map((match) => colorFromXml(match[0]));
    if (colors.length < 2 || colors.length !== cfvos.length || colors.some((color) => !color)) return null;
    return { ...base, kind: CF_KIND.SCALE, cfvos, colors };
  }
  if (type === "dataBar") {
    const bar = xml.match(/<dataBar\b[^>]*>/)?.[0] ?? "";
    const cfvos = cfvoList(xml);
    return {
      ...base,
      kind: CF_KIND.BAR,
      cfvos: cfvos.length >= 2 ? cfvos.slice(0, 2) : [{ type: "min", val: "" }, { type: "max", val: "" }],
      color: colorFromXml(xml.match(/<color\b[^>]*\/?>/)?.[0] ?? "") ?? DEFAULT_BAR_COLOR,
      minLength: numberAttr(bar, "minLength", DEFAULT_BAR_MIN_LENGTH),
      maxLength: numberAttr(bar, "maxLength", DEFAULT_BAR_MAX_LENGTH),
    };
  }
  if (!STYLE_TYPES.has(type) || attr(open, "dxfId") === "") return null;
  return {
    ...base,
    kind: CF_KIND.STYLE,
    dxf: Number(attr(open, "dxfId")),
    operator: attr(open, "operator"),
    text: decodeXmlOnce(attr(open, "text")),
    formulas: ruleFormulas(xml),
    rank: numberAttr(open, "rank", DEFAULT_TOP_RANK),
    percent: flag(open, "percent", false),
    bottom: flag(open, "bottom", false),
    above: flag(open, "aboveAverage", true),
    equal: flag(open, "equalAverage", false),
    stdDev: numberAttr(open, "stdDev", 0),
  };
}

/** 表 XML `<sheetData>` 之后那段里的规则，按 priority 升序。 */
export function parseCfRules(tailXml) {
  const rules = [];
  for (const block of String(tailXml ?? "").matchAll(tagRe("conditionalFormatting", "g"))) {
    const open = block[0].match(/^<conditionalFormatting\b[^>]*>/)?.[0] ?? block[0];
    const boxes = parseSqref(attr(open, "sqref"));
    if (boxes.length === 0) continue;
    for (const match of block[0].matchAll(tagRe("cfRule", "g"))) {
      const rule = parseRule(match[0], boxes);
      if (rule) rules.push(rule);
    }
  }
  return rules.sort((a, b) => a.priority - b.priority);
}

function needsStats(rule) {
  return rule.kind !== CF_KIND.STYLE || RANGE_TYPES.has(rule.type);
}

/** 规则区域里（截到数据末行 / 末列）的数值（升序）和文本计数；超过上限给 null。 */
function collectRange(rule, ctx) {
  const numbers = [];
  const texts = new Map();
  let visited = 0;
  for (const box of rule.boxes) {
    const r1 = Math.min(box.r1, ctx.maxRow);
    const c1 = Math.min(box.c1, ctx.maxCol);
    for (let r = box.r0; r <= r1; r += 1) {
      for (let c = box.c0; c <= c1; c += 1) {
        visited += 1;
        if (visited > MAX_STATS_CELLS) return null;
        const text = ctx.cellText(r, c);
        if (text.trim() === "") continue;
        const n = toNumber(text);
        if (n !== null) numbers.push(n);
        const key = text.toLowerCase();
        texts.set(key, (texts.get(key) ?? 0) + 1);
      }
    }
  }
  return { numbers: numbers.sort((a, b) => a - b), texts };
}

/** PERCENTILE.INC（sorted 升序、非空）。 */
function percentile(sorted, p) {
  const at = (sorted.length - 1) * Math.min(1, Math.max(0, p));
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
}

function cfvoValue(cfvo, sorted, ctx) {
  const min = sorted[0];
  const max = sorted[sorted.length - 1];
  const val = toNumber(cfvo.val) ?? toNumber(cfvo.val ? ctx.evalFormula(cfvo.val) : "");
  switch (cfvo.type) {
    case "min":
    case "autoMin":
      return min;
    case "max":
    case "autoMax":
      return max;
    case "percent":
      return val === null ? null : min + ((max - min) * val) / PERCENT;
    case "percentile":
      return val === null ? null : percentile(sorted, val / PERCENT);
    default:
      return val;
  }
}

/** 统计结果：不需要统计给 null，算不出给 undefined。 */
export function rangeStats(rule, ctx) {
  if (!needsStats(rule)) return null;
  const range = collectRange(rule, ctx);
  if (!range) return undefined;
  const { numbers, texts } = range;
  if (rule.type === "duplicateValues" || rule.type === "uniqueValues") return { texts };
  if (numbers.length === 0) return undefined;
  if (rule.kind !== CF_KIND.STYLE) {
    const stops = rule.cfvos.map((cfvo) => cfvoValue(cfvo, numbers, ctx));
    return stops.some((stop) => stop === null) ? undefined : { stops };
  }
  if (rule.type === "top10") {
    const n = numbers.length;
    const k = Math.min(n, Math.max(1, rule.percent ? Math.floor((n * rule.rank) / PERCENT) : rule.rank));
    return { threshold: rule.bottom ? numbers[k - 1] : numbers[n - k] };
  }
  const mean = numbers.reduce((sum, n) => sum + n, 0) / numbers.length;
  const variance = numbers.reduce((sum, n) => sum + (n - mean) ** 2, 0) / numbers.length;
  return { mean, sd: Math.sqrt(variance) };
}

function aboveAverageHit(rule, stats, n) {
  const shift = rule.stdDev * stats.sd;
  const limit = rule.above ? stats.mean + shift : stats.mean - shift;
  if (rule.above) return rule.equal ? n >= limit : n > limit;
  return rule.equal ? n <= limit : n < limit;
}

function styleHit(rule, stats, text, r, c, ctx) {
  const type = rule.type;
  if (type === "expression") return truthyResult(ctx.evalShifted(rule, 0, r, c));
  if (type === "cellIs") {
    const targets = rule.formulas.map((formula, index) => ctx.evalShifted(rule, index, r, c) || formula);
    return compareCellIs(text, rule.operator, targets);
  }
  if (TEXT_TYPES.has(type)) return textRuleHit(text, type, rule.text);
  if (type === "containsErrors") return ERROR_TEXT_RE.test(text.trim());
  if (type === "notContainsErrors") return !ERROR_TEXT_RE.test(text.trim());
  if (type === "duplicateValues" || type === "uniqueValues") {
    if (text.trim() === "") return false;
    const count = stats.texts.get(text.toLowerCase()) ?? 0;
    return type === "duplicateValues" ? count > 1 : count === 1;
  }
  const n = toNumber(text);
  if (n === null) return false;
  if (type === "top10") return rule.bottom ? n <= stats.threshold : n >= stats.threshold;
  return aboveAverageHit(rule, stats, n);
}

function channel(hex, index) {
  return Number.parseInt(hex.slice(1 + index * 2, 3 + index * 2), HEX_RADIX);
}

function mixColor(from, to, t) {
  const parts = [0, 1, 2].map((i) => {
    const value = Math.round(channel(from, i) + (channel(to, i) - channel(from, i)) * t);
    return Math.min(CHANNEL_MAX, Math.max(0, value)).toString(HEX_RADIX).padStart(2, "0");
  });
  return `#${parts.join("").toUpperCase()}`;
}

function scaleColor(rule, stops, n) {
  const last = stops.length - 1;
  if (n <= stops[0]) return rule.colors[0];
  if (n >= stops[last]) return rule.colors[last];
  for (let i = 0; i < last; i += 1) {
    if (n > stops[i + 1]) continue;
    const span = stops[i + 1] - stops[i];
    return mixColor(rule.colors[i], rule.colors[i + 1], span === 0 ? 0 : (n - stops[i]) / span);
  }
  return rule.colors[last];
}

function barRatio(rule, stops, n) {
  const [lo, hi] = stops;
  const raw = hi === lo ? 1 : Math.min(1, Math.max(0, (n - lo) / (hi - lo)));
  return (rule.minLength + (rule.maxLength - rule.minLength) * raw) / PERCENT;
}

/** 一格的结果：{ dxf } / { fill } / { bar: { ratio, color } } / null。 */
export function ruleOutcome(rule, stats, text, r, c, ctx) {
  if (rule.kind === CF_KIND.STYLE) return styleHit(rule, stats, text, r, c, ctx) ? { dxf: rule.dxf } : null;
  const n = toNumber(text);
  if (n === null) return null;
  if (rule.kind === CF_KIND.SCALE) return { fill: scaleColor(rule, stats.stops, n) };
  return { bar: { ratio: barRatio(rule, stats.stops, n), color: rule.color } };
}
