/**
 * 单张表的读取（设计附录 A.1b 的 sheetData / readRange，以及 layout）。调用前入口已 ensureSheetSource。
 *
 * sheetData(session, sheetId) -> { maxRow, maxCol, baseCell(r, c), computedCell(r, c), forEachFormula(cb), values }
 *   maxRow / maxCol 是 0 基、闭区间的最后一个下标（空表 -1），取文件范围和 overlayExtent 挂点的较大值，含草稿新写的格。
 *   baseCell 只读文件，不含草稿；values 是懒取值表 { get(ref) }，已经过 overlayCell 挂点。
 *   computedCell 同 baseCell，但「有公式、没缓存值」的格子经 xlsx-session-uncached.mjs 现算显示值（U-13）；
 *   取值（values、草稿公式引擎）用它，baseCell 仍是文件原样（保存、撤销、缓存值回退认的是文件）。
 * readRange(session, sheetId, range) -> XlsxBlockRow[]（已经过挂点、现算和 encodeCell）。
 */

import { encodeCell } from "./xlsx-session-blocks.mjs";
import { fileRows, rowCellLookup } from "./xlsx-session-cells.mjs";
import { sessionHooks } from "./xlsx-session-hooks.mjs";
import { buildSheetLayout } from "./xlsx-session-layout.mjs";
import { sheetRowIndex } from "./xlsx-session-rows.mjs";
import { createUncachedEvaluator } from "./xlsx-session-uncached.mjs";
import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";
import { splitCellRef } from "./xlsx-xml.mjs";

/** 会话里的工作表条目；不存在抛 OFFICE_SHEET_NOT_FOUND。 */
export function sessionSheet(session, sheetId) {
  const sheet = session.sheets.find((item) => item.sheetId === sheetId);
  if (!sheet) throw new OfficeWorkerError(OFFICE_WORKER_ERROR.SHEET_NOT_FOUND, `sheet ${sheetId} not found`);
  return sheet;
}

export function sheetData(session, sheetId) {
  sessionSheet(session, sheetId);
  const index = sheetRowIndex(session, sheetId);
  const extent = sessionHooks.overlayExtent(session, sheetId);
  const baseCell = rowCellLookup(session, sheetId);
  const uncached = createUncachedEvaluator(session);
  const computedCell = (r, c) => uncached.resolve(sheetId, r, c, baseCell(r, c));
  return {
    maxRow: Math.max(index.maxRow, extent?.maxRow ?? -1),
    maxCol: Math.max(index.maxCol, extent?.maxCol ?? -1),
    baseCell,
    computedCell,
    forEachFormula(cb) {
      for (const row of fileRows(session, sheetId, 0, index.maxRow)) {
        for (const cell of row.cells) if (cell.base.f) cb(row.r, cell.c, cell.base.f);
      }
    },
    values: {
      get(ref) {
        const pos = splitCellRef(ref);
        if (!pos) return "";
        const cell = effectiveCell(session, sheetId, pos.row - 1, pos.col, computedCell);
        return cell?.v ?? "";
      },
    },
  };
}

/** 挂点优先：undefined = 没覆盖，用文件；null = 草稿清空。 */
function effectiveCell(session, sheetId, r, c, fileCell) {
  const over = sessionHooks.overlayCell(session, sheetId, r, c);
  return over === undefined ? fileCell(r, c) : over;
}

/**
 * 区域内的格子（含草稿），按行、列升序，编码成 XlsxBlockRow[]。行列 0 基、闭区间。
 * 只含有内容或有样式的格。uncached 是无缓存值公式的求值器，一次读多块时由调用方共用一个（记忆跨块）。
 */
export function readRange(session, sheetId, range, uncached = createUncachedEvaluator(session)) {
  sessionSheet(session, sheetId);
  const { r0, c0, r1, c1 } = range;
  const rows = new Map();
  for (const row of fileRows(session, sheetId, r0, r1)) {
    const cells = new Map();
    for (const { c, base } of row.cells) {
      if (c < c0 || c > c1) continue;
      const over = sessionHooks.overlayCell(session, sheetId, row.r, c);
      const cell = over === undefined ? uncached.resolve(sheetId, row.r, c, base) : over;
      if (cell) cells.set(c, cell);
    }
    rows.set(row.r, cells);
  }
  for (const extra of sessionHooks.overlayRows(session, sheetId, r0, r1, c0, c1)) {
    const cells = rows.get(extra.r) ?? new Map();
    for (const { c, ...base } of extra.cells) if (c >= c0 && c <= c1 && !cells.has(c)) cells.set(c, base);
    rows.set(extra.r, cells);
  }
  return [...rows.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([r, cells]) => ({
      r,
      cells: [...cells.entries()]
        .filter(([, base]) => hasContent(base))
        .sort((a, b) => a[0] - b[0])
        .map(([c, base]) => ({ c, ...encodeCell(session, sheetId, base) })),
    }))
    .filter((row) => row.cells.length > 0);
}

function hasContent(base) {
  return Boolean(base && (base.v !== "" || base.f || base.s));
}

/** @returns {object} XlsxSheetLayout（objects 由入口填） */
export function sheetLayout(session, sheetId) {
  sessionSheet(session, sheetId);
  return buildSheetLayout(session, sheetId);
}
