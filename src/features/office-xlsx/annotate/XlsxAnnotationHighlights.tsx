/**
 * 旧网格（CSS grid）里的标注高亮：每条标注一个 grid 项，按行列号铺在格子上，随网格一起滚动，
 * 不监听滚动；整块都被筛掉就不画。只是显示层：pointer-events 关掉，点击、拖选照常落到格子上。
 */
import { EDITOR_ANNOTATION_FILL_VAR } from "../../editor/selection-toolbar";
import {
  XLSX_ANNOTATION_FILL_PERCENT,
  XLSX_ANNOTATION_STROKE_VAR,
  XLSX_ANNOTATION_Z_CLASS,
} from "./constants";
import { markGridArea, type XlsxAnnotationMark } from "./xlsxAnnotationMarks";

export function XlsxAnnotationHighlights({
  marks,
  sheetId,
  rowIndexes,
  gridRowByIndex,
  totalCols,
}: {
  marks: readonly XlsxAnnotationMark[];
  sheetId: string;
  rowIndexes: readonly number[];
  gridRowByIndex: ReadonlyMap<number, number>;
  totalCols: number;
}) {
  return (
    <>
      {marks.map((mark) => {
        if (mark.sheetId !== sheetId) return null;
        const area = markGridArea(mark.range, rowIndexes, gridRowByIndex, totalCols);
        if (!area) return null;
        const fill = `var(${EDITOR_ANNOTATION_FILL_VAR[mark.color]})`;
        return (
          <div
            key={mark.id}
            data-xlsx-annotation={mark.id}
            aria-hidden
            className={`pointer-events-none ${XLSX_ANNOTATION_Z_CLASS}`}
            style={{
              ...area,
              backgroundColor: `color-mix(in srgb, ${fill} ${XLSX_ANNOTATION_FILL_PERCENT}%, transparent)`,
              boxShadow: `inset 0 0 0 1px var(${XLSX_ANNOTATION_STROKE_VAR[mark.color]})`,
            }}
          />
        );
      })}
    </>
  );
}
