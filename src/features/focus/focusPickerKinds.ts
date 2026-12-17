/** 选择器（`FocusPickerModal`）里能选的几类目标。 */
export type FocusPickerKind = "terminal" | "file" | "display" | "window";

/** 缺省全都能选（图形版）。 */
export const ALL_FOCUS_PICKER_KINDS: readonly FocusPickerKind[] = [
  "terminal",
  "file",
  "display",
  "window",
];
