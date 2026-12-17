/**
 * 批 4 纯函数用的区间和格子坐标，字段与设计附录 A.0 / A.3 的 XlsxRange、XlsxCellPos 一致（0 基、闭区间、已归一化）。
 * 批 1 的接口骨架合入后改为从批 1 的类型文件 re-export，不另维护一份。
 */
export type XlsxRangeLike = { r0: number; c0: number; r1: number; c1: number };
export type XlsxCellPosLike = { row: number; col: number };

export function normalizeRange(range: XlsxRangeLike): XlsxRangeLike {
  return {
    r0: Math.min(range.r0, range.r1),
    c0: Math.min(range.c0, range.c1),
    r1: Math.max(range.r0, range.r1),
    c1: Math.max(range.c0, range.c1),
  };
}

export function rangeContains(range: XlsxRangeLike, pos: XlsxCellPosLike): boolean {
  return pos.row >= range.r0 && pos.row <= range.r1 && pos.col >= range.c0 && pos.col <= range.c1;
}

export function rangeCellCount(range: XlsxRangeLike): number {
  return (range.r1 - range.r0 + 1) * (range.c1 - range.c0 + 1);
}
