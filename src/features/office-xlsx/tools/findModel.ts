/**
 * 表格查找（稿 11）的纯函数：查询参数、从活动格往后找下一个、命中位置的文字。
 * 命中由 worker 按 表 → 行 → 列 排好（query kind "find"）。
 */
import type { XlsxFindHit, XlsxQuery, XlsxRange } from "../../../generated/commands";
import { OFFICE_FIND_MATCH_CAP } from "../../office-find/constants";
import type { XlsxSelection } from "../interaction/selectionTypes";
import { columnLabel } from "../model/xlsxModel";

export type XlsxFindOptions = { matchCase: boolean; wholeCell: boolean };

/** sheetId = null 查整个工作簿（worker 跳过隐藏表）。 */
export function findQuery(
  text: string,
  options: XlsxFindOptions,
  sheetId: string | null,
): XlsxQuery {
  return {
    kind: "find",
    sheetId,
    range: null,
    text,
    matchCase: options.matchCase,
    wholeCell: options.wholeCell,
    lookIn: "values",
    limit: OFFICE_FIND_MATCH_CAP,
  };
}

function compareHit(order: readonly string[], a: XlsxFindHit, b: XlsxFindHit): number {
  return order.indexOf(a.sheetId) - order.indexOf(b.sheetId) || a.r - b.r || a.c - b.c;
}

/**
 * 还没有「当前命中」时按 F3 / Enter：从活动格往后（delta=1）或往前（-1）找第一个，
 * 同 Excel 的「查找下一个」不含活动格本身；到头了绕回。
 */
export function stepFromCell(
  hits: readonly XlsxFindHit[],
  from: XlsxFindHit,
  delta: 1 | -1,
  sheetOrder: readonly string[],
): number {
  if (hits.length === 0) return -1;
  if (delta > 0) {
    const index = hits.findIndex((hit) => compareHit(sheetOrder, hit, from) > 0);
    return index < 0 ? 0 : index;
  }
  for (let i = hits.length - 1; i >= 0; i -= 1) {
    const hit = hits[i];
    if (hit && compareHit(sheetOrder, hit, from) < 0) return i;
  }
  return hits.length - 1;
}

export function stepIndex(current: number, delta: 1 | -1, total: number): number {
  return total === 0 ? -1 : (current + delta + total) % total;
}

export function hitCellText(hit: XlsxFindHit): string {
  return `${columnLabel(hit.c)}${hit.r + 1}`;
}

/** 查整个工作簿时显示「汇总!B3」；名字里有空格等要加引号（同 Excel 公式写法）。 */
export function hitLocation(hit: XlsxFindHit, sheetName: string): string {
  const quoted = /^[\p{L}\p{N}_.]+$/u.test(sheetName)
    ? sheetName
    : `'${sheetName.replace(/'/g, "''")}'`;
  return `${quoted}!${hitCellText(hit)}`;
}

export function hitRange(hit: XlsxFindHit): XlsxRange {
  return { r0: hit.r, c0: hit.c, r1: hit.r, c1: hit.c };
}

/** 跳到命中：选中那一格（网格收到 set 会把活动格滚进视口）。 */
export function hitSelection(hit: XlsxFindHit): XlsxSelection {
  const pos = { row: hit.r, col: hit.c };
  return {
    ranges: [hitRange(hit)],
    activeRange: 0,
    active: pos,
    anchor: pos,
    mode: "cells",
    object: null,
  };
}

export function sameCell(hit: XlsxFindHit | undefined, sheetId: string, row: number, col: number) {
  return !!hit && hit.sheetId === sheetId && hit.r === row && hit.c === col;
}

/** 活动格的显示值能不能当查找词预填（单行、不太长）。 */
export function activeCellPrefill(text: string, maxChars: number): string | null {
  return text.trim() && !/[\r\n]/.test(text) && text.length <= maxChars ? text : null;
}
