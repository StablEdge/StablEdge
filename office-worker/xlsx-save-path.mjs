/**
 * 按路径保存（设计第 11.2 节）：xlsx.applyChangeSet 带 xlsx_path / output_path 时走这里。
 *
 * 1. 一批 op 按顺序处理：改值的 op（scope=cells）按表、按行攒起来；遇到结构类 op（scope=parts）
 *    先把攒下的改值写进表 XML，再跑处理器，保证严格保序。
 * 2. 只有改值的批次：用临时会话（批 1 的 openSessionForPath）建一份草稿，同样的 op 走一遍，
 *    依赖索引找出被波及的公式，只算这些公式的新缓存值；超过 MAX_RECALC_FORMULAS 个就不算，
 *    靠 fullCalcOnLoad 交给 Excel。带结构类 op 的批次不算（行列位置可能已经变了），同样交给 Excel。
 * 3. 只改写被改到的行（xlsx-save-rows）；zip 里没改的部件原样拷贝（zip-write）。
 * 4. 一批里有处理器登记了 recalcAfter 的 op（删行列、排序、替换文本等会让公式值变的）时，
 *    在写好的输出上再开一次临时会话，重算全簿公式的缓存值，免得 Agent 读回旧值。公式超过
 *    MAX_RECALC_FORMULAS 个或重算失败就不动，仍靠 fullCalcOnLoad 交给 Excel。
 * 5. 只写到 output_path，换文件、写前基线、记版本都由宿主做。
 *
 * 依赖经 providePathSaveDeps 注入（批 1 的 zip-read / 会话模块由 xlsx-draft-register 提供），
 * 没注入时 xlsx-write 改走整份重写的旧路径（见 hasPathSaveDeps）；直接调这里仍报 OFFICE_OP_UNSUPPORTED。
 *
 * deps = {
 *   openZip(path) -> ZipReader,
 *   openAdapter(path, { tmpDir }) -> { adapter, close() } | Promise<同左>,   // 草稿适配器，只读原文件
 * }
 * tmpDir 取 output_path 的上两级（output_path 在 tmpDir/save/ 下，附录 A.7），不另加字段。
 */

import { renameSync, rmSync, statSync } from "node:fs";
import { dirname } from "node:path";

import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";
import { cellKey, keyCol, keyRow } from "./xlsx-deps.mjs";
import { XlsxDraft } from "./xlsx-draft.mjs";
import { applyDraftOps } from "./xlsx-draft-ops.mjs";
import { markDirty } from "./xlsx-draft-recalc.mjs";
import "./xlsx-op-kinds.mjs";
import { XLSX_OP_SCOPE, lookupXlsxOp, requireXlsxOp, withOpIndex } from "./xlsx-op-registry.mjs";
import { markFormulasChanged, readerParts } from "./xlsx-parts.mjs";
import { INPUT_KIND } from "./xlsx-range-input.mjs";
import { createPartsCellReader } from "./xlsx-save-read-cell.mjs";
import { rewriteSheetRows } from "./xlsx-save-rows.mjs";
import { APPROXIMATE_FN_RE, MAX_RECALC_FORMULAS } from "./xlsx-write-recalc.mjs";
import { findSheet } from "./xlsx-write-sheet.mjs";
import { writeZipFromReader } from "./zip-write.mjs";

let injected = null;

/** 会话层启动时注入依赖（见文件头）。 */
export function providePathSaveDeps(deps) {
  injected = deps;
}

/** 依赖是否已注入（批 1 的 zip-read / 会话模块合入后才是 true）。 */
export function hasPathSaveDeps() {
  return injected !== null;
}

function nested(map, key, make) {
  let inner = map.get(key);
  if (!inner) map.set(key, (inner = make()));
  return inner;
}

/** 攒改值：表部件名 → 行(1 基) → 列 → CellInput，后写的覆盖先写的。plan.styleAt 给了样式号就带上 style。 */
function collectCells(pending, parts, plan) {
  const part = parts.sheetPart(plan.sheetId);
  if (!part) throw new OfficeWorkerError(OFFICE_WORKER_ERROR.SHEET_NOT_FOUND, `sheet part missing: ${plan.sheetId}`);
  const rows = nested(pending, part, () => new Map());
  const { r0, c0, r1, c1 } = plan.range;
  for (let r = r0; r <= r1; r += 1) {
    const cols = nested(rows, r + 1, () => new Map());
    for (let c = c0; c <= c1; c += 1) {
      const input = plan.inputAt(r - r0, c - c0);
      // 没给样式时沿用同一批里先前给这格定的样式（和草稿 setInput 同口径）
      const style = plan.styleAt?.(r - r0, c - c0) ?? cols.get(c)?.style;
      cols.set(c, style === null || style === undefined ? input : { ...input, style });
    }
  }
}

/**
 * 用草稿算新缓存值：被编辑的公式 + 被波及的公式。返回 Map<sheetId, Map<行, Map<列, 结果>>>；
 * 超过上限返回 null（交给 Excel 重算）。
 */
export function recalcForSave(adapter, ops) {
  const draft = new XlsxDraft(adapter);
  draft.closed = true;
  const { changed } = applyDraftOps(draft, ops);
  const targets = [];
  for (const [sheetId, keys] of changed) {
    for (const key of new Set(keys)) {
      if (draft.editAt(sheetId, key)?.input.kind === INPUT_KIND.FORMULA) targets.push({ sheetId, key, edited: true });
    }
  }
  for (const item of markDirty(draft, changed)) {
    if (!draft.editAt(item.sheetId, item.key)) targets.push({ ...item, edited: false });
  }
  if (targets.length > MAX_RECALC_FORMULAS) return null;
  return evaluateTargets(draft, adapter, targets);
}

/** 按顺序算两遍（第二遍只补递归太深留下的）。没改过的近似函数公式沿用文件里的缓存值。 */
function evaluateTargets(draft, adapter, targets) {
  const out = new Map();
  for (let pass = 0; pass < 2; pass += 1) {
    for (const { sheetId, key, edited } of targets) {
      if (pass === 1 && !draft.isStale(sheetId, key)) continue;
      const r = keyRow(key);
      const c = keyCol(key);
      if (!edited) {
        const base = adapter.baseCell(sheetId, r, c);
        if (base?.v !== "" && base?.v !== undefined && APPROXIMATE_FN_RE.test(base?.f ?? "")) continue;
      }
      const { v } = draft.resultOf(sheetId, key);
      if (v === "" || v === undefined) continue;
      nested(nested(out, sheetId, () => new Map()), r, () => new Map()).set(c, String(v));
    }
  }
  return out;
}

/** 全簿公式重算（结构类 op 之后用，输入是写好的文件）。超过上限返回 null。 */
export function recalcAllForSave(adapter) {
  const draft = new XlsxDraft(adapter);
  draft.closed = true;
  const targets = [];
  for (const { sheetId } of draft.sheetList) {
    adapter.forEachFormula(sheetId, (r, c) => targets.push({ sheetId, key: cellKey(r, c), edited: false }));
    if (targets.length > MAX_RECALC_FORMULAS) return null;
  }
  for (const { sheetId, key } of targets) draft.markStale(sheetId, key);
  return evaluateTargets(draft, adapter, targets);
}

function needsRefresh(ops) {
  return ops.some((op) => lookupXlsxOp(op?.kind)?.recalcAfter === true);
}

/**
 * 在写好的输出上刷新公式缓存值：算完写到旁边的临时文件再换回 output_path。
 * 尽力而为：超上限、会话报错都保留原输出（已带 fullCalcOnLoad），返回重写了哪些部件。
 */
async function refreshCachedValues(deps, params) {
  const tmpDir = dirname(dirname(params.output_path));
  const staged = `${params.output_path}.recalc`;
  try {
    const { adapter, close } = await deps.openAdapter(params.output_path, { tmpDir });
    let bySheet;
    try {
      bySheet = recalcAllForSave(adapter);
    } finally {
      close?.();
    }
    if (!bySheet || bySheet.size === 0) return [];
    const reader = await deps.openZip(params.output_path);
    let rewritten;
    try {
      const parts = readerParts(reader);
      flush(parts, new Map(), byPart(parts, bySheet), { formulaTouched: false });
      const changes = parts.changes();
      writeZipFromReader(reader, staged, changes);
      rewritten = [...changes.replace.keys()];
    } finally {
      reader.close();
    }
    renameSync(staged, params.output_path);
    return rewritten;
  } catch (error) {
    rmSync(staged, { force: true });
    if (error instanceof OfficeWorkerError) return [];
    throw error;
  }
}

function onlyCellOps(ops) {
  return ops.every((op, index) => withOpIndex(index, () => requireXlsxOp(op).scope === XLSX_OP_SCOPE.CELLS));
}

/** 新缓存值。fullCalc = 没算（有结构类 op 或超上限），必须交给 Excel 重算。 */
async function cachedValues(deps, params, ops) {
  if (ops.length === 0) return { bySheet: null, fullCalc: false };
  if (!onlyCellOps(ops)) return { bySheet: null, fullCalc: true };
  const tmpDir = dirname(dirname(params.output_path));
  const { adapter, close } = await deps.openAdapter(params.xlsx_path, { tmpDir });
  try {
    const bySheet = recalcForSave(adapter, ops);
    return { bySheet, fullCalc: bySheet === null };
  } finally {
    close?.();
  }
}

function flush(parts, pending, cachedByPart, state) {
  const names = new Set([...pending.keys(), ...cachedByPart.keys()]);
  for (const part of names) {
    const xml = parts.read(part);
    if (xml === null) throw new OfficeWorkerError(OFFICE_WORKER_ERROR.SHEET_NOT_FOUND, `sheet part missing: ${part}`);
    const result = rewriteSheetRows(xml, { edits: pending.get(part) ?? new Map(), cached: cachedByPart.get(part) ?? null });
    if (result.changed) parts.write(part, result.xml);
    if (result.formulaTouched) state.formulaTouched = true;
  }
  pending.clear();
}

function byPart(parts, bySheet) {
  const out = new Map();
  if (!bySheet) return out;
  for (const [sheetId, rows] of bySheet) {
    const part = parts.sheetPart(sheetId);
    if (part) out.set(part, rows);
  }
  return out;
}

/** 按路径保存一批 op。返回 `{ output_path, bytes, rewritten_parts, copied_parts }`。 */
export async function saveXlsxByPath(params, deps = injected) {
  if (!deps) throw new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_UNSUPPORTED, "xlsx path save is not available yet");
  const ops = params.change_set?.ops ?? [];
  const recalc = await cachedValues(deps, params, ops);
  const reader = await deps.openZip(params.xlsx_path);
  const state = { formulaTouched: false, structural: false };
  let stats;
  let rewritten;
  try {
    const parts = readerParts(reader);
    const pending = new Map();
    // readCell 读写进部件后的状态：先把攒下的改值 flush 进表 XML（见 xlsx-save-read-cell）
    const cells = createPartsCellReader(parts);
    const ctx = {
      resolveSheetId: (ref) => findSheet(parts.sheets(), ref).sheetId,
      get date1904() {
        return cells.date1904;
      },
      readCell(sheetId, r0, c0) {
        if (pending.size > 0) {
          flush(parts, pending, new Map(), state);
          cells.invalidate();
        }
        return cells.readCell(sheetId, r0, c0);
      },
    };
    for (let index = 0; index < ops.length; index += 1) {
      const op = ops[index];
      const handler = withOpIndex(index, () => requireXlsxOp(op));
      if (handler.scope === XLSX_OP_SCOPE.CELLS) {
        withOpIndex(index, () => collectCells(pending, parts, handler.cells(op, ctx)));
        continue;
      }
      flush(parts, pending, new Map(), state);
      state.structural = true;
      try {
        await handler.apply(parts, op, ctx);
      } catch (error) {
        if (error instanceof OfficeWorkerError) error.message = `ops[${index}]: ${error.message}`;
        throw error;
      } finally {
        cells.invalidate();
      }
    }
    flush(parts, pending, byPart(parts, recalc.bySheet), state);
    if (state.formulaTouched || state.structural || recalc.fullCalc) markFormulasChanged(parts);
    const changes = parts.changes();
    stats = writeZipFromReader(reader, params.output_path, changes);
    rewritten = [...changes.replace.keys()];
  } finally {
    reader.close();
  }
  if (state.structural && needsRefresh(ops)) {
    const refreshed = await refreshCachedValues(deps, params);
    const newlyRewritten = refreshed.filter((part) => !rewritten.includes(part));
    if (refreshed.length > 0) {
      rewritten = [...rewritten, ...newlyRewritten];
      stats = { bytes: statSync(params.output_path).size, copied: stats.copied - newlyRewritten.length };
    }
  }
  return {
    output_path: params.output_path,
    bytes: stats.bytes,
    rewritten_parts: rewritten,
    copied_parts: stats.copied,
  };
}
