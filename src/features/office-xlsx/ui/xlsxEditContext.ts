/**
 * 编辑能力经 React context 交给网格里的 XlsxCellEditor 和其他批（设计附录 A.4 / A.6，批 2）：
 * XlsxCanvasGrid 不用为编辑加 props。只读入口（大表、开发开关关着）不提供，拿到 null 就只做导航和复制。
 */
import { createContext, useContext } from "react";
import type { ReactNode } from "react";

import type { XlsxEditResult, XlsxRange } from "../../../generated/commands";
import type { XlsxCellDraftStore } from "../data/cellDraft";
import type { XlsxOfficeOp } from "../data/editOps";
import type { XlsxFormulaPoint } from "../polish/useXlsxFormulaPoint";
import type { XlsxGridApi } from "./gridTypes";

export type XlsxEditing = {
  /** 一次用户动作的 op（批 3 的 applyOps、批 4 的 runOps 都走它）；成功记一步撤销，失败 reject 并出错误提示。 */
  runOps(ops: XlsxOfficeOp[]): Promise<XlsxEditResult>;
  /** Delete：清掉选区内容（保留样式），先夹到这张表的用到范围。 */
  clearRanges(sheetId: string, ranges: XlsxRange[]): void;
  /** Ctrl+X：复制选区并把虚线框标成剪切（见 interaction/clipboardCut）。 */
  cut(api: XlsxGridApi): void;
  /** 不经 runOps 的失败（粘贴区越界、读剪贴板失败等）也出在同一处提示。 */
  reportError(error: unknown): void;
  undo(): void;
  redo(): void;
  save(): Promise<void>;
  /** 正在编辑的那一格（格内编辑框和编辑栏共用）。 */
  draft: XlsxCellDraftStore;
  /** 批 4 的公式引用点选（宿主从 useXlsxPolishGridProps 拿到后并进来，见 gridBridge.ts ④）。 */
  formulaPoint?: XlsxFormulaPoint;
  /** 批 4 的公式彩色字（renderFormulaUnderlay）：编辑框 / 编辑栏写公式时自己的字设透明，把它叠在同一位置（见 FormulaColorLayer）。 */
  formulaUnderlay?: (info: { text: string }) => ReactNode;
};

/** 编辑栏根元素的标记：格内编辑框失焦到这里面时不提交，改由编辑栏接着编辑。 */
export const XLSX_FORMULA_BAR_ATTR = "data-xlsx-formula-bar";

export const XlsxEditContext = createContext<XlsxEditing | null>(null);

export function useXlsxEditing(): XlsxEditing | null {
  return useContext(XlsxEditContext);
}
