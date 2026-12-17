import { useCallback, useMemo, useRef, useState } from "react";
import {
  XLSX_CELL_HEIGHT_PX,
  XLSX_CELL_WIDTH_PX,
  XLSX_HEADER_BACKGROUND_COLOR,
  XLSX_MAX_RENDER_COLS,
  XLSX_MAX_RENDER_ROWS,
  XLSX_MIN_VISIBLE_COLS,
  XLSX_MIN_VISIBLE_ROWS,
  XLSX_ROW_HEADER_WIDTH_PX,
} from "../constants";
import { xlsxRangeReference } from "../annotate/xlsxSelectionRef";
import type { XlsxAnnotationMark } from "../annotate/xlsxAnnotationMarks";
import { XlsxAnnotationHighlights } from "../annotate/XlsxAnnotationHighlights";
import { writeXlsxClipboard } from "../annotate/xlsxClipboardRef";
import type { XlsxGridSelectionEvents } from "../annotate/useXlsxGridSelectionToolbar";
import { XlsxFilterButton as FilterButton } from "./XlsxFilterButton";
import { cellEditValue, cellMap, cellRef, columnLabel, type XlsxSheet } from "../model/xlsxModel";
import {
  chartPlacements,
  columnSizeList,
  filterColumnValues,
  fontStackCss,
  isColumnSelected,
  isEditableTarget,
  isRefInSelection,
  isRowSelected,
  mergeLayout,
  parseClipboardTable,
  rowSizeList,
  selectionRange,
  selectionText,
  visibleRowIndexes,
} from "./xlsxGridUtils";
import { XlsxCellView, XlsxHeaderCell, XlsxRowHeader } from "./XlsxGridCells";
import { XlsxFilterDropdown } from "./XlsxFilterDropdown";
import { conditionalStyleMap } from "./xlsxConditional";
import { XlsxChartLayer } from "./XlsxChartLayer";

type SelectionDragMode = "cell" | "row" | "column";
type SelectionMode = SelectionDragMode;

interface XlsxGridProps {
  sheet: XlsxSheet;
  selectedRef: string;
  onSelectCell: (ref: string) => void;
  onCellChange: (ref: string, value: string) => void;
  path: string;
  workspaceRoot: string | null;
  /** 选区标注高亮（只在本次打开的编辑器里，不写文件）。 */
  annotations?: readonly XlsxAnnotationMark[];
  /** 选区工具栏：拖选松手时取快照、右键弹引用菜单。 */
  selectionEvents?: XlsxGridSelectionEvents;
}

export function XlsxGrid({
  sheet,
  selectedRef,
  onSelectCell,
  onCellChange,
  path,
  workspaceRoot,
  annotations = [],
  selectionEvents,
}: XlsxGridProps) {
  const gridRef = useRef<HTMLDivElement | null>(null);
  const [editingRef, setEditingRef] = useState<string | null>(null);
  const [selectionStart, setSelectionStart] = useState<string | null>(null);
  const [selectionEnd, setSelectionEnd] = useState<string | null>(null);
  const [selectionMode, setSelectionMode] = useState<SelectionMode>("cell");
  // 拖拽模式放 ref：pointer move 高频读取，且不参与渲染输出。
  const draggingRef = useRef<SelectionDragMode | null>(null);
  // 最新回调放 ref：让传给 memo 单元格的 handler 恒等，避免全表重渲染。
  const onSelectCellRef = useRef(onSelectCell);
  onSelectCellRef.current = onSelectCell;
  const onCellChangeRef = useRef(onCellChange);
  onCellChangeRef.current = onCellChange;
  const [filters, setFilters] = useState<Map<number, Set<string>>>(new Map());
  const [filterPanel, setFilterPanel] = useState<{ colIndex: number; x: number; y: number } | null>(
    null,
  );
  const values = useMemo(() => cellMap(sheet), [sheet]);
  const cells = useMemo(
    () => new Map(sheet.cells.map((cell) => [cell.ref.toUpperCase(), cell])),
    [sheet.cells],
  );
  const merges = useMemo(() => mergeLayout(sheet.merges ?? []), [sheet.merges]);
  // 图表锚点可能落在数据区之外（仪表板类工作表），网格要扩到能容纳图表。
  const chartExtent = useMemo(() => {
    const rowFallback = sheet.defaultRowHeightPx ?? XLSX_CELL_HEIGHT_PX;
    const colFallback = sheet.defaultColWidthPx ?? XLSX_CELL_WIDTH_PX;
    let rows = 0;
    let cols = 0;
    for (const { anchor } of sheet.charts ?? []) {
      const rowEnd = anchor.toRow ?? anchor.row + Math.ceil((anchor.heightPx ?? 300) / rowFallback);
      const colEnd = anchor.toCol ?? anchor.col + Math.ceil((anchor.widthPx ?? 480) / colFallback);
      rows = Math.max(rows, rowEnd + 2);
      cols = Math.max(cols, colEnd + 1);
    }
    return { rows, cols };
  }, [sheet]);
  const totalRows = Math.min(
    Math.max(sheet.rows, XLSX_MIN_VISIBLE_ROWS, chartExtent.rows),
    XLSX_MAX_RENDER_ROWS,
  );
  const totalCols = Math.min(
    Math.max(sheet.cols, XLSX_MIN_VISIBLE_COLS, chartExtent.cols),
    XLSX_MAX_RENDER_COLS,
  );
  const columnSizes = useMemo(() => columnSizeList(sheet, totalCols), [sheet, totalCols]);
  const rowSizes = useMemo(
    () => rowSizeList(sheet, totalRows, columnSizes),
    [columnSizes, sheet, totalRows],
  );
  const conditionalStyles = useMemo(() => conditionalStyleMap(sheet, values), [sheet, values]);
  const defaultFontCss = fontStackCss(sheet.defaultFontFamily, sheet.defaultFontEa);
  const eaFont = sheet.defaultFontEa ?? null;
  const rowIndexes = useMemo(
    () => visibleRowIndexes(totalRows, sheet, values, filters),
    [filters, sheet, totalRows, values],
  );
  // 行索引 → CSS grid 行号（表头占第 1 行）。筛选隐藏行后网格行紧凑排列。
  const gridRowByIndex = useMemo(
    () => new Map(rowIndexes.map((rowIndex, order) => [rowIndex, order + 2])),
    [rowIndexes],
  );
  const filtersActive = filters.size > 0;
  const selectedRange = useMemo(
    () => selectionRange(selectionStart ?? selectedRef, selectionEnd ?? selectedRef),
    [selectedRef, selectionEnd, selectionStart],
  );
  const copyText = useMemo(() => selectionText(selectedRange, values), [selectedRange, values]);

  const officeReference = () =>
    selectedRange
      ? xlsxRangeReference({
          path,
          workspaceRoot,
          sheet,
          totalRows,
          totalCols,
          text: copyText,
          range: selectedRange,
          mode: selectionMode,
        })
      : null;
  // 选区工具栏在松手后的下一轮事件循环里读，拿到的是最后一次拖选落定后的状态。
  const settledRef = useRef<Parameters<XlsxGridSelectionEvents["onSettled"]>[0]>(() => null);
  settledRef.current = () => {
    const grid = gridRef.current;
    if (!selectedRange || !grid) return null;
    return {
      sheetId: sheet.sheetId,
      range: selectedRange,
      text: copyText,
      ref: officeReference(),
      grid,
    };
  };

  const focusGrid = () => gridRef.current?.focus({ preventScroll: true });

  const beginSelection = useCallback((ref: string) => {
    focusGrid();
    setEditingRef(null);
    setSelectionStart(ref);
    setSelectionEnd(ref);
    setSelectionMode("cell");
    draggingRef.current = "cell";
    onSelectCellRef.current(ref);
  }, []);

  const extendSelection = useCallback((ref: string) => {
    if (draggingRef.current !== "cell") return;
    setSelectionEnd(ref);
    onSelectCellRef.current(ref);
  }, []);

  const beginRowSelection = useCallback(
    (rowIndex: number) => {
      focusGrid();
      const start = cellRef(rowIndex, 0);
      setEditingRef(null);
      setSelectionStart(start);
      setSelectionEnd(cellRef(rowIndex, totalCols - 1));
      setSelectionMode("row");
      draggingRef.current = "row";
      onSelectCellRef.current(start);
    },
    [totalCols],
  );

  const extendRowSelection = useCallback(
    (rowIndex: number) => {
      if (draggingRef.current !== "row") return;
      setSelectionEnd(cellRef(rowIndex, totalCols - 1));
    },
    [totalCols],
  );

  const beginColumnSelection = useCallback(
    (colIndex: number) => {
      focusGrid();
      const start = cellRef(0, colIndex);
      setEditingRef(null);
      setSelectionStart(start);
      setSelectionEnd(cellRef(totalRows - 1, colIndex));
      setSelectionMode("column");
      draggingRef.current = "column";
      onSelectCellRef.current(start);
    },
    [totalRows],
  );

  const extendColumnSelection = useCallback(
    (colIndex: number) => {
      if (draggingRef.current !== "column") return;
      setSelectionEnd(cellRef(totalRows - 1, colIndex));
    },
    [totalRows],
  );

  const handleCellChange = useCallback((ref: string, value: string) => {
    onCellChangeRef.current(ref, value);
  }, []);

  const stopDragging = () => {
    if (draggingRef.current) selectionEvents?.onSettled(() => settledRef.current());
    draggingRef.current = null;
  };

  const updateSelectionFromPoint = (clientX: number, clientY: number) => {
    const mode = draggingRef.current;
    if (!mode) return;
    const target = document.elementFromPoint(clientX, clientY);
    if (!(target instanceof HTMLElement)) return;
    if (mode === "cell") {
      const cell = target.closest<HTMLElement>("[data-xlsx-ref]");
      if (cell?.dataset.xlsxRef) extendSelection(cell.dataset.xlsxRef);
      return;
    }
    if (mode === "row") {
      const row = target.closest<HTMLElement>("[data-xlsx-row-index]");
      const rowIndex = Number(row?.dataset.xlsxRowIndex);
      if (Number.isFinite(rowIndex)) extendRowSelection(rowIndex);
      return;
    }
    const col = target.closest<HTMLElement>("[data-xlsx-col-index]");
    const colIndex = Number(col?.dataset.xlsxColIndex);
    if (Number.isFinite(colIndex)) extendColumnSelection(colIndex);
  };

  const pasteText = (text: string) => {
    if (!text) return;
    const table = parseClipboardTable(text);
    if (table.length === 0 || table[0]?.length === 0) return;
    const startRow = selectedRange?.minRow ?? 0;
    const startCol = selectedRange?.minCol ?? 0;
    const fillRange = table.length === 1 && table[0]?.length === 1 && selectedRange;
    const rowCount = fillRange ? selectedRange.maxRow - selectedRange.minRow + 1 : table.length;
    const colCount = fillRange
      ? selectedRange.maxCol - selectedRange.minCol + 1
      : Math.max(...table.map((row) => row.length));

    for (let rowOffset = 0; rowOffset < rowCount; rowOffset += 1) {
      for (let colOffset = 0; colOffset < colCount; colOffset += 1) {
        const value = fillRange ? (table[0]?.[0] ?? "") : (table[rowOffset]?.[colOffset] ?? "");
        onCellChange(cellRef(startRow + rowOffset, startCol + colOffset), value);
      }
    }
  };

  const openFilterPanel = (colIndex: number, e: React.MouseEvent) => {
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    setFilterPanel((prev) =>
      prev?.colIndex === colIndex ? null : { colIndex, x: rect.left, y: rect.bottom + 4 },
    );
  };

  const applyFilter = (colIndex: number, allowed: Set<string> | null) => {
    setFilters((prev) => {
      const next = new Map(prev);
      if (allowed === null) next.delete(colIndex);
      else next.set(colIndex, allowed);
      return next;
    });
  };

  const autoFilter = sheet.autoFilter ?? null;
  // 筛选隐藏行会挪动行位置，图表锚点随之失真，此时隐藏图表层。
  const placements = useMemo(
    () =>
      filtersActive
        ? []
        : chartPlacements(
            sheet.charts ?? [],
            columnSizes,
            rowSizes,
            XLSX_ROW_HEADER_WIDTH_PX,
            XLSX_CELL_HEIGHT_PX,
          ),
    [columnSizes, filtersActive, rowSizes, sheet.charts],
  );

  return (
    <div className="sd-pane-scroll h-full overflow-auto bg-surface-active">
      <div className="relative w-max">
        <div
          ref={gridRef}
          tabIndex={0}
          className="grid w-max select-none rounded-lg border border-line bg-doc-paper shadow-sm"
          onCopy={(e) => {
            if (isEditableTarget(e.target)) return;
            e.preventDefault();
            writeXlsxClipboard(e.clipboardData, copyText, officeReference());
          }}
          onPaste={(e) => {
            if (isEditableTarget(e.target)) return;
            e.preventDefault();
            pasteText(e.clipboardData.getData("text/plain"));
          }}
          onPointerMove={(e) => updateSelectionFromPoint(e.clientX, e.clientY)}
          onPointerUp={stopDragging}
          onPointerCancel={stopDragging}
          onContextMenu={(e) => selectionEvents?.onMenu(e, () => settledRef.current())}
          onPointerLeave={stopDragging}
          style={{
            fontFamily: defaultFontCss,
            fontSize: sheet.defaultFontSize
              ? `${Math.round((sheet.defaultFontSize * 96) / 72)}px`
              : undefined,
            gridTemplateColumns: `${XLSX_ROW_HEADER_WIDTH_PX}px ${columnSizes.map((width) => `${width}px`).join(" ")}`,
            gridTemplateRows: `${XLSX_CELL_HEIGHT_PX}px ${rowIndexes
              .map((rowIndex) => `${rowSizes[rowIndex] ?? XLSX_CELL_HEIGHT_PX}px`)
              .join(" ")}`,
          }}
        >
          <div
            className="sticky left-0 top-0 z-40 border-b border-r border-line"
            style={{ gridColumn: 1, gridRow: 1, backgroundColor: XLSX_HEADER_BACKGROUND_COLOR }}
          />
          {Array.from({ length: totalCols }, (_, colIndex) => (
            <XlsxHeaderCell
              key={colIndex}
              colIndex={colIndex}
              selected={isColumnSelected(colIndex, selectedRange, totalRows)}
              onBeginSelection={beginColumnSelection}
              onExtendSelection={extendColumnSelection}
            >
              {columnLabel(colIndex)}
            </XlsxHeaderCell>
          ))}
          {rowIndexes.map((rowIndex) => (
            <XlsxRowHeader
              key={rowIndex}
              rowIndex={rowIndex}
              gridRow={gridRowByIndex.get(rowIndex) ?? 2}
              height={rowSizes[rowIndex] ?? XLSX_CELL_HEIGHT_PX}
              selected={isRowSelected(rowIndex, selectedRange, totalCols)}
              onBeginSelection={beginRowSelection}
              onExtendSelection={extendRowSelection}
            />
          ))}
          {rowIndexes.map((rowIndex) =>
            Array.from({ length: totalCols }, (_, colIndex) => {
              const ref = cellRef(rowIndex, colIndex);
              if (!filtersActive && merges.covered.has(ref)) return null;
              const merge = filtersActive ? undefined : merges.byStart.get(ref);
              const cell = cells.get(ref) ?? null;
              const value = values.get(ref) ?? "";
              const gridRow = gridRowByIndex.get(rowIndex) ?? 2;
              const isFilterHeader =
                !!autoFilter &&
                rowIndex === autoFilter.startRow &&
                colIndex >= autoFilter.startCol &&
                colIndex <= autoFilter.endCol;
              return (
                <div key={ref} className="contents">
                  <XlsxCellView
                    refId={ref}
                    cell={cell}
                    value={value}
                    editValue={cellEditValue(cell)}
                    active={selectedRef === ref}
                    selected={isRefInSelection(ref, selectedRange)}
                    editing={editingRef === ref}
                    eaFont={eaFont}
                    conditionalStyle={conditionalStyles.get(ref) ?? null}
                    gridColumn={`${colIndex + 2} / span ${merge?.colSpan ?? 1}`}
                    gridRow={`${gridRow} / span ${merge && !filtersActive ? merge.rowSpan : 1}`}
                    onBeginSelection={beginSelection}
                    onExtendSelection={extendSelection}
                    onEdit={setEditingRef}
                    onCellChange={handleCellChange}
                  />
                  {isFilterHeader ? (
                    <FilterButton
                      active={filters.has(colIndex)}
                      gridColumn={colIndex + 2}
                      gridRow={gridRow}
                      onClick={(e) => openFilterPanel(colIndex, e)}
                    />
                  ) : null}
                </div>
              );
            }),
          )}
          <XlsxAnnotationHighlights
            marks={annotations}
            sheetId={sheet.sheetId}
            rowIndexes={rowIndexes}
            gridRowByIndex={gridRowByIndex}
            totalCols={totalCols}
          />
        </div>
        {placements.length > 0 ? <XlsxChartLayer placements={placements} /> : null}
      </div>
      {filterPanel ? (
        <XlsxFilterDropdown
          values={filterColumnValues(sheet, values, filterPanel.colIndex)}
          selected={filters.get(filterPanel.colIndex) ?? null}
          anchor={{ x: filterPanel.x, y: filterPanel.y }}
          onApply={(allowed) => applyFilter(filterPanel.colIndex, allowed)}
          onClose={() => setFilterPanel(null)}
        />
      ) : null}
    </div>
  );
}
