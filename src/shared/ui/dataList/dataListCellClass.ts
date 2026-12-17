import {
  DATA_LIST_CELL_ALIGN_CLASS,
  DATA_LIST_CELL_FIXED_CLASS,
  DATA_LIST_CELL_GROW_CLASS,
  type DataListCellAlign,
} from "./dataListConstants";

export interface DataListCellLayout {
  /** 列宽类名（如 `w-24`）；不给且没 `grow` 时按内容宽。 */
  width?: string;
  /** 占满剩余宽度（标题列）。 */
  grow?: boolean;
  /** 文本对齐；不传为左对齐。 */
  align?: DataListCellAlign;
  /** 追加的类名（字色、截断等）。 */
  className?: string;
}

/** 拼单元格类名：表头与行里的同一列用同一份，列宽、对齐才对得上。 */
export function dataListCellClass({
  width,
  grow,
  align = "start",
  className,
}: DataListCellLayout): string {
  return [
    grow ? DATA_LIST_CELL_GROW_CLASS : DATA_LIST_CELL_FIXED_CLASS,
    width,
    DATA_LIST_CELL_ALIGN_CLASS[align],
    className,
  ]
    .filter(Boolean)
    .join(" ");
}
