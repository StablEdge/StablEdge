/**
 * xlsx_move_range 处理器（批 4，scope = parts）：剪切后粘贴 = 把源区整块搬到 dest_cell 起的位置，可跨表。
 * 规则在 xlsx-move-range.mjs（规划、公式改写、区域拆分），表内 XML 在 xlsx-op-move-sheet.mjs。
 * 先把要写的部件全部算完再写：拒绝的情况（切开合并区 / 数组公式、碰到表格、跨表带条件格式等）一个部件都不动。
 * 撤销靠 XlsxParts 的快照（注册表约定），处理器不写反向 op。
 */

import { CHART_FORMULA_TAGS, SHEET_FORMULA_TAGS, materializeSharedFormulas, rewriteDefinedNames, rewriteFormulaTexts } from "./xlsx-formula-text.mjs";
import { planMoveRange, rewriteFormulaForMove } from "./xlsx-move-range.mjs";
import {
  appendMerges,
  checkArrays,
  checkTables,
  hasNotesIn,
  moveSheetNotes,
  placeCells,
  relocateSheetAreas,
  sheetMerges,
  takeCells,
  widenDimension,
} from "./xlsx-op-move-sheet.mjs";
import { NO_LAYOUT_CHANGE, layoutChangedOf, partsMatching, readSheetXml, resolveSheet, rewritePart, sheetList } from "./xlsx-op-parts.mjs";
import { XLSX_OP_SCOPE, registerXlsxOp, requireOpField } from "./xlsx-op-registry.mjs";
import { parseSheetRows, renderSheetRows } from "./xlsx-sheet-rows.mjs";
import { WORKBOOK_PATH, attr } from "./xlsx-xml.mjs";
import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";

export const XLSX_OP_MOVE_RANGE = "xlsx_move_range";

const CHART_PART_RE = /^xl\/charts\/chart(?:Ex)?\d+\.xml$/;
const SHARED_FORMULA_RE = /<f\b[^>]*\bt="shared"/;
const CELL_FORMULA_TAGS = Object.freeze(["f"]);

function rewriter(oldHost, newHost, plan) {
  return (text) => rewriteFormulaForMove(text, oldHost, newHost, plan);
}

/** 模型里每个格的公式按 (host, host) 改写，head / tail 里的条件格式、数据验证公式一样。 */
function rewriteModelFormulas(model, host, plan) {
  const rewrite = rewriter(host, host, plan);
  for (const row of model.rows) {
    for (const cell of row.cells) cell.xml = rewriteFormulaTexts(cell.xml, CELL_FORMULA_TAGS, rewrite);
  }
  model.head = rewriteFormulaTexts(model.head, SHEET_FORMULA_TAGS, rewrite);
  model.tail = rewriteFormulaTexts(model.tail, SHEET_FORMULA_TAGS, rewrite);
}

/** 不是源表也不是目标表：只改公式；有共享公式且会被改到时先展开。 */
function rewriteOtherSheet(xml, host, plan) {
  const rewrite = rewriter(host, host, plan);
  const next = rewriteFormulaTexts(xml, SHEET_FORMULA_TAGS, rewrite);
  if (next === xml || !SHARED_FORMULA_RE.test(xml)) return next;
  const model = parseSheetRows(xml);
  materializeSharedFormulas(model);
  return rewriteFormulaTexts(renderSheetRows(model), SHEET_FORMULA_TAGS, rewrite);
}

function rewriteWorkbookParts(parts, sheets, plan) {
  rewritePart(parts, WORKBOOK_PATH, (xml) =>
    rewriteDefinedNames(xml, (text, open) => {
      const local = attr(open, "localSheetId");
      const host = local === "" ? null : (sheets[Number(local)]?.name ?? null);
      return rewriteFormulaForMove(text, host, host, plan);
    }),
  );
  for (const path of partsMatching(parts, CHART_PART_RE)) {
    rewritePart(parts, path, (xml) => rewriteFormulaTexts(xml, CHART_FORMULA_TAGS, rewriter(null, null, plan)));
  }
}

function planOf(parts, op, ctx) {
  const source = resolveSheet(parts, ctx, requireOpField(op, "sheet_id"));
  const destRef = op.dest_sheet_id ?? null;
  const dest = destRef === null ? source : resolveSheet(parts, ctx, destRef);
  const sourceXml = readSheetXml(parts, source);
  const destXml = dest.sheetId === source.sheetId ? sourceXml : readSheetXml(parts, dest);
  const plan = planMoveRange({
    sheetName: source.name,
    destSheetName: dest.name,
    source: String(requireOpField(op, "source")),
    destCell: String(requireOpField(op, "dest_cell")),
    sourceMerges: sheetMerges(sourceXml),
    destMerges: sheetMerges(destXml),
  });
  return { source, dest, sourceXml, destXml, plan, sameSheet: dest.sheetId === source.sheetId };
}

/** 执行一次搬动；返回注册表约定的 { layoutChanged, sheetsChanged }。 */
export function applyMoveRange(parts, op, ctx) {
  const { source, dest, sourceXml, destXml, plan, sameSheet } = planOf(parts, op, ctx);
  if (plan.noop) return NO_LAYOUT_CHANGE;
  checkTables(parts, source, [plan.src]);
  checkTables(parts, dest, [plan.dest]);
  if (!sameSheet && hasNotesIn(parts, source, plan.src)) {
    throw new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_UNSUPPORTED, "xlsx_move_range: moving notes to another sheet is not supported yet");
  }

  const sourceModel = parseSheetRows(sourceXml);
  const destModel = sameSheet ? sourceModel : parseSheetRows(destXml);
  materializeSharedFormulas(sourceModel);
  if (!sameSheet) materializeSharedFormulas(destModel);
  checkArrays(sourceModel, [plan.src, ...(sameSheet ? [plan.dest] : [])]);
  if (!sameSheet) checkArrays(destModel, [plan.dest]);

  // 先把源区的格拿出来、清空目标区，再改留下的格的公式，最后放入搬过来的格（它们按 (源表, 目标表) 改写）。
  const moved = takeCells(sourceModel, plan.src);
  takeCells(destModel, plan.dest);
  rewriteModelFormulas(sourceModel, source.name, plan);
  if (!sameSheet) rewriteModelFormulas(destModel, dest.name, plan);
  const movedRewrite = rewriter(source.name, dest.name, plan);
  for (const cell of moved) cell.xml = rewriteFormulaTexts(cell.xml, CELL_FORMULA_TAGS, movedRewrite);
  placeCells(destModel, moved, plan);

  const sourceAreas = relocateSheetAreas(sourceModel.tail, source.name, plan, sameSheet);
  sourceModel.tail = sourceAreas.xml;
  if (!sameSheet) {
    const destAreas = relocateSheetAreas(destModel.tail, dest.name, plan, true);
    destModel.tail = appendMerges(destAreas.xml, sourceAreas.movedMerges);
  }
  destModel.head = widenDimension(destModel.head, plan.dest);
  const noteWrites = sameSheet ? moveSheetNotes(parts, source, plan) : [];

  // ---- 以下才开始写 ----
  parts.write(source.path, renderSheetRows(sourceModel));
  if (!sameSheet) parts.write(dest.path, renderSheetRows(destModel));
  for (const [path, xml] of noteWrites) parts.write(path, xml);
  const sheets = sheetList(parts);
  for (const sheet of sheets) {
    if (sheet.sheetId === source.sheetId || sheet.sheetId === dest.sheetId) continue;
    rewritePart(parts, sheet.path, (xml) => rewriteOtherSheet(xml, sheet.name, plan));
  }
  rewriteWorkbookParts(parts, sheets, plan);
  return layoutChangedOf(source, dest);
}

registerXlsxOp({
  kind: XLSX_OP_MOVE_RANGE,
  scope: XLSX_OP_SCOPE.PARTS,
  apply: applyMoveRange,
  // 被覆盖的引用变 #REF!，公式缓存值要重算。
  recalcAfter: true,
});
