/**
 * 条件格式命中（Excel Canvas 会话，0.4.5.x）：readBlocks 每块调 cfHitsForBlock 填 block.cf（XlsxCfHit[]）。
 *
 * - 规则读表 XML `<sheetData>` 之后那段，解析和逐格判定在 xlsx-cf-rules.mjs。不做 iconSet。
 * - 每表一份缓存 session.derived.cf：规则 + 整片统计（前 N 项、平均值、重复 / 唯一值、色阶、数据条），
 *   统计用到才算、每条规则算一次；rev 变了换新缓存，编辑回包有变化（含轮询补算）或换底稿时整份丢掉。
 * - 判定读含草稿的当前值；expression / cellIs 的公式走公式引擎（xlsx-formula.mjs），算不出按不命中。
 *   跨表引用的表没备好（入口只 ensure 了块所在的表）时按空值。
 * - 合并：按 priority 升序，dxf 取第一条命中的样式规则，fill / bar 各取第一条；stopIfTrue 命中后不看后面的规则。
 * - 只算到数据末行 / 末列（整列规则不铺满百万行）。
 * - 编辑后刷新：withCfRefresh 把和规则区域相交的已缓存块并进 invalidBlocks，前端标旧重取
 *   （改一个值，整片的前 N 项、色阶、数据条都可能变）。
 */
import { parseCfRules, rangeStats, ruleOutcome } from "./xlsx-cf-rules.mjs";
import { evaluateSheetFormula, shiftFormulaRefs } from "./xlsx-formula.mjs";
import { BLOCK_COLS, BLOCK_ROWS } from "./xlsx-session-constants.mjs";
import { sessionHooks } from "./xlsx-session-hooks.mjs";
import { sheetRowIndex } from "./xlsx-session-rows.mjs";
import { sheetData } from "./xlsx-session-sheet.mjs";
import { sheetSource } from "./xlsx-session-source.mjs";

const EMPTY_DATA = Object.freeze({ maxRow: -1, maxCol: -1, values: { get: () => "" } });
/** 统计还没算的占位（rangeStats 自己会返回 null / undefined，不能拿它们当“没算”）。 */
const NOT_COMPUTED = Symbol("cf-stats-not-computed");

const textOf = (value) => (value == null ? "" : String(value));
const blockId = (key) => `${key.sheetId}:${key.br}:${key.bc}`;

function safeSheetData(session, sheetId) {
  try {
    return sheetData(session, sheetId);
  } catch {
    return EMPTY_DATA;
  }
}

/** 公式引擎的表对象（{ name, values.get(ref), maxRow }），取值懒加载。 */
function engineSheet(session, sheet) {
  let data = null;
  const load = () => {
    data ??= safeSheetData(session, sheet.sheetId);
    return data;
  };
  return {
    name: sheet.name,
    values: { get: (ref) => textOf(load().values.get(ref)) },
    get maxRow() {
      return load().maxRow + 1;
    },
  };
}

function cacheOf(session) {
  const current = session.derived.cf;
  if (current && current.rev === session.rev) return current;
  const fresh = { rev: session.rev, sheets: new Map(), byName: null };
  session.derived.cf = fresh;
  return fresh;
}

function engineByName(session, cache) {
  cache.byName ??= new Map(session.sheets.map((sheet) => [sheet.name, engineSheet(session, sheet)]));
  return cache.byName;
}

function sheetRules(session, sheetId) {
  const source = sheetSource(session, sheetId);
  const index = sheetRowIndex(session, sheetId);
  return parseCfRules(source.slice(index.dataEnd, source.byteLength).toString("utf8"));
}

function buildState(session, cache, sheetId) {
  const rules = sheetRules(session, sheetId);
  if (rules.length === 0) return { rules };
  const data = sheetData(session, sheetId);
  const name = session.sheets.find((sheet) => sheet.sheetId === sheetId)?.name;
  const evaluate = (formula) => {
    const byName = engineByName(session, cache);
    return evaluateSheetFormula(formula, byName.get(name), byName);
  };
  const ctx = {
    maxRow: data.maxRow,
    maxCol: data.maxCol,
    cellText(r, c) {
      const over = sessionHooks.overlayCell(session, sheetId, r, c);
      return textOf((over === undefined ? data.computedCell(r, c) : over)?.v);
    },
    evalFormula: evaluate,
    evalShifted(rule, index, r, c) {
      const formula = rule.formulas[index];
      return formula ? evaluate(shiftFormulaRefs(formula, r - rule.anchor.r, c - rule.anchor.c)) : "";
    },
  };
  return { rules, ctx, stats: rules.map(() => NOT_COMPUTED) };
}

function sheetState(session, sheetId) {
  const cache = cacheOf(session);
  let state = cache.sheets.get(sheetId);
  if (!state) {
    state = buildState(session, cache, sheetId);
    cache.sheets.set(sheetId, state);
  }
  return state;
}

function statsOf(state, index) {
  if (state.stats[index] === NOT_COMPUTED) state.stats[index] = rangeStats(state.rules[index], state.ctx);
  return state.stats[index];
}

/** 规则框和区域的交集（再截到数据末行 / 末列）；不相交给 null。 */
function clip(box, bounds, maxRow, maxCol) {
  const out = {
    r0: Math.max(box.r0, bounds.r0),
    r1: Math.min(box.r1, bounds.r1, maxRow),
    c0: Math.max(box.c0, bounds.c0),
    c1: Math.min(box.c1, bounds.c1, maxCol),
  };
  return out.r0 > out.r1 || out.c0 > out.c1 ? null : out;
}

function mergeOutcome(hit, outcome) {
  if (outcome.dxf !== undefined && hit.dxf === undefined) hit.dxf = outcome.dxf;
  if (outcome.fill && !hit.fill) hit.fill = outcome.fill;
  if (outcome.bar && !hit.bar) hit.bar = outcome.bar;
}

function applyRule(state, index, bounds, hits, stopped) {
  const rule = state.rules[index];
  const { ctx } = state;
  for (const box of rule.boxes) {
    const area = clip(box, bounds, ctx.maxRow, ctx.maxCol);
    if (!area) continue;
    const stats = statsOf(state, index);
    if (stats === undefined) return;
    for (let r = area.r0; r <= area.r1; r += 1) {
      for (let c = area.c0; c <= area.c1; c += 1) {
        const id = `${r}:${c}`;
        if (stopped.has(id)) continue;
        const outcome = ruleOutcome(rule, stats, ctx.cellText(r, c), r, c, ctx);
        if (!outcome) continue;
        const hit = hits.get(id) ?? { r, c };
        mergeOutcome(hit, outcome);
        hits.set(id, hit);
        if (rule.stopIfTrue) stopped.add(id);
      }
    }
  }
}

/**
 * 一块的条件格式命中（行列 0 基、闭区间 bounds），按行、列升序。入口已 ensure 过这张表。
 * 条件格式只管显示：规则写坏了、引擎抛错时这块不带命中，不让读块失败。
 */
export function cfHitsForBlock(session, sheetId, bounds) {
  try {
    const state = sheetState(session, sheetId);
    if (state.rules.length === 0) return [];
    const hits = new Map();
    const stopped = new Set();
    state.rules.forEach((_rule, index) => applyRule(state, index, bounds, hits, stopped));
    return [...hits.values()].sort((a, b) => a.r - b.r || a.c - b.c);
  } catch {
    return [];
  }
}

/** 换底稿等：整份丢掉。 */
export function dropCfCache(session) {
  if (session?.derived) session.derived.cf = null;
}

function hasRulesIn(session, key) {
  try {
    const { rules } = sheetState(session, key.sheetId);
    const r0 = key.br * BLOCK_ROWS;
    const c0 = key.bc * BLOCK_COLS;
    const bounds = { r0, r1: r0 + BLOCK_ROWS - 1, c0, c1: c0 + BLOCK_COLS - 1 };
    const unbounded = Number.MAX_SAFE_INTEGER;
    return rules.some((rule) => rule.boxes.some((box) => clip(box, bounds, unbounded, unbounded)));
  } catch {
    return false;
  }
}

/**
 * 编辑回包后处理：有变化（补丁或失效块）就丢缓存，并把和规则区域相交的已缓存块并进 invalidBlocks。
 * layoutChanged 的表前端会整表作废，不重复列。
 */
export function withCfRefresh(session, result, cachedBlocks) {
  if (result.patches.length === 0 && result.invalidBlocks.length === 0) return result;
  dropCfCache(session);
  if (!Array.isArray(cachedBlocks) || cachedBlocks.length === 0) return result;
  const wholeSheets = new Set(result.layoutChanged);
  const seen = new Set(result.invalidBlocks.map(blockId));
  const extra = [];
  for (const key of cachedBlocks) {
    const id = blockId(key);
    if (wholeSheets.has(key.sheetId) || seen.has(id) || !hasRulesIn(session, key)) continue;
    seen.add(id);
    extra.push(key);
  }
  return extra.length === 0 ? result : { ...result, invalidBlocks: [...result.invalidBlocks, ...extra] };
}
