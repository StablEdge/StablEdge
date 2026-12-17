/* 同轮继续：暂停时挂起等待、USER_RESUMED、四种僵尸调用场景、卡片开关只在发过 token 之后生效。
 * 运行：node --test plugin/com.stabledge.pc-control/tests/pause-hold.test.mjs */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createControl } from "../payload/worker/control.mjs";
import { createOps } from "../payload/worker/pc-ops.mjs";
import { createHolds, contextBudget, HOST_DEFAULT_TIMEOUT_MS } from "../payload/worker/pause-hold.mjs";
import { createInvoker, CANCELLED } from "../payload/worker/pause-invoke.mjs";
import {
  PAUSE_HOLD_MS, HOLD_DEADLINE_MARGIN_MS, DEADLINE_CONTEXT_FIELD, CODE_USER_RESUMED, MSG_USER_RESUMED, PAUSED_MS_FIELD, HOLD_VOID,
  MSG_USER_RESUMED_NOT_STARTED, STEP_STATE_FIELD, STEP_STATE,
} from "../payload/worker/pause-constants.mjs";
import { CARD_TEXT, CONTROL_KEYS, RESUMED_BY } from "../payload/worker/control-constants.mjs";
import {
  STATUS, VIEW, TEXT, BAR_ACTION, HOTKEY_ACTION, CODE_USER_PAUSED, CODE_USER_STOPPED,
} from "../payload/worker/overlay-constants.mjs";
import { SESSION_IDLE_EXIT_MS } from "../payload/worker/overlay-session-constants.mjs";

const CTX = { thread_id: "t1", stream_id: "s1" };
const OPS = { "pc.click": "click", "pc.key": "key", "pc.batch": null, "pc.wait": null };
const UNGATED = new Set(["pc.probe", "pc.release"]);
const flush = () => new Promise((r) => setImmediate(r));

/* 假时钟 + 假计时器（挂起用）；控制条 ticker 用 timers.run() 手动驱动；宿主调用只记录不执行 */
function harness({ card = false, pauseOnStep = null } = {}) {
  let t = 1000;
  const clock = { now: () => t };
  const pending = new Set();
  const holdTimers = {
    setTimeout(fn, ms) { const h = { fn, at: t + ms }; pending.add(h); return h; },
    clearTimeout(h) { pending.delete(h); },
  };
  const advance = async (ms) => {
    t += ms;
    for (const h of [...pending]) if (h.at <= t) { pending.delete(h); h.fn(); }
    await flush();
  };
  const sent = [];
  const overlay = { info: { ready: true, affinity: true }, send: (m) => sent.push(m), capture: async () => true };
  const haltFile = { value: null, set(code) { this.value = code; }, clear() { this.value = null; } };
  const timers = { fns: [], setInterval(fn) { this.fns.push(fn); return this.fns.length; }, clearInterval() { this.fns = []; },
                   run() { for (const f of [...this.fns]) f(); } };
  const makeError = (code, msg) => Object.assign(new Error(`${code}: ${msg}`), { code });
  const ctl = createControl({ now: clock.now, overlay, haltFile, timers, makeError, hostResumeCard: card, newToken: () => "tok-1" });
  const inputs = [];
  let steps = 0;
  const hostCall = async (op, args) => {
    inputs.push({ op, args });
    steps++;
    if (pauseOnStep === steps) ctl.onEvent({ ev: "click", action: BAR_ACTION.PAUSE });
    if (op === "click" && args?.failsafe) throw makeError("FAILSAFE", "parked");
    return { ok: true };
  };
  const ops = createOps({ ops: OPS, ungated: UNGATED, control: ctl, hostCall, makeError });
  const holds = createHolds({ control: ctl, now: clock.now, timers: holdTimers });
  ctl.onTurnEnd((context) => holds.voidTurn(context));
  const invoker = createInvoker({ control: ctl, holds, runOne: (op, input) => ops.runOne(op, input) });
  const call = (operation, input = {}, { id = 1, context = CTX, receivedAt = t } = {}) =>
    invoker.invoke({ id, operation, input, context, receivedAt });
  const pause = () => ctl.onEvent({ ev: "click", action: BAR_ACTION.PAUSE });
  const resume = () => ctl.onEvent({ ev: "click", action: BAR_ACTION.RESUME });
  return { ctl, holds, call, pause, resume, inputs, advance, timers, sent, haltFile, lastView: () => sent.filter((m) => m.t === "view").at(-1) };
}

/* 被打断的批：第 1 步执行时用户暂停，第 2 步被门控拒绝 */
const BATCH = { steps: [{ op: "click", args: { x: 1, y: 1 } }, { op: "key", args: { key: "a" } }] };

test("常量：PAUSE_HOLD_MS=25000，比宿主默认超时 30s 短；截止余量与字段名是常量", () => {
  assert.equal(PAUSE_HOLD_MS, 25000);
  assert.equal(HOST_DEFAULT_TIMEOUT_MS, 30000);
  assert.ok(PAUSE_HOLD_MS < HOST_DEFAULT_TIMEOUT_MS - HOLD_DEADLINE_MARGIN_MS + 1);
  assert.equal(contextBudget({ [DEADLINE_CONTEXT_FIELD]: 5000 }), 5000);
  for (const bad of [undefined, null, {}, { [DEADLINE_CONTEXT_FIELD]: -1 }, { [DEADLINE_CONTEXT_FIELD]: "x" }]) assert.equal(contextBudget(bad), null);
});

// 第 5 步改断言：原期望「继续后照常执行、结果 {ok:true, paused_ms}、inputs=[click]、resumedBy=LIVE、「Agent 会接着做」」。
// 「停止生成」后 turn_end 要排队等 Worker 槽位锁，最坏晚到一个挂起周期，这期间的「继续」会在 Agent 已停止时注入输入，
// 所以挂起中的「继续」一律不执行：改为期望 USER_RESUMED(step_state=not_started)、不发任何宿主命令、「Agent 会重新做这一步」
test("挂起前继续：暂停中到达的调用挂起，控制条「继续」后不执行，返回 USER_RESUMED(not_started) 附 paused_ms，显示「Agent 会重新做这一步」", async () => {
  const h = harness();
  h.pause();
  const p = h.call("pc.click", { x: 5, y: 5 });
  await flush();
  assert.equal(h.holds.size, 1);
  assert.equal(h.inputs.length, 0, "挂起中不执行");
  assert.equal(h.lastView().sub, TEXT.HOLD_SUB);
  await h.advance(1200);
  h.resume();
  const out = await p;
  assert.deepEqual(out, { ok: false, code: CODE_USER_RESUMED, message: MSG_USER_RESUMED_NOT_STARTED, step: 0, action: "pc.click",
                          [PAUSED_MS_FIELD]: 1200, [STEP_STATE_FIELD]: STEP_STATE.NOT_STARTED });
  assert.deepEqual(h.inputs, [], "继续后也不发任何宿主命令");
  assert.equal(h.ctl.state.resumedBy, RESUMED_BY.REDO);
  const resumedView = h.sent.filter((m) => m.t === "view" && m.view === VIEW.RESUMED).at(-1);
  assert.equal(resumedView.sub, CARD_TEXT.RESUMED_REDO_SUB);
  assert.equal(h.holds.size, 0);
});

test("挂起中继续：执行中被打断 → USER_RESUMED（无 control / resume_token），batch 附已完成步骤；之后不补做剩余步骤", async () => {
  const h = harness({ pauseOnStep: 1 });
  const p = h.call("pc.batch", BATCH);
  await flush();
  assert.equal(h.holds.size, 1);
  await h.advance(800);
  h.ctl.onEvent({ ev: "hotkey", action: HOTKEY_ACTION.TOGGLE });   // Ctrl+Alt+Shift+P 同样直接生效
  const out = await p;
  assert.equal(out.ok, false); assert.equal(out.code, CODE_USER_RESUMED);
  // 第 5 步改断言：第 1 步执行中按下暂停，第 2 步在门控处被拒（还没开始），所以是 not_started 和对应文案（原断言 MSG_USER_RESUMED）
  assert.equal(out.message, MSG_USER_RESUMED_NOT_STARTED); assert.equal(out[STEP_STATE_FIELD], STEP_STATE.NOT_STARTED);
  assert.equal(out.step, 1); assert.equal(out.action, "pc.batch");
  assert.equal(out[PAUSED_MS_FIELD], 800);
  assert.equal(out.completed, 1); assert.equal(out.total, 2);
  assert.deepEqual(out.results.map((r) => r.op), ["pc.click"]);
  assert.equal(out.control, undefined); assert.equal(out.resume_token, undefined);
  assert.ok(!JSON.stringify(out).includes("tok-1"), "任何位置都没有 token");
  // 第 5 步：键集合多了 step_state（原断言没有这个键）
  assert.deepEqual(Object.keys(out).sort(), ["action", "code", "completed", "message", "ok", PAUSED_MS_FIELD, "results", "step", STEP_STATE_FIELD, "total"].sort());
  assert.deepEqual(h.inputs.map((i) => i.op), ["click"], "剩余步骤不自动补做");
  assert.equal(h.ctl.state.status, STATUS.RUNNING);
  assert.equal(h.ctl.state.tokenIssued, false);
});

/* 第 5 步：挂起中的「继续」一律不执行挂起中的调用 */
test("挂起中、没有 turn_end，用控制条继续：fake-host 没收到任何输入类命令，step_state=not_started", async () => {
  for (const [op, input] of [["pc.click", { x: 5, y: 5 }], ["pc.key", { name: "enter" }], ["pc.batch", BATCH]]) {
    const h = harness();
    h.ctl.begin(CTX, "pc.wait", {}); h.ctl.end();
    h.pause();
    const p = h.call(op, input);
    await flush();
    await h.advance(PAUSE_HOLD_MS / 2);   // 还没到期，也没有 turn_end
    h.resume();
    const out = await p;
    assert.deepEqual(h.inputs, [], `${op}：继续后宿主一条命令都没收到`);
    assert.equal(out.code, CODE_USER_RESUMED); assert.equal(out[STEP_STATE_FIELD], STEP_STATE.NOT_STARTED);
    assert.equal(out.message, MSG_USER_RESUMED_NOT_STARTED);
    assert.equal(out.action, op);
    assert.equal(out.control, undefined); assert.ok(!JSON.stringify(out).includes("tok-1"));
    assert.equal(h.ctl.state.status, STATUS.RUNNING);
    // 之后 Agent 重新调用才会执行
    assert.deepEqual(await h.call("pc.click", { x: 1, y: 1 }), { ok: true });
    assert.equal(h.inputs.length, 1);
  }
});

test("batch 挂起与继续：步间 wait_ms 中暂停 → 已完成的 results 原样带回，剩下的步骤不执行，step_state=not_started", async () => {
  const h = harness();
  const steps = [{ op: "click", args: { x: 1, y: 1 }, wait_ms: 5000 }, { op: "key", args: { name: "a" } }, { op: "click", args: { x: 2, y: 2 } }];
  const p = h.call("pc.batch", { steps });
  await flush();
  assert.deepEqual(h.inputs.map((i) => i.op), ["click"]);
  h.pause();   // 第 1 步做完、正在 wait_ms
  await flush();
  assert.equal(h.holds.size, 1);
  h.resume();
  const out = await p;
  assert.equal(out.code, CODE_USER_RESUMED); assert.equal(out[STEP_STATE_FIELD], STEP_STATE.NOT_STARTED);
  assert.equal(out.completed, 1); assert.equal(out.total, 3);
  assert.deepEqual(out.results, [{ step: 0, op: "pc.click", ok: true, result: { ok: true } }]);
  assert.deepEqual(h.inputs.map((i) => i.op), ["click"], "剩下的两步没有执行");
});

test("执行中被打断：单个调用宿主回报 USER_PAUSED → step_state=interrupted，文案说明可能只做了一半；继续后不重发", async () => {
  const h = harness();
  const makeHalt = Object.assign(new Error("USER_PAUSED: x"), { code: CODE_USER_PAUSED });
  let sent = 0;
  const invoker = createInvoker({ control: h.ctl, holds: h.holds, runOne: async () => { sent++; h.pause(); throw makeHalt; } });
  const p = invoker.invoke({ id: 1, operation: "pc.type", input: { text: "abc" }, context: CTX });
  await flush();
  h.resume();
  const out = await p;
  assert.equal(out.code, CODE_USER_RESUMED); assert.equal(out[STEP_STATE_FIELD], STEP_STATE.INTERRUPTED);
  assert.equal(out.message, MSG_USER_RESUMED);
  assert.equal(out.action, "pc.type");
  assert.equal(sent, 1);
});

test("step_state：字段名与两个取值是常量", () => {
  assert.equal(STEP_STATE_FIELD, "step_state");
  assert.deepEqual({ ...STEP_STATE }, { NOT_STARTED: "not_started", INTERRUPTED: "interrupted" });
  assert.notEqual(MSG_USER_RESUMED_NOT_STARTED, MSG_USER_RESUMED);
});

test("挂起中中止：立即返回 USER_STOPPED；之后用户再怎么点也不执行输入", async () => {
  const h = harness();
  h.pause();
  const p = h.call("pc.click", { x: 5, y: 5 });
  await flush();
  h.ctl.onEvent({ ev: "click", action: BAR_ACTION.END });
  const out = await p;
  assert.equal(out.code, CODE_USER_STOPPED);
  assert.equal(out.control.resume_token, undefined);
  h.resume();
  await h.advance(PAUSE_HOLD_MS * 2);
  assert.equal(h.inputs.length, 0);
});

test("挂起中 FAILSAFE（并行调用触发）：挂起立即返回 USER_STOPPED(cause=failsafe)，继续也不再执行", async () => {
  const h = harness();
  const fs = h.call("pc.click", { x: 1, y: 1, failsafe: true }, { id: 2 });
  h.pause();   // FAILSAFE 调用执行中用户按了暂停（宿主还没检查到）
  const held = h.call("pc.click", { x: 5, y: 5 }, { id: 3 });
  await flush();
  const [a, b] = await Promise.all([fs, held]);
  assert.equal(a.code, CODE_USER_STOPPED); assert.equal(a.cause, "failsafe");
  assert.equal(b.code, CODE_USER_STOPPED); assert.equal(b.cause, "failsafe");
  h.resume();
  await h.advance(PAUSE_HOLD_MS);
  assert.deepEqual(h.inputs.map((i) => i.args.failsafe === true), [true], "只有触发 FAILSAFE 的那一次");
});

test("挂起超时：返回带 token 的 USER_PAUSED；之后用户点继续，这次调用也不会再执行（僵尸：宿主 30s 超时）", async () => {
  const h = harness();
  h.pause();
  const p = h.call("pc.click", { x: 5, y: 5 });
  await flush();
  await h.advance(PAUSE_HOLD_MS - 1);
  assert.equal(h.holds.size, 1);
  await h.advance(1);
  const out = await p;
  assert.equal(out.code, CODE_USER_PAUSED);
  assert.equal(out.control.resume_token, "tok-1");
  for (const k of Object.keys(out.control)) assert.ok(CONTROL_KEYS.includes(k));
  assert.equal(h.ctl.state.tokenIssued, true);
  h.resume();
  await h.advance(PAUSE_HOLD_MS);
  assert.equal(h.inputs.length, 0);
  assert.equal(h.ctl.state.resumedBy, RESUMED_BY.BAR, "发过 token 后控制条继续退回「去对话里发消息」");
});

test("截止时间：context 给了预算就取 min(截止 − 余量, PAUSE_HOLD_MS)；收到调用已过很久时按宿主默认 30s 截止", async () => {
  const h = harness();
  h.pause();
  const p = h.call("pc.click", {}, { context: { ...CTX, [DEADLINE_CONTEXT_FIELD]: 8000 } });
  await flush();
  await h.advance(8000 - HOLD_DEADLINE_MARGIN_MS);
  assert.equal((await p).code, CODE_USER_PAUSED);
  const h2 = harness();
  h2.pause();
  await h2.advance(10000);
  const p2 = h2.call("pc.click", {}, { receivedAt: 1000 });   // 在 Worker 里排队了 10s
  await flush();
  await h2.advance(HOST_DEFAULT_TIMEOUT_MS - HOLD_DEADLINE_MARGIN_MS - 10000);
  assert.equal((await p2).code, CODE_USER_PAUSED, "宿主 30s 超时之前就交回");
  h2.resume(); await h2.advance(PAUSE_HOLD_MS);
  assert.equal(h2.inputs.length, 0);
  // 已经过了截止：不挂起直接返回
  const h3 = harness();
  h3.pause();
  await h3.advance(HOST_DEFAULT_TIMEOUT_MS);
  assert.equal((await h3.call("pc.click", {}, { receivedAt: 1000 })).code, CODE_USER_PAUSED);
  assert.equal(h3.holds.size, 0);
});

test("僵尸：「停止生成」没有任何通知——turn_end 到达时作废本轮全部挂起，之后点继续不执行；未到 turn_end 也按截止时间作废", async () => {
  const h = harness({ card: true });
  h.pause();
  const a = h.call("pc.click", {}, { id: 1 });
  const b = h.call("pc.key", { key: "a" }, { id: 2 });
  const other = h.call("pc.click", {}, { id: 3, context: { thread_id: "t1", stream_id: "s9" } });
  await flush();
  assert.equal(h.holds.size, 3);
  h.ctl.turnEnd(CTX);
  assert.deepEqual(await a, { [CANCELLED]: HOLD_VOID.TURN_END });
  assert.deepEqual(await b, { [CANCELLED]: HOLD_VOID.TURN_END });
  assert.equal(h.holds.size, 1, "别的轮次不受影响");
  h.resume();
  await h.advance(PAUSE_HOLD_MS);
  assert.equal(h.inputs.filter((i) => i.op === "key").length, 0);
  await other;
});

test("僵尸：$/cancelRequest 按 JSON-RPC id 结束挂起；未知 id 不动", async () => {
  const h = harness();
  h.pause();
  const a = h.call("pc.click", {}, { id: 7 });
  const b = h.call("pc.click", {}, { id: 8 });
  await flush();
  assert.equal(h.holds.cancel(99), 0);
  assert.equal(h.holds.cancel(7), 1);
  assert.deepEqual(await a, { [CANCELLED]: HOLD_VOID.CANCEL });
  h.resume();
  // 第 5 步改断言：原期望没被取消的 b 照常执行（{ok:true, paused_ms:0}、inputs=1）；现在挂起中的继续不执行，b 返回 not_started
  const rb = await b;
  assert.equal(rb.code, CODE_USER_RESUMED); assert.equal(rb[STEP_STATE_FIELD], STEP_STATE.NOT_STARTED);
  assert.equal(h.inputs.length, 0, "取消的和继续的都没有执行");
});

// 第 5 步改断言：原期望继续后三次调用都执行（ok=true、inputs=3）；现在挂起中的继续一律不执行，各自返回 not_started
test("并行挂起：各自挂起、继续后各自返回 USER_RESUMED(not_started)；挂起算在途，不触发空闲退出", async () => {
  const h = harness();
  h.ctl.begin(CTX, "pc.click", {}); h.ctl.end();
  h.pause();
  const calls = [1, 2, 3].map((id) => h.call("pc.click", { x: id, y: id }, { id }));
  await flush();
  assert.equal(h.holds.size, 3);
  assert.equal(h.ctl.state.inflight, 3);
  await h.advance(SESSION_IDLE_EXIT_MS + 1);
  h.timers.run();
  assert.ok(h.ctl.state.session, "挂起中会话不退出");
  h.resume();
  const outs = await Promise.all(calls);
  assert.ok(outs.every((o) => o.code === CODE_USER_RESUMED && o[STEP_STATE_FIELD] === STEP_STATE.NOT_STARTED));
  assert.equal(h.inputs.length, 0);
  assert.equal(h.ctl.state.inflight, 0);
});

test("卡片开关：没发过 token 时 HOST_RESUME_CARD=true 也不生效，控制条保留「继续」并直接继续；发出 token 后才只留「结束」", async () => {
  const h = harness({ card: true });
  h.pause();
  const p = h.call("pc.click", {});
  await flush();
  assert.deepEqual(h.lastView().buttons.map((b) => b.action), [BAR_ACTION.RESUME, BAR_ACTION.END]);
  h.resume();
  // 第 5 步改断言：原期望 ok=true（照常执行）、「Agent 会接着做」；现在挂起中的继续不执行、「Agent 会重新做这一步」
  assert.equal((await p)[STEP_STATE_FIELD], STEP_STATE.NOT_STARTED);
  assert.equal(h.sent.filter((m) => m.view === VIEW.RESUMED).at(-1).sub, CARD_TEXT.RESUMED_REDO_SUB);
  // 第二次暂停挂起到期 → token 发出 → 卡片生效
  h.pause();
  const q = h.call("pc.click", {});
  await flush();
  await h.advance(PAUSE_HOLD_MS);
  assert.equal((await q).code, CODE_USER_PAUSED);
  assert.deepEqual(h.lastView().buttons.map((b) => b.action), [BAR_ACTION.END]);
  assert.equal(h.lastView().sub, CARD_TEXT.PAUSED_HINT);
  h.resume();
  assert.equal(h.ctl.state.status, STATUS.PAUSED, "卡片生效后控制条「继续」不清暂停");
  // 发过 token 后再来的调用不挂起，直接返回同一个 token
  const r = await h.call("pc.click", {});
  assert.equal(r.control.resume_token, "tok-1");
  assert.equal(h.holds.size, 0);
});

test("turn_end 之后（暂停时没有调用、没发过 token）：控制条「继续」仍可点，点了提示去对话里发消息", () => {
  for (const card of [true, false]) {
    const h = harness({ card });
    h.ctl.begin(CTX, "pc.click", {}); h.ctl.end();
    h.pause();
    h.ctl.turnEnd(CTX);
    const v = h.lastView();
    assert.equal(v.view, VIEW.PARKED);
    assert.deepEqual(v.buttons.map((b) => b.action), [BAR_ACTION.RESUME, BAR_ACTION.END]);
    assert.equal(v.sub, TEXT.PARKED_SUB);
    h.resume();
    assert.equal(h.ctl.state.status, STATUS.RUNNING);
    assert.equal(h.lastView().sub, TEXT.RESUMED_SUB);
    assert.equal(h.haltFile.value, null);
  }
});

test("卡片未上线（card=false）且没有挂起：暂停后控制条继续沿用「去对话里发消息」", () => {
  const h = harness({ card: false });
  h.ctl.begin(CTX, "pc.click", {}); h.ctl.end();
  h.pause();
  h.resume();
  assert.equal(h.ctl.state.resumedBy, RESUMED_BY.BAR);
  assert.equal(h.lastView().sub, TEXT.RESUMED_SUB);
});

test("dispose：Worker 退出时作废全部挂起", async () => {
  const h = harness();
  h.pause();
  const p = h.call("pc.click", {});
  await flush();
  h.holds.dispose();
  assert.deepEqual(await p, { [CANCELLED]: HOLD_VOID.CANCEL });
  assert.equal(h.ctl.state.inflight, 0);
});
