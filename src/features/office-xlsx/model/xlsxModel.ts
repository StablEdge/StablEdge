import { XLSX_DOC_KIND } from "../constants";

export interface XlsxCell {
  ref: string;
  value: string;
  formula?: string | null;
  style?: XlsxCellStyle | null;
}

export interface XlsxCellStyle {
  numberFormat?: string | null;
  wrapText?: boolean | null;
  horizontalAlign?: string | null;
  verticalAlign?: string | null;
  bold?: boolean | null;
  italic?: boolean | null;
  underline?: boolean | null;
  strike?: boolean | null;
  fontFamily?: string | null;
  fontSize?: number | null;
  color?: string | null;
  backgroundColor?: string | null;
  border?: XlsxCellBorder | null;
}

export interface XlsxCellBorder {
  top?: XlsxCellBorderSide | null;
  right?: XlsxCellBorderSide | null;
  bottom?: XlsxCellBorderSide | null;
  left?: XlsxCellBorderSide | null;
}

export interface XlsxCellBorderSide {
  style: string;
  color?: string | null;
}

export interface XlsxMergeRange {
  ref: string;
  startRef: string;
  endRef: string;
  rowIndex: number;
  colIndex: number;
  rowSpan: number;
  colSpan: number;
}

export interface XlsxColumnWidth {
  minColIndex: number;
  maxColIndex: number;
  widthPx: number;
}

export interface XlsxRowHeight {
  rowIndex: number;
  heightPx: number;
}

export interface XlsxAutoFilter {
  startRow: number;
  endRow: number;
  startCol: number;
  endCol: number;
}

export interface XlsxConditionalFormat {
  /** 应用区间（如 `G2:G13`，可含空格分隔的多段）。 */
  sqref: string;
  kind: "data_bar" | "color_scale" | "cell_style" | string;
  color?: string | null;
  colors?: string[];
  /** cell_style：worker 侧逐格求值后命中的单元格引用列表。 */
  refs?: string[];
  /** cell_style：命中时套用的差异样式。 */
  dxf?: XlsxDxfStyle | null;
}

export interface XlsxDxfStyle {
  bold?: boolean | null;
  italic?: boolean | null;
  color?: string | null;
  backgroundColor?: string | null;
}

export interface XlsxChartAnchor {
  col: number;
  colOffPx: number;
  row: number;
  rowOffPx: number;
  widthPx?: number | null;
  heightPx?: number | null;
  toCol?: number | null;
  toColOffPx?: number | null;
  toRow?: number | null;
  toRowOffPx?: number | null;
}

export interface XlsxChartSeries {
  name: string;
  color?: string | null;
  values?: number[];
  pointColors?: string[];
}

export interface XlsxChart {
  kind: "line" | "bar" | "bar_h" | "pie" | string;
  title?: string | null;
  categories?: string[];
  series?: XlsxChartSeries[];
  anchor: XlsxChartAnchor;
}

export interface XlsxSheet {
  sheetId: string;
  name: string;
  rows: number;
  cols: number;
  cells: XlsxCell[];
  merges?: XlsxMergeRange[];
  columnWidths?: XlsxColumnWidth[];
  rowHeights?: XlsxRowHeight[];
  defaultRowHeightPx?: number | null;
  defaultColWidthPx?: number | null;
  autoFilter?: XlsxAutoFilter | null;
  /** 工作簿默认字体（styles fonts[0] / theme minorFont latin）。 */
  defaultFontFamily?: string | null;
  /** 主题东亚字体（theme minorFont ea），CJK 回退。 */
  defaultFontEa?: string | null;
  /** 默认字号（pt）。 */
  defaultFontSize?: number | null;
  conditionalFormats?: XlsxConditionalFormat[];
  charts?: XlsxChart[];
}

export interface XlsxModel {
  sheets: XlsxSheet[];
}

export interface XlsxSetCellValueOp {
  kind: "xlsx_set_cell_value";
  sheet_id: string;
  cell: string;
  value: string;
}

export interface XlsxChangeSet {
  doc_kind: typeof XLSX_DOC_KIND;
  ops: XlsxSetCellValueOp[];
}

export function columnLabel(index: number): string {
  let n = index + 1;
  let label = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    label = String.fromCharCode(65 + rem) + label;
    n = Math.floor((n - 1) / 26);
  }
  return label;
}

export function columnIndex(label: string): number {
  const normalized = label.trim().toUpperCase();
  if (!/^[A-Z]+$/.test(normalized)) return -1;
  let value = 0;
  for (const ch of normalized) {
    value = value * 26 + (ch.charCodeAt(0) - 64);
  }
  return value - 1;
}

export function cellRef(rowIndex: number, colIndex: number): string {
  return `${columnLabel(colIndex)}${rowIndex + 1}`;
}

export function parseCellRef(ref: string): { rowIndex: number; colIndex: number } | null {
  const match = ref
    .trim()
    .toUpperCase()
    .match(/^([A-Z]+)([1-9]\d*)$/);
  if (!match) return null;
  const colIndex = columnIndex(match[1]!);
  const rowIndex = Number(match[2]) - 1;
  if (colIndex < 0 || rowIndex < 0) return null;
  return { rowIndex, colIndex };
}

export function cloneXlsxModel(model: XlsxModel): XlsxModel {
  return {
    sheets: model.sheets.map((sheet) => ({
      ...sheet,
      cells: sheet.cells.map((cell) => ({ ...cell })),
    })),
  };
}

export function cellMap(sheet: XlsxSheet): Map<string, string> {
  return new Map(sheet.cells.map((cell) => [cell.ref.toUpperCase(), cell.value]));
}

export function getXlsxCell(sheet: XlsxSheet, ref: string): XlsxCell | null {
  const normalizedRef = ref.toUpperCase();
  return sheet.cells.find((cell) => cell.ref.toUpperCase() === normalizedRef) ?? null;
}

export function cellEditValue(cell: XlsxCell | null): string {
  return cell?.formula ? `=${cell.formula}` : (cell?.value ?? "");
}

const EXCEL_EPOCH_OFFSET_DAYS = 25569;
const MS_PER_DAY = 86400000;

/**
 * 按数字格式代码渲染显示值（千分位 / 小数位 / 百分比 / 日期时间）。
 * 日期类格式（含 y/m/d/h/s 记号）把序列号换算为日期文本；非数值内容原样返回。
 */
export function formatCellDisplay(value: string, numberFormat?: string | null): string {
  if (!numberFormat) return value;
  const format = numberFormat.split(";")[0] ?? "";
  const bare = format.replace(/\[[^\]]*\]/g, "").replace(/"[^"]*"/g, "");
  const trimmed = value.trim();
  const num = Number(trimmed);
  if (/[ymdhs]/i.test(bare)) {
    if (trimmed === "" || !Number.isFinite(num)) return value;
    return formatDateSerial(num, bare) ?? value;
  }
  if (!/[0#]/.test(format)) return value;
  if (trimmed === "" || !Number.isFinite(num)) return value;
  const percent = format.includes("%");
  const scaled = percent ? num * 100 : num;
  const decimals = format.match(/[0#]\.([0#]+)/)?.[1]?.length ?? 0;
  const text = scaled.toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
    useGrouping: /[#0],[#0]/.test(format),
  });
  return percent ? `${text}%` : text;
}

/**
 * Excel 日期序列号 → 按格式代码（yyyy-mm-dd h:mm:ss 等）渲染。
 * `m` 依上下文判定：紧随小时或后接秒记号时是分钟，否则是月份。
 */
function formatDateSerial(serial: number, format: string): string | null {
  if (serial <= 0) return null;
  const date = new Date(Math.round((serial - EXCEL_EPOCH_OFFSET_DAYS) * MS_PER_DAY));
  if (Number.isNaN(date.getTime())) return null;
  const pad = (n: number, width: number) => String(n).padStart(width, "0");
  let out = "";
  let afterHour = false;
  for (let i = 0; i < format.length; i += 1) {
    const ch = format[i]!.toLowerCase();
    if (!/[ymdhs]/.test(ch)) {
      out += format[i];
      continue;
    }
    let run = 1;
    while (i + run < format.length && format[i + run]!.toLowerCase() === ch) run += 1;
    if (ch === "y") {
      out += run <= 2 ? pad(date.getUTCFullYear() % 100, 2) : String(date.getUTCFullYear());
    } else if (ch === "d") {
      out += pad(date.getUTCDate(), Math.min(run, 2));
    } else if (ch === "h") {
      out += pad(date.getUTCHours(), Math.min(run, 2));
      afterHour = true;
    } else if (ch === "s") {
      out += pad(date.getUTCSeconds(), Math.min(run, 2));
    } else {
      const nextToken = format
        .slice(i + run)
        .match(/[a-z]/i)?.[0]
        ?.toLowerCase();
      const isMinute = afterHour || nextToken === "s";
      out += isMinute
        ? pad(date.getUTCMinutes(), Math.min(run, 2))
        : pad(date.getUTCMonth() + 1, Math.min(run, 2));
      if (isMinute) afterHour = false;
    }
    i += run - 1;
  }
  return out;
}

export function evaluateXlsxFormula(formula: string, sheet: XlsxSheet): string {
  const expression = formula.trim().replace(/^=/, "");
  const aggregateOnly = expression.match(/^([A-Z]+)\(([\s\S]*)\)$/i);
  if (aggregateOnly)
    return aggregateFormulaValue(aggregateOnly[1]!.toUpperCase(), aggregateOnly[2] ?? "", sheet);
  const expanded = expression
    .replace(
      /\b(SUM|AVERAGE|MAX|MIN|COUNT)\(([^()]*)\)/gi,
      (_, fn: string, args: string) => aggregateFormulaValue(fn.toUpperCase(), args, sheet) || "0",
    )
    .replace(/\b[A-Z]+[1-9]\d*\b/g, (ref) =>
      String(numericCellValue(ref.toUpperCase(), sheet) ?? 0),
    );
  if (!/^[\d+\-*/().\s]+$/.test(expanded)) return "";
  try {
    return formatFormulaResult(Function(`"use strict"; return (${expanded});`)());
  } catch {
    return "";
  }
}

export function updateXlsxCell(
  model: XlsxModel,
  sheetId: string,
  ref: string,
  value: string,
): XlsxModel {
  const normalizedRef = ref.toUpperCase();
  const addr = parseCellRef(normalizedRef);
  if (!addr) return model;
  return {
    sheets: model.sheets.map((sheet) => {
      if (sheet.sheetId !== sheetId) return sheet;
      const current = getXlsxCell(sheet, normalizedRef);
      const nextCells = sheet.cells.filter((cell) => cell.ref.toUpperCase() !== normalizedRef);
      if (value !== "") {
        const formula = value.startsWith("=") ? value.slice(1) : null;
        const nextCell: XlsxCell = {
          ...(current ?? {}),
          ref: normalizedRef,
          value: formula ? evaluateXlsxFormula(formula, sheet) || (current?.value ?? "") : value,
        };
        if (formula) nextCell.formula = formula;
        nextCells.push(nextCell);
      }
      nextCells.sort(compareCells);
      return {
        ...sheet,
        rows: Math.max(sheet.rows, addr.rowIndex + 1),
        cols: Math.max(sheet.cols, addr.colIndex + 1),
        cells: nextCells,
      };
    }),
  };
}

function formatFormulaResult(value: number): string {
  if (!Number.isFinite(value)) return "";
  return String(Number(value.toFixed(10)));
}

function aggregateFormulaValue(fn: string, argsText: string, sheet: XlsxSheet): string {
  const numbers = formulaNumbers(argsText, sheet);
  if (fn === "COUNT") return String(numbers.length);
  if (numbers.length === 0) return "";
  const sum = numbers.reduce((total, value) => total + value, 0);
  if (fn === "SUM") return formatFormulaResult(sum);
  if (fn === "AVERAGE") return formatFormulaResult(sum / numbers.length);
  if (fn === "MAX") return formatFormulaResult(Math.max(...numbers));
  if (fn === "MIN") return formatFormulaResult(Math.min(...numbers));
  return "";
}

function formulaNumbers(argsText: string, sheet: XlsxSheet): number[] {
  return argsText
    .split(",")
    .flatMap((arg) => formulaArgNumbers(arg.trim(), sheet))
    .filter((value): value is number => value !== null);
}

function formulaArgNumbers(arg: string, sheet: XlsxSheet): Array<number | null> {
  if (!arg) return [];
  if (arg.includes(":")) {
    return rangeRefs(arg).map((ref) => numericCellValue(ref, sheet));
  }
  const ref = parseCellRef(arg) ? arg.toUpperCase() : null;
  return [ref ? numericCellValue(ref, sheet) : numericValue(arg)];
}

function rangeRefs(range: string): string[] {
  const [start, end] = range.toUpperCase().split(":");
  const startAddr = start ? parseCellRef(start) : null;
  const endAddr = end ? parseCellRef(end) : startAddr;
  if (!startAddr || !endAddr) return [];
  const refs: string[] = [];
  for (
    let row = Math.min(startAddr.rowIndex, endAddr.rowIndex);
    row <= Math.max(startAddr.rowIndex, endAddr.rowIndex);
    row += 1
  ) {
    for (
      let col = Math.min(startAddr.colIndex, endAddr.colIndex);
      col <= Math.max(startAddr.colIndex, endAddr.colIndex);
      col += 1
    ) {
      refs.push(cellRef(row, col));
    }
  }
  return refs;
}

function numericCellValue(ref: string, sheet: XlsxSheet): number | null {
  return numericValue(getXlsxCell(sheet, ref)?.value ?? "");
}

function numericValue(value: string): number | null {
  const number = Number(value.trim());
  return Number.isFinite(number) && value.trim() !== "" ? number : null;
}

export function buildXlsxChangeSet(original: XlsxModel, model: XlsxModel): XlsxChangeSet {
  const ops: XlsxSetCellValueOp[] = [];
  for (const sheet of model.sheets) {
    const before = cellMap(original.sheets.find((s) => s.sheetId === sheet.sheetId) ?? sheet);
    const after = cellMap(sheet);
    const refs = new Set([...before.keys(), ...after.keys()]);
    for (const ref of [...refs].sort(compareRefs)) {
      const originalCell = getXlsxCell(
        original.sheets.find((s) => s.sheetId === sheet.sheetId) ?? sheet,
        ref,
      );
      const nextCell = getXlsxCell(sheet, ref);
      const beforeEdit = cellEditValue(originalCell);
      const next = cellEditValue(nextCell);
      if (beforeEdit !== next) {
        ops.push({ kind: "xlsx_set_cell_value", sheet_id: sheet.sheetId, cell: ref, value: next });
      }
    }
  }
  return { doc_kind: XLSX_DOC_KIND, ops };
}

function compareCells(a: XlsxCell, b: XlsxCell): number {
  return compareRefs(a.ref, b.ref);
}

function compareRefs(a: string, b: string): number {
  const left = parseCellRef(a);
  const right = parseCellRef(b);
  if (!left || !right) return a.localeCompare(b);
  return left.rowIndex - right.rowIndex || left.colIndex - right.colIndex;
}
