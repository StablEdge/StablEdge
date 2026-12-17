/* 宿主专用方法（control.turn_end / resume / status）、暂停令牌、继续卡片开关、USER_PAUSED / STOPPED 输出形状。
 * 运行：node --test plugin/com.stabledge.pc-control/tests/control-host.test.mjs */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createControl, HaltError } from "../payload/worker/control.mjs";
import { handleHostMethod, isHostMethod } from "../payload/worker/control-host.mjs";
import { newResumeToken, tokenEquals } from "../payload/worker/resume-token.mjs";
import {
  HOST_RESUME_CARD, HOST_METHOD, HOST_ONLY_METHODS, RESUME_TOKEN_TTL_MS, RESUME_TOKEN_BYTES, CONTROL_KEYS, CARD_TEXT,
  CODE_HOST_ONLY_METHOD, CODE_RESUME_EXPIRED, CODE_BAD_ARGS, TURN_END_SKIP,
} from "../payload/worker/control-constants.mjs";
import {
  STATUS, VIEW, TEXT, BAR_ACTION, HOTKEY_ACTION, CODE_USER_PAUSED, CODE_USER_STOPPED, MSG_USER_PAUSED, MSG_USER_STOPPED,
} from "../payload/worker/overlay-constants.mjs";
import { SESSION_IDLE_EXIT_MS, SESSION_EXIT, EXIT_FADE_MS } from "../payload/worker/overlay-session-constants.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MANIFEST = JSON.parse(fs.readFileSync(path.join(HERE, "..", "plugin.json"), "utf8"));
const MAIN_SRC = fs.readFileSync(path.join(HERE, "..", "payload", "worker", "main.mjs"), "utf8");
const OPS_SRC = fs.readFileSync(path.join(HERE, "..", "payload", "worker", "pc-ops.mjs"), "utf8");
const PC_METHODS = new Set([...MAIN_SRC.matchAll(/^\s+"(pc\.[a-z_]+)":/gm)].map((m) => m[1]));

const HOST = (t = "t1", s = "s1") => ({ origin: "host", thread_id: t, stream_id: s });
const T1 = { thread_id: "t1", stream_id: "s1" };
const T1B = { thread_id: "t1", stream_id: "s2" };
const OTHER_ORIGINS = ["agent", "surface", "channel", "event", "trigger", "HOST", "", null, undefined, 1];

function harness({ card = false } = {}) {
  let t = 1000; let n = 0;
  const c = { now: () => t, add: (ms) => { t += ms; } };
  const sent = [];
  const overlay = { info: { ready: true, affinity: true }, send: (m) => sent.push(m), capture: async () => true };
  const haltFile = { value: null, set(code) { this.value = code; }, clear() { this.value = null; } };
  const timers = { fns: [], setInterval(fn) { this.fns.push(fn); return this.fns.length; }, clearInterval() { this.fns = []; },
                   run() { for (const f of [...this.fns]) f(); } };
  const makeError = (code, msg) => Object.assign(new Error(`${code}: ${msg}`), { code });
  const ctl = createControl({ now: c.now, overlay, haltFile, timers, makeError, hostResumeCard: card, newToken: () => `tok-${++n}` });
  const host = (op, input = {}, ctx = HOST()) => handleHostMethod(ctl, op, input, ctx);
  const pausedCall = () => { ctl.begin(T1, "pc.click", { x: 1, y: 1 }); ctl.end(); ctl.onEvent({ ev: "click", action: BAR_ACTION.PAUSE }); };
  return { c, sent, haltFile, timers, ctl, host, pausedCall, lastView: () => sent.filter((m) => m.t === "view").at(-1) };
}

/* control 只允许 {state, step, action, resume_token}，action 必须是已注册的 pc 方法名 */
function assertControlShape(out) {
  for (const k of Object.keys(out.control)) assert.ok(CONTROL_KEYS.includes(k), `control 里出现了不允许的键 ${k}`);
  assert.ok(Number.isInteger(out.control.step) && out.control.step >= 0);
  assert.ok(PC_METHODS.has(out.control.action), `action ${out.control.action} 不是已注册的 pc 方法`);
}

test("manifest：host_only_methods 恰好三项、都在 initialize methods 里；minimum_app_version 0.4.5；版本 1.2.2", () => {
  assert.deepEqual(MANIFEST.workers[0].host_only_methods, ["control.turn_end", "control.resume", "control.status"]);
  assert.deepEqual([...HOST_ONLY_METHODS], MANIFEST.workers[0].host_only_methods);
  assert.equal(MANIFEST.minimum_app_version, "0.4.5");
  assert.equal(MANIFEST.version, "1.2.3");
  assert.match(MAIN_SRC, /const OPERATIONS = \[\.\.\.Object\.keys\(OPS\), \.\.\.HOST_ONLY_METHODS\]\.sort\(\);/);
  assert.ok(HOST_ONLY_METHODS.every(isHostMethod));
  assert.equal(isHostMethod("pc.click"), false);
  assert.ok(PC_METHODS.has("pc.batch") && PC_METHODS.size > 20);
});

test("鉴权：只有 origin=host 才执行；其它值或缺失一律 {ok:false, code:HOST_ONLY_METHOD}，且不改状态", () => {
  const h = harness();
  h.pausedCall();
  const token = h.ctl.state.haltResult().control.resume_token;
  for (const origin of OTHER_ORIGINS) {
    for (const op of HOST_ONLY_METHODS) {
      const ctx = origin === undefined ? { thread_id: "t1", stream_id: "s1" } : { origin, thread_id: "t1", stream_id: "s1" };
      assert.deepEqual(handleHostMethod(h.ctl, op, { reason: "completed", resume_token: token }, ctx), { ok: false, code: CODE_HOST_ONLY_METHOD });
    }
  }
  assert.deepEqual(handleHostMethod(h.ctl, HOST_METHOD.RESUME, { resume_token: token }, null), { ok: false, code: CODE_HOST_ONLY_METHOD });
  assert.equal(h.ctl.state.status, STATUS.PAUSED, "被拒的调用不能继续暂停");
  assert.ok(h.ctl.state.session, "被拒的 turn_end 不能收会话");
  assert.deepEqual(h.host(HOST_METHOD.STATUS, { resume_token: token }), { ok: true, state: "paused" });
});

test("turn_end：stream 匹配才退出会话，不匹配 / 重复 / 无会话返回 skipped；reason 非法 BAD_ARGS", () => {
  const h = harness();
  assert.deepEqual(h.host(HOST_METHOD.TURN_END, { reason: "completed" }), { ok: true, ended: false, skipped: TURN_END_SKIP.NO_SESSION });
  h.ctl.begin(T1, "pc.click", { x: 1, y: 1 }); h.ctl.end();
  for (const reason of ["done", "", undefined, 1]) {
    const out = h.host(HOST_METHOD.TURN_END, { reason });
    assert.equal(out.ok, false); assert.equal(out.code, CODE_BAD_ARGS);
  }
  assert.ok(h.ctl.state.session, "BAD_ARGS 不动会话");
  assert.deepEqual(h.host(HOST_METHOD.TURN_END, { reason: "cancelled" }, HOST("t1", "s-old")), { ok: true, ended: false, skipped: TURN_END_SKIP.OTHER_STREAM });
  assert.deepEqual(h.host(HOST_METHOD.TURN_END, { reason: "error" }, HOST("t2", "s1")), { ok: true, ended: false, skipped: TURN_END_SKIP.OTHER_STREAM });
  assert.ok(h.ctl.state.session);
  assert.deepEqual(h.host(HOST_METHOD.TURN_END, { reason: "completed" }), { ok: true, ended: true });
  assert.equal(h.ctl.state.session, null);
  assert.equal(h.ctl.state.status, STATUS.IDLE);
  assert.equal(h.ctl.state.lastExit, SESSION_EXIT.TURN_END);
  assert.equal(h.lastView().view, VIEW.IDLE);
  assert.deepEqual(h.host(HOST_METHOD.TURN_END, { reason: "completed" }), { ok: true, ended: false, skipped: TURN_END_SKIP.NO_SESSION }, "重复调用");
});

test("turn_end 晚到：排在下一轮 pc.* 之后，不会收掉新一轮的会话", () => {
  const h = harness();
  h.ctl.begin(T1, "pc.click", {}); h.ctl.end();
  h.ctl.begin(T1B, "pc.click", {}); h.ctl.end();
  assert.deepEqual(h.host(HOST_METHOD.TURN_END, { reason: "completed" }, HOST("t1", "s1")), { ok: true, ended: false, skipped: TURN_END_SKIP.OTHER_STREAM });
  assert.equal(h.ctl.state.session.turn, JSON.stringify(["t1", "s2"]));
  assert.equal(h.ctl.state.status, STATUS.RUNNING);
});

test("turn_end 不影响 20 秒兜底：没有 turn_end 时照常兜底退出", () => {
  const h = harness();
  h.ctl.begin(T1, "pc.click", {}); h.ctl.end();
  h.c.add(SESSION_IDLE_EXIT_MS); h.timers.run();
  assert.equal(h.ctl.state.lastExit, SESSION_EXIT.IDLE);
});

// 原断言用默认 harness（card=false、未发 token）也断言 PARKED 只留「结束」；同轮继续规定卡片只在带 token 的 USER_PAUSED
// 交回 Agent 之后生效（之前对话里没有卡片，控制条必须保留「继续」），所以这里显式注入 card=true 并标记 token 已发出，
// 其余断言不变；未发 token 的 PARKED 分支见 pause-hold.test.mjs
test("turn_end 暂停态：令牌不失效，收边框与光标跟随，控制条保留「已暂停 · 请回到对话里点『继续』」和「结束」", () => {
  const h = harness({ card: true });
  h.pausedCall();
  const token = h.ctl.state.haltResult().control.resume_token;
  h.ctl.markIssued(token);
  assert.deepEqual(h.host(HOST_METHOD.TURN_END, { reason: "completed" }), { ok: true, ended: true });
  const v = h.lastView();
  assert.equal(v.view, VIEW.PARKED);
  assert.equal(v.edge, "none"); assert.equal(v.exit_ms, EXIT_FADE_MS);
  assert.equal(v.follow, false); assert.equal(v.cursor, "none");
  assert.equal(v.title, TEXT.PAUSED_TITLE); assert.equal(v.sub, CARD_TEXT.PAUSED_HINT);
  assert.deepEqual(v.buttons.map((b) => b.action), [BAR_ACTION.END]);
  assert.equal(h.ctl.state.status, STATUS.PAUSED);
  assert.equal(h.haltFile.value, CODE_USER_PAUSED);
  assert.deepEqual(h.host(HOST_METHOD.STATUS, { resume_token: token }), { ok: true, state: "paused" });
  // 暂停期间再来 pc.*：同一个 token
  assert.equal(h.ctl.begin(T1B, "pc.screenshot", {}).control.resume_token, token);
  assert.deepEqual(h.host(HOST_METHOD.TURN_END, { reason: "completed" }), { ok: true, ended: false, skipped: TURN_END_SKIP.NO_SESSION }, "重复");
  // 兜底计时不收暂停态
  h.c.add(SESSION_IDLE_EXIT_MS * 3); h.timers.run();
  assert.equal(h.ctl.state.status, STATUS.PAUSED);
  // 之后宿主卡片「继续」照常可用
  assert.deepEqual(h.host(HOST_METHOD.RESUME, { resume_token: token }), { ok: true, step: 1, action: "pc.click" });
});

test("令牌：同一次暂停内不变；再次暂停换新；resume 成功后作废；thread 不匹配 RESUME_EXPIRED", () => {
  const h = harness();
  h.pausedCall();
  const t1 = h.ctl.begin(T1, "pc.click", {}).control.resume_token;
  assert.equal(h.ctl.begin(T1, "pc.ui_find", {}).control.resume_token, t1);
  assert.equal(h.ctl.state.checkHalt().control.resume_token, t1);
  assert.deepEqual(h.host(HOST_METHOD.RESUME, { resume_token: t1 }, HOST("t-other", "s1")), { ok: false, code: CODE_RESUME_EXPIRED });
  assert.deepEqual(h.host(HOST_METHOD.RESUME, { resume_token: t1 }, { origin: "host", stream_id: "s1" }), { ok: false, code: CODE_RESUME_EXPIRED });
  assert.deepEqual(h.host(HOST_METHOD.RESUME, { resume_token: "tok-9" }), { ok: false, code: CODE_RESUME_EXPIRED });
  assert.deepEqual(h.host(HOST_METHOD.RESUME, {}), { ok: false, code: CODE_RESUME_EXPIRED });
  assert.equal(h.ctl.state.status, STATUS.PAUSED, "失败的 resume 不动暂停");
  // 再次暂停换新：用控制条继续（卡片未上线分支）再暂停
  h.ctl.onEvent({ ev: "click", action: BAR_ACTION.RESUME });
  assert.deepEqual(h.host(HOST_METHOD.STATUS, { resume_token: t1 }), { ok: true, state: "expired" });
  h.ctl.onEvent({ ev: "click", action: BAR_ACTION.PAUSE });
  const t2 = h.ctl.state.haltResult().control.resume_token;
  assert.notEqual(t2, t1);
  assert.deepEqual(h.host(HOST_METHOD.RESUME, { resume_token: t1 }), { ok: false, code: CODE_RESUME_EXPIRED });
  const out = h.host(HOST_METHOD.RESUME, { resume_token: t2 });
  assert.deepEqual(out, { ok: true, step: 1, action: "pc.click" });
  assert.ok(Number.isInteger(out.step) && out.step >= 0 && PC_METHODS.has(out.action));
  assert.equal(h.haltFile.value, null, "resume 清掉暂停标志");
  assert.equal(h.lastView().view, VIEW.RESUMED);
  assert.equal(h.lastView().sub, CARD_TEXT.RESUMED_SUB);
  assert.ok(h.lastView().fade, "「已继续」后淡出");
  assert.deepEqual(h.host(HOST_METHOD.RESUME, { resume_token: t2 }), { ok: false, code: CODE_RESUME_EXPIRED }, "只能用一次");
  assert.deepEqual(h.host(HOST_METHOD.STATUS, { resume_token: t2 }), { ok: true, state: "expired" });
  assert.equal(h.ctl.begin(T1, "pc.click", {}), null, "继续后 pc.* 放行");
});

test("令牌：TTL 到期（假时钟）自动回到空闲、控制条撤掉、标志清除", () => {
  const h = harness();
  h.pausedCall();
  const token = h.ctl.state.haltResult().control.resume_token;
  h.c.add(RESUME_TOKEN_TTL_MS - 1); h.timers.run();
  assert.deepEqual(h.host(HOST_METHOD.STATUS, { resume_token: token }), { ok: true, state: "paused" });
  h.c.add(1);
  assert.deepEqual(h.host(HOST_METHOD.STATUS, { resume_token: token }), { ok: true, state: "expired" }, "status 只读也按到期判断");
  assert.equal(h.ctl.state.status, STATUS.PAUSED, "status 不改状态");
  h.timers.run();
  assert.equal(h.ctl.state.status, STATUS.IDLE);
  assert.equal(h.ctl.state.lastExit, SESSION_EXIT.PAUSE_EXPIRED);
  assert.equal(h.haltFile.value, null);
  assert.equal(h.lastView().view, VIEW.IDLE);
  assert.deepEqual(h.host(HOST_METHOD.RESUME, { resume_token: token }), { ok: false, code: CODE_RESUME_EXPIRED });
  assert.equal(RESUME_TOKEN_TTL_MS, 7200000);
});

test("令牌：TTL 到期后定时器未跑时，resume 也按过期处理并撤掉控制条", () => {
  const h = harness();
  h.pausedCall();
  const token = h.ctl.state.haltResult().control.resume_token;
  h.c.add(RESUME_TOKEN_TTL_MS);
  assert.deepEqual(h.host(HOST_METHOD.RESUME, { resume_token: token }), { ok: false, code: CODE_RESUME_EXPIRED });
  assert.equal(h.ctl.state.status, STATUS.IDLE);
  assert.equal(h.lastView().view, VIEW.IDLE);
});

test("令牌：点「结束」后失效；中止结果不带 resume_token", () => {
  const h = harness();
  h.pausedCall();
  const token = h.ctl.state.haltResult().control.resume_token;
  h.ctl.onEvent({ ev: "click", action: BAR_ACTION.END });
  assert.deepEqual(h.host(HOST_METHOD.STATUS, { resume_token: token }), { ok: true, state: "expired" });
  assert.deepEqual(h.host(HOST_METHOD.RESUME, { resume_token: token }), { ok: false, code: CODE_RESUME_EXPIRED });
  const out = h.ctl.begin(T1, "pc.click", {});
  assert.deepEqual(out, { ok: false, code: CODE_USER_STOPPED, message: MSG_USER_STOPPED, control: { state: "stopped", step: 1, action: "pc.click" } });
  assertControlShape(out);
});

test("令牌生成：randomBytes 长度常量、每次不同；比较按等长常量时间", () => {
  const a = newResumeToken(); const b = newResumeToken();
  assert.equal(a.length, RESUME_TOKEN_BYTES * 2);
  assert.notEqual(a, b);
  assert.ok(tokenEquals(a, a.slice()));
  assert.equal(tokenEquals(a, b), false);
  assert.equal(tokenEquals(a, a.slice(1)), false);
  for (const bad of [undefined, null, "", 1, {}]) assert.equal(tokenEquals(bad, a), false);
  assert.equal(tokenEquals(a, null), false);
});

test("status：无暂停 / 未知 token 都是 expired，只读", () => {
  const h = harness();
  assert.deepEqual(h.host(HOST_METHOD.STATUS, { resume_token: "x" }), { ok: true, state: "expired" });
  assert.deepEqual(h.host(HOST_METHOD.STATUS, {}), { ok: true, state: "expired" });
  h.pausedCall();
  const before = h.sent.length;
  assert.deepEqual(h.host(HOST_METHOD.STATUS, { resume_token: "x" }), { ok: true, state: "expired" });
  assert.equal(h.sent.length, before, "status 不重画");
  assert.equal(h.ctl.state.status, STATUS.PAUSED);
});

// 原测试名带「当前默认」并断言 HOST_RESUME_CARD === false；宿主卡片（Q312/Q319）已上线，默认改为 true。
// false 分支保留，改为显式注入 card:false 来跑（harness 原本就显式注入），下面断言照旧；默认值改断言 true
test("HOST_RESUME_CARD=false（显式注入）：控制条「继续」直接继续，提示去对话里发消息", () => {
  assert.equal(HOST_RESUME_CARD, true);
  const h = harness({ card: false });
  h.pausedCall();
  assert.deepEqual(h.lastView().buttons.map((b) => b.action), [BAR_ACTION.RESUME, BAR_ACTION.END]);
  assert.equal(h.lastView().sub, TEXT.PAUSED_SUB);
  h.ctl.onEvent({ ev: "click", action: BAR_ACTION.RESUME });
  assert.equal(h.ctl.state.status, STATUS.RUNNING);
  assert.equal(h.haltFile.value, null);
  assert.equal(h.lastView().view, VIEW.RESUMED);
  assert.equal(h.lastView().sub, TEXT.RESUMED_SUB);
});

test("HOST_RESUME_CARD=true：控制条「继续」/ 快捷键不清暂停，只提示回对话里点『继续』；暂停态只显示「结束」", () => {
  const h = harness({ card: true });
  h.pausedCall();
  // 原断言在暂停后立即检查卡片态；同轮继续规定卡片只在带 token 的 USER_PAUSED 交回 Agent 之后生效，
  // 这里先标记 token 已发出（等同 handleInvoke 把 USER_PAUSED 交回 Agent），其余断言不变
  const token = h.ctl.state.haltResult().control.resume_token;
  h.ctl.markIssued(token);
  const v = h.lastView();
  assert.deepEqual(v.buttons.map((b) => b.action), [BAR_ACTION.END]);
  assert.equal(v.sub, CARD_TEXT.PAUSED_HINT);
  h.ctl.onEvent({ ev: "click", action: BAR_ACTION.RESUME });
  h.ctl.onEvent({ ev: "hotkey", action: HOTKEY_ACTION.TOGGLE });
  assert.equal(h.ctl.state.status, STATUS.PAUSED);
  assert.equal(h.haltFile.value, CODE_USER_PAUSED);
  assert.equal(h.lastView().sub, CARD_TEXT.PAUSED_HINT);
  assert.equal(h.ctl.state.haltResult().control.resume_token, token, "控制条点击不换 token");
  assert.deepEqual(h.host(HOST_METHOD.RESUME, { resume_token: token }), { ok: true, step: 1, action: "pc.click" });
  assert.equal(h.lastView().view, VIEW.RESUMED);
});

test("USER_PAUSED output：顶层 {ok, code, message, target?, control}，control 只有四个键", () => {
  const h = harness();
  h.ctl.begin(T1, "pc.ui_action", { name: "保存", action: "invoke" }); h.ctl.end();
  h.ctl.onEvent({ ev: "hotkey", action: HOTKEY_ACTION.TOGGLE });
  const out = h.ctl.begin(T1, "pc.click", {});
  assert.deepEqual(Object.keys(out).sort(), ["code", "control", "message", "ok", "target"]);
  assert.equal(out.ok, false); assert.equal(out.code, CODE_USER_PAUSED); assert.equal(out.message, MSG_USER_PAUSED);
  assert.equal(typeof out.target, "string");
  assert.deepEqual(Object.keys(out.control).sort(), ["action", "resume_token", "state", "step"]);
  assert.equal(out.control.state, "paused"); assert.equal(out.control.action, "pc.ui_action"); assert.equal(out.control.step, 1);
  assertControlShape(out);
  assert.equal(out.paused_at, undefined); assert.equal(out.stopped_at, undefined);
});

test("pc.batch 中途暂停 / 中止：HaltError.halt 是新形状，action 是 pc.batch；宿主回报的 USER_PAUSED 归一到同一形状", async () => {
  const h = harness();
  assert.equal(h.ctl.begin(T1, "pc.batch", {}), null);
  await h.ctl.beforeStep("click", { x: 1, y: 1 });
  h.ctl.onEvent({ ev: "click", action: BAR_ACTION.PAUSE });
  let halt = null;
  await assert.rejects(h.ctl.beforeStep("type", { text: "x" }), (e) => { halt = e.halt; return e instanceof HaltError; });
  assert.deepEqual(halt, { ok: false, code: CODE_USER_PAUSED, message: MSG_USER_PAUSED,
                           control: { state: "paused", step: 1, action: "pc.batch", resume_token: "tok-1" } });
  assertControlShape(halt);
  const mapped = h.ctl.mapError(Object.assign(new Error("USER_PAUSED: x"), { code: CODE_USER_PAUSED }));
  assert.deepEqual(mapped.halt, halt);
  h.ctl.end();

  const h2 = harness();
  h2.ctl.begin(T1, "pc.batch", {});
  const e = h2.ctl.mapError(Object.assign(new Error("FAILSAFE: parked"), { code: "FAILSAFE" }));
  assert.deepEqual(e.halt, { ok: false, code: CODE_USER_STOPPED, message: MSG_USER_STOPPED, cause: "failsafe", detail: "FAILSAFE: parked",
                             control: { state: "stopped", step: 1, action: "pc.batch" } });
  assertControlShape(e.halt);
  // main.mjs：batch 内的 HaltError 原样抛出，handleInvoke 以 output 返回（不走 JSON-RPC error）
  // 原断言在 MAIN_SRC 里找 batch 的这一行；暂停延迟修复把 batch / runOne 拆到了 pc-ops.mjs，同一行改到那里断言（内容不变）
  assert.match(OPS_SRC, /if \(e instanceof HaltError\) throw e;/);
  assert.match(MAIN_SRC, /if \(e instanceof HaltError\) reply\(id, \{ output: e\.halt \}\);/);
});
