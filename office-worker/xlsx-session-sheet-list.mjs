/**
 * 工作簿的表清单（批 1，设计附录 A.1）。打开时读一次；会话里改了 workbook.xml 或关系部件（新建、改名、删表、
 * 隐藏）后，下一次读 `session.sheets` 时按覆盖表重读（见 xlsx-session-core.mjs）。前端经 query kind "sheets" 取新清单。
 * sheetId 取 workbook 里 <sheet> 的 sheetId 属性，跨改动稳定。
 */

import { WORKBOOK_PATH, WORKBOOK_RELS_PATH, attr, workbookSheets } from "./xlsx-xml.mjs";

const SHEET_VISIBILITY = Object.freeze({ hidden: "hidden", veryHidden: "veryHidden" });
const VISIBLE = "visible";

/** [{ sheetId, name, path, index, visibility }]，顺序同 workbook。 */
export function sheetList(workbookXml, relsXml) {
  const states = [...workbookXml.matchAll(/<sheet\b[^>]*>/g)].map((match) => attr(match[0], "state"));
  return workbookSheets(workbookXml, relsXml).map((sheet, index) => ({
    sheetId: String(sheet.sheetId),
    name: sheet.name,
    path: sheet.path,
    index: sheet.index,
    visibility: SHEET_VISIBILITY[states[index]] ?? VISIBLE,
  }));
}

/** readText(name) 返回部件文本（没有给 ""）。workbook.xml 读不到返回 null，调用方保留上一份清单。 */
export function readSheetList(readText) {
  const workbookXml = readText(WORKBOOK_PATH);
  if (!workbookXml) return null;
  return sheetList(workbookXml, readText(WORKBOOK_RELS_PATH));
}
