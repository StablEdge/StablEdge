/**
 * 编辑公式时表格上的引用框和点选取区（批 4，纯函数）。切词用 formulaRefTokens.ts，插入文本用 formulaPointMode.ts。
 * 表名比较照 Excel 不分大小写；没写表名的引用指正在编辑的那张表。
 */
import type { XlsxHit } from "../ui/gridTypes";
import { XLSX_FORMULA_PREFIX, XLSX_MAX_COL_INDEX, XLSX_MAX_ROW_INDEX } from "./constants";
import { tokenizeFormulaRefs, type XlsxFormulaRefToken } from "./formulaRefTokens";
import { normalizeRange, type XlsxCellPosLike, type XlsxRangeLike } from "./rangeTypes";

function sameSheet(a: string, b: string): boolean {
  return a.toLocaleLowerCase() === b.toLocaleLowerCase();
}

/** 正在编辑的公式里，落在当前显示这张表上的引用（画同色框用）。不是公式返回空数组。 */
export function refsOnShownSheet(
  text: string,
  editingSheetName: string,
  shownSheetName: string,
): XlsxFormulaRefToken[] {
  if (!text.startsWith(XLSX_FORMULA_PREFIX)) return [];
  return tokenizeFormulaRefs(text).filter((token) =>
    sameSheet(token.sheetName ?? editingSheetName, shownSheetName),
  );
}

/** 点选插入时写不写表名：点的就是正在编辑的那张表时不写（null），否则写当前显示的表名。 */
export function pointSheetName(editingSheetName: string, shownSheetName: string): string | null {
  return sameSheet(editingSheetName, shownSheetName) ? null : shownSheetName;
}

/** 点选按下的位置：格子按格，行号 / 列号按整行 / 整列；其余区域不进点选。 */
export function pointAnchorOf(
  hit: XlsxHit,
): { pos: XlsxCellPosLike; axis: "cell" | "rows" | "cols" } | null {
  if (hit.area === "cell") return { pos: { row: hit.row, col: hit.col }, axis: "cell" };
  if (hit.area === "rowHeader") return { pos: { row: hit.row, col: 0 }, axis: "rows" };
  if (hit.area === "colHeader") return { pos: { row: 0, col: hit.col }, axis: "cols" };
  return null;
}

/** 从按下的位置拖到 to 时要插入的区间；整行 / 整列按下的只看行 / 列。 */
export function pointRange(
  anchor: XlsxCellPosLike,
  to: XlsxCellPosLike,
  axis: "cell" | "rows" | "cols",
): XlsxRangeLike {
  if (axis === "rows") {
    return normalizeRange({ r0: anchor.row, r1: to.row, c0: 0, c1: XLSX_MAX_COL_INDEX });
  }
  if (axis === "cols") {
    return normalizeRange({ r0: 0, r1: XLSX_MAX_ROW_INDEX, c0: anchor.col, c1: to.col });
  }
  return normalizeRange({ r0: anchor.row, r1: to.row, c0: anchor.col, c1: to.col });
}

/** 文本按引用切段（编辑框的彩色底字用）：普通段 colorIndex 为 null。 */
export function formulaTextSegments(text: string): { text: string; colorIndex: number | null }[] {
  if (!text.startsWith(XLSX_FORMULA_PREFIX)) return [{ text, colorIndex: null }];
  const out: { text: string; colorIndex: number | null }[] = [];
  let at = 0;
  for (const token of tokenizeFormulaRefs(text)) {
    if (token.start > at) out.push({ text: text.slice(at, token.start), colorIndex: null });
    out.push({ text: token.text, colorIndex: token.colorIndex });
    at = token.end;
  }
  if (at < text.length) out.push({ text: text.slice(at), colorIndex: null });
  return out;
}
