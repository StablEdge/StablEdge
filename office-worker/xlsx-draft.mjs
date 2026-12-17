/**
 * 草稿覆盖层（设计第 2、6 节）：用户还没保存的改动叠在文件内容上面，读块和公式求值都先看这里。
 *
 * 前端的操作日志才是改动的唯一来源；这里只是 worker 侧的镜像，用来求值和出块。worker 崩了，
 * 前端重开会话、把日志重放一遍就能恢复。
 *
 * 状态：
 * - edits：用户改过的格子 `{ input, s }`（input 见 xlsx-range-input；s 是样式号，填充带源格样式时会变）。
 *   值和样式都改回和文件一样时删掉。
 * - results：公式的求值结果 `{ v, t }`，包括用户新写的公式和被改动波及的文件里的公式。
 * - stale：标脏、还没算的公式。读到时才算（懒求值）；前端缓存里的当场算完。
 *
 * 文件内容经适配器读取（见 xlsx-draft-adapter.mjs），本模块不碰 zip，也不关心块缓存。
 *
 * adapter = {
 *   sheets(): [{ sheetId, name }],
 *   baseCell(sheetId, r, c): { v, t, f, s } | null,   // v：布尔为 TRUE/FALSE，公式为缓存值
 *   computedCell?(sheetId, r, c),                     // 同上，没缓存值的公式已现算（可选）
 *   maxRow(sheetId): number,
 *   forEachFormula(sheetId, cb(r, c, formulaText)),   // 共享公式已展开成文本
 * }
 */

import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";
import { DependencyIndex, cellKey, keyCol, keyRow, sheetKey } from "./xlsx-deps.mjs";
import { evaluateSheetFormula } from "./xlsx-formula.mjs";
import {
  CELL_TYPE,
  INPUT_KIND,
  inputOfCell,
  inputTextOf,
  typeOfResult,
  valueOfInput,
} from "./xlsx-range-input.mjs";
import { splitCellRef } from "./xlsx-xml.mjs";

/** 懒求值递归深度上限：再深就先用旧值，把外层公式留在 stale 里，由后台按顺序补算。 */
const MAX_EVAL_DEPTH = 1000;

function nestedGet(map, sheetId) {
  let inner = map.get(sheetId);
  if (!inner) map.set(sheetId, (inner = new Map()));
  return inner;
}

function nestedSet(map, sheetId) {
  let inner = map.get(sheetId);
  if (!inner) map.set(sheetId, (inner = new Set()));
  return inner;
}

export class XlsxDraft {
  constructor(adapter) {
    this.adapter = adapter;
    this.sheetList = adapter.sheets();
    this.idByKey = new Map(this.sheetList.map((s) => [sheetKey(s.name), s.sheetId]));
    this.nameById = new Map(this.sheetList.map((s) => [s.sheetId, s.name]));
    this.edits = new Map();
    /** sheetId → Map<行, Set<列>>，按行取草稿格子用（extraCells）。 */
    this.editRows = new Map();
    this.results = new Map();
    this.stale = new Map();
    this.evaluating = new Set();
    this.deferredReads = 0;
    this.deps = null;
    /** 后台补算队列 `[{ sheetId, key }]`（广度优先顺序），见 xlsx-draft-recalc。 */
    this.staleQueue = [];
    /** 后台补算过、还没告诉前端的格子：sheetId → Set<键>。 */
    this.drained = new Map();
    this.closed = false;
    this.drainScheduled = false;
    this.engineSheets = new Map();
    this.engineByName = new Map();
    for (const sheet of this.sheetList) {
      const engineSheet = this.makeEngineSheet(sheet.sheetId, sheet.name);
      this.engineSheets.set(sheet.sheetId, engineSheet);
      this.engineByName.set(sheet.name, engineSheet);
    }
  }

  /** 没有任何改动和脏公式：读块直接走文件，不进覆盖层。 */
  get isEmpty() {
    return this.edits.size === 0 && this.results.size === 0 && this.stale.size === 0;
  }

  get editCount() {
    let count = 0;
    for (const cells of this.edits.values()) count += cells.size;
    return count;
  }

  makeEngineSheet(sheetId, name) {
    const draft = this;
    let editMaxRow = 0;
    return {
      name,
      values: {
        get(ref) {
          const address = splitCellRef(ref);
          return address ? draft.valueAt(sheetId, address.row, address.col) : "";
        },
      },
      get maxRow() {
        return Math.max(draft.adapter.maxRow(sheetId), editMaxRow);
      },
      noteRow(row) {
        editMaxRow = Math.max(editMaxRow, row);
      },
    };
  }

  /** sheet_id 认 sheetId 或工作表名（和 xlsx-write-sheet 的 findSheet 同口径）。 */
  resolveSheetId(ref) {
    const key = String(ref ?? "").trim();
    if (this.nameById.has(key)) return key;
    const byName = this.sheetList.find((s) => s.name === key);
    if (byName) return byName.sheetId;
    const known = this.sheetList.map((s) => `${s.sheetId}:${s.name}`).join(", ");
    throw new OfficeWorkerError(OFFICE_WORKER_ERROR.SHEET_NOT_FOUND, `sheet not found: ${key} (existing: ${known})`);
  }

  sheetIdOfKey(lowerName) {
    return this.idByKey.get(lowerName) ?? null;
  }

  /** 第一次编辑时扫一遍全簿公式建依赖索引（设计第 6 节：10 万个公式约 0.2 秒）。 */
  ensureDeps() {
    if (this.deps) return this.deps;
    const deps = new DependencyIndex();
    for (const sheet of this.sheetList) {
      this.adapter.forEachFormula(sheet.sheetId, (r, c, formula) => deps.setFormula(sheet.name, r, c, formula));
    }
    this.deps = deps;
    return deps;
  }

  editAt(sheetId, key) {
    return this.edits.get(sheetId)?.get(key);
  }

  formulaAt(sheetId, r, c) {
    const edit = this.editAt(sheetId, cellKey(r, c));
    if (edit) return edit.input.kind === INPUT_KIND.FORMULA ? edit.input.formula : null;
    return this.adapter.baseCell(sheetId, r, c)?.f ?? null;
  }

  /** 当前格子的录入文本（撤销的反向 op 用）。 */
  inputAt(sheetId, r, c) {
    const edit = this.editAt(sheetId, cellKey(r, c));
    return edit ? inputTextOf(edit.input) : inputOfCell(this.adapter.baseCell(sheetId, r, c));
  }

  /** 当前格子的样式号（草稿 > 文件，没有为 0）。 */
  styleAt(sheetId, r, c) {
    return this.editAt(sheetId, cellKey(r, c))?.s ?? this.adapter.baseCell(sheetId, r, c)?.s ?? 0;
  }

  /** 写进表 XML 用的输入：样式和文件不同就带上 style（xlsx-save-rows 认）。 */
  inputForWrite(sheetId, key, edit) {
    const baseStyle = this.adapter.baseCell(sheetId, keyRow(key), keyCol(key))?.s ?? 0;
    return edit.s === baseStyle ? edit.input : { ...edit.input, style: edit.s };
  }

  /** 公式引擎读格子：草稿 > 公式结果 > 文件。 */
  valueAt(sheetId, r, c) {
    const key = cellKey(r, c);
    const edit = this.editAt(sheetId, key);
    if (edit && edit.input.kind !== INPUT_KIND.FORMULA) return valueOfInput(edit.input).v;
    if (edit || this.results.get(sheetId)?.has(key) || this.stale.get(sheetId)?.has(key)) {
      return this.resultOf(sheetId, key).v;
    }
    // 文件里没缓存值的公式按现算值参与计算（U-13）；测试用的简化适配器没有 computedCell。
    const fileCell = this.adapter.computedCell ? this.adapter.computedCell(sheetId, r, c) : this.adapter.baseCell(sheetId, r, c);
    return fileCell?.v ?? "";
  }

  /** 公式格的结果；还脏着就现算。 */
  resultOf(sheetId, key) {
    if (this.stale.get(sheetId)?.has(key)) this.evaluate(sheetId, key);
    const result = this.results.get(sheetId)?.get(key);
    if (result) return result;
    const base = this.adapter.baseCell(sheetId, keyRow(key), keyCol(key));
    return { v: base?.v ?? "", t: base?.t ?? CELL_TYPE.EMPTY };
  }

  isStale(sheetId, key) {
    return this.stale.get(sheetId)?.has(key) ?? false;
  }

  markStale(sheetId, key) {
    nestedSet(this.stale, sheetId).add(key);
  }

  /**
   * 求一个公式格的值并存进 results。带环（正在算的格子又被读到）时用旧值；
   * 递归太深时也用旧值，并把这一格留在 stale 里等后台按顺序补算。
   */
  evaluate(sheetId, key) {
    const id = `${sheetId}:${key}`;
    if (this.evaluating.has(id)) return;
    if (this.evaluating.size >= MAX_EVAL_DEPTH) {
      this.deferredReads += 1;
      return;
    }
    const r = keyRow(key);
    const c = keyCol(key);
    const formula = this.formulaAt(sheetId, r, c);
    const deferredBefore = this.deferredReads;
    this.evaluating.add(id);
    try {
      if (formula === null) {
        this.results.get(sheetId)?.delete(key);
        return;
      }
      const engineSheet = this.engineSheets.get(sheetId);
      const value = evaluateSheetFormula(formula, engineSheet, this.engineByName);
      nestedGet(this.results, sheetId).set(key, this.resultFor(sheetId, r, c, formula, value));
    } finally {
      this.evaluating.delete(id);
      if (this.deferredReads === deferredBefore || formula === null) this.stale.get(sheetId)?.delete(key);
    }
  }

  /** 引擎算不出（返回空）时：公式没改过就沿用文件里的缓存值，和保存时的重算规则一致。 */
  resultFor(sheetId, r, c, formula, value) {
    if (value === "") {
      const base = this.adapter.baseCell(sheetId, r, c);
      if (base?.f === formula && base.v !== "") return { v: base.v, t: base.t };
    }
    return { v: value, t: typeOfResult(value) };
  }

  /**
   * 写一格（input 已解析）。style 为样式号，null / undefined 保留当前样式。
   * 值和样式都改回和文件一样时去掉草稿；公式格进 stale。
   * 返回这一格的公式文本（没有公式为 null），依赖索引据此更新。
   */
  setInput(sheetId, r, c, input, style) {
    const key = cellKey(r, c);
    const base = this.adapter.baseCell(sheetId, r, c);
    const edits = nestedGet(this.edits, sheetId);
    const rows = nestedGet(this.editRows, sheetId);
    const previous = edits.get(key);
    const s = style ?? previous?.s ?? base?.s ?? 0;
    const sameAsBase = inputTextOf(input) === inputOfCell(base) && s === (base?.s ?? 0);
    if (sameAsBase) {
      edits.delete(key);
      rows.get(r)?.delete(c);
    } else {
      edits.set(key, { input, s });
      if (!rows.has(r)) rows.set(r, new Set());
      rows.get(r).add(c);
      this.engineSheets.get(sheetId)?.noteRow(r);
    }
    this.results.get(sheetId)?.delete(key);
    const formula = sameAsBase ? (base?.f ?? null) : input.kind === INPUT_KIND.FORMULA ? input.formula : null;
    if (formula) this.markStale(sheetId, key);
    else this.stale.get(sheetId)?.delete(key);
    this.ensureDeps().setFormula(this.nameById.get(sheetId), r, c, formula);
    return formula;
  }

  /** 读块时每格先问这里（挂点 overlayCell）。没有覆盖返回 undefined。 */
  cell(sheetId, r, c) {
    if (this.isEmpty) return undefined;
    const key = cellKey(r, c);
    const edit = this.editAt(sheetId, key);
    if (edit) {
      if (edit.input.kind === INPUT_KIND.FORMULA) {
        return { c, s: edit.s, ...this.resultOf(sheetId, key), f: edit.input.formula };
      }
      return { c, s: edit.s, ...valueOfInput(edit.input) };
    }
    if (!this.results.get(sheetId)?.has(key) && !this.isStale(sheetId, key)) return undefined;
    const base = this.adapter.baseCell(sheetId, r, c);
    if (!base) return undefined;
    return { c, s: base.s, ...this.resultOf(sheetId, key), f: base.f };
  }

  /** 这片区域里只在草稿里有、文件里没有的格子（挂点 overlayRows），按行分组返回 `[{ r, cells }]`。 */
  extraRows(sheetId, r0, r1, c0, c1) {
    const rows = this.editRows.get(sheetId);
    if (!rows || rows.size === 0) return [];
    const out = [];
    for (let r = r0; r <= r1; r += 1) {
      const cols = rows.get(r);
      if (!cols || cols.size === 0) continue;
      const cells = [];
      for (const c of cols) {
        if (c < c0 || c > c1 || this.adapter.baseCell(sheetId, r, c)) continue;
        const resolved = this.cell(sheetId, r, c);
        if (resolved && resolved.t !== CELL_TYPE.EMPTY) cells.push(resolved);
      }
      if (cells.length > 0) out.push({ r, cells: cells.sort((a, b) => a.c - b.c) });
    }
    return out;
  }
}
