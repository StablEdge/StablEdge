import { ChevronDown } from "../../../shared/ui/icons";
import { XLSX_HEADER_BACKGROUND_COLOR } from "../constants";

/** 表头单元格右侧的筛选下拉按钮（覆盖在单元格上层，不参与选区）。从 XlsxGrid 拆出。 */
export function XlsxFilterButton({
  active,
  gridColumn,
  gridRow,
  onClick,
}: {
  active: boolean;
  gridColumn: number;
  gridRow: number;
  onClick: (e: React.MouseEvent) => void;
}) {
  return (
    <span
      className="pointer-events-none sticky top-0 z-30 flex items-center justify-end pr-0.5"
      style={{ gridColumn, gridRow }}
    >
      <button
        type="button"
        onClick={onClick}
        onPointerDown={(e) => e.stopPropagation()}
        className={`pointer-events-auto rounded border p-0.5 transition-colors ${
          active
            ? "border-brand-400 bg-brand-100 text-brand-700"
            : "border-line text-fg-muted hover:text-fg"
        }`}
        style={{ backgroundColor: XLSX_HEADER_BACKGROUND_COLOR }}
      >
        <ChevronDown size={12} />
      </button>
    </span>
  );
}
