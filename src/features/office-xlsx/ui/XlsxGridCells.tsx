/**
 * XlsxGrid 的行/列头与单元格子组件。
 *
 * 全部 memo 化：大表（数百行 × 数十列）下选区拖拽/编辑时只重渲染受影响
 * 单元格；父组件必须传入 useCallback 稳定的回调，否则 memo 失效。
 */
import { memo, useState, type CSSProperties, type PointerEvent } from "react";
import {
  XLSX_CELL_ACTIVE_BACKGROUND_COLOR,
  XLSX_CELL_CLASS,
  XLSX_CELL_EDITOR_CLASS,
  XLSX_CELL_HEIGHT_PX,
  XLSX_CELL_IDLE_CLASS,
  XLSX_CELL_SELECTED_BACKGROUND_COLOR,
  XLSX_HEADER_BACKGROUND_COLOR,
  XLSX_SECONDARY_BUTTON,
} from "../constants";
import { formatCellDisplay, type XlsxCell } from "../model/xlsxModel";
import { cellContentStyle } from "./xlsxGridUtils";

/** 右键点在已选区域里不重新选（同 Excel），右键菜单对整块生效。 */
const keepsSelection = (e: PointerEvent, selected: boolean) =>
  selected && e.button === XLSX_SECONDARY_BUTTON;

export const XlsxHeaderCell = memo(function XlsxHeaderCell({
  colIndex,
  selected,
  onBeginSelection,
  onExtendSelection,
  children,
}: {
  colIndex: number;
  selected: boolean;
  onBeginSelection: (colIndex: number) => void;
  onExtendSelection: (colIndex: number) => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      data-xlsx-col-index={colIndex}
      className={`sticky top-0 z-30 flex items-center justify-center border-b border-r text-micro font-medium ${
        selected ? "border-brand-400 bg-brand-100 text-brand-700" : "border-line text-fg-muted"
      }`}
      onPointerDown={(e) => {
        e.preventDefault();
        if (keepsSelection(e, selected)) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        onBeginSelection(colIndex);
      }}
      onPointerEnter={() => onExtendSelection(colIndex)}
      style={{
        gridColumn: colIndex + 2,
        gridRow: 1,
        height: XLSX_CELL_HEIGHT_PX,
        backgroundColor: selected ? undefined : XLSX_HEADER_BACKGROUND_COLOR,
      }}
    >
      {children}
    </button>
  );
});

export const XlsxRowHeader = memo(function XlsxRowHeader({
  rowIndex,
  gridRow,
  height,
  selected,
  onBeginSelection,
  onExtendSelection,
}: {
  rowIndex: number;
  gridRow: number;
  height: number;
  selected: boolean;
  onBeginSelection: (rowIndex: number) => void;
  onExtendSelection: (rowIndex: number) => void;
}) {
  return (
    <button
      type="button"
      data-xlsx-row-index={rowIndex}
      className={`sticky left-0 z-20 flex items-center justify-center border-b border-r text-micro ${
        selected ? "border-brand-400 bg-brand-100 text-brand-700" : "border-line text-fg-muted"
      }`}
      onPointerDown={(e) => {
        e.preventDefault();
        if (keepsSelection(e, selected)) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        onBeginSelection(rowIndex);
      }}
      onPointerEnter={() => onExtendSelection(rowIndex)}
      style={{
        gridColumn: 1,
        gridRow,
        height,
        backgroundColor: selected ? undefined : XLSX_HEADER_BACKGROUND_COLOR,
      }}
    >
      {rowIndex + 1}
    </button>
  );
});

export const XlsxCellView = memo(function XlsxCellView({
  refId,
  cell,
  value,
  editValue,
  active,
  selected,
  editing,
  eaFont,
  conditionalStyle,
  gridColumn,
  gridRow,
  onBeginSelection,
  onExtendSelection,
  onEdit,
  onCellChange,
}: {
  refId: string;
  cell: XlsxCell | null;
  value: string;
  editValue: string;
  active: boolean;
  selected: boolean;
  editing: boolean;
  /** 主题东亚字体（CJK 回退），用于显式字体单元格的字体栈。 */
  eaFont?: string | null;
  /** 条件格式（数据条/色阶）计算出的覆盖样式；来自 conditionalStyleMap。 */
  conditionalStyle?: CSSProperties | null;
  gridColumn: string;
  gridRow: string;
  onBeginSelection: (ref: string) => void;
  onExtendSelection: (ref: string) => void;
  onEdit: (ref: string | null) => void;
  onCellChange: (ref: string, value: string) => void;
}) {
  const [draft, setDraft] = useState(editValue);
  const gridStyle = { gridColumn, gridRow };
  const contentStyle = { ...cellContentStyle(cell?.style ?? null, eaFont), ...conditionalStyle };
  const selectionBackground = active
    ? XLSX_CELL_ACTIVE_BACKGROUND_COLOR
    : selected
      ? XLSX_CELL_SELECTED_BACKGROUND_COLOR
      : undefined;
  const displayStyle = selectionBackground
    ? { ...contentStyle, backgroundColor: selectionBackground }
    : contentStyle;
  const display = formatCellDisplay(value, cell?.style?.numberFormat);
  const commit = () => {
    onCellChange(refId, draft);
    onEdit(null);
  };

  if (editing) {
    return (
      <textarea
        autoFocus
        value={draft}
        onChange={(e) => setDraft(e.currentTarget.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) commit();
          if (e.key === "Escape") onEdit(null);
        }}
        className={XLSX_CELL_EDITOR_CLASS}
        onMouseDown={(e) => e.stopPropagation()}
        style={{ ...gridStyle, ...contentStyle }}
      />
    );
  }

  return (
    <button
      type="button"
      data-xlsx-ref={refId}
      title={`${refId}: ${display}`}
      onPointerDown={(e) => {
        e.preventDefault();
        if (keepsSelection(e, selected)) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        onBeginSelection(refId);
      }}
      onPointerEnter={() => onExtendSelection(refId)}
      onDoubleClick={() => {
        setDraft(editValue);
        onEdit(refId);
      }}
      className={`${XLSX_CELL_CLASS} ${
        active ? "z-20 border-brand-500" : selected ? "border-brand-300" : XLSX_CELL_IDLE_CLASS
      }`}
      style={{ ...gridStyle, ...displayStyle }}
    >
      {display}
    </button>
  );
});
