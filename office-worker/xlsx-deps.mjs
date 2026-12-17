/**
 * 公式依赖索引（设计第 6 节）：记下每个公式引用了哪些区间，改了格子后找出所有直接、间接依赖它的公式。
 *
 * - 反向索引按「表 + 列」存区间：跨度不超过 WIDE_COL_SPAN 列的区间拆到每一列上，
 *   更宽的（整行、A:XFD 这类）放进这张表的 wide 列表，逐个比对。
 * - 查一批改动时先按列分组、行号排序，每个区间用二分判断有没有改动落在里面，
 *   粘贴 10 万格也不会退化成「格数 × 公式数」。
 * - 易变公式（TODAY、INDIRECT、名称引用等，见 xlsx-formula-refs）每次改动都算脏。
 * - 带环也能结束：已经标脏的公式不再入队。
 *
 * 表名按小写存（Excel 表名不分大小写）；格子键 = 行 × COL_STRIDE + 列（行 1 基、列 0 基）。
 */

import { formulaRefs } from "./xlsx-formula-refs.mjs";

export const COL_STRIDE = 16384;
const WIDE_COL_SPAN = 64;
const FORMULA_ID_SEPARATOR = "\u0001";

export function cellKey(r, c) {
  return r * COL_STRIDE + c;
}

export function keyRow(key) {
  return Math.floor(key / COL_STRIDE);
}

export function keyCol(key) {
  return key % COL_STRIDE;
}

export function sheetKey(name) {
  return String(name ?? "").toLowerCase();
}

function formulaId(sheet, key) {
  return `${sheet}${FORMULA_ID_SEPARATOR}${key}`;
}

/** 有序数组里第一个 ≥ value 的下标。 */
function lowerBound(sorted, value) {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function anyRowWithin(sortedRows, minRow, maxRow) {
  const index = lowerBound(sortedRows, minRow);
  return index < sortedRows.length && sortedRows[index] <= maxRow;
}

/** 一批格子键 → Map<列, 升序行号数组>。 */
function rowsByColumn(keys) {
  const byCol = new Map();
  for (const key of keys) {
    const col = keyCol(key);
    let rows = byCol.get(col);
    if (!rows) byCol.set(col, (rows = []));
    rows.push(keyRow(key));
  }
  for (const rows of byCol.values()) rows.sort((a, b) => a - b);
  return byCol;
}

export class DependencyIndex {
  constructor() {
    /** 表名 → { cols: Map<列, Set<区间项>>, wide: Set<区间项> } */
    this.sheets = new Map();
    /** 公式 id → { sheet, key, entries, volatile } */
    this.formulas = new Map();
    this.volatile = new Set();
  }

  get size() {
    return this.formulas.size;
  }

  sheetSlot(sheet) {
    let slot = this.sheets.get(sheet);
    if (!slot) this.sheets.set(sheet, (slot = { cols: new Map(), wide: new Set() }));
    return slot;
  }

  /** 登记 / 替换 / 删除（formula 为 null 或空）一个格子的公式。 */
  setFormula(sheetName, r, c, formula) {
    const sheet = sheetKey(sheetName);
    const key = cellKey(r, c);
    const id = formulaId(sheet, key);
    this.remove(id);
    if (!formula) return;
    const { refs, volatile } = formulaRefs(formula);
    const entries = [];
    for (const ref of refs) {
      const entry = { id, minRow: ref.minRow, maxRow: ref.maxRow, minCol: ref.minCol, maxCol: ref.maxCol };
      const slot = this.sheetSlot(ref.sheet === null ? sheet : sheetKey(ref.sheet));
      if (ref.maxCol - ref.minCol + 1 > WIDE_COL_SPAN) {
        slot.wide.add(entry);
      } else {
        for (let col = ref.minCol; col <= ref.maxCol; col += 1) {
          let set = slot.cols.get(col);
          if (!set) slot.cols.set(col, (set = new Set()));
          set.add(entry);
        }
      }
      entries.push({ entry, slot });
    }
    this.formulas.set(id, { sheet, key, entries, volatile });
    if (volatile) this.volatile.add(id);
  }

  remove(id) {
    const old = this.formulas.get(id);
    if (!old) return;
    for (const { entry, slot } of old.entries) {
      if (slot.wide.delete(entry)) continue;
      for (let col = entry.minCol; col <= entry.maxCol; col += 1) slot.cols.get(col)?.delete(entry);
    }
    this.formulas.delete(id);
    this.volatile.delete(id);
  }

  /** 直接引用了这批格子（同一张表）的公式 id。 */
  directDependents(sheetName, keys) {
    const slot = this.sheets.get(sheetKey(sheetName));
    const found = new Set();
    if (!slot || keys.length === 0) return found;
    const byCol = rowsByColumn(keys);
    for (const [col, rows] of byCol) {
      for (const entry of slot.cols.get(col) ?? []) {
        if (!found.has(entry.id) && anyRowWithin(rows, entry.minRow, entry.maxRow)) found.add(entry.id);
      }
    }
    for (const entry of slot.wide) {
      if (found.has(entry.id)) continue;
      for (const [col, rows] of byCol) {
        if (col >= entry.minCol && col <= entry.maxCol && anyRowWithin(rows, entry.minRow, entry.maxRow)) {
          found.add(entry.id);
          break;
        }
      }
    }
    return found;
  }

  /**
   * 改动（Map<表名, 格子键数组>）→ 所有受影响公式，按广度优先的顺序（离改动近的在前）。
   * 易变公式每次都算脏，并且当作改动源：引用了它们的公式也要重算。
   * 返回 `[{ sheet: 小写表名, key }]`。
   */
  collectDirty(changes) {
    const seen = new Set();
    const order = [];
    let frontier = new Map();
    const enqueue = (sheet, key) => {
      if (!frontier.has(sheet)) frontier.set(sheet, []);
      frontier.get(sheet).push(key);
    };
    for (const [sheet, keys] of changes) {
      for (const key of keys) enqueue(sheetKey(sheet), key);
    }
    for (const id of this.volatile) {
      const formula = this.formulas.get(id);
      seen.add(id);
      order.push({ sheet: formula.sheet, key: formula.key });
      enqueue(formula.sheet, formula.key);
    }
    while (frontier.size > 0) {
      const next = new Map();
      for (const [sheet, keys] of frontier) {
        for (const id of this.directDependents(sheet, keys)) {
          if (seen.has(id)) continue;
          seen.add(id);
          const formula = this.formulas.get(id);
          order.push({ sheet: formula.sheet, key: formula.key });
          if (!next.has(formula.sheet)) next.set(formula.sheet, []);
          next.get(formula.sheet).push(formula.key);
        }
      }
      frontier = next;
    }
    return order;
  }
}
