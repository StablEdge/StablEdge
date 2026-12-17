/**
 * 批 3 表格工具 op 访问工作簿部件的公共小工具。处理器只经批 2 注册表给的 XlsxParts 读写
 * （设计附录 A.7：read / write / remove / has / names / sheetPart / sheets），不碰 JSZip 也不碰会话，
 * 所以旧 applyChangeSet、会话草稿、按路径保存三处共用同一份实现。
 */

import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";
import { SHARED_STRINGS_PATH, decodeXml, tagRe } from "./xlsx-xml.mjs";

/** 处理器返回值：没有布局或表清单变化。 */
export const NO_LAYOUT_CHANGE = Object.freeze({ layoutChanged: [], sheetsChanged: false });

/** 这些表的布局变了（行列数、行高列宽、冻结、合并），前端要重取 layout。 */
export function layoutChangedOf(...sheets) {
  return { layoutChanged: [...new Set(sheets.map((sheet) => sheet.sheetId))], sheetsChanged: false };
}

/** 工作簿里的表，按 workbook.xml 的顺序（下标就是 definedName 的 localSheetId）。 */
export function sheetList(parts) {
  return parts.sheets().map((sheet, index) => ({ sheetId: String(sheet.sheetId), name: sheet.name, path: sheet.part, index }));
}

/** 按 sheetId 或表名找表；找不到时由 ctx.resolveSheetId 抛 OFFICE_SHEET_NOT_FOUND。 */
export function resolveSheet(parts, ctx, ref) {
  const sheetId = String(ctx.resolveSheetId(ref));
  const sheet = sheetList(parts).find((each) => each.sheetId === sheetId);
  if (!sheet) throw new OfficeWorkerError(OFFICE_WORKER_ERROR.SHEET_NOT_FOUND, `sheet not found: ${ref}`);
  return { ...sheet, path: parts.sheetPart(sheetId) ?? sheet.path };
}

/** 表的 XML；部件缺失按找不到表处理。 */
export function readSheetXml(parts, sheet) {
  const xml = parts.read(sheet.path);
  if (xml === null || xml === undefined) {
    throw new OfficeWorkerError(OFFICE_WORKER_ERROR.SHEET_NOT_FOUND, `sheet part missing: ${sheet.path}`);
  }
  return xml;
}

/** 读、改、有变化才写回；部件不存在时什么都不做。返回是否写了。 */
export function rewritePart(parts, name, rewrite) {
  const xml = parts.read(name);
  if (xml === null || xml === undefined) return false;
  const next = rewrite(xml);
  if (next === xml) return false;
  parts.write(name, next);
  return true;
}

/** 名字匹配正则的全部部件。 */
export function partsMatching(parts, re) {
  return parts.names().filter((name) => re.test(name));
}

/** 共享字符串表（口径同 xlsx-xml.mjs::readSharedStrings，那边是 JSZip 版）。 */
export function readSharedStringList(parts) {
  const xml = parts.read(SHARED_STRINGS_PATH);
  if (!xml) return [];
  return [...xml.matchAll(tagRe("si", "g"))].map((match) =>
    [...match[0].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((text) => decodeXml(text[1] ?? "")).join(""),
  );
}
