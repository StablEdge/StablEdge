/**
 * 选区 → office 引用（选区工具栏「复制 / 标注 / 引用到对话」共用，旧网格 Ctrl+C 也走这里）。
 * locator 用现有的 xlsx 形状（表 id + 表名 + 1 基行列），Agent 凭它找回原位置；
 * 整行 / 整列只在按行头、列头选、且确实铺满整行整列时才标成 row / column。
 */
import { buildOfficeReference } from "../../../components/Chat/chatInput";
import type { OfficeReference, OfficeReferenceLocator } from "../../../entities/chat";
import type { XlsxSelectionRange } from "../ui/xlsxGridUtils";
import { isColumnSelected, isRowSelected } from "../ui/xlsxGridUtils";

export type XlsxSelectionMode = "cell" | "row" | "column";
export type XlsxRangeLocator = Extract<OfficeReferenceLocator, { kind: "xlsx" }>;

export type XlsxRangeRefInput = {
  sheet: { sheetId: string; name: string };
  range: XlsxSelectionRange;
  mode: XlsxSelectionMode;
  /** 网格当前铺开的行数、列数：判断整行 / 整列是否铺满。 */
  totalRows: number;
  totalCols: number;
};

export function xlsxRangeLocator(input: XlsxRangeRefInput): XlsxRangeLocator {
  const { range, mode, totalRows, totalCols } = input;
  const rowSelected = mode === "row" && isRowSelected(range.minRow, range, totalCols);
  const columnSelected = mode === "column" && isColumnSelected(range.minCol, range, totalRows);
  const singleCell = range.minRow === range.maxRow && range.minCol === range.maxCol;
  return {
    kind: "xlsx",
    sheetId: input.sheet.sheetId,
    sheetName: input.sheet.name,
    mode: rowSelected ? "row" : columnSelected ? "column" : singleCell ? "cell" : "range",
    startRow: range.minRow + 1,
    startCol: range.minCol + 1,
    endRow: range.maxRow + 1,
    endCol: range.maxCol + 1,
  };
}

type XlsxRefSource = { path: string; workspaceRoot: string | null; text: string };

/** locator → office 引用（标签由引用模块按「表名 A1:B2」生成）。Canvas 侧直接给 locator。 */
export function xlsxLocatorReference(
  locator: XlsxRangeLocator,
  source: XlsxRefSource,
): OfficeReference {
  return buildOfficeReference({
    absPath: source.path,
    kind: "xlsx",
    workspaceRoot: source.workspaceRoot,
    text: source.text,
    locator,
  });
}

export function xlsxRangeReference(input: XlsxRangeRefInput & XlsxRefSource): OfficeReference {
  return xlsxLocatorReference(xlsxRangeLocator(input), input);
}
