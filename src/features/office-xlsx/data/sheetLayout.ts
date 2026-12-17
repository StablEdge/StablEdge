/**
 * 一张表的几何（设计 §3.3）：行高列宽前缀和（Float64Array）、隐藏行列、筛选后的可见行、像素 ↔ 行列。
 * 单位是逻辑像素（zoom = 1）；隐藏或被筛掉的行列尺寸记 0。合并区按行号排序后线性扫（一般只有几十上百个）。
 */
import type {
  XlsxMergeRange,
  XlsxRange,
  XlsxSheetLayout,
  XlsxSpan,
} from "../../../generated/commands";
import { XLSX_MIN_VISIBLE_COLS, XLSX_MIN_VISIBLE_ROWS } from "../constants";

/** 表格以外再多画的空行 / 空列，滚到底时还能看到表格外的格子（照 Excel）。 */
const EXTRA_ROWS = 50;
const EXTRA_COLS = 10;
/** 行号列宽：max(48, 位数 × 7 + 16)（设计 §3.3）。 */
const ROW_HEADER_MIN_PX = 48;
const ROW_HEADER_DIGIT_PX = 7;
const ROW_HEADER_PADDING_PX = 16;
export const XLSX_COL_HEADER_HEIGHT_PX = 24;

function prefixSums(count: number, sizeOf: (index: number) => number): Float64Array {
  const sums = new Float64Array(count + 1);
  for (let i = 0; i < count; i += 1) sums[i + 1] = sums[i] + sizeOf(i);
  return sums;
}

function spanMask(count: number, spans: XlsxSpan[]): Uint8Array {
  const mask = new Uint8Array(count);
  for (const span of spans) mask.fill(1, Math.max(0, span.start), Math.min(count, span.end + 1));
  return mask;
}

/** sums 里第一个 sums[i + 1] > offset 的 i（落在第 i 行 / 列里），夹在 [0, count - 1]。 */
function indexAt(sums: Float64Array, offset: number): number {
  const count = sums.length - 1;
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sums[mid + 1] > offset) hi = mid;
    else lo = mid + 1;
  }
  return Math.max(0, lo);
}

export function mergeToRange(merge: XlsxMergeRange): XlsxRange {
  return {
    r0: merge.rowIndex,
    c0: merge.colIndex,
    r1: merge.rowIndex + merge.rowSpan - 1,
    c1: merge.colIndex + merge.colSpan - 1,
  };
}

export class XlsxSheetGeometry {
  readonly rowCount: number;
  readonly colCount: number;
  readonly frozenRows: number;
  readonly frozenCols: number;
  readonly rowHeaderWidth: number;
  readonly merges: XlsxRange[];
  private rowSums: Float64Array;
  private readonly colSums: Float64Array;
  private readonly rowHeightOf: (row: number) => number;

  constructor(
    readonly layout: XlsxSheetLayout,
    visibleRows: XlsxSpan[] | null = null,
  ) {
    this.rowCount = Math.max(layout.rowCount + EXTRA_ROWS, XLSX_MIN_VISIBLE_ROWS);
    this.colCount = Math.max(layout.colCount + EXTRA_COLS, XLSX_MIN_VISIBLE_COLS);
    this.frozenRows = Math.min(layout.freeze?.rows ?? 0, this.rowCount);
    this.frozenCols = Math.min(layout.freeze?.cols ?? 0, this.colCount);
    const heights = new Map(layout.rowHeights.map((item) => [item.rowIndex, item.heightPx]));
    const hiddenRows = spanMask(this.rowCount, layout.hiddenRows);
    this.rowHeightOf = (row) =>
      hiddenRows[row] ? 0 : (heights.get(row) ?? layout.defaultRowHeightPx);
    const widths = new Float64Array(this.colCount).fill(layout.defaultColWidthPx);
    for (const item of layout.colWidths) {
      widths.fill(item.widthPx, item.minColIndex, Math.min(this.colCount, item.maxColIndex + 1));
    }
    const hiddenCols = spanMask(this.colCount, layout.hiddenCols);
    this.colSums = prefixSums(this.colCount, (col) => (hiddenCols[col] ? 0 : widths[col]));
    this.rowSums = this.buildRowSums(visibleRows);
    const digits = String(this.rowCount).length;
    this.rowHeaderWidth = Math.max(
      ROW_HEADER_MIN_PX,
      digits * ROW_HEADER_DIGIT_PX + ROW_HEADER_PADDING_PX,
    );
    this.merges = layout.merges.map(mergeToRange).sort((a, b) => a.r0 - b.r0 || a.c0 - b.c0);
  }

  private buildRowSums(visibleRows: XlsxSpan[] | null): Float64Array {
    if (!visibleRows) return prefixSums(this.rowCount, this.rowHeightOf);
    const shown = spanMask(this.rowCount, visibleRows);
    return prefixSums(this.rowCount, (row) => (shown[row] ? this.rowHeightOf(row) : 0));
  }

  /** 筛选结果（可见行区间）；null = 取消筛选。 */
  setRowVisibility(visibleRows: XlsxSpan[] | null): void {
    this.rowSums = this.buildRowSums(visibleRows);
  }

  rowTop(row: number): number {
    return this.rowSums[Math.max(0, Math.min(this.rowCount, row))];
  }
  rowHeight(row: number): number {
    return row < 0 || row >= this.rowCount ? 0 : this.rowSums[row + 1] - this.rowSums[row];
  }
  colLeft(col: number): number {
    return this.colSums[Math.max(0, Math.min(this.colCount, col))];
  }
  colWidth(col: number): number {
    return col < 0 || col >= this.colCount ? 0 : this.colSums[col + 1] - this.colSums[col];
  }
  get totalHeight(): number {
    return this.rowSums[this.rowCount];
  }
  get totalWidth(): number {
    return this.colSums[this.colCount];
  }
  get frozenHeight(): number {
    return this.rowTop(this.frozenRows);
  }
  get frozenWidth(): number {
    return this.colLeft(this.frozenCols);
  }
  /** 逻辑像素 y（表格坐标）落在哪一行。 */
  rowAt(y: number): number {
    return indexAt(this.rowSums, y);
  }
  colAt(x: number): number {
    return indexAt(this.colSums, x);
  }
  isRowHidden(row: number): boolean {
    return this.rowHeight(row) === 0;
  }
  isColHidden(col: number): boolean {
    return this.colWidth(col) === 0;
  }

  /** 包含该格的合并区。 */
  mergeAt(row: number, col: number): XlsxRange | null {
    for (const merge of this.merges) {
      if (merge.r0 > row) break;
      if (row <= merge.r1 && col >= merge.c0 && col <= merge.c1) return merge;
    }
    return null;
  }

  /** 和区域相交的合并区。 */
  mergesIn(range: XlsxRange): XlsxRange[] {
    const out: XlsxRange[] = [];
    for (const merge of this.merges) {
      if (merge.r0 > range.r1) break;
      if (merge.r1 >= range.r0 && merge.c1 >= range.c0 && merge.c0 <= range.c1) out.push(merge);
    }
    return out;
  }
}
