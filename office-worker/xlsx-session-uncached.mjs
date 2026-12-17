/**
 * 没有缓存值的公式格现算显示值（U-13）。
 *
 * openpyxl 等生成器只写 `<f>`、不写 `<v>`，Excel 打开时自己算；会话直接拿缓存值显示就成了空格。
 * 读格子时（readRange、sheetData.baseCell）遇到「有公式、没有缓存值」的格子，用现有公式引擎
 * （xlsx-formula.mjs）现算，结果当作文件里的缓存值用；有缓存值的格子一律照旧，不重算。
 *
 * - 取值先看草稿挂点，再看文件；文件里的格子同样没缓存值时递归现算，同一个求值器里记忆结果。
 * - 引擎不支持的函数 / 语法显示成错误格 #NAME?（Excel 遇到不认识的函数也是这样），不显示成空。
 * - 循环引用：正在算的格子再被读到时当空值，和草稿层（xlsx-draft.mjs）同口径。
 * - 递归太深（如累计列一格接一格引用）时，把深处那张表从第一行往下按序算一遍再重试，
 *   前面的格子都记住了，递归就浅；每张表只预算一次，还不行就按不支持显示。
 * - 引用到还没加载的表：记进待加载清单，这一次按不支持显示且不记忆；方法入口用
 *   readWithUncachedSources 加载这些表后重读。
 */

import { tryEvaluateSheetFormula } from "./xlsx-formula.mjs";
import { typeOfResult } from "./xlsx-range-input.mjs";
import { fileRows, rowCellLookup } from "./xlsx-session-cells.mjs";
import { sheetSourceSlots } from "./xlsx-session-core.mjs";
import { sessionHooks } from "./xlsx-session-hooks.mjs";
import { sheetRowIndex } from "./xlsx-session-rows.mjs";
import { ensureSheetSources } from "./xlsx-session-source.mjs";
import { splitCellRef } from "./xlsx-xml.mjs";

/** 算不了的公式格显示成什么（BaseCell 的 v / t）。 */
export const UNSUPPORTED_FORMULA_RESULT = Object.freeze({ v: "#NAME?", t: "e" });
/** 递归现算的深度上限；每层还有十几层解析器栈帧，再深就改成先按行序预算。 */
export const MAX_UNCACHED_DEPTH = 64;

/** 递归太深：一路抛回最外层，由它预算深处那张表后重试。 */
class DeferEvaluation extends Error {
  constructor(sheetId) {
    super(`uncached formula chain too deep in sheet ${sheetId}`);
    this.sheetId = sheetId;
  }
}

/** 引用到的表还没 ensureSheetSource：一路抛回最外层，结果不记忆。 */
class MissingSheetSource extends Error {}

/**
 * 有公式、没有缓存值的格子才需要现算：没有 `<v>`（t 为 ""），或 openpyxl 那样写了空的 `<v></v>`
 * （按数字解析成 t "n"、v ""；数字结果不可能为空）。t "str" 的空串是公式真算出了空文本，不动。
 */
const UNCACHED_TYPES = new Set(["", "n"]);

export function needsComputedValue(base) {
  return Boolean(base?.f) && base.v === "" && UNCACHED_TYPES.has(base.t);
}

function pendingSources(session) {
  return (session.derived.uncachedMissing ??= new Set());
}

/** 取出并清空现算时发现还没加载的表。 */
export function takeMissingUncachedSources(session) {
  const missing = pendingSources(session);
  const ids = [...missing];
  missing.clear();
  return ids;
}

/**
 * 方法入口用：读一遍；现算时碰到还没加载的表就加载后重读。read 可以是同步或异步函数。
 * 每轮至少多加载一张表，所以最多重读表的张数次。
 */
export async function readWithUncachedSources(session, read) {
  takeMissingUncachedSources(session);
  let result = await read();
  for (let round = 0; round < session.sheets.length; round += 1) {
    const missing = takeMissingUncachedSources(session);
    if (missing.length === 0) break;
    await ensureSheetSources(session, missing);
    result = await read();
  }
  return result;
}

/**
 * 建一个求值器。resolve(sheetId, r, c, base) 返回补上显示值的 BaseCell（行列 0 基）；
 * 不需要现算的格子原样返回同一个对象。记忆只活在这个求值器里，调用方按一次读取建一个。
 */
export function createUncachedEvaluator(session) {
  const lookups = new Map();
  const memo = new Map();
  const evaluating = new Set();
  const warmed = new Set();
  let engineByName = null;

  const fileCell = (sheetId, r, c) => {
    let lookup = lookups.get(sheetId);
    if (!lookup) lookups.set(sheetId, (lookup = rowCellLookup(session, sheetId)));
    return lookup(r, c);
  };

  const requireSource = (sheetId) => {
    if (sheetSourceSlots(session).get(sheetId)?.source) return;
    pendingSources(session).add(sheetId);
    throw new MissingSheetSource(sheetId);
  };

  const engineSheet = (sheetId, name) => ({
    name,
    values: {
      get(ref) {
        const pos = splitCellRef(ref);
        if (!pos) return "";
        requireSource(sheetId);
        const r = pos.row - 1;
        const over = sessionHooks.overlayCell(session, sheetId, r, pos.col);
        const cell = over === undefined ? fill(sheetId, r, pos.col, fileCell(sheetId, r, pos.col)) : over;
        return cell?.v ?? "";
      },
    },
    get maxRow() {
      requireSource(sheetId);
      const extent = sessionHooks.overlayExtent(session, sheetId);
      return Math.max(sheetRowIndex(session, sheetId).maxRow, extent?.maxRow ?? -1) + 1;
    },
  });

  /** 表名 → 引擎表；Excel 的表名不分大小写，精确匹配不到再按小写找。 */
  const byName = () => {
    if (engineByName) return engineByName;
    const exact = new Map();
    const lower = new Map();
    for (const sheet of session.sheets) {
      const entry = engineSheet(sheet.sheetId, sheet.name);
      exact.set(sheet.name, entry);
      if (!lower.has(sheet.name.toLowerCase())) lower.set(sheet.name.toLowerCase(), entry);
    }
    engineByName = { get: (name) => exact.get(name) ?? lower.get(String(name ?? "").toLowerCase()) };
    return engineByName;
  };

  const sheetNameOf = (sheetId) => session.sheets.find((sheet) => sheet.sheetId === sheetId)?.name ?? null;

  function evaluateFormula(sheetId, formula) {
    const names = byName();
    const self = names.get(sheetNameOf(sheetId));
    if (!self) return UNSUPPORTED_FORMULA_RESULT;
    const outcome = tryEvaluateSheetFormula(formula, self, names);
    if (outcome.ok) return { v: outcome.value, t: typeOfResult(outcome.value) };
    if (outcome.error instanceof DeferEvaluation || outcome.error instanceof MissingSheetSource) throw outcome.error;
    return UNSUPPORTED_FORMULA_RESULT;
  }

  function fill(sheetId, r, c, base) {
    if (!needsComputedValue(base)) return base;
    const key = `${sheetId}:${r}:${c}`;
    const known = memo.get(key);
    if (known) return { ...base, ...known };
    if (evaluating.has(key)) return base;
    if (evaluating.size >= MAX_UNCACHED_DEPTH) throw new DeferEvaluation(sheetId);
    evaluating.add(key);
    try {
      const result = evaluateFormula(sheetId, base.f);
      memo.set(key, result);
      return { ...base, ...result };
    } finally {
      evaluating.delete(key);
    }
  }

  /** 从第一行往下按序把这张表的无缓存公式算进记忆，之后引用它们只需浅递归。 */
  function warmUp(sheetId) {
    warmed.add(sheetId);
    for (const row of fileRows(session, sheetId, 0, sheetRowIndex(session, sheetId).maxRow)) {
      for (const { c, base } of row.cells) {
        if (!needsComputedValue(base)) continue;
        try {
          fill(sheetId, row.r, c, base);
        } catch {
          // 预算只是为了缩短递归，个别格子算不了不影响后面重试。
        }
      }
    }
  }

  /** 每轮至多多预算一张表，预算过的表不再重来，循环必然结束。 */
  function resolve(sheetId, r, c, base) {
    if (!needsComputedValue(base)) return base;
    for (;;) {
      try {
        return fill(sheetId, r, c, base);
      } catch (error) {
        if (!(error instanceof DeferEvaluation) || warmed.has(error.sheetId)) return unresolved(error, base);
        warmUp(error.sheetId);
      }
    }
  }

  return { resolve };
}

function unresolved(error, base) {
  if (error instanceof DeferEvaluation || error instanceof MissingSheetSource) return { ...base, ...UNSUPPORTED_FORMULA_RESULT };
  throw error;
}
