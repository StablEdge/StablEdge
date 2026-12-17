/* pc.scroll_until：滚动容器直到目标控件或正文文字（text_contains）出现在屏幕上（判定见 text-match.mjs）。
 * 循环放在 Worker：每一步只发一次很短的宿主调用（ui_find 或一次滚动），
 * 不会撞上单次 hostCall 的 30 秒超时；每次滚动都是独立的输入调用，宿主会各自检查 FAILSAFE。
 * 纯逻辑：hostCall / now / sleep / makeError 都由调用方注入，便于单测。 */
import {
  FIND_MAX_TIMEOUT_MS, FIND_MIN_TIMEOUT_MS, FIND_MAX_DEPTH, FIND_MAX_NODES, TEXT_CONTAINS_MAX_CHARS,
  parseTextContains, findBudget, findVisible,
} from "./text-match.mjs";

export { FIND_MAX_TIMEOUT_MS, FIND_MIN_TIMEOUT_MS, FIND_MAX_DEPTH, FIND_MAX_NODES, TEXT_CONTAINS_MAX_CHARS };

export const DIR = Object.freeze({ UP: "up", DOWN: "down", LEFT: "left", RIGHT: "right" });
export const UNIT = Object.freeze({ LINE: "line", PAGE: "page" });
export const DIRECTIONS = Object.freeze(Object.values(DIR));
export const UNITS = Object.freeze(Object.values(UNIT));
export const DEFAULT_DIRECTION = DIR.DOWN;
export const DEFAULT_UNIT = UNIT.PAGE;
export const DEFAULT_STEP = 1;
export const MAX_STEP = 10;
export const DEFAULT_MAX_STEPS = 20;
export const MAX_MAX_STEPS = 100;
export const MIN_TIMEOUT_MS = 1000;
export const DEFAULT_TIMEOUT_MS = 20000;
/* worker.invoke 不把调用方的截止时间传给 Worker；调用方默认 30000ms 超时后宿主既不杀 Worker、也丢弃迟到应答。
 * 上限若超过它，调用方已超时而循环仍在滚动、继续发输入（孤儿循环）。所以必须小于 30000，
 * 并给最后一次宿主调用的超出量与 IPC 往返留出余量。超过上限报 BAD_ARGS，不截断。 */
export const MAX_TIMEOUT_MS = 25000;
export const MAX_INDEX = 200;
/* 滚轮兜底：没有"页"的概念，page 按固定格数换算 */
export const WHEEL_NOTCHES_PER_LINE = 1;
export const WHEEL_NOTCHES_PER_PAGE = 3;
/* 滚动后等界面（平滑滚动动画、虚拟列表重建）稳定再找 */
export const WHEEL_SETTLE_MS = 200;
export const PATTERN_SETTLE_MS = 50;
/* ScrollPattern 到底判定：Chromium 等异步 provider 滚完立刻读位置可能还是旧值，moved:false 后等一下再只读复查 */
export const PATTERN_RECHECK_MS = 300;
/* 复查后仍没动、又没到硬边界：连续这么多次才判定到底，中间动过一次就清零 */
export const MAX_UNCONFIRMED_STILL = 2;
export const PERCENT_MIN = 0;
export const PERCENT_MAX = 100;
// 与 uia-scroll.cs 的 MoveEpsilonPercent 一致
export const MOVE_EPSILON_PERCENT = 0.000001;
/* ui_scroll 的单次预算 budget_ms 上下限：与 host-scroll.ps1 的 UI_SCROLL_BUDGET_MIN_MS / UI_SCROLL_BUDGET_MAX_MS、
 * uia-scroll.cs 的 BudgetMinMs / ScrollBudgetMs 取值一致 */
export const UI_SCROLL_BUDGET_MIN_MS = 500;
export const UI_SCROLL_BUDGET_MAX_MS = 15000;
/* 复查 get 的最小预算：宿主 budget_ms 的下限，低于它宿主报 BAD_ARGS，所以剩余不够就不复查 */
export const RECHECK_GET_RESERVE_MS = UI_SCROLL_BUDGET_MIN_MS;
/* 一次滚动之后必须留下的时间：复查等待 + 复查 get 最小预算 + 一次最小查找（≥ 稳定等待 + 最小查找）。
 * 滚动的 budget_ms = min(UI_SCROLL_BUDGET_MAX_MS, 剩余 - 本值) */
export const STEP_RESERVE_MS = PATTERN_RECHECK_MS + RECHECK_GET_RESERVE_MS + FIND_MIN_TIMEOUT_MS;
/* 不计入预算的固定开销（滚轮的移动鼠标 + 发事件、IPC 往返）的余量 */
export const STEP_SLACK_MS = 200;
/* 剩余时间低于它就不再开始新的滚动：保证滚动 budget_ms ≥ UI_SCROLL_BUDGET_MIN_MS，且滚动在预算内结束时
 * 还剩 ≥ STEP_RESERVE_MS + STEP_SLACK_MS，够「复查等待 + 复查 get 最小预算 + 最小查找」。
 * = (300 + 500 + 500) + 500 + 200 = 2000 */
export const MIN_STEP_BUDGET_MS = STEP_RESERVE_MS + UI_SCROLL_BUDGET_MIN_MS + STEP_SLACK_MS;
/* 滚轮兜底取容器位置（get_value / ui_tree）前至少要剩的时间（之后还要走一步），不够就 timeout、不发这次读取 */
export const BOX_MIN_REMAINING_MS = MIN_STEP_BUDGET_MS;
/* ui_tree 只取根节点（max_depth 0、max_nodes 1），timeout_ms 上限 */
export const BOX_TREE_MAX_TIMEOUT_MS = FIND_MAX_TIMEOUT_MS;

export const METHOD_PATTERN = "scroll_pattern";
export const METHOD_WHEEL = "wheel";
export const STOP = Object.freeze({ FOUND: "found", REACHED_END: "reached_end", MAX_STEPS: "max_steps", TIMEOUT: "timeout" });
export const CODE_NOT_SUPPORTED = "NOT_SUPPORTED";
export const CODE_BAD_ARGS = "BAD_ARGS";
export const CODE_NO_CLICK_POINT = "NO_CLICK_POINT";
export const CODE_ELEMENT_NOT_FOUND = "ELEMENT_NOT_FOUND";

export const SELECTOR_KEYS = Object.freeze(["name", "name_contains", "automation_id", "type", "class"]);
export const CONTAINER_PREFIX = "container_";
const HOST_OPS = Object.freeze({
  INFO: "info", FIND: "ui_find", TREE: "ui_tree", ACTION: "ui_action", UI_SCROLL: "ui_scroll", WHEEL: "scroll",
});
const UI_SCROLL_GET = "get";
const UI_SCROLL_SCROLL = "scroll";
const KEY_V_PCT = "vertical_percent";
const KEY_H_PCT = "horizontal_percent";
const STEP = Object.freeze({ MOVED: "moved", STILL: "still", UNCHECKED: "unchecked", END: "end" });
const UI_ACTION_READ = "get_value";
const READ_MAX_CHARS = 1;
const HALF = 2;

function defaultError(code, message) {
  const e = new Error(`${code}: ${message}`);
  e.code = code;
  return e;
}

/* ---------- 参数校验 ---------- */
function isPlainString(v) { return typeof v === "string" && v.trim() !== ""; }

function intIn(input, key, dflt, min, max, bad) {
  const v = input[key];
  if (v === undefined || v === null) return dflt;
  if (!Number.isInteger(v) || v < min || v > max) throw bad(`${key} 需要 ${min}..${max} 的整数`);
  return v;
}

function oneOf(input, key, allowed, dflt, bad) {
  const v = input[key];
  if (v === undefined || v === null) return dflt;
  if (!allowed.includes(v)) throw bad(`${key} 只能是 ${allowed.join("/")}`);
  return v;
}

function pickSelector(input, prefix, bad) {
  const sel = {};
  for (const k of SELECTOR_KEYS) {
    const v = input[prefix + k];
    if (v === undefined || v === null || v === "") continue;
    if (!isPlainString(v)) throw bad(`${prefix + k} 需要非空字符串`);
    sel[k] = v;
  }
  return sel;
}

export function parseArgs(input, makeError = defaultError) {
  const bad = (m) => makeError(CODE_BAD_ARGS, m);
  const a = input && typeof input === "object" ? input : {};
  const target = pickSelector(a, "", bad);
  const text = parseTextContains(a, bad);
  if (!Object.keys(target).length && !text) throw bad("目标至少给一个 name/name_contains/automation_id/type/class/text_contains");
  const container = pickSelector(a, CONTAINER_PREFIX, bad);
  const window = {};
  if (a.handle !== undefined && a.handle !== null) {
    if (!Number.isInteger(a.handle)) throw bad("handle 需要整数");
    window.handle = a.handle;
  }
  if (a.title !== undefined && a.title !== null) {
    if (!isPlainString(a.title)) throw bad("title 需要非空字符串");
    window.title = a.title;
  }
  let ref = null;
  if (a.ref !== undefined && a.ref !== null) {
    if (!isPlainString(a.ref)) throw bad("ref 需要非空字符串");
    if (Object.keys(container).length) throw bad("ref 与 container_* 选择器只能二选一");
    ref = a.ref;
  }
  return {
    target,
    text,
    index: intIn(a, "index", 0, 0, MAX_INDEX, bad),
    ref,
    container,
    containerIndex: intIn(a, "container_index", 0, 0, MAX_INDEX, bad),
    window,
    direction: oneOf(a, "direction", DIRECTIONS, DEFAULT_DIRECTION, bad),
    unit: oneOf(a, "unit", UNITS, DEFAULT_UNIT, bad),
    step: intIn(a, "step", DEFAULT_STEP, 1, MAX_STEP, bad),
    maxSteps: intIn(a, "max_steps", DEFAULT_MAX_STEPS, 1, MAX_MAX_STEPS, bad),
    timeoutMs: intIn(a, "timeout_ms", DEFAULT_TIMEOUT_MS, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS, bad),
  };
}

/* ---------- 单步宿主调用 ----------
 * 每次宿主调用的时间上界（调用前都已检查剩余时间）：
 * - info：固定小上界，只读光标、前台窗口与显示器（host.ps1 Get-Info），不跨进程读 UIA；只在开局发一次。
 * - ui_scroll get / scroll：budget_ms ≤ 剩余时间，宿主每次 UIA 调用都受它约束（uia-scroll.cs Budget.Call）。
 * - ui_find / ui_tree（取容器 box）：timeout_ms ≤ 剩余时间；宿主 Walk 的每次跨进程读取都只给剩余时间（uia-walk.cs），
 *   超时返回已找到的部分并带 truncated + timeout。
 * - ui_action get_value（取容器 box）：timeout_ms ≤ 剩余时间，宿主整体限时（超时 UIA_TIMEOUT）。
 * - scroll（滚轮）：固定小上界 = 移动鼠标 WHEEL_MOVE_MS（host-scroll.ps1）+ 一次 SendInput，不读 UIA。 */
function center(box) { return [box[0] + Math.floor(box[2] / HALF), box[1] + Math.floor(box[3] / HALF)]; }

/* 容器：ref 原样用；container_* 先在窗口里解析成 ref（顺带拿 box）；都没有就用整个窗口 */
async function resolveContainer(cfg, remainingMs, call, makeError) {
  if (cfg.ref) return { scope: { ref: cfg.ref }, explicit: true, box: undefined };
  if (!Object.keys(cfg.container).length) return { scope: { ...cfg.window }, explicit: false, box: undefined };
  const r = await call(HOST_OPS.FIND, {
    ...cfg.window, ...cfg.container, max_results: cfg.containerIndex + 1, timeout_ms: findBudget(remainingMs),
  });
  const hit = r?.matches?.[cfg.containerIndex];
  if (!hit) throw makeError(CODE_ELEMENT_NOT_FOUND, `容器选择器没有匹配（found ${r?.matches?.length ?? 0}）`);
  return { scope: { ref: hit.ref }, explicit: true, box: hit.box };
}

/* 探测 ScrollPattern：ui_scroll get 只读、不受 FAILSAFE 限制；只有 NOT_SUPPORTED 才退回滚轮 */
async function probePattern(scope, budgetMs, call) {
  try {
    return await call(HOST_OPS.UI_SCROLL, { ...scope, action: UI_SCROLL_GET, budget_ms: budgetMs });
  } catch (e) {
    if (e?.code === CODE_NOT_SUPPORTED) return null;
    throw e;
  }
}

/* 调用方保证 remainingMs >= BOX_MIN_REMAINING_MS */
async function containerBox(container, remainingMs, call, makeError) {
  let box = container.box;
  if (!box && container.scope.ref) {
    const timeout = Math.floor(Math.min(BOX_TREE_MAX_TIMEOUT_MS, remainingMs));
    box = (await call(HOST_OPS.ACTION, { ref: container.scope.ref, action: UI_ACTION_READ, max_chars: READ_MAX_CHARS, timeout_ms: timeout }))?.box;
  } else if (!box) {
    const timeout = Math.floor(Math.min(BOX_TREE_MAX_TIMEOUT_MS, remainingMs));
    box = (await call(HOST_OPS.TREE, { ...container.scope, max_depth: 0, max_nodes: 1, timeout_ms: timeout }))?.elements?.[0]?.box;
  }
  if (!Array.isArray(box)) throw makeError(CODE_NO_CLICK_POINT, "滚动容器没有屏幕位置，无法用滚轮兜底");
  return box;
}

function wheelArgs(cfg, point) {
  const notches = cfg.step * (cfg.unit === UNIT.PAGE ? WHEEL_NOTCHES_PER_PAGE : WHEEL_NOTCHES_PER_LINE);
  const horizontal = cfg.direction === DIR.LEFT || cfg.direction === DIR.RIGHT;
  // 纵向正值 = 向上；横向（HWHEEL）正值 = 向右
  const positive = cfg.direction === DIR.UP || cfg.direction === DIR.RIGHT;
  return { amount: positive ? notches : -notches, x: point[0], y: point[1], horizontal };
}

/* ---------- ScrollPattern 单步与到底判定 ---------- */
function isHorizontal(dir) { return dir === DIR.LEFT || dir === DIR.RIGHT; }
function isForward(dir) { return dir === DIR.DOWN || dir === DIR.RIGHT; }

function dirPercent(state, dir) {
  const v = state?.[isHorizontal(dir) ? KEY_H_PCT : KEY_V_PCT];
  return typeof v === "number" ? v : null;
}

/* 只有两端都是数值且相差超过 epsilon 才算动了；滚动前读不到数值就无法确认移动，按未确认处理 */
function percentChanged(a, b) {
  if (a === null || b === null) return false;
  return Math.abs(a - b) > MOVE_EPSILON_PERCENT;
}

function atHardBound(p, dir) { return isForward(dir) ? p >= PERCENT_MAX : p <= PERCENT_MIN; }

/* 滚动单次预算：调用方保证 remainingMs >= MIN_STEP_BUDGET_MS，结果落在 UI_SCROLL_BUDGET_MIN_MS..MAX 内 */
function scrollBudget(remainingMs) { return Math.floor(Math.min(UI_SCROLL_BUDGET_MAX_MS, remainingMs - STEP_RESERVE_MS)); }

/* 复查 get 的预算：滚动后剩余里先扣掉一次最小查找；不到宿主下限返回 null（不复查），绝不抬到下限 */
function recheckBudget(remainingMs) {
  const b = Math.floor(Math.min(UI_SCROLL_BUDGET_MAX_MS, remainingMs - FIND_MIN_TIMEOUT_MS));
  return b >= UI_SCROLL_BUDGET_MIN_MS ? b : null;
}

function markMoved(ctx) { ctx.still = 0; ctx.out.reached_end = false; ctx.out.steps++; }

/* 等待不越过截止时间：稳定等待不计入最坏耗时上界 */
async function nap(ctx, ms) { await ctx.sleep(Math.max(0, Math.min(ms, ctx.remaining()))); }

/* moved:false 不立即判到底：等 PATTERN_RECHECK_MS 后只读复查，只看复查读到的方向 percent。
 * null（该方向不可滚）或到硬边界 → 立即到底；变了 → 算动了；否则记一次未确认，连续 MAX_UNCONFIRMED_STILL 次才到底 */
async function patternStep(ctx) {
  const { cfg, out, call, remaining, scope } = ctx;
  const prev = out.scroll;
  const r = await call(HOST_OPS.UI_SCROLL, {
    ...scope, action: UI_SCROLL_SCROLL, direction: cfg.direction, unit: cfg.unit, amount: cfg.step,
    budget_ms: scrollBudget(remaining()),
  });
  // 滚动前的位置：优先用宿主本次返回的 before，没有就用上一次已知位置
  const before = r?.before ?? prev;
  out.scroll = r?.after ?? out.scroll;
  if (r?.moved) { markMoved(ctx); await nap(ctx, PATTERN_SETTLE_MS); return STEP.MOVED; }
  // 不够复查就不复查、也不判到底，交给主循环：还够一次最小查找就再找一次，否则 timeout
  if (remaining() < STEP_RESERVE_MS) return STEP.UNCHECKED;
  await nap(ctx, PATTERN_RECHECK_MS);
  // 复查等待后再按真实剩余时间算预算：不够复查 get 最小预算 + 最小查找就不复查、不判到底
  const budget = recheckBudget(remaining());
  if (budget === null) return STEP.UNCHECKED;
  const re = await call(HOST_OPS.UI_SCROLL, { ...scope, action: UI_SCROLL_GET, budget_ms: budget });
  // 宿主预算耗尽时不带 after（budget_exhausted:true）：位置未知，不判到底
  if (re?.budget_exhausted && !re?.after) return STEP.UNCHECKED;
  out.scroll = re?.after ?? null;
  const p0 = dirPercent(before, cfg.direction);
  const p1 = dirPercent(out.scroll, cfg.direction);
  // 只看复查结果：滚动应答里的 null 不算，复查仍为 null 才是该方向不可滚
  if (p1 === null) return STEP.END;
  if (percentChanged(p0, p1)) { markMoved(ctx); return STEP.MOVED; }
  if (atHardBound(p1, cfg.direction)) return STEP.END;
  ctx.still++;
  return ctx.still >= MAX_UNCONFIRMED_STILL ? STEP.END : STEP.STILL;
}

async function wheelStep(ctx) {
  await ctx.call(HOST_OPS.WHEEL, wheelArgs(ctx.cfg, ctx.wheelPoint));
  ctx.out.steps++;
  await nap(ctx, WHEEL_SETTLE_MS);
  return STEP.MOVED;
}

/* ---------- 主循环 ---------- */
/* 时间上界：每次宿主调用前都用真实时钟检查剩余时间，且只发预算不超过剩余时间的调用，
 * 所以总耗时 ≤ timeout_ms + 最后一次调用超出其预算的量（前面的超出不累积）。 */
export async function scrollUntil(input, deps) {
  const makeError = deps.makeError || defaultError;
  const cfg = parseArgs(input, makeError);
  const { hostCall: call, now, sleep } = deps;
  const started = now();
  const elapsed = () => now() - started;
  const remaining = () => cfg.timeoutMs - elapsed();
  const out = { found: false, element: null, steps: 0, attempts: 0, method: null, reached_end: null, scroll: null };
  if (cfg.text) out.text_match = null;
  const finish = (stop) => ({ ...out, stop_reason: stop, elapsed_ms: elapsed() });
  const found = (hit) => {
    out.found = true; out.element = hit.element;
    if (hit.text_match) out.text_match = hit.text_match;
    return finish(STOP.FOUND);
  };

  // 不给 title/handle 时锁定开局的前台窗口，避免中途焦点变化后滚错窗口
  if (!cfg.ref && cfg.window.handle === undefined && cfg.window.title === undefined) {
    const info = await call(HOST_OPS.INFO, {});
    // 宿主的 Find-Window 只认有标题的可见窗口；无标题前台窗口就不锁，交给宿主按前台窗口处理
    const active = info?.active_window;
    if (active?.handle && isPlainString(active.title)) cfg.window.handle = active.handle;
  }
  if (remaining() < FIND_MIN_TIMEOUT_MS) return finish(STOP.TIMEOUT);
  const container = await resolveContainer(cfg, remaining(), call, makeError);
  const searchScope = container.explicit ? container.scope : { ...cfg.window };

  if (remaining() < FIND_MIN_TIMEOUT_MS) return finish(STOP.TIMEOUT);
  let hit = await findVisible(cfg, searchScope, remaining, call);
  if (hit) return found(hit);

  if (remaining() < MIN_STEP_BUDGET_MS) return finish(STOP.TIMEOUT);
  const probe = await probePattern(container.scope, scrollBudget(remaining()), call);
  const ctx = { cfg, out, call, sleep, remaining, scope: null, wheelPoint: null, still: 0 };
  // 宿主在拿到元素前就用完了预算（budget_exhausted、无 element）：时间已不够，按 timeout 返回，不退回滚轮
  if (probe && !probe.element) return finish(STOP.TIMEOUT);
  if (probe) {
    out.method = METHOD_PATTERN;
    out.scroll = probe.after ?? null;
    ctx.scope = { ref: probe.element.ref };
  } else {
    out.method = METHOD_WHEEL;
    if (remaining() < BOX_MIN_REMAINING_MS) return finish(STOP.TIMEOUT);
    ctx.wheelPoint = center(await containerBox(container, remaining(), call, makeError));
  }

  // attempts = 发出的滚动调用数（含未确认的步），以它卡 max_steps 硬上限；steps 只计确认动了的步
  while (out.attempts < cfg.maxSteps) {
    if (remaining() < MIN_STEP_BUDGET_MS) return finish(STOP.TIMEOUT);
    out.attempts++;
    const st = out.method === METHOD_PATTERN ? await patternStep(ctx) : await wheelStep(ctx);
    if (st === STEP.END) { out.reached_end = true; return finish(STOP.REACHED_END); }
    // 最后一次滚动后只要还够一次最小查找就再找一次，不够才返回 timeout
    if (remaining() < FIND_MIN_TIMEOUT_MS) return finish(STOP.TIMEOUT);
    hit = await findVisible(cfg, searchScope, remaining, call);
    if (hit) return found(hit);
  }
  return finish(STOP.MAX_STEPS);
}
