/**
 * xlsx_insert_rows / xlsx_delete_rows / xlsx_insert_cols / xlsx_delete_cols。
 *
 * 一个 op 改到的地方：被改表的单元格与表内结构（xlsx-op-structure-sheet.mjs）、挂着的绘图 / 批注 /
 * 表格（xlsx-op-structure-parts.mjs）、全簿所有指向被改表的公式（含条件格式、数据验证、定义名称、
 * 图表系列、数据透视缓存源）。平移规则只在 xlsx-ref-shift.mjs。
 */

import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";
import { CHART_FORMULA_TAGS, SHEET_FORMULA_TAGS, materializeSharedFormulas, rewriteDefinedNames, rewriteFormulaTexts } from "./xlsx-formula-text.mjs";
import { layoutChangedOf, partsMatching, readSheetXml, resolveSheet, rewritePart, sheetList } from "./xlsx-op-parts.mjs";
import { shiftSheetParts } from "./xlsx-op-structure-parts.mjs";
import { shiftTargetSheetXml } from "./xlsx-op-structure-sheet.mjs";
import { MAX_COL, MAX_ROW, REF_AXIS, REF_CHANGE, shiftFormulaForChange, shiftRangeText } from "./xlsx-ref-shift.mjs";
import { parseColumn, parseSheetRows, renderSheetRows, setOpenAttr } from "./xlsx-sheet-rows.mjs";
import { WORKBOOK_PATH, attr, decodeXml } from "./xlsx-xml.mjs";

const CHART_PART_RE = /^xl\/charts\/chart(?:Ex)?\d+\.xml$/;
const PIVOT_CACHE_RE = /^xl\/pivotCache\/pivotCacheDefinition\d+\.xml$/;
const SHARED_FORMULA_RE = /<f\b[^>]*\bt="shared"/;

function positiveInt(op, field, max) {
  const value = Number(op?.[field]);
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, `${op?.kind ?? "op"} ${field} must be an integer in 1..${max}`);
  }
  return value;
}

/** op → 结构变化描述（见 xlsx-ref-shift.mjs）。 */
export function changeFromOp(op, sheetName, axis, mode) {
  const max = axis === REF_AXIS.ROW ? MAX_ROW : MAX_COL;
  const start = axis === REF_AXIS.ROW ? positiveInt(op, "start_row", max) : parseColumn(op?.start_col, max);
  const count = positiveInt(op, "count", max);
  if (mode === REF_CHANGE.DELETE && start + count - 1 > max) {
    throw new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, `${op.kind} goes past the end of the sheet`);
  }
  return { sheet: sheetName, axis, mode, start, count };
}

/** 非被改表：只改公式里带前缀指向被改表的引用；有共享公式且会被改到时先展开。 */
function shiftOtherSheetXml(xml, hostName, change) {
  const shift = (text) => shiftFormulaForChange(text, hostName, change);
  const shifted = rewriteFormulaTexts(xml, SHEET_FORMULA_TAGS, shift);
  if (shifted === xml || !SHARED_FORMULA_RE.test(xml)) return shifted;
  const model = parseSheetRows(xml);
  materializeSharedFormulas(model);
  return rewriteFormulaTexts(renderSheetRows(model), SHEET_FORMULA_TAGS, shift);
}

function shiftWorkbookParts(parts, sheets, change) {
  rewritePart(parts, WORKBOOK_PATH, (xml) =>
    rewriteDefinedNames(xml, (text, open) => {
      const local = attr(open, "localSheetId");
      const host = local === "" ? null : (sheets[Number(local)]?.name ?? null);
      return shiftFormulaForChange(text, host, change);
    }),
  );
  for (const path of partsMatching(parts, CHART_PART_RE)) {
    rewritePart(parts, path, (xml) => rewriteFormulaTexts(xml, CHART_FORMULA_TAGS, (text) => shiftFormulaForChange(text, null, change)));
  }
  for (const path of partsMatching(parts, PIVOT_CACHE_RE)) {
    rewritePart(parts, path, (xml) =>
      xml.replace(/<worksheetSource\b[^>]*\/>/, (tag) => {
        if (decodeXml(attr(tag, "sheet")).toLowerCase() !== change.sheet.toLowerCase() || !attr(tag, "ref")) return tag;
        const ref = shiftRangeText(attr(tag, "ref"), change);
        return ref ? setOpenAttr(tag, "ref", ref) : tag;
      }),
    );
  }
}

/** 执行一个插删行列 op（注册表处理器，scope = "parts"）。先算完被改表再写，表格切割等拒绝情况在写任何部件之前抛出。 */
export function applyStructureOp(parts, op, ctx, axis, mode) {
  const sheets = sheetList(parts);
  const target = resolveSheet(parts, ctx, op?.sheet_id);
  const change = changeFromOp(op, target.name, axis, mode);
  const targetXml = rewriteFormulaTexts(shiftTargetSheetXml(readSheetXml(parts, target), change), SHEET_FORMULA_TAGS, (text) =>
    shiftFormulaForChange(text, target.name, change),
  );
  shiftSheetParts(parts, target.path, change);
  parts.write(target.path, targetXml);
  for (const sheet of sheets) {
    if (sheet.sheetId !== target.sheetId) rewritePart(parts, sheet.path, (xml) => shiftOtherSheetXml(xml, sheet.name, change));
  }
  shiftWorkbookParts(parts, sheets, change);
  return layoutChangedOf(target);
}
