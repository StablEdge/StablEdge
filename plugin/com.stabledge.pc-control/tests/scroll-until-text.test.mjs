// pc.scroll_until text_contains（按正文找）纯逻辑单测：注入假 hostCall / 时钟，不碰真实宿主与输入。
// 运行：node --test plugin/com.stabledge.pc-control/tests/scroll-until-text.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { scrollUntil, parseArgs, STOP, FIND_MIN_TIMEOUT_MS, FIND_MAX_TIMEOUT_MS, TEXT_CONTAINS_MAX_CHARS } from "../payload/worker/scroll-until.mjs";
import { HIT, TEXT_HIT, CLOCK_START, fakeHost, pct, scripted } from "./fake-host.mjs";

const T = { title: "记事本", text_contains: "目标文字" };
const texts = (h) => h.calls.filter((c) => c.op === "ui_text");

test("text_contains 开局可见：不滚动，返回 found 与 text_match", async () => {
  const h = fakeHost({ textAfter: 0 });
  const r = await scrollUntil(T, h.deps);
  assert.equal(r.found, true);
  assert.equal(r.stop_reason, STOP.FOUND);
  assert.equal(r.steps, 0);
  assert.deepEqual(r.text_match.box, TEXT_HIT.box);
  assert.equal(r.text_match.method, "text_pattern");
  assert.deepEqual(r.element, TEXT_HIT.element);
  // 只给文字：不发 ui_find（除了 container_* 解析），ui_text 在窗口范围内找，预算不超过上限
  assert.ok(!h.ops().includes("ui_find"));
  assert.equal(texts(h)[0].args.title, "记事本");
  assert.equal(texts(h)[0].args.text, "目标文字");
  assert.ok(texts(h)[0].args.budget_ms <= FIND_MAX_TIMEOUT_MS);
});

test("text_contains 滚 2 步后命中", async () => {
  const h = fakeHost({ textAfter: 2 });
  const r = await scrollUntil(T, h.deps);
  assert.equal(r.found, true);
  assert.equal(r.steps, 2);
  assert.equal(texts(h).length, 3);
});

test("text_contains 未命中：滚到底返回 reached_end，found:false、text_match:null", async () => {
  const h = fakeHost({ movesFor: 3 });
  const r = await scrollUntil(T, h.deps);
  assert.equal(r.found, false);
  assert.equal(r.stop_reason, STOP.REACHED_END);
  assert.equal(r.reached_end, true);
  assert.equal(r.text_match, null);
});

test("text_contains 未命中：max_steps 用完", async () => {
  const h = fakeHost();
  const r = await scrollUntil({ ...T, max_steps: 3 }, h.deps);
  assert.equal(r.stop_reason, STOP.MAX_STEPS);
  assert.equal(r.found, false);
});

test("宿主 found 但没有 box、或预算耗尽：都不算命中", async () => {
  for (const reply of [{ found: true, box: null }, { found: false, budget_exhausted: true }]) {
    const h = fakeHost({ movesFor: 1 });
    const base = h.deps.hostCall;
    h.deps.hostCall = async (op, a) => (op === "ui_text" ? (h.calls.push({ op, args: a }), reply) : base(op, a));
    const r = await scrollUntil(T, h.deps);
    assert.equal(r.found, false, JSON.stringify(reply));
  }
});

test("控件 + 文字同时给：先找到控件，再只在该控件里找文字；两者都满足才命中", async () => {
  const h = fakeHost({ visibleAfter: 0, textAfter: 2 });
  const r = await scrollUntil({ ...T, name: "目标" }, h.deps);
  assert.equal(r.found, true);
  assert.equal(r.steps, 2);
  assert.deepEqual(r.element, HIT);                // element 是控件
  assert.deepEqual(r.text_match.box, TEXT_HIT.box);
  for (const c of texts(h)) assert.deepEqual(Object.keys(c.args).sort(), ["budget_ms", "ref", "text"]);
  assert.equal(texts(h)[0].args.ref, HIT.ref);
  // 控件没出现时不查文字
  const h2 = fakeHost({ textAfter: 0, movesFor: 1 });
  const r2 = await scrollUntil({ ...T, name: "目标" }, h2.deps);
  assert.equal(r2.found, false);
  assert.equal(texts(h2).length, 0);
});

test("预算耗尽：剩余不足最小查找时不再发 ui_text，返回 timeout；每次 budget_ms 不超过剩余", async () => {
  const timeout = 6000;
  const h = scripted({ scrolls: Array(20).fill({ moved: true, before: pct(0), after: pct(10) }), cost: (op) => (op === "ui_text" ? 900 : 300) });
  const base = h.deps.hostCall;
  h.deps.hostCall = async (op, a) => {
    if (op !== "ui_text") return base(op, a);
    h.calls.push({ op, args: a, t: h.clock.t }); h.clock.t += 900; return { found: false };
  };
  const r = await scrollUntil({ ref: "e2", text_contains: "x", timeout_ms: timeout, max_steps: 20 }, h.deps);
  assert.equal(r.stop_reason, STOP.TIMEOUT);
  assert.ok(texts(h).length >= 2);
  for (const c of texts(h)) {
    const left = timeout - (c.t - CLOCK_START);
    assert.ok(left >= FIND_MIN_TIMEOUT_MS && c.args.budget_ms <= left, `budget ${c.args.budget_ms} remaining ${left}`);
  }
  // 控件 + 文字：找到控件后剩余已不足最小查找 → 不发 ui_text
  const h2 = fakeHost({ visibleAfter: 0, textAfter: 0 });
  const b2 = h2.deps.hostCall;
  h2.deps.hostCall = async (op, a) => { const res = await b2(op, a); if (op === "ui_find") h2.clock.t += 20000 - FIND_MIN_TIMEOUT_MS + 1; return res; };
  const r2 = await scrollUntil({ ...T, name: "目标" }, h2.deps);
  assert.equal(r2.found, false);
  assert.equal(texts(h2).length, 0);
  assert.equal(r2.stop_reason, STOP.TIMEOUT);
});

test("text_contains 参数越界：BAD_ARGS，且不发任何宿主调用", async () => {
  const bad = [
    { title: "x", text_contains: "" },
    { title: "x", text_contains: "   " },
    { title: "x", text_contains: 5 },
    { title: "x", text_contains: "a".repeat(TEXT_CONTAINS_MAX_CHARS + 1) },
    { title: "x", text_contains: ["a"] },
  ];
  for (const input of bad) {
    const h = fakeHost();
    await assert.rejects(scrollUntil(input, h.deps), { code: "BAD_ARGS" }, JSON.stringify(input).slice(0, 80));
    assert.equal(h.calls.length, 0);
  }
  // 恰好等于上限接受；只给 text_contains 也算给了目标
  assert.equal(parseArgs({ text_contains: "a".repeat(TEXT_CONTAINS_MAX_CHARS) }).text.length, TEXT_CONTAINS_MAX_CHARS);
  assert.deepEqual(parseArgs({ text_contains: "abc" }).target, {});
  assert.equal(parseArgs({ name: "a" }).text, null);
});

test("不给 text_contains 时返回结构不变（没有 text_match 字段）", async () => {
  const h = fakeHost({ visibleAfter: 0 });
  const r = await scrollUntil({ title: "x", name: "目标" }, h.deps);
  assert.ok(!("text_match" in r));
  assert.ok(!h.ops().includes("ui_text"));
});
