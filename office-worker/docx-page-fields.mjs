/**
 * 按所在页重算的域：页眉 / 页脚部件和正文里都识别，给域结果所在的 run 加 field，
 * 版面层按所在页算出要显示的文字。run 的 text 不动（仍是文件里存的旧值，与写入路径同口径）。
 * - 页码域 PAGE / NUMPAGES / SECTIONPAGES；
 * - DATE / TIME（带 \@ 图样时；WPS 实测按导出时刻重算），field.picture 是图样原文；
 * - STYLEREF（field.argument 是样式名原文，docx-style-refs.mjs 再解析成样式 id；带编号类开关的不标）。
 * - 锁定的域（w:fldLock）里 DATE / TIME / STYLEREF 不标，显示存的值（WPS 实测 x_tdf148052、x_fixed_date_field）；
 *   页码域没有锁定的实测样例，照旧重算。其余域（AUTHOR / FILENAME / DOCPROPERTY …）WPS 显示存的值，不标。
 * - 复杂域（w:fldChar begin … separate … end）与简单域（w:fldSimple）都认；域代码不区分大小写。
 * - 一个域的结果占多个 run 时，第一个带 field，其余带 field.continued（不显示）。
 * - 域没有结果 run（只有 begin / 代码 / end）时，field 标在 end 所在的 run 上。
 * - 套在别的域的代码里的页码域（如 IF 的条件）不是显示内容，不标。
 * 格式开关 `\* <名字>` 换成与 w:pgNumType/@w:fmt 同一套名字（WPS 实测 hf_fmt / hf_misc / hf_sw，另有 hex）：
 * - 不算 MERGEFORMAT，第一个开关说了算（`\* roman \* Upper` 是小写罗马，`\* Upper \* roman` 是十进制）；
 * - 它不是数字格式（Upper / Lower / FirstCap / Caps / CHARFORMAT / 不认识的）时按十进制，不跟节的页码格式；
 * - 没有开关或只有 MERGEFORMAT：不输出 format（PAGE 跟节的页码格式）。
 */
import { unescapeXml } from "./docx-xml.mjs";

const KINDS = Object.freeze({ PAGE: "page", NUMPAGES: "numPages", SECTIONPAGES: "sectionPages" });
/** 不分大小写的格式开关（键是小写）。 */
const FORMAT_SWITCHES = Object.freeze({
  arabic: "decimal",
  arabicdash: "numberInDash",
  chinesenum1: "chineseCounting",
  chinesenum2: "chineseLegalSimplified",
  chinesenum3: "ideographDigital",
  ordinal: "ordinal",
  hex: "hex",
  dbchar: "decimalFullWidth",
});
/** 按首字母大小写分大写 / 小写的格式开关：[首字母大写时, 首字母小写时]。 */
const CASED_SWITCHES = Object.freeze({
  roman: ["upperRoman", "lowerRoman"],
  alphabetic: ["upperLetter", "lowerLetter"],
});
const TOKEN_RE = /<w:fldChar\b[^>]*>|<w:instrText(?:\s[^>]*)?>([\s\S]*?)<\/w:instrText>|<w:t(?:\s[^>]*)?>/g;
const SIMPLE_FIELD_RE = /<w:fldSimple\b([^>]*)>[\s\S]*?<\/w:fldSimple>/g;
const LOCK_RE = /\bw:fldLock="(?:1|true|on)"/;
/** 域代码的词：开关（\@ \* \l …）、引号串（去掉引号，\x 转义成 x）、其余按空白分。 */
const CODE_TOKEN_RE = /\\[^\s"]|"((?:[^"\\]|\\.)*)"|[^\s"]+/g;
/** STYLEREF 里改成显示段落编号 / 相对位置的开关：结果不是段落文字，不标。 */
const STYLEREF_NUMBER_SWITCHES = new Set(["n", "r", "w", "s", "t", "p"]);

function switchFormat(name) {
  const lower = name.toLowerCase();
  if (Object.hasOwn(CASED_SWITCHES, lower)) return CASED_SWITCHES[lower][name[0] === lower[0] ? 1 : 0];
  return Object.hasOwn(FORMAT_SWITCHES, lower) ? FORMAT_SWITCHES[lower] : undefined;
}

function codeTokens(text) {
  return [...text.matchAll(CODE_TOKEN_RE)].map((m) =>
    m[1] !== undefined ? m[1].replace(/\\(.)/g, "$1") : m[0],
  );
}

/** DATE / TIME：取 \@ 后面的图样；没有图样时不标（缺省格式随系统区域，显示存的值）。 */
function dateField(kind, tokens) {
  const at = tokens.indexOf("\\@");
  const picture = at >= 0 ? tokens[at + 1] : undefined;
  return picture ? { kind, picture } : null;
}

/** STYLEREF 样式名 [\l]：参数是第一个不是开关（也不是 \* 的值）的词。 */
function styleRefField(tokens) {
  let argument = null;
  let fromBottom = false;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token.startsWith("\\") || token.length !== 2) {
      argument ??= token;
      continue;
    }
    const name = token[1].toLowerCase();
    if (name === "*" || name === "#" || name === "@") i += 1;
    else if (name === "l") fromBottom = true;
    else if (STYLEREF_NUMBER_SWITCHES.has(name)) return null;
  }
  if (!argument) return null;
  return fromBottom ? { kind: "styleRef", argument, fromBottom } : { kind: "styleRef", argument };
}

/** 域代码 → { kind, format? } / { kind, picture } / { kind, argument, fromBottom? }；不重算的域返回 null。 */
export function pageFieldOf(code, { locked = false } = {}) {
  const text = unescapeXml(String(code ?? "")).trim();
  const name = text.match(/^[A-Za-z]+/)?.[0].toUpperCase() ?? "";
  const kind = KINDS[name];
  if (!kind) {
    if (locked) return null;
    const tokens = codeTokens(text.slice(name.length));
    if (name === "DATE" || name === "TIME") return dateField(name.toLowerCase(), tokens);
    return name === "STYLEREF" ? styleRefField(tokens) : null;
  }
  for (const m of text.matchAll(/\\\*\s*([A-Za-z][A-Za-z0-9]*)/g)) {
    if (m[1].toLowerCase() === "mergeformat") continue;
    return { kind, format: switchFormat(m[1]) ?? "decimal" };
  }
  return { kind };
}

function simpleFields(pXml) {
  return [...pXml.matchAll(SIMPLE_FIELD_RE)].map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
    field: pageFieldOf(m[1].match(/\bw:instr="([^"]*)"/)?.[1], { locked: LOCK_RE.test(m[1]) }),
    marked: false,
  }));
}

/**
 * runMatches：段落里 `nodes(pXml, "r")` 的结果。返回与它等长的数组（没有域的位置是 undefined）；
 * 段落里没有页码域时返回 null。
 */
export function pageFieldRuns(pXml, runMatches) {
  if (!pXml.includes("<w:fld")) return null;
  const simple = simpleFields(pXml);
  const stack = [];
  const out = new Array(runMatches.length);
  let found = false;
  const mark = (index, entry) => {
    if (out[index]) return;
    out[index] = entry.marked ? { ...entry.field, continued: true } : entry.field;
    entry.marked = true;
    found = true;
  };
  /** 外层的域都已经到了结果部分：当前域的结果才是显示内容。 */
  const shown = () => stack.slice(0, -1).every((entry) => entry.result);
  runMatches.forEach((m, index) => {
    const inSimple = simple.find((entry) => m.index >= entry.start && m.index < entry.end);
    if (inSimple?.field) mark(index, inSimple);
    for (const token of m[0].matchAll(TOKEN_RE)) {
      const top = stack.at(-1);
      if (token[0].startsWith("<w:instrText")) {
        if (top && !top.result) top.code += token[1];
      } else if (token[0].startsWith("<w:t")) {
        if (top?.result && top.field && shown()) mark(index, top);
      } else if (/w:fldCharType="begin"/.test(token[0])) {
        stack.push({ code: "", result: false, field: null, marked: false, locked: LOCK_RE.test(token[0]) });
      } else if (/w:fldCharType="separate"/.test(token[0])) {
        if (top) Object.assign(top, { result: true, field: pageFieldOf(top.code, top) });
      } else if (/w:fldCharType="end"/.test(token[0]) && top) {
        if (!top.result) top.field = pageFieldOf(top.code, top);
        if (top.field && !top.marked && shown()) mark(index, top);
        stack.pop();
      }
    }
  });
  return found ? out : null;
}
