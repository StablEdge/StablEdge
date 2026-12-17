/**
 * 写入后的公式缓存值刷新。
 *
 * - 普通公式（`<f>` 无 t 属性）用公式引擎全簿重算，结果非空且与缓存不同才改写 `<v>` / `t`；
 *   引擎不支持的公式保留原缓存值，不清空、不改公式文本。
 * - 共享 / 数组公式不动，交给 Excel：workbook 的 calcPr 置 fullCalcOnLoad，打开时全量重算；
 *   同时删掉 calcChain.xml（引用了可能已删的格/表，Excel 会自行重建）。
 */

import { evaluateSheetFormula } from "./xlsx-formula.mjs";
import { ZIP_PART_OPTIONS } from "./zip-options.mjs";
import {
  CONTENT_TYPES_PATH,
  WORKBOOK_PATH,
  WORKBOOK_RELS_PATH,
  attr,
  cellValue,
  decodeXml,
  escapeXml,
  maxRowOf,
  readSharedStrings,
  sheetValueMap,
  tagRe,
  workbookSheets,
} from "./xlsx-xml.mjs";

const MAX_RECALC_PASSES = 8;
/** 公式太多时不在 worker 里重算（避免宿主 30 秒超时），只靠 fullCalcOnLoad 交给 Excel。 */
export const MAX_RECALC_FORMULAS = 20000;
/** 引擎结果保留 10 位小数，Excel 缓存是全精度：相对误差内视为同值，不改写。 */
const NUMERIC_TOLERANCE = 1e-9;
const CALC_CHAIN_PATH = "xl/calcChain.xml";
const ERROR_RESULTS = new Set(["#N/A", "#DIV/0!", "#VALUE!", "#NUM!", "#REF!", "#NAME?", "#NULL!"]);
const BOOLEAN_RESULTS = new Map([
  ["TRUE", "1"],
  ["FALSE", "0"],
]);
const NUMBER_RE = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const PLAIN_FORMULA_RE = /<f>([\s\S]*?)<\/f>/;
/** 引擎只能近似的函数（TEXT 不套格式、TODAY 随时间变）：保留 Excel 写的缓存值，不覆盖。 */
export const APPROXIMATE_FN_RE = /\b(TEXT|TODAY|NOW|RAND|RANDBETWEEN)\s*\(/i;

function plainFormula(cellXml) {
  const match = cellXml.match(PLAIN_FORMULA_RE);
  return match ? decodeXml(match[1]) : null;
}

/** 公式结果 → `t` 属性 + `<v>` 文本（OOXML：数值无 t，字符串 str，布尔 b，错误 e）。 */
function typedResult(result) {
  if (ERROR_RESULTS.has(result)) return { type: "e", text: result };
  if (BOOLEAN_RESULTS.has(result)) return { type: "b", text: BOOLEAN_RESULTS.get(result) };
  if (NUMBER_RE.test(result)) return { type: "", text: result };
  return { type: "str", text: result };
}

export function sameResult(cached, result) {
  if (cached === result) return true;
  if (!NUMBER_RE.test(cached) || !NUMBER_RE.test(result)) return false;
  const a = Number(cached);
  const b = Number(result);
  return Math.abs(a - b) <= NUMERIC_TOLERANCE * Math.max(1, Math.abs(a), Math.abs(b));
}

function rewriteCachedValue(cellXml, result) {
  const { type, text } = typedResult(result);
  const open = cellXml.match(/^<c\b[^>]*>/)[0];
  const withoutType = open.replace(/\st="[^"]*"/, "");
  const nextOpen = type ? withoutType.replace(/>$/, ` t="${type}">`) : withoutType;
  const body = cellXml.slice(open.length).replace(/<v(?:\s[^>]*)?>[\s\S]*?<\/v>|<v\s*\/>/, "");
  return `${nextOpen}${body.replace("</f>", `</f><v>${escapeXml(text)}</v>`)}`;
}

async function loadEntries(zip) {
  const workbookXml = (await zip.file(WORKBOOK_PATH)?.async("string")) ?? "";
  const relsXml = (await zip.file(WORKBOOK_RELS_PATH)?.async("string")) ?? "";
  const sharedStrings = await readSharedStrings(zip);
  const entries = [];
  for (const sheet of workbookSheets(workbookXml, relsXml)) {
    const xml = await zip.file(sheet.path)?.async("string");
    if (!xml) continue;
    const values = sheetValueMap(xml, sharedStrings);
    const formulas = new Map();
    for (const match of xml.matchAll(tagRe("c", "g"))) {
      const formula = plainFormula(match[0]);
      if (formula !== null) formulas.set(attr(match[0], "r").toUpperCase(), formula);
    }
    entries.push({ name: sheet.name, path: sheet.path, xml, values, formulas, maxRow: maxRowOf(values), sharedStrings });
  }
  return entries;
}

/** 不动点迭代：只用非空结果覆盖，避免不支持的公式把依赖链清成 0。 */
function recalcValues(entries) {
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  for (let pass = 0; pass < MAX_RECALC_PASSES; pass += 1) {
    let changed = false;
    for (const entry of entries) {
      for (const [ref, formula] of entry.formulas) {
        const result = evaluateSheetFormula(formula, entry, byName);
        if (result !== "" && result !== (entry.values.get(ref) ?? "")) {
          entry.values.set(ref, result);
          changed = true;
        }
      }
    }
    if (!changed) break;
  }
}

function writeBack(zip, entry) {
  let changed = false;
  const nextXml = entry.xml.replace(tagRe("c", "g"), (cellXml) => {
    const ref = attr(cellXml, "r").toUpperCase();
    const formula = entry.formulas.get(ref);
    if (formula === undefined) return cellXml;
    const cached = cellValue(cellXml, entry.sharedStrings);
    if (cached !== "" && APPROXIMATE_FN_RE.test(formula)) return cellXml;
    const result = entry.values.get(ref) ?? "";
    if (result === "" || sameResult(cached, result)) return cellXml;
    changed = true;
    return rewriteCachedValue(cellXml, result);
  });
  if (changed) zip.file(entry.path, nextXml, ZIP_PART_OPTIONS);
}

async function requestFullCalcOnLoad(zip) {
  const workbookXml = await zip.file(WORKBOOK_PATH)?.async("string");
  if (!workbookXml) return;
  const calcPr = workbookXml.match(/<calcPr\b[^>]*\/?>/)?.[0];
  let next;
  if (!calcPr) next = workbookXml.replace("</workbook>", '<calcPr fullCalcOnLoad="1"/></workbook>');
  else if (/\bfullCalcOnLoad=/.test(calcPr)) next = workbookXml.replace(calcPr, calcPr.replace(/\bfullCalcOnLoad="[^"]*"/, 'fullCalcOnLoad="1"'));
  else next = workbookXml.replace(calcPr, calcPr.replace(/^<calcPr\b/, '<calcPr fullCalcOnLoad="1"'));
  zip.file(WORKBOOK_PATH, next, ZIP_PART_OPTIONS);
}

async function dropCalcChain(zip) {
  if (!zip.file(CALC_CHAIN_PATH)) return;
  zip.remove(CALC_CHAIN_PATH);
  const rels = (await zip.file(WORKBOOK_RELS_PATH)?.async("string")) ?? "";
  zip.file(WORKBOOK_RELS_PATH, rels.replace(/<Relationship\b(?=[^>]*Target="[^"]*calcChain\.xml")[^>]*\/>/, ""), ZIP_PART_OPTIONS);
  const types = (await zip.file(CONTENT_TYPES_PATH)?.async("string")) ?? "";
  zip.file(CONTENT_TYPES_PATH, types.replace(/<Override\b(?=[^>]*PartName="\/xl\/calcChain\.xml")[^>]*\/>/, ""), ZIP_PART_OPTIONS);
}

/** 整批 op 落完后调用一次。 */
export async function refreshFormulaCache(zip) {
  const entries = await loadEntries(zip);
  const formulaCount = entries.reduce((total, entry) => total + entry.formulas.size, 0);
  if (formulaCount <= MAX_RECALC_FORMULAS) {
    recalcValues(entries);
    for (const entry of entries) writeBack(zip, entry);
  }
  await dropCalcChain(zip);
  await requestFullCalcOnLoad(zip);
}
