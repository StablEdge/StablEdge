/**
 * xlsx_rename_sheet：改 workbook.xml 里的表名，并把全簿引用旧名的地方一起改掉——
 * 各表公式（含条件格式、数据验证、x14 扩展、表格计算列）、定义名称、图表系列、
 * 超链接的工作簿内跳转（location）、数据透视缓存源、docProps/app.xml 的表名清单。
 */

import { CHART_FORMULA_TAGS, SHEET_FORMULA_TAGS, rewriteDefinedNames, rewriteFormulaTexts } from "./xlsx-formula-text.mjs";
import { NO_LAYOUT_CHANGE, partsMatching, resolveSheet, rewritePart, sheetList } from "./xlsx-op-parts.mjs";
import { renameSheetInFormula } from "./xlsx-ref-shift.mjs";
import { setOpenAttr } from "./xlsx-sheet-rows.mjs";
import { validateSheetName } from "./xlsx-write-sheet.mjs";
import { WORKBOOK_PATH, attr, decodeXml, escapeXml, escapeXmlAttr } from "./xlsx-xml.mjs";

const APP_PROPS_PATH = "docProps/app.xml";
const CHART_PART_RE = /^xl\/charts\/chart(?:Ex)?\d+\.xml$/;
const PIVOT_CACHE_RE = /^xl\/pivotCache\/pivotCacheDefinition\d+\.xml$/;

function renameInSheetXml(xml, oldName, newName) {
  const formulas = rewriteFormulaTexts(xml, SHEET_FORMULA_TAGS, (text) => renameSheetInFormula(text, oldName, newName));
  return formulas.replace(/<hyperlink\b[^>]*\blocation="[^"]*"[^>]*\/>/g, (tag) => {
    const location = decodeXml(attr(tag, "location"));
    const next = renameSheetInFormula(location, oldName, newName);
    return next === location ? tag : setOpenAttr(tag, "location", escapeXmlAttr(next));
  });
}

function renameWorkbookXml(xml, sheet, newName) {
  const sheetTagRe = new RegExp(`<sheet\\b(?=[^>]*\\bsheetId="${sheet.sheetId}")[^>]*/>`);
  const renamed = xml.replace(sheetTagRe, (tag) => setOpenAttr(tag, "name", escapeXmlAttr(newName)));
  return rewriteDefinedNames(renamed, (text) => renameSheetInFormula(text, sheet.name, newName));
}

/** docProps/app.xml 的 TitlesOfParts 里逐字列着表名；不改的话 Excel 不报错，但文件属性里是旧名。 */
function renameAppProps(xml, oldName, newName) {
  const titles = xml.match(/<TitlesOfParts>[\s\S]*?<\/TitlesOfParts>/)?.[0];
  if (!titles) return xml;
  const next = titles.replace(/<vt:lpstr>([\s\S]*?)<\/vt:lpstr>/g, (whole, text) =>
    decodeXml(text) === oldName ? `<vt:lpstr>${escapeXml(newName)}</vt:lpstr>` : whole,
  );
  return xml.replace(titles, next);
}

/** 执行 xlsx_rename_sheet（注册表处理器，scope = "parts"）；新名与旧名只差大小写也允许。 */
export function renameSheet(parts, op, ctx) {
  const sheets = sheetList(parts);
  const sheet = resolveSheet(parts, ctx, op?.sheet_id);
  const newName = validateSheetName(op?.new_name, sheets.filter((s) => s.sheetId !== sheet.sheetId));
  if (newName === sheet.name) return NO_LAYOUT_CHANGE;
  rewritePart(parts, WORKBOOK_PATH, (xml) => renameWorkbookXml(xml, sheet, newName));
  for (const each of sheets) rewritePart(parts, each.path, (xml) => renameInSheetXml(xml, sheet.name, newName));
  for (const path of partsMatching(parts, CHART_PART_RE)) {
    rewritePart(parts, path, (xml) =>
      rewriteFormulaTexts(xml, CHART_FORMULA_TAGS, (text) => renameSheetInFormula(text, sheet.name, newName)),
    );
  }
  for (const path of partsMatching(parts, PIVOT_CACHE_RE)) {
    rewritePart(parts, path, (xml) =>
      xml.replace(/<worksheetSource\b[^>]*\/>/, (tag) =>
        decodeXml(attr(tag, "sheet")).toLowerCase() === sheet.name.toLowerCase()
          ? setOpenAttr(tag, "sheet", escapeXmlAttr(newName))
          : tag,
      ),
    );
  }
  rewritePart(parts, APP_PROPS_PATH, (xml) => renameAppProps(xml, sheet.name, newName));
  return { layoutChanged: [], sheetsChanged: true };
}
