// pc.scroll_until 纯逻辑单测（注入假 hostCall / 时钟，不碰真实宿主与输入）。
// 运行：node --test plugin/com.stabledge.pc-control/tests/scroll-until.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  scrollUntil, parseArgs, STOP, METHOD_PATTERN, METHOD_WHEEL,
  DEFAULT_MAX_STEPS, MAX_MAX_STEPS, MAX_TIMEOUT_MS, WHEEL_NOTCHES_PER_PAGE, UI_SCROLL_BUDGET_MAX_MS, MIN_STEP_BUDGET_MS,
  MAX_UNCONFIRMED_STILL, PATTERN_RECHECK_MS, FIND_MIN_TIMEOUT_MS, UI_SCROLL_BUDGET_MIN_MS,
} from "../payload/worker/scroll-until.mjs";
import { HIT, CLOCK_START, hostError, fakeHost, pct, scripted } from "./fake-host.mjs";

test("开局即可见：不滚动，直接返回 found", async () => {
  const h = fakeHost({ visibleAfter: 0 });
  const r = await scrollUntil({ title: "记事本", name: "目标" }, h.deps);
  assert.equal(r.found, true);
  assert.equal(r.stop_reason, STOP.FOUND);
  assert.equal(r.steps, 0);
  assert.deepEqual(r.element, HIT);
  assert.equal(r.method, null);
  assert.ok(!h.ops().includes("ui_scroll") && !h.ops().includes("scroll"));
});

test("ScrollPattern：滚动 3 步后找到", async () => {
  const h = fakeHost({ visibleAfter: 3 });
  const r = await scrollUntil({ title: "记事本", name: "目标", step: 2, unit: "line" }, h.deps);
  assert.equal(r.found, true);
  assert.equal(r.steps, 3);
  assert.equal(r.method, METHOD_PATTERN);
  assert.equal(r.reached_end, false);
  assert.deepEqual(r.scroll, { vertical_percent: 3 });
  const scrollCalls = h.calls.filter((c) => c.op === "ui_scroll" && c.args.action === "scroll");
  assert.equal(scrollCalls.length, 3);
  // 新增 budget_ms：剩余 20000 − 预留 > 上限，取 UI_SCROLL_BUDGET_MAX_MS
  assert.deepEqual(scrollCalls[0].args, {
    ref: "e2", action: "scroll", direction: "down", unit: "line", amount: 2, budget_ms: UI_SCROLL_BUDGET_MAX_MS,
  });
});

test("ScrollPattern：到底（moved:false）即停，reached_end:true", async () => {
  const h = fakeHost({ movesFor: 2 });
  const r = await scrollUntil({ name: "目标" }, h.deps);
  assert.equal(r.found, false);
  assert.equal(r.stop_reason, STOP.REACHED_END);
  assert.equal(r.reached_end, true);
  assert.equal(r.steps, 2);
  // 没给 title/handle：锁定开局前台窗口
  assert.equal(h.calls[0].op, "info");
  assert.equal(h.calls.find((c) => c.op === "ui_find").args.handle, 4242);
});

test("max_steps 用完返回 max_steps", async () => {
  const h = fakeHost();
  const r = await scrollUntil({ title: "x", name: "目标", max_steps: 4 }, h.deps);
  assert.equal(r.found, false);
  assert.equal(r.stop_reason, STOP.MAX_STEPS);
  assert.equal(r.steps, 4);
});

test("默认 max_steps 生效", async () => {
  const h = fakeHost();
  const r = await scrollUntil({ title: "x", name: "目标" }, h.deps);
  assert.equal(r.steps, DEFAULT_MAX_STEPS);
});

test("超时返回 timeout，不抛错", async () => {
  const h = fakeHost();
  const slow = h.deps.hostCall;
  h.deps.hostCall = async (op, args) => { h.clock.t += 400; return slow(op, args); };
  const r = await scrollUntil({ title: "x", name: "目标", timeout_ms: 1000, max_steps: 100 }, h.deps);
  assert.equal(r.found, false);
  assert.equal(r.stop_reason, STOP.TIMEOUT);
  assert.ok(r.steps < 100);
  // 新逻辑在剩余时间不足一步时提前返回：不会超过 timeout_ms，且停下时剩余确实不够一步
  assert.ok(r.elapsed_ms <= 1000);
  assert.ok(1000 - r.elapsed_ms < MIN_STEP_BUDGET_MS);
});

test("不支持 ScrollPattern：退回滚轮，鼠标移到容器中心，reached_end 为 null", async () => {
  const h = fakeHost({ pattern: false, visibleAfter: 2 });
  const r = await scrollUntil({ ref: "e2", name: "目标", direction: "up" }, h.deps);
  assert.equal(r.found, true);
  assert.equal(r.method, METHOD_WHEEL);
  assert.equal(r.reached_end, null);
  assert.equal(r.scroll, null);
  const wheel = h.calls.filter((c) => c.op === "scroll");
  assert.equal(wheel.length, 2);
  assert.deepEqual(wheel[0].args, { amount: WHEEL_NOTCHES_PER_PAGE, x: 100, y: 50, horizontal: false });
});

test("滚轮兜底：方向 down 为负、right 为正且横向", async () => {
  const down = fakeHost({ pattern: false, visibleAfter: 1 });
  await scrollUntil({ title: "x", name: "目标", unit: "line" }, down.deps);
  // 没有 ref/容器：用窗口根元素的 box [100,100,400,300] 的中心
  assert.deepEqual(down.calls.find((c) => c.op === "scroll").args, { amount: -1, x: 300, y: 250, horizontal: false });
  const right = fakeHost({ pattern: false, visibleAfter: 1 });
  await scrollUntil({ title: "x", name: "目标", direction: "right", unit: "line" }, right.deps);
  assert.deepEqual(right.calls.find((c) => c.op === "scroll").args, { amount: 1, x: 300, y: 250, horizontal: true });
});

test("目标在树里但没有 box（不在屏幕上）不算找到", async () => {
  const h = fakeHost({ offscreenHit: true, movesFor: 1 });
  const r = await scrollUntil({ title: "x", name: "目标" }, h.deps);
  assert.equal(r.found, false);
  assert.equal(r.stop_reason, STOP.REACHED_END);
});

test("container_* 选择器先解析成 ref，目标在容器内找", async () => {
  const h = fakeHost({ visibleAfter: 1 });
  const r = await scrollUntil({ title: "x", container_name: "list", name: "目标" }, h.deps);
  assert.equal(r.found, true);
  const finds = h.calls.filter((c) => c.op === "ui_find");
  assert.equal(finds[0].args.name, "list");
  assert.equal(finds[1].args.ref, "e2");
});

test("滚动步出现 FAILSAFE：原样抛出，不吞", async () => {
  const fs = hostError("FAILSAFE", "mouse is parked");
  for (const pattern of [true, false]) {
    const h = fakeHost({ pattern, scrollError: fs });
    await assert.rejects(scrollUntil({ title: "x", name: "目标" }, h.deps), (e) => e === fs);
  }
});

test("HOST_TIMEOUT 等宿主错误原样抛出", async () => {
  const h = fakeHost();
  h.deps.hostCall = async (op) => { if (op === "ui_find") throw hostError("HOST_TIMEOUT"); return {}; };
  await assert.rejects(scrollUntil({ title: "x", name: "目标" }, h.deps), { code: "HOST_TIMEOUT" });
});

test("探测 ScrollPattern 时非 NOT_SUPPORTED 的错误原样抛出", async () => {
  const h = fakeHost();
  const base = h.deps.hostCall;
  h.deps.hostCall = async (op, args) => { if (op === "ui_scroll") throw hostError("STALE_REF"); return base(op, args); };
  await assert.rejects(scrollUntil({ ref: "e2", name: "目标" }, h.deps), { code: "STALE_REF" });
});

test("容器选择器无匹配：ELEMENT_NOT_FOUND", async () => {
  const h = fakeHost();
  await assert.rejects(scrollUntil({ title: "x", container_name: "nope", name: "目标" }, h.deps), { code: "ELEMENT_NOT_FOUND" });
});

test("参数错误：BAD_ARGS，且不发任何宿主调用", async () => {
  const bad = [
    {},
    { title: "x" },
    { name: "a", direction: "sideways" },
    { name: "a", unit: "chapter" },
    { name: "a", step: 0 },
    { name: "a", step: 1.5 },
    { name: "a", max_steps: MAX_MAX_STEPS + 1 },
    { name: "a", timeout_ms: MAX_TIMEOUT_MS + 1 },
    { name: "a", timeout_ms: 10 },
    { name: "a", ref: "e1", container_name: "list" },
    { name: 5 },
    { name: "a", handle: "abc" },
    { name: "a", index: -1 },
  ];
  for (const input of bad) {
    const h = fakeHost();
    await assert.rejects(scrollUntil(input, h.deps), { code: "BAD_ARGS" }, JSON.stringify(input));
    assert.equal(h.calls.length, 0);
  }
});

test("parseArgs 默认值", () => {
  const c = parseArgs({ name_contains: "abc" });
  assert.equal(c.direction, "down");
  assert.equal(c.unit, "page");
  assert.equal(c.step, 1);
  assert.equal(c.maxSteps, DEFAULT_MAX_STEPS);
  assert.deepEqual(c.target, { name_contains: "abc" });
});

test("makeError 注入：错误对象由调用方构造", async () => {
  class MyErr extends Error { constructor(code, m) { super(m); this.code = code; } }
  const h = fakeHost();
  h.deps.makeError = (code, m) => new MyErr(code, m);
  await assert.rejects(scrollUntil({}, h.deps), (e) => e instanceof MyErr && e.code === "BAD_ARGS");
});

/* ---------- 到底复查与超时上界 ---------- */
const Q = { ref: "e2", name: "目标" };

test("(a) moved:false 后复查发现 percent 变了：算动了，继续滚并找到目标", async () => {
  const h = scripted({
    scrolls: [{ moved: false, before: pct(10), after: pct(10) }, { moved: true, before: pct(30), after: pct(50) }],
    rechecks: [pct(30)], start: pct(10), foundAfter: 2,
  });
  const r = await scrollUntil(Q, h.deps);
  assert.equal(r.found, true);
  assert.equal(r.steps, 2);
  assert.equal(r.reached_end, false);
  assert.deepEqual(r.scroll, pct(50));
  const gets = h.calls.filter((c) => c.op === "ui_scroll" && c.args.action === "get");
  assert.equal(gets.length, 2); // 探测 + 一次复查
  assert.equal(gets[1].t - h.scrollCalls()[0].t, PATTERN_RECHECK_MS); // 复查前等了 PATTERN_RECHECK_MS
  // 复查是只读 get，不带滚动参数；但必须带 budget_ms（审查 2026-11-05：原先不带，宿主按默认 15000 跑）
  for (const k of ["direction", "unit", "amount"]) assert.equal(gets[1].args[k], undefined);
  assert.ok(Number.isInteger(gets[1].args.budget_ms));
});

test("复查 get 的 budget_ms 不超过剩余时间且不低于 UI_SCROLL_BUDGET_MIN_MS", async () => {
  const timeout = 8000;
  const still = { moved: false, before: pct(50), after: pct(50) };
  for (const scrollCost of [0, 2500, timeout - MIN_STEP_BUDGET_MS - 1000]) {
    const h = scripted({ start: pct(50), scrolls: Array(10).fill(still), rechecks: Array(10).fill(pct(50)),
      cost: (op, a) => (op === "ui_scroll" && a.action === "scroll" ? scrollCost : 0) });
    await scrollUntil({ ...Q, timeout_ms: timeout }, h.deps);
    const rechecks = h.calls.filter((c) => c.op === "ui_scroll" && c.args.action === "get").slice(1);
    assert.ok(rechecks.length >= 1, `scrollCost ${scrollCost}: 没有复查`);
    for (const c of rechecks) {
      const left = timeout - (c.t - CLOCK_START);
      assert.ok(c.args.budget_ms <= left, `budget ${c.args.budget_ms} > remaining ${left}`);
      assert.ok(c.args.budget_ms >= UI_SCROLL_BUDGET_MIN_MS && c.args.budget_ms <= UI_SCROLL_BUDGET_MAX_MS);
      // 复查之后仍留得下一次最小查找
      assert.ok(left - c.args.budget_ms >= FIND_MIN_TIMEOUT_MS);
    }
  }
});

test("模拟时钟：滚完后剩余不够复查 get 最小预算：不复查、不判到底、不超时", async () => {
  const timeout = 5000;
  const still = { moved: false, before: pct(50), after: pct(50) };
  // 滚完恰好剩「复查等待 + 复查 get 最小预算 + 最小查找」（过得了复查前的闸门），
  // 但复查等待实际多睡了 DRIFT（真实定时器会晚醒）：等完后剩余不够复查 get 最小预算 + 最小查找
  const DRIFT = 1;
  const left = PATTERN_RECHECK_MS + UI_SCROLL_BUDGET_MIN_MS + FIND_MIN_TIMEOUT_MS;
  const h = scripted({ start: pct(50), scrolls: Array(10).fill(still), rechecks: Array(10).fill(pct(50)),
    cost: (op, a) => (op === "ui_scroll" && a.action === "scroll" ? timeout - left : 0) });
  h.deps.sleep = async (ms) => { h.clock.t += ms + DRIFT; };
  const r = await scrollUntil({ ...Q, timeout_ms: timeout }, h.deps);
  assert.equal(h.scrollCalls().length, 1);
  const gets = h.calls.filter((c) => c.op === "ui_scroll" && c.args.action === "get");
  assert.equal(gets.length, 1); // 只有探测，没有复查
  assert.notEqual(r.reached_end, true);
  assert.notEqual(r.stop_reason, STOP.REACHED_END);
  assert.ok(r.elapsed_ms <= timeout, `elapsed ${r.elapsed_ms}`);
  // 剩余仍够最小查找：交给主循环再找一次
  assert.equal(h.calls.at(-1).op, "ui_find");
  // 宿主复查时预算耗尽（budget_exhausted、无 after）同样不判到底
  const h2 = scripted({ start: pct(50), scrolls: Array(10).fill(still), rechecks: Array(10).fill(undefined) });
  const base = h2.deps.hostCall; let n = 0;
  h2.deps.hostCall = async (op, a) => {
    const res = await base(op, a);
    return op === "ui_scroll" && a.action === "get" && n++ > 0 ? { element: res.element, moved: false, budget_exhausted: true } : res;
  };
  const r2 = await scrollUntil({ ...Q, max_steps: 3 }, h2.deps);
  assert.equal(r2.stop_reason, STOP.MAX_STEPS);
  assert.equal(r2.reached_end, null);
});

test("(b) 连续 MAX_UNCONFIRMED_STILL 次没动、未到 100：reached_end；中途动一次就清零", async () => {
  const still = { moved: false, before: pct(50), after: pct(50) };
  const h = scripted({ start: pct(50), scrolls: Array(10).fill(still), rechecks: Array(10).fill(pct(50)) });
  const r = await scrollUntil(Q, h.deps);
  assert.equal(r.stop_reason, STOP.REACHED_END);
  assert.equal(r.reached_end, true);
  assert.equal(h.scrollCalls().length, MAX_UNCONFIRMED_STILL);
  assert.equal(r.steps, 0);
  assert.equal(r.attempts, MAX_UNCONFIRMED_STILL);
  // 没动 → 动了 → 没动…：计数清零，要再连续 N 次
  const moved = { moved: true, before: pct(50), after: pct(60) };
  const still60 = { moved: false, before: pct(60), after: pct(60) };
  const h2 = scripted({ start: pct(50), scrolls: [still, moved, ...Array(10).fill(still60)], rechecks: [pct(50), ...Array(10).fill(pct(60))] });
  const r2 = await scrollUntil(Q, h2.deps);
  assert.equal(r2.stop_reason, STOP.REACHED_END);
  assert.equal(h2.scrollCalls().length, 2 + MAX_UNCONFIRMED_STILL);
  assert.equal(r2.steps, 1);
});

test("(c) percent 已是 100：没动就立即 reached_end，不再多试；up 方向 0 同理", async () => {
  const h = scripted({ start: pct(100), scrolls: [{ moved: false, before: pct(100), after: pct(100) }], rechecks: [pct(100)] });
  const r = await scrollUntil(Q, h.deps);
  assert.equal(r.stop_reason, STOP.REACHED_END);
  assert.equal(h.scrollCalls().length, 1);
  const up = scripted({ start: pct(0), scrolls: [{ moved: false, before: pct(0), after: pct(0) }], rechecks: [pct(0)] });
  const r2 = await scrollUntil({ ...Q, direction: "up" }, up.deps);
  assert.equal(r2.stop_reason, STOP.REACHED_END);
  assert.equal(up.scrollCalls().length, 1);
});

test("null 只看复查：滚动应答是 null、复查有数值则按数值规则；复查仍 null 才立即到底", async () => {
  const nul = pct(null);
  // 复查 50 与滚动前 50 相同、未到边界：不立即到底，按连续没动计次
  const h = scripted({ start: pct(50), scrolls: Array(5).fill({ moved: false, before: pct(50), after: nul }), rechecks: Array(5).fill(pct(50)) });
  const r = await scrollUntil(Q, h.deps);
  assert.equal(r.stop_reason, STOP.REACHED_END);
  assert.equal(h.scrollCalls().length, MAX_UNCONFIRMED_STILL);
  // 复查有数值且和滚动前不同：算动了
  const h2 = scripted({ start: pct(50), scrolls: [{ moved: false, before: pct(50), after: nul }], rechecks: [pct(70)], foundAfter: 1 });
  const r2 = await scrollUntil(Q, h2.deps);
  assert.equal(r2.found, true);
  assert.equal(r2.steps, 1);
  // 复查仍是 null：该方向不可滚，立即到底
  const h3 = scripted({ start: pct(50), scrolls: [{ moved: false, before: pct(50), after: pct(50) }], rechecks: [nul] });
  const r3 = await scrollUntil(Q, h3.deps);
  assert.equal(r3.stop_reason, STOP.REACHED_END);
  assert.equal(h3.scrollCalls().length, 1);
});

test("未确认的步也占 max_steps：滚动调用数不超过 max_steps", async () => {
  const still = { moved: false, before: pct(50), after: pct(50) };
  const moved = { moved: true, before: pct(50), after: pct(50) };
  const h = scripted({ start: pct(50), scrolls: [still, moved, still, moved, still, moved], rechecks: Array(9).fill(pct(50)) });
  const r = await scrollUntil({ ...Q, max_steps: 5 }, h.deps);
  assert.equal(r.stop_reason, STOP.MAX_STEPS);
  assert.equal(h.scrollCalls().length, 5);
  assert.equal(r.attempts, 5);
  assert.equal(r.steps, 2);
});

test("(d) 已到截止时间：不再发出任何滚动调用（pattern 与滚轮）", async () => {
  for (const pattern of [true, false]) {
    const h = fakeHost({ pattern });
    const base = h.deps.hostCall;
    h.deps.hostCall = async (op, args) => { const r = await base(op, args); if (op === "ui_find") h.clock.t += 5000; return r; };
    const r = await scrollUntil({ ref: "e2", name: "目标", timeout_ms: 5000 }, h.deps);
    assert.equal(r.stop_reason, STOP.TIMEOUT);
    assert.ok(!h.calls.some((c) => c.op === "scroll" || (c.op === "ui_scroll" && c.args.action === "scroll")));
  }
});

test("(e) 模拟时钟：剩余时间低于 MIN_STEP_BUDGET_MS 时不开始新的滚动", async () => {
  const timeout = 5000;
  const moved = { moved: true, before: pct(0), after: pct(10) };
  // 每次 ui_find 消耗至刚好低于门槛 1ms
  const h = scripted({ scrolls: Array(5).fill(moved), cost: (op) => (op === "ui_find" ? timeout - MIN_STEP_BUDGET_MS + 1 : 0) });
  const r = await scrollUntil({ ...Q, timeout_ms: timeout }, h.deps);
  assert.equal(r.stop_reason, STOP.TIMEOUT);
  assert.equal(h.inputCalls().length, 0);
  // 恰好等于门槛时允许滚一步，之后剩余不足就不再滚
  const h2 = scripted({ scrolls: Array(5).fill(moved), cost: (op) => (op === "ui_find" ? timeout - MIN_STEP_BUDGET_MS : 0) });
  const r2 = await scrollUntil({ ...Q, timeout_ms: timeout }, h2.deps);
  assert.equal(r2.stop_reason, STOP.TIMEOUT);
  assert.equal(h2.inputCalls().length, 1);
  for (const c of h2.inputCalls()) assert.ok(timeout - (c.t - CLOCK_START) >= MIN_STEP_BUDGET_MS);
});

test("(f) budget_ms 不超过剩余时间，且在宿主允许范围内", async () => {
  const moved = { moved: true, before: pct(0), after: pct(10) };
  const h = scripted({ scrolls: Array(30).fill(moved), cost: (op) => (op === "ui_find" ? 700 : 300) });
  const r = await scrollUntil({ ...Q, timeout_ms: 8000, max_steps: 30 }, h.deps);
  assert.equal(r.stop_reason, STOP.TIMEOUT);
  assert.ok(h.scrollCalls().length >= 2);
  for (const c of h.scrollCalls()) {
    const left = 8000 - (c.t - CLOCK_START);
    assert.ok(c.args.budget_ms <= left, `budget ${c.args.budget_ms} > remaining ${left}`);
    assert.ok(c.args.budget_ms >= UI_SCROLL_BUDGET_MIN_MS && c.args.budget_ms <= UI_SCROLL_BUDGET_MAX_MS);
  }
  for (const c of h.calls.filter((x) => x.op === "ui_find")) assert.ok(c.args.timeout_ms <= 8000 - (c.t - CLOCK_START));
});

test("(g) timeout_ms 大于 25000 报 BAD_ARGS，等于 25000 接受", async () => {
  assert.equal(MAX_TIMEOUT_MS, 25000);
  const h = fakeHost();
  await assert.rejects(scrollUntil({ ...Q, timeout_ms: 25001 }, h.deps), { code: "BAD_ARGS" });
  assert.equal(h.calls.length, 0);
  assert.equal(parseArgs({ name: "a", timeout_ms: 25000 }).timeoutMs, 25000);
});

test("最后一次滚动后剩余够一次最小查找：再找一次并找到", async () => {
  const moved = { moved: true, before: pct(0), after: pct(10) };
  // 滚动消耗到只剩 FIND_MIN_TIMEOUT_MS + 稳定等待
  const h = scripted({ scrolls: [moved], foundAfter: 1, cost: (op, a) => (op === "ui_scroll" && a.action === "scroll" ? 5000 - MIN_STEP_BUDGET_MS : 0) });
  const r = await scrollUntil({ ...Q, timeout_ms: 5000 }, h.deps);
  assert.equal(r.found, true);
  assert.ok(h.calls.filter((c) => c.op === "ui_find").at(-1).args.timeout_ms >= FIND_MIN_TIMEOUT_MS);
});

test("最坏耗时：每次宿主调用都耗尽预算也不超过 timeout_ms + 单次超出量", async () => {
  const OVERRUN = 100;
  const still = { moved: false, before: pct(50), after: pct(50) };
  const moved = { moved: true, before: pct(50), after: pct(50) };
  const h = scripted({
    start: pct(50), scrolls: Array(100).fill(0).map((_, i) => (i % 2 ? moved : still)), rechecks: Array(100).fill(pct(50)),
    cost: (op, a) => (a.budget_ms ?? a.timeout_ms ?? 0) + OVERRUN,
  });
  const r = await scrollUntil({ ...Q, timeout_ms: MAX_TIMEOUT_MS, max_steps: 100 }, h.deps);
  assert.equal(r.stop_reason, STOP.TIMEOUT);
  assert.ok(r.elapsed_ms <= MAX_TIMEOUT_MS + OVERRUN, `elapsed ${r.elapsed_ms}`);
});
