/**
 * XLSX 读写共用的 OOXML 字符串工具：转义、属性、元素匹配、单元格地址、工作簿 → 工作表映射、
 * 共享字符串与单元格值。inspect（xlsx.mjs）与写入（xlsx-write*.mjs）共用，避免两套解析口径。
 */

export const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export const WORKBOOK_PATH = "xl/workbook.xml";
export const WORKBOOK_RELS_PATH = "xl/_rels/workbook.xml.rels";
export const SHARED_STRINGS_PATH = "xl/sharedStrings.xml";
export const CONTENT_TYPES_PATH = "[Content_Types].xml";
const FALLBACK_SHEET_NAME = "Sheet";
const XML_DECODE_PASSES = 2;
const ALPHABET_BASE = 26;
const CHAR_CODE_BEFORE_A = 64;
const CHAR_CODE_A = 65;

export function toBuffer(base64) {
  return Buffer.from(String(base64), "base64");
}

export function escapeXml(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export function escapeXmlAttr(value) {
  return escapeXml(value).replaceAll('"', "&quot;");
}

/** 单遍实体解码；图表与条件格式按单遍口径读取，inspect / 写入的 decodeXml 再套多遍。 */
export function decodeXmlOnce(value) {
  return String(value)
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number.parseInt(code, 10)));
}

export function decodeXml(value) {
  let decoded = String(value);
  for (let i = 0; i < XML_DECODE_PASSES; i += 1) decoded = decodeXmlOnce(decoded);
  return decoded;
}

export function attr(xml, name) {
  return xml.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1] ?? "";
}

/**
 * 匹配单个 XML 元素（自闭合或含子内容）。
 *
 * 不能写成 `<tag\b[^>]*(?:\/>|>[\s\S]*?<\/tag>)`：`[^>]*` 贪婪吃掉自闭合
 * 标签的 `/` 后，`>[\s\S]*?</tag>` 分支会先于回溯命中，把自闭合标签和它
 * 后面的兄弟元素吞成一个匹配（实测 13 个 cellXfs 只剩 11 个且索引错位）。
 * 自闭合分支放前面且 `[^>]*` 不跨 `>`，保证匹配不越界。
 */
export function tagRe(tag, flags) {
  return new RegExp(`<${tag}\\b[^>]*/>|<${tag}\\b[^>]*>[\\s\\S]*?</${tag}>`, flags);
}

export function replaceAt(source, index, oldText, newText) {
  return `${source.slice(0, index)}${newText}${source.slice(index + oldText.length)}`;
}

export function columnIndex(label) {
  let value = 0;
  for (const ch of label.toUpperCase()) value = value * ALPHABET_BASE + (ch.charCodeAt(0) - CHAR_CODE_BEFORE_A);
  return value - 1;
}

export function columnLabel(index) {
  let n = index + 1;
  let label = "";
  while (n > 0) {
    const rem = (n - 1) % ALPHABET_BASE;
    label = String.fromCharCode(CHAR_CODE_A + rem) + label;
    n = Math.floor((n - 1) / ALPHABET_BASE);
  }
  return label;
}

export function splitCellRef(ref) {
  const match = String(ref).toUpperCase().match(/^([A-Z]+)([1-9]\d*)$/);
  return match ? { col: columnIndex(match[1]), row: Number(match[2]) } : null;
}

export function compareRefs(a, b) {
  const left = splitCellRef(a);
  const right = splitCellRef(b);
  if (!left || !right) return String(a).localeCompare(String(b));
  return left.row - right.row || left.col - right.col;
}

function normalizeTarget(target) {
  const raw = String(target || "");
  if (raw.startsWith("/")) return raw.slice(1);
  return raw.startsWith("xl/") ? raw : `xl/${raw}`;
}

/** workbook.xml 的 `<sheet>` 顺序即工作表顺序；`index` 是 0 基位置（definedName@localSheetId 用）。 */
export function workbookSheets(workbookXml, relsXml) {
  const rels = new Map();
  for (const match of relsXml.matchAll(/<Relationship\b[^>]*>/g)) {
    rels.set(attr(match[0], "Id"), normalizeTarget(attr(match[0], "Target")));
  }
  return [...workbookXml.matchAll(/<sheet\b[^>]*>/g)].map((match, index) => {
    const xml = match[0];
    const relId = attr(xml, "r:id");
    return {
      index,
      relId,
      sheetId: attr(xml, "sheetId") || String(index + 1),
      name: decodeXml(attr(xml, "name") || `${FALLBACK_SHEET_NAME}${index + 1}`),
      path: rels.get(relId) || `xl/worksheets/sheet${index + 1}.xml`,
    };
  });
}

export async function readSharedStrings(zip) {
  const xml = await zip.file(SHARED_STRINGS_PATH)?.async("string");
  if (!xml) return [];
  return [...xml.matchAll(tagRe("si", "g"))].map((match) =>
    [...match[0].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((text) => decodeXml(text[1] ?? "")).join(""),
  );
}

/**
 * 共享串表 XML → 字符串数组（会话按需读用，同步）。注音 `<rPh>` 里的假名不算正文，先去掉；
 * 旧的 readSharedStrings 不动（inspect 口径保持不变）。
 */
export function parseSharedStringsXml(xml) {
  return [...xml.matchAll(tagRe("si", "g"))].map((match) =>
    [...match[0].replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)]
      .map((text) => decodeXml(text[1] ?? ""))
      .join(""),
  );
}

export function cellValue(cellXml, sharedStrings) {
  const type = attr(cellXml, "t");
  if (type === "inlineStr") {
    return [...cellXml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((match) => decodeXml(match[1] ?? "")).join("");
  }
  const raw = cellXml.match(/<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/)?.[1] ?? "";
  if (type === "s") return sharedStrings[Number(raw)] ?? "";
  if (type === "b") return raw === "1" ? "TRUE" : "FALSE";
  return decodeXml(raw);
}

export function cellFormula(cellXml) {
  const formula = cellXml.match(/<f(?:\s[^>]*)?>([\s\S]*?)<\/f>/)?.[1];
  return formula ? decodeXml(formula) : null;
}

export function sheetValueMap(xml, sharedStrings) {
  const values = new Map();
  for (const match of xml.matchAll(tagRe("c", "g"))) {
    const ref = attr(match[0], "r").toUpperCase();
    if (splitCellRef(ref)) values.set(ref, cellValue(match[0], sharedStrings));
  }
  return values;
}

export function sheetFormulaMap(xml) {
  const formulas = new Map();
  for (const match of xml.matchAll(tagRe("c", "g"))) {
    const ref = attr(match[0], "r").toUpperCase();
    const formula = cellFormula(match[0]);
    if (formula && splitCellRef(ref)) formulas.set(ref, formula);
  }
  return formulas;
}

export function maxRowOf(values) {
  let maxRow = 0;
  for (const key of values.keys()) maxRow = Math.max(maxRow, splitCellRef(key)?.row ?? 0);
  return maxRow;
}
