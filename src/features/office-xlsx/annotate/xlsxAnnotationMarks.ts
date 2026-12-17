/**
 * Excel 选区标注的位置数据与两种画法的几何：旧网格（CSS grid 行列线）和 Canvas（叠加画布装饰）。
 * 标注只留在本次打开的编辑器里，不写进文件，关掉就没了。
 */
import type { AnnotationColor } from "../../editor/markdown-annotations/constants";
import { EDITOR_ANNOTATION_FILL_VAR } from "../../editor/selection-toolbar";
import type { XlsxOverlayDecoration } from "../ui/gridTypes";
import type { XlsxSelectionRange } from "../ui/xlsxGridUtils";
import {
  XLSX_ANNOTATION_DECORATION_ID,
  XLSX_ANNOTATION_DECORATION_ORDER,
  XLSX_ANNOTATION_FILL_PERCENT,
  XLSX_ANNOTATION_STROKE_VAR,
} from "./constants";

const PERCENT = 100;

/** 一条标注在表上的位置。 */
export type XlsxAnnotationMark = {
  id: string;
  sheetId: string;
  range: XlsxSelectionRange;
  color: AnnotationColor;
};

/**
 * 旧网格：grid 行列线（1 基，含表头那一行一列）；整块不可见返回 null。
 * 筛选时行是紧凑排的，取选区里第一条和最后一条可见行定跨度（中间的可见行一定也在选区里）。
 */
export function markGridArea(
  range: XlsxSelectionRange,
  rowIndexes: readonly number[],
  gridRowByIndex: ReadonlyMap<number, number>,
  totalCols: number,
): { gridRow: string; gridColumn: string } | null {
  if (range.minCol >= totalCols) return null;
  let first: number | null = null;
  let last: number | null = null;
  for (const rowIndex of rowIndexes) {
    if (rowIndex < range.minRow || rowIndex > range.maxRow) continue;
    first ??= rowIndex;
    last = rowIndex;
  }
  if (first === null || last === null) return null;
  const rowStart = gridRowByIndex.get(first);
  const rowEnd = gridRowByIndex.get(last);
  if (rowStart === undefined || rowEnd === undefined) return null;
  const maxCol = Math.min(range.maxCol, totalCols - 1);
  return {
    gridRow: `${rowStart} / ${rowEnd + 1}`,
    gridColumn: `${range.minCol + 2} / ${maxCol + 3}`,
  };
}

/** 画布不认 var()：画的时候按变量名取计算值（换主题后下一帧就跟上）。 */
function themeColor(name: string): string {
  if (typeof document === "undefined") return "";
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/**
 * Canvas：当前表的标注画成一层装饰（半透明底 + 1px 边），坐标用网格给的 rangeRects，冻结、滚动、
 * 缩放、筛选都由网格算好。没有当前表的标注时返回 null，不往网格塞空装饰。
 */
export function canvasAnnotationDecoration(
  marks: readonly XlsxAnnotationMark[],
  sheetId: string,
): XlsxOverlayDecoration | null {
  const mine = marks.filter((mark) => mark.sheetId === sheetId);
  if (mine.length === 0) return null;
  return {
    id: XLSX_ANNOTATION_DECORATION_ID,
    order: XLSX_ANNOTATION_DECORATION_ORDER,
    draw(ctx, view) {
      const dpr = window.devicePixelRatio || 1;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.lineWidth = 1;
      for (const mark of mine) {
        const fill = themeColor(EDITOR_ANNOTATION_FILL_VAR[mark.color]);
        const stroke = themeColor(XLSX_ANNOTATION_STROKE_VAR[mark.color]);
        const { minRow, maxRow, minCol, maxCol } = mark.range;
        const rects = view.rangeRects({ r0: minRow, r1: maxRow, c0: minCol, c1: maxCol });
        for (const rect of rects) {
          if (fill) {
            ctx.globalAlpha = XLSX_ANNOTATION_FILL_PERCENT / PERCENT;
            ctx.fillStyle = fill;
            ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
            ctx.globalAlpha = 1;
          }
          if (stroke) {
            ctx.strokeStyle = stroke;
            ctx.strokeRect(rect.x + 0.5, rect.y + 0.5, rect.w - 1, rect.h - 1);
          }
        }
      }
    },
  };
}
