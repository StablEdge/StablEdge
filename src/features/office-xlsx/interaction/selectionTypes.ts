/**
 * 选区模型类型（设计附录 A.3）。行列 0 基，区间闭合且已归一化（r0 ≤ r1、c0 ≤ c1）。
 * 每个编辑器实例一份，经 React context 下发（useXlsxSelection），不进全局 store；切表时按 sheetId 各记一份。
 */
import type { XlsxDir, XlsxRange, XlsxSpan } from "../../../generated/commands";

export type XlsxCellPos = { row: number; col: number };

export type XlsxSelectionMode = "cells" | "rows" | "cols" | "all";

export type XlsxSelection = {
  /** 批 1～3 恒为 1 个；批 4 的 Ctrl 多选区追加到这里。 */
  ranges: XlsxRange[];
  /** ranges 的下标。 */
  activeRange: number;
  /** 活动格（编辑框、名称框、编辑栏都跟它）。 */
  active: XlsxCellPos;
  /** Shift 扩展的起点。 */
  anchor: XlsxCellPos;
  /** 只描述活动块（ranges[activeRange]）怎么扩；其余块是不是整行 / 整列按几何判断（表头高亮也按几何）。 */
  mode: XlsxSelectionMode;
  /** 选中了浮动对象时非空，此时格子选区保留但不显示。 */
  object: { objectId: string } | null;
};

export type XlsxSelectionAction =
  | { type: "click"; pos: XlsxCellPos; shift: boolean; ctrl: boolean }
  /** 只改 ranges[activeRange]：从 anchor 扩到 pos（cells 模式按合并格扩整块，rows / cols 模式按整行 / 整列），其余块不动。 */
  | { type: "drag"; pos: XlsxCellPos }
  /** jump = Ctrl+方向键 */
  | { type: "move"; dir: XlsxDir; extend: boolean; jump: boolean }
  | { type: "page"; dir: XlsxDir; extend: boolean }
  | { type: "home" | "end" | "docStart" | "docEnd"; extend: boolean }
  /**
   * 不带 append 收成单块；带 append（Ctrl+点表头，批 4 发）在末尾追加一块整行 / 整列并设为活动块，
   * anchor = active = 该块第一行（列）的第一个可见格，mode 变成 rows / cols。块数上限由发起方先查。
   */
  | { type: "selectRows" | "selectCols"; from: number; to: number; append?: boolean }
  | { type: "selectAll" }
  | { type: "selectObject"; objectId: string }
  /** 撤销恢复、查找跳转、Ctrl+方向键的异步结果写回。 */
  | { type: "set"; selection: XlsxSelection };

/** reduceSelection 需要的表格信息；全部同步，Ctrl+方向键遇到没加载的块时 edge 返回 null，由调用方走 query{kind:"edge"}。 */
export type XlsxSelectionContext = {
  rowCount: number;
  colCount: number;
  hiddenRows: XlsxSpan[];
  hiddenCols: XlsxSpan[];
  /** 包含该格的合并区（不在合并区里返回 null）。 */
  mergeAt(pos: XlsxCellPos): XlsxRange | null;
  /** 从 pos 往 dir 的数据边界；块没加载时返回 null。 */
  edge(pos: XlsxCellPos, dir: XlsxDir): XlsxCellPos | null;
  /** 一页的行数 / 列数（按当前可见区）。 */
  pageRows: number;
  pageCols: number;
};
