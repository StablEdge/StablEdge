/**
 * xlsx_move_range（剪切后粘贴 = 搬动）的规划与引用改写，纯函数，不碰 XML。
 * worker 的草稿覆盖层和保存写入都按这里的结果执行，Agent 和人工共用一套规则（照 Excel 的剪切粘贴）：
 * - 整个工作簿里，完全落在源区里的引用跟着搬到目标位置（不管有没有 $，跨表时换表名前缀）；
 * - 完全落在被覆盖的目标区（且不在源区里）的引用变 `#REF!`；只沾到一部分的引用不动；
 * - 被搬走的格子换了所在表时，它公式里不带前缀、指向原表的引用补上原表前缀；
 * - 合并单元格被源区或目标区切开时拒绝（OP_INVALID），和 Excel 的「不能更改合并单元格的一部分」一致。
 *
 * 位置口径跟批 3 的 xlsx-ref-shift.mjs 一样：行、列都 1 基（列 A = 1），区间 {top,left,bottom,right} 闭区间。
 * 共享公式（t="shared"）由调用方先展开成普通公式再交进来。
 */

import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";
import { MAX_COL, MAX_ROW, REF_ERROR, mapFormulaRefs, parseRangeText, quoteSheetName } from "./xlsx-ref-shift.mjs";
import { columnLabel } from "./xlsx-xml.mjs";

/** 一次搬动最多的格数，和复制、填充上限一致；超出明确报错，不截断。 */
export const MOVE_MAX_CELLS = 2_000_000;

function invalid(message) {
  return new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, message);
}

function sameSheet(a, b) {
  return a !== null && b !== null && String(a).toLowerCase() === String(b).toLowerCase();
}

function rectFromRef(ref) {
  const to = ref.to ?? ref.from;
  return {
    top: Math.min(ref.from.row ?? 1, to.row ?? MAX_ROW),
    left: Math.min(ref.from.col ?? 1, to.col ?? MAX_COL),
    bottom: Math.max(ref.from.row ?? 1, to.row ?? MAX_ROW),
    right: Math.max(ref.from.col ?? 1, to.col ?? MAX_COL),
  };
}

/** 整列引用（A:C）补成 1..MAX_ROW 行，整行引用（3:5）补成 1..MAX_COL 列。 */
function rectOfFormulaRef(ref) {
  if (ref.kind === "cols") {
    return { top: 1, bottom: MAX_ROW, left: Math.min(ref.from.col, ref.to.col), right: Math.max(ref.from.col, ref.to.col) };
  }
  if (ref.kind === "rows") {
    return { left: 1, right: MAX_COL, top: Math.min(ref.from.row, ref.to.row), bottom: Math.max(ref.from.row, ref.to.row) };
  }
  return rectFromRef(ref);
}

export function rectContains(outer, inner) {
  return inner.top >= outer.top && inner.bottom <= outer.bottom && inner.left >= outer.left && inner.right <= outer.right;
}

export function rectsIntersect(a, b) {
  return a.top <= b.bottom && b.top <= a.bottom && a.left <= b.right && b.left <= a.right;
}

function parseAddress(text, label) {
  const ref = parseRangeText(text);
  if (!ref) throw invalid(`xlsx_move_range: bad ${label} ${JSON.stringify(text)}`);
  return ref;
}

function checkMerges(merges, rect, label) {
  for (const mergeText of merges ?? []) {
    const ref = parseRangeText(mergeText);
    if (!ref) continue;
    const merge = rectFromRef(ref);
    if (rectsIntersect(merge, rect) && !rectContains(rect, merge)) {
      throw invalid(`xlsx_move_range: ${label} cuts through merged cells ${mergeText}`);
    }
  }
}

/**
 * 规划一次搬动。params：
 * - `sheetName` / `destSheetName`：源表、目标表的名字（destSheetName 不传 = 同一张表）
 * - `source`：源区 A1 地址（"B2:D9" / "B2"），`destCell`：目标区左上角（"F2"）
 * - `sourceMerges` / `destMerges`：两张表现有的合并区地址列表（同表时传同一份即可）
 * 返回 `{ sheetName, destSheetName, src, dest, dRow, dCol, noop }`；地址、越界、超量、切开合并区时抛 OP_INVALID。
 */
export function planMoveRange(params) {
  const sheetName = String(params?.sheetName ?? "");
  const destSheetName = params?.destSheetName == null ? sheetName : String(params.destSheetName);
  if (!sheetName) throw invalid("xlsx_move_range: missing sheet");
  const src = rectFromRef(parseAddress(params.source, "source"));
  const anchor = parseAddress(params.destCell, "dest_cell");
  if (anchor.to) throw invalid("xlsx_move_range: dest_cell must be a single cell");
  const dRow = anchor.from.row - src.top;
  const dCol = anchor.from.col - src.left;
  const dest = { top: src.top + dRow, left: src.left + dCol, bottom: src.bottom + dRow, right: src.right + dCol };
  if (dest.bottom > MAX_ROW || dest.right > MAX_COL) throw invalid("xlsx_move_range: destination exceeds sheet bounds");
  const cells = (src.bottom - src.top + 1) * (src.right - src.left + 1);
  if (cells > MOVE_MAX_CELLS) throw invalid(`xlsx_move_range: ${cells} cells exceeds ${MOVE_MAX_CELLS}`);
  const crossSheet = !sameSheet(sheetName, destSheetName);
  checkMerges(params.sourceMerges, src, "source");
  checkMerges(crossSheet ? params.destMerges : excludeInside(params.sourceMerges, src), dest, "destination");
  return { sheetName, destSheetName, src, dest, dRow, dCol, noop: !crossSheet && dRow === 0 && dCol === 0 };
}

/** 同表搬动时，源区里的合并区会跟着走，不算挡在目标区里。 */
function excludeInside(merges, rect) {
  return (merges ?? []).filter((text) => {
    const ref = parseRangeText(text);
    return !ref || !rectContains(rect, rectFromRef(ref));
  });
}

/** 源区里 (row, col) 搬到哪；不在源区返回 null。 */
export function movedPosition(row, col, plan) {
  if (row < plan.src.top || row > plan.src.bottom || col < plan.src.left || col > plan.src.right) return null;
  return { row: row + plan.dRow, col: col + plan.dCol };
}

/** sheet 表上的 rect 是否完全被这次搬动覆盖（在目标区里、又不是被搬走的那块）。 */
export function isOverwritten(sheet, rect, plan) {
  if (!sameSheet(sheet, plan.destSheetName) || !rectContains(plan.dest, rect)) return false;
  return !(sameSheet(sheet, plan.sheetName) && rectContains(plan.src, rect));
}

function isInsideSource(sheet, rect, plan) {
  return sameSheet(sheet, plan.sheetName) && rectContains(plan.src, rect);
}

function translatePoint(point, plan) {
  return {
    ...point,
    ...(point.row !== undefined ? { row: point.row + plan.dRow } : {}),
    ...(point.col !== undefined ? { col: point.col + plan.dCol } : {}),
  };
}

function prefixFor(ref, target, newHost) {
  if (!ref.prefix && sameSheet(target, newHost)) return null;
  if (ref.prefix && sameSheet(target, ref.sheet)) return ref.prefix;
  return quoteSheetName(target);
}

/**
 * 按这次搬动改写一条公式。`oldHost` 是公式原来所在的表，`newHost` 是改写后所在的表：
 * 被搬走的格子传 (源表, 目标表)，其余格子两者相同；定义名称等没有所在表的传 null。
 */
export function rewriteFormulaForMove(formula, oldHost, newHost, plan) {
  return mapFormulaRefs(formula, (ref, external) => {
    if (external || ref.kind === "error" || ref.kind === "3d") return undefined;
    const target = ref.sheet ?? oldHost;
    if (target === null) return undefined;
    const rect = rectOfFormulaRef(ref);
    if (isInsideSource(target, rect, plan)) {
      const moved = { ...ref, from: translatePoint(ref.from, plan), to: ref.to ? translatePoint(ref.to, plan) : null };
      return { ...moved, prefix: prefixFor(ref, plan.destSheetName, newHost) };
    }
    if (isOverwritten(target, rect, plan)) {
      const prefix = prefixFor(ref, target, newHost);
      return `${prefix ? `${prefix}!` : ""}${REF_ERROR}`;
    }
    if (sameSheet(oldHost, newHost)) return undefined;
    const prefix = prefixFor(ref, target, newHost);
    return prefix === ref.prefix ? undefined : { ...ref, prefix };
  });
}

/** 1 基区间 → "B2:D9" / "B2"（columnLabel 是 0 基列号）。 */
export function rectText(rect) {
  const a = `${columnLabel(rect.left - 1)}${rect.top}`;
  const b = `${columnLabel(rect.right - 1)}${rect.bottom}`;
  return a === b ? a : `${a}:${b}`;
}

/**
 * 区域型属性（合并区、条件格式 / 数据验证的 sqref、超链接 ref、数组公式 ref）随搬动拆分：
 * `sheet` 是这份 sqref 所在的表。返回 `{ keep, moved }` 两个地址数组：
 * keep 留在原表（被目标区完全覆盖的部分已去掉），moved 是完全在源区里、平移后归目标表的部分。
 * 只沾到源区一部分的区域原样留在 keep 里（Excel 也不拆它）。
 */
export function splitSqrefForMove(sqref, sheet, plan) {
  const keep = [];
  const moved = [];
  for (const part of String(sqref ?? "").split(/\s+/).filter(Boolean)) {
    const ref = parseRangeText(part);
    if (!ref) {
      keep.push(part);
      continue;
    }
    const rect = rectFromRef(ref);
    if (isInsideSource(sheet, rect, plan)) {
      moved.push(
        rectText({ top: rect.top + plan.dRow, left: rect.left + plan.dCol, bottom: rect.bottom + plan.dRow, right: rect.right + plan.dCol }),
      );
    } else if (!isOverwritten(sheet, rect, plan)) {
      keep.push(part);
    }
  }
  return { keep, moved };
}
