/**
 * 批 3 前端的动作与菜单类型：右键菜单、工具栏、快捷键共用。
 */
import type { XlsxRange, XlsxSpan, XlsxStylePatch } from "../../../generated/commands";
import type { XlsxSessionHandle } from "../data/xlsxSessionClient";
import type { XlsxCellPos } from "../interaction/selectionTypes";
import type { XlsxFreezeChoice, XlsxIndexSpan } from "./toolOps";

export type XlsxToolAxis = "row" | "col";

/** 批 4 的插入图片按钮要的上下文（A.8）。 */
export type XlsxToolbarCtx = {
  session: XlsxSessionHandle;
  sheetId: string;
  readOnly: boolean;
  active: { r: number; c: number };
};

/** 菜单、工具栏、快捷键共用的动作；由 toolActions.ts 换成 op 或交给宿主。 */
export type XlsxToolAction =
  | { type: "clipboard"; command: "cut" | "copy" | "paste" | "pasteValues" }
  | { type: "pasteFormats" }
  | { type: "insert"; axis: XlsxToolAxis; span: XlsxIndexSpan }
  | { type: "delete"; axis: XlsxToolAxis; span: XlsxIndexSpan }
  | { type: "clearContents" }
  | { type: "sort"; descending: boolean }
  | { type: "customSort" }
  | { type: "freeze"; choice: XlsxFreezeChoice }
  | { type: "sizeEditor"; axis: XlsxToolAxis; span: XlsxIndexSpan }
  | { type: "hide"; axis: XlsxToolAxis; span: XlsxIndexSpan }
  | { type: "unhide"; axis: XlsxToolAxis; span: XlsxIndexSpan }
  /** 工具栏的样式按钮：每个选区块一条 xlsx_set_range_style。 */
  | { type: "style"; patch: XlsxStylePatch }
  /** 批 1 选区工具栏的右键入口（单格也能用）：交给宿主的 annotate.run。 */
  | { type: "annotate"; command: XlsxAnnotateCommand };

/** 右键菜单里的选区引用五项：复制引用 / 引用到对话 / 标注 / 标注并引用到对话 / 标注并新建对话。 */
export type XlsxAnnotateCommand = "copyRef" | "quote" | "annotate" | "toChat" | "newChat";

export type XlsxToolIcon =
  | "cut"
  | "copy"
  | "paste"
  | "pasteSpecial"
  | "insertRow"
  | "insertCol"
  | "deleteRow"
  | "deleteCol"
  | "clear"
  | "sortAsc"
  | "sortDesc"
  | "sortCustom"
  | "freeze"
  | "width"
  | "height"
  | "hide"
  | "unhide"
  | "freezeRow"
  | "freezeCol"
  | "unfreeze"
  | "borderAll"
  | "borderOutside"
  | "borderTop"
  | "borderBottom"
  | "borderLeft"
  | "borderRight"
  | "borderNone"
  | "copyRef"
  | "quoteToChat"
  | "annotate"
  | "annotateToChat"
  | "annotateNewChat";

/** 文案里要按语言拼的行列范围。 */
export type XlsxMenuLabel = {
  key: string;
  params?: Record<string, string | number>;
  rows?: XlsxIndexSpan;
  cols?: XlsxIndexSpan;
};

export type XlsxMenuItem = {
  id: string;
  icon: XlsxToolIcon | null;
  label: XlsxMenuLabel;
  shortcut?: string;
  disabled?: boolean;
  /** 下拉里当前选中的那项前面打勾（冻结方式）。 */
  checked?: boolean;
  action?: XlsxToolAction;
  children?: XlsxMenuEntry[];
};

export const XLSX_MENU_DIVIDER = "divider" as const;
export type XlsxMenuEntry = XlsxMenuItem | typeof XLSX_MENU_DIVIDER;

export type XlsxMenuTarget = "cell" | "rowHeader" | "colHeader";

export type XlsxMenuContext = {
  target: XlsxMenuTarget;
  /** 活动块（右键已按「点在选区外就先选中那一格 / 那一行列」处理过）。 */
  range: XlsxRange;
  active: XlsxCellPos;
  readOnly: boolean;
  /** 剪贴板里有本会话的复制源（只粘贴格式要用）。 */
  hasCopySource: boolean;
  hiddenRows: readonly XlsxSpan[];
  hiddenCols: readonly XlsxSpan[];
};
