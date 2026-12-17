/**
 * Agent `office read_content` 读 xlsx（批 4，0.4.5.x，设计 §181、§721）：worker 方法 xlsx.readSummary。
 *
 * 按路径开临时会话（和 read_range 同一条路，不进会话表，用完即关），每张表只取：
 *   - 结构：表名、可见性、已用范围行列数（含只有格式的格）、冻结行列、合并区（列前 READ_SUMMARY_MAX_MERGES 个，另给总数）；
 *   - 从第一行起按行、列顺序的前 READ_SUMMARY_MAX_CELLS 个非空格（显示值 + 公式），多出来的标 truncated。
 * 不整本解析、不跨表求值（旧路 /secure/office/xlsx/inspect 两样都做，大表会很慢甚至超时）；
 * 值取会话的显示值（已套数字格式），和 Canvas 编辑器看到的一致。
 */

import { closeSession, ensureSheetSource, openSessionForPath, readRange, sheetLayout } from "./xlsx-session.mjs";
import { columnLabel } from "./xlsx-xml.mjs";

export const METHOD_XLSX_READ_SUMMARY = "xlsx.readSummary";
/** 每张表最多列出的非空格数（Python 截断说明用回包里的 maxCells，不另写一份）。 */
export const READ_SUMMARY_MAX_CELLS = 200;
/** 每张表最多列出的合并区个数；总数在 mergeCount。 */
export const READ_SUMMARY_MAX_MERGES = 50;
/** 找前若干格时一次读的行数；readRange 走行索引，空行不花钱，凑够就停。 */
export const READ_SUMMARY_SCAN_ROWS = 1000;

const VISIBLE = "visible";

/** 从第一行起按行、列顺序取前 maxCells 个非空格（有值或有公式）；再碰到一个就标 truncated 并停。 */
export function firstCells(session, sheetId, layout, maxCells = READ_SUMMARY_MAX_CELLS) {
  const cells = [];
  if (layout.rowCount <= 0 || layout.colCount <= 0) return { cells, truncated: false };
  const lastCol = layout.colCount - 1;
  for (let r0 = 0; r0 < layout.rowCount; r0 += READ_SUMMARY_SCAN_ROWS) {
    const r1 = Math.min(r0 + READ_SUMMARY_SCAN_ROWS, layout.rowCount) - 1;
    for (const row of readRange(session, sheetId, { r0, r1, c0: 0, c1: lastCol })) {
      for (const cell of row.cells) {
        if (!cell.v && !cell.f) continue;
        if (cells.length >= maxCells) return { cells, truncated: true };
        cells.push({ ref: `${columnLabel(cell.c)}${row.r + 1}`, value: cell.v ?? "", formula: cell.f ?? null });
      }
    }
  }
  return { cells, truncated: false };
}

/** 一张表的摘要；表 XML 先备好（大表这一步会落盘），之后 sheetLayout / readRange 都是同步的。 */
export async function summarizeSheet(session, sheet) {
  await ensureSheetSource(session, sheet.sheetId);
  const layout = sheetLayout(session, sheet.sheetId);
  const { cells, truncated } = firstCells(session, sheet.sheetId, layout);
  const merges = layout.merges ?? [];
  return {
    sheetId: sheet.sheetId,
    name: sheet.name,
    visibility: sheet.visibility ?? VISIBLE,
    rowCount: layout.rowCount,
    colCount: layout.colCount,
    freezeRows: layout.freeze?.rows ?? 0,
    freezeCols: layout.freeze?.cols ?? 0,
    merges: merges.slice(0, READ_SUMMARY_MAX_MERGES).map((merge) => merge.ref),
    mergeCount: merges.length,
    cells,
    truncated,
  };
}

/**
 * worker 方法 xlsx.readSummary。params = { path, tmpDir }，path 已由 Rust 按文件访问范围校验。
 * 返回 { maxCells, sheets: [summarizeSheet(...)] }，表按 workbook 顺序。
 */
export async function readXlsxSummary(params) {
  const session = await openSessionForPath(params.path, { tmpDir: params.tmpDir });
  try {
    const sheets = [];
    for (const sheet of session.sheets) sheets.push(await summarizeSheet(session, sheet));
    return { maxCells: READ_SUMMARY_MAX_CELLS, sheets };
  } finally {
    closeSession(session);
  }
}
