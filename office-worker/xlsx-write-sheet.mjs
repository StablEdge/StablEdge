/**
 * 工作表增删：同步 workbook.xml（sheets / definedNames / bookViews）、workbook 关系、
 * [Content_Types].xml 与工作表部件本身。工作表定位失败、名字不合法、删最后一张都抛登记码。
 */

import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";
import {
  CONTENT_TYPES_PATH,
  WORKBOOK_PATH,
  WORKBOOK_RELS_PATH,
  attr,
  escapeXmlAttr,
  workbookSheets,
} from "./xlsx-xml.mjs";
import { ZIP_PART_OPTIONS } from "./zip-options.mjs";

const WORKSHEET_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml";
const WORKSHEET_REL_TYPE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet";
const BLANK_WORKSHEET_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
  '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
  "<sheetData/></worksheet>";
/** Excel 工作表名规则：1～31 字符，不含 \ / ? * [ ] :，不以单引号开头或结尾。 */
const MAX_SHEET_NAME_LENGTH = 31;
const INVALID_SHEET_NAME_RE = /[\\/?*[\]:]/;
const QUOTE = "'";

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 读取工作簿结构；所有增删和定位都基于这一份快照，每个 op 重新读取以反映前序 op。 */
export async function loadWorkbook(zip) {
  const workbookXml = await zip.file(WORKBOOK_PATH)?.async("string");
  if (!workbookXml) throw new Error("workbook.xml not found");
  const relsXml = (await zip.file(WORKBOOK_RELS_PATH)?.async("string")) ?? "";
  return { workbookXml, relsXml, sheets: workbookSheets(workbookXml, relsXml) };
}

/** sheet_id 优先按 sheetId 匹配，其次按工作表名精确匹配；都不中抛 OFFICE_SHEET_NOT_FOUND。 */
export function findSheet(sheets, sheetId) {
  const key = String(sheetId ?? "").trim();
  const sheet = sheets.find((s) => s.sheetId === key) ?? sheets.find((s) => s.name === key);
  if (!sheet) {
    const known = sheets.map((s) => `${s.sheetId}:${s.name}`).join(", ");
    throw new OfficeWorkerError(OFFICE_WORKER_ERROR.SHEET_NOT_FOUND, `sheet not found: ${key} (existing: ${known})`);
  }
  return sheet;
}

/** 校验新表名（`sheets` 传要比对重名的那些表，改名时不含自己）；不合法抛 OFFICE_SHEET_NAME_INVALID。 */
export function validateSheetName(name, sheets) {
  const text = String(name ?? "").trim();
  const invalid =
    !text ||
    text.length > MAX_SHEET_NAME_LENGTH ||
    INVALID_SHEET_NAME_RE.test(text) ||
    text.startsWith(QUOTE) ||
    text.endsWith(QUOTE);
  if (invalid) throw new OfficeWorkerError(OFFICE_WORKER_ERROR.SHEET_NAME_INVALID, `invalid sheet name: ${name}`);
  if (sheets.some((s) => s.name.toLowerCase() === text.toLowerCase())) {
    throw new OfficeWorkerError(OFFICE_WORKER_ERROR.SHEET_NAME_INVALID, `sheet name already exists: ${text}`);
  }
  return text;
}

function nextNumber(values) {
  return values.reduce((max, value) => Math.max(max, Number(value) || 0), 0) + 1;
}

function uniqueSheetPath(zip) {
  for (let n = 1; ; n += 1) {
    const path = `xl/worksheets/sheet${n}.xml`;
    if (!zip.file(path)) return { path, target: `worksheets/sheet${n}.xml` };
  }
}

/** 追加一张空白工作表，返回 { sheetId, name }。 */
export async function addSheet(zip, rawName) {
  const { workbookXml, relsXml, sheets } = await loadWorkbook(zip);
  const name = validateSheetName(rawName, sheets);
  const sheetId = String(nextNumber(sheets.map((s) => s.sheetId)));
  const relIds = [...relsXml.matchAll(/\bId="rId(\d+)"/g)].map((m) => m[1]);
  const relId = `rId${nextNumber(relIds)}`;
  const { path, target } = uniqueSheetPath(zip);
  const sheetTag = `<sheet name="${escapeXmlAttr(name)}" sheetId="${sheetId}" r:id="${relId}"/>`;
  const nextWorkbook = /<sheets\s*\/>/.test(workbookXml)
    ? workbookXml.replace(/<sheets\s*\/>/, `<sheets>${sheetTag}</sheets>`)
    : workbookXml.replace("</sheets>", `${sheetTag}</sheets>`);
  zip.file(WORKBOOK_PATH, nextWorkbook, ZIP_PART_OPTIONS);
  const relTag = `<Relationship Id="${relId}" Type="${WORKSHEET_REL_TYPE}" Target="${target}"/>`;
  zip.file(WORKBOOK_RELS_PATH, relsXml.replace("</Relationships>", `${relTag}</Relationships>`), ZIP_PART_OPTIONS);
  const types = (await zip.file(CONTENT_TYPES_PATH)?.async("string")) ?? "";
  const override = `<Override PartName="/${path}" ContentType="${WORKSHEET_CONTENT_TYPE}"/>`;
  zip.file(CONTENT_TYPES_PATH, types.replace("</Types>", `${override}</Types>`), ZIP_PART_OPTIONS);
  zip.file(path, BLANK_WORKSHEET_XML, ZIP_PART_OPTIONS);
  return { sheetId, name };
}

/**
 * definedName@localSheetId 是 0 基位置：删掉第 k 张后，指向它的局部名一并删除，
 * 指向其后工作表的下标减一；bookViews 的 activeTab / firstSheet 越界时回到 0。
 */
function reindexWorkbook(workbookXml, removedIndex, remaining) {
  const withNames = workbookXml.replace(/<definedName\b[^>]*>[\s\S]*?<\/definedName>/g, (tag) => {
    const local = attr(tag, "localSheetId");
    if (local === "") return tag;
    const index = Number(local);
    if (index === removedIndex) return "";
    return index > removedIndex ? tag.replace(/\blocalSheetId="\d+"/, `localSheetId="${index - 1}"`) : tag;
  });
  const cleaned = withNames.replace(/<definedNames>\s*<\/definedNames>/, "");
  return cleaned.replace(/\b(activeTab|firstSheet)="(\d+)"/g, (whole, key, value) =>
    Number(value) >= remaining ? `${key}="0"` : whole,
  );
}

function relsPathOf(partPath) {
  const slash = partPath.lastIndexOf("/");
  return `${partPath.slice(0, slash)}/_rels/${partPath.slice(slash + 1)}.rels`;
}

/** 删除工作表；只剩一张时抛 OFFICE_SHEET_DELETE_LAST。返回被删工作表的 { sheetId, name }。 */
export async function deleteSheet(zip, sheetId) {
  const { workbookXml, relsXml, sheets } = await loadWorkbook(zip);
  const sheet = findSheet(sheets, sheetId);
  if (sheets.length <= 1) {
    throw new OfficeWorkerError(OFFICE_WORKER_ERROR.SHEET_DELETE_LAST, `cannot delete the only sheet: ${sheet.name}`);
  }
  const withoutSheet = workbookXml.replace(
    new RegExp(`<sheet\\b(?=[^>]*\\bsheetId="${escapeRegExp(sheet.sheetId)}")[^>]*/>`),
    "",
  );
  zip.file(WORKBOOK_PATH, reindexWorkbook(withoutSheet, sheet.index, sheets.length - 1), ZIP_PART_OPTIONS);
  if (sheet.relId) {
    const relRe = new RegExp(`<Relationship\\b(?=[^>]*\\bId="${escapeRegExp(sheet.relId)}")[^>]*/>`);
    zip.file(WORKBOOK_RELS_PATH, relsXml.replace(relRe, ""), ZIP_PART_OPTIONS);
  }
  const types = (await zip.file(CONTENT_TYPES_PATH)?.async("string")) ?? "";
  const overrideRe = new RegExp(`<Override\\b(?=[^>]*PartName="/${escapeRegExp(sheet.path)}")[^>]*/>`);
  zip.file(CONTENT_TYPES_PATH, types.replace(overrideRe, ""), ZIP_PART_OPTIONS);
  zip.remove(sheet.path);
  zip.remove(relsPathOf(sheet.path));
  return { sheetId: sheet.sheetId, name: sheet.name };
}
