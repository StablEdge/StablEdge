import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { TABLE_MIN_COLUMN_WIDTH_PX } from "./constants";

/**
 * 表头拖拽改列宽。首次拖动前表格是自动布局；按下时把各列当前实际宽度量成快照，
 * 之后切到 fixed 布局按快照渲染 colgroup，只改被拖那一列，其它列不跟着抖。
 */
export function useColumnResize(tableRef: RefObject<HTMLTableElement | null>) {
  const [widths, setWidths] = useState<number[] | null>(null);
  const widthsRef = useRef<number[] | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  widthsRef.current = widths;

  useEffect(() => () => cleanupRef.current?.(), []);

  const startResize = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      const table = tableRef.current;
      const header = event.currentTarget.closest("th");
      const firstRow = table?.rows[0];
      if (!table || !header || !firstRow) return;
      event.preventDefault();
      event.stopPropagation();
      const base =
        widthsRef.current ??
        Array.from(firstRow.cells, (cell) => cell.getBoundingClientRect().width);
      const index = header.cellIndex;
      const startX = event.clientX;
      const startWidth = base[index] ?? TABLE_MIN_COLUMN_WIDTH_PX;
      setWidths(base);

      const onMove = (move: PointerEvent) => {
        const next = [...base];
        next[index] = Math.max(TABLE_MIN_COLUMN_WIDTH_PX, startWidth + move.clientX - startX);
        setWidths(next);
      };
      const stop = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", stop);
        window.removeEventListener("pointercancel", stop);
        document.body.style.removeProperty("cursor");
        cleanupRef.current = null;
      };
      cleanupRef.current?.();
      cleanupRef.current = stop;
      document.body.style.cursor = "col-resize";
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", stop);
      window.addEventListener("pointercancel", stop);
    },
    [tableRef],
  );

  /** 双击分隔条：回到自动列宽。 */
  const resetWidths = useCallback(() => setWidths(null), []);

  return { widths, startResize, resetWidths };
}
