/* 状态机与编排单测：暂停、中止、继续、禁点区、空闲淡出、换轮解除、手动解除。
 * 运行：node --test plugin/com.stabledge.pc-control/tests/control-state.test.mjs */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createControlState, turnKey } from "../payload/worker/control-state.mjs";
import { createControl, HaltError } from "../payload/worker/control.mjs";
import {
  STATUS, VIEW, CODE_USER_PAUSED, CODE_USER_STOPPED, CODE_CONTROL_BAR_PROTECTED, MSG_USER_PAUSED, MSG_USER_STOPPED,
  STOP_IDLE_RELEASE_MS, RESUME_NOTICE_MS, BAR_PROTECT_MARGIN_PX, TICK_MS, TEXT, BAR_ACTION, HOTKEY_ACTION,
} from "../payload/worker/overlay-constants.mjs";
// 原 3 秒空闲淡出 IDLE_FADE_MS 已由会话兜底退出 SESSION_IDLE_EXIT_MS 取代：锁旧行为的三条旧断言改用它
import {
  SESSION_IDLE_EXIT_MS, SESSION_EXIT, RELEASE_SKIP, ENTER_FADE_MS, EDGE_SWEEP_MS, EXIT_FADE_MS, FOLLOW_CONFIG,
} from "../payload/worker/overlay-session-constants.mjs";
import { buildView } from "../payload/worker/overlay-view.mjs";
import { HOTKEY_PAUSE_LABEL, HOTKEY_STOP_LABEL, MSG_HOTKEY_UNAVAILABLE } from "../payload/worker/overlay-constants.mjs";
import { sweepStaleHaltFiles } from "../payload/worker/halt-file.mjs";
import { CARD_TEXT } from "../payload/worker/control-constants.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const T1 = { thread_id: "t1", stream_id: "s1" };
const T1B = { thread_id: "t1", stream_id: "s2" };
const NULL_CTX = { thread_id: null, stream_id: null };
const BAR = [1000, 10, 300, 40];

function clock(start = 1000) { let t = start; return { now: () => t, add: (ms) => { t += ms; } }; }

function call(s, ctx, op = "pc.click", target) {
  const r = s.beginCall(ctx, op, target);
  if (!r.halt) s.endCall();
  return r;
}

test("turnKey 只在 thread_id 与 stream_id 都是非空字符串时成立", () => {
  assert.equal(turnKey(null), null);
  assert.equal(turnKey(NULL_CTX), null);
  assert.equal(turnKey({ thread_id: "t", stream_id: "" }), null);
  assert.notEqual(turnKey(T1), turnKey(T1B));
});

test("同一轮步数递增，换轮归零", () => {
  const c = clock(); const s = createControlState({ now: c.now });
  assert.equal(call(s, T1).step, 1);
  assert.equal(call(s, T1).step, 2);
  assert.equal(call(s, T1B).step, 1);
  assert.equal(s.status, STATUS.RUNNING);
});

// 旧断言锁的是 paused_at: {step, op, target}；新形状把 step / action（完整 pc 方法名）/ resume_token 放进 control，
// target（界面文字）放顶层；仍用 deepEqual 锁整个对象，并额外锁定 token 在同一次暂停内不变
test("暂停：所有 pc.*（含只读）返回 USER_PAUSED，带 control 且不计步", () => {
  const c = clock(); const s = createControlState({ now: c.now, newToken: () => "tok-1" });
  call(s, T1, "pc.click", "保存");
  assert.ok(s.pause());
  for (const op of ["pc.screenshot", "pc.ui_find", "pc.click"]) {
    const r = s.beginCall(T1, op);
    assert.deepEqual(r.halt, { ok: false, code: CODE_USER_PAUSED, message: MSG_USER_PAUSED, target: "保存",
                              control: { state: "paused", step: 1, action: "pc.click", resume_token: "tok-1" } });
  }
  assert.equal(s.step, 1);
  // 暂停不随换轮解除
  assert.equal(s.beginCall(T1B, "pc.click").halt.code, CODE_USER_PAUSED);
});

test("继续：回到 running，触发 notifyResume，显示「已继续」后空闲淡出", () => {
  const c = clock(); const seen = [];
  const s = createControlState({ now: c.now, onResume: (at) => seen.push(at) });
  call(s, T1, "pc.type");
  s.pause();
  assert.ok(s.resume());
  assert.deepEqual(seen, [{ step: 1, op: "type" }]);
  assert.equal(s.status, STATUS.RUNNING);
  assert.equal(s.view(), VIEW.RESUMED);
  c.add(SESSION_IDLE_EXIT_MS); assert.equal(s.tick(), null, "提示停留期内不淡出");
  c.add(RESUME_NOTICE_MS); assert.equal(s.tick(), VIEW.IDLE);
  assert.equal(call(s, T1).step, 2);
  assert.equal(s.resume(), false, "非暂停态不能继续");
});

// 旧断言锁的是 stopped_at: {step, op}；新形状是 control: {state:"stopped", step, action}，且不带 resume_token
test("中止：返回 USER_STOPPED + control；结束（暂停后）也等同中止", () => {
  const c = clock(); const s = createControlState({ now: c.now });
  call(s, T1, "pc.drag");
  s.stop();
  assert.deepEqual(s.beginCall(T1, "pc.info").halt,
    { ok: false, code: CODE_USER_STOPPED, message: MSG_USER_STOPPED, control: { state: "stopped", step: 1, action: "pc.drag" } });
  const s2 = createControlState({ now: c.now });
  call(s2, T1, "pc.key"); s2.pause(); s2.stop();
  assert.equal(s2.status, STATUS.STOPPED);
  assert.deepEqual(s2.beginCall(T1, "pc.key").halt.control, { state: "stopped", step: 1, action: "pc.key" });
});

test("中止按轮生效：stream_id 变了自动解除并从第 1 步开始", () => {
  const c = clock(); const s = createControlState({ now: c.now });
  call(s, T1); call(s, T1); s.stop();
  assert.equal(s.beginCall(T1, "pc.click").halt.code, CODE_USER_STOPPED);
  const r = call(s, T1B);
  assert.equal(r.halt, undefined);
  assert.equal(r.released, "new_turn");
  assert.equal(r.step, 1);
  assert.equal(s.manualRelease(), false);
});

test("轮次键为 null：不随调用解除，需手动解除或空闲超时解除", () => {
  const c = clock(); const s = createControlState({ now: c.now });
  call(s, NULL_CTX); s.stop();
  assert.ok(s.manualRelease());
  c.add(STOP_IDLE_RELEASE_MS - 1);
  assert.equal(s.beginCall(NULL_CTX, "pc.click").halt.code, CODE_USER_STOPPED, "被拒的调用也刷新空闲计时");
  c.add(STOP_IDLE_RELEASE_MS - 1); assert.equal(s.tick(), null);
  c.add(2); assert.equal(s.tick(), VIEW.IDLE);
  assert.equal(s.status, STATUS.IDLE);
  // 手动解除
  call(s, NULL_CTX); s.stop();
  assert.equal(s.release(), "manual");
  assert.equal(call(s, NULL_CTX).halt, undefined);
});

test("空闲淡出：无在途调用 SESSION_IDLE_EXIT_MS 后回到 idle；在途调用期间不淡出", () => {
  const c = clock(); const s = createControlState({ now: c.now });
  s.beginCall(T1, "pc.wait");
  c.add(SESSION_IDLE_EXIT_MS * 3); assert.equal(s.tick(), null);
  s.endCall();
  c.add(SESSION_IDLE_EXIT_MS - 1); assert.equal(s.tick(), null);
  c.add(1); assert.equal(s.tick(), VIEW.IDLE);
});

test("禁点区：控制条矩形外扩 margin 内拒绝，矩形清空后放行", () => {
  const s = createControlState();
  assert.equal(s.isProtected(1100, 20), false);
  s.setBarRect(BAR);
  assert.ok(s.isProtected(1100, 20));
  assert.ok(s.isProtected(BAR[0] - BAR_PROTECT_MARGIN_PX, BAR[1]));
  assert.equal(s.isProtected(BAR[0] - BAR_PROTECT_MARGIN_PX - 1, BAR[1]), false);
  s.setBarRect(null);
  assert.equal(s.isProtected(1100, 20), false);
});

/* ---------- 编排（control.mjs）：假覆盖层、假标志文件、假定时器 ---------- */
// card：不传时用默认 HOST_RESUME_CARD；锁定卡片未上线（false）行为的测试显式注入 false
function harness({ card } = {}) {
  const c = clock();
  const sent = []; const flags = [];
  const overlay = { info: { ready: true, affinity: false }, send: (m) => sent.push(m), capture: async (hide) => { sent.push({ t: "capture", hide }); return true; } };
  const haltFile = { value: null, set(code) { this.value = code; flags.push(code); }, clear() { this.value = null; } };
  const timers = { fns: [], setInterval(fn) { this.fns.push(fn); return this.fns.length; }, clearInterval() { this.fns = []; },
                   run() { for (const f of [...this.fns]) f(); } };
  const makeError = (code, msg) => Object.assign(new Error(`${code}: ${msg}`), { code });
  const ctl = createControl({ now: c.now, overlay, haltFile, timers, makeError, ...(card === undefined ? {} : { hostResumeCard: card }) });
  return { c, sent, haltFile, timers, ctl };
}

// 原测试用默认 harness（当时默认 HOST_RESUME_CARD=false），断言继续后提示「去对话里发消息」；默认改为 true 后
// 这是 false 分支的行为，改为显式注入 card:false，断言不变；true 分支见下一条
test("控制条点击 / 快捷键只改 Worker 状态与标志文件", () => {
  const h = harness({ card: false });
  assert.equal(h.ctl.begin(T1, "pc.click", { x: 5, y: 5 }), null);
  h.ctl.onEvent({ ev: "click", action: BAR_ACTION.PAUSE });
  assert.equal(h.haltFile.value, CODE_USER_PAUSED);
  assert.equal(h.sent.at(-1).view, VIEW.PAUSED);
  h.ctl.onEvent({ ev: "hotkey", action: HOTKEY_ACTION.TOGGLE });
  assert.equal(h.haltFile.value, null);
  assert.equal(h.sent.at(-1).view, VIEW.RESUMED);
  assert.equal(h.sent.at(-1).sub, TEXT.RESUMED_SUB);
  h.ctl.onEvent({ ev: "hotkey", action: HOTKEY_ACTION.STOP });
  assert.equal(h.haltFile.value, CODE_USER_STOPPED);
  h.ctl.end();
});

test("控制条点击 / 快捷键（默认 HOST_RESUME_CARD=true）：没发过 token 时继续直接生效，提示「Agent 会接着做」", () => {
  const h = harness();
  assert.equal(h.ctl.begin(T1, "pc.click", { x: 5, y: 5 }), null);
  h.ctl.onEvent({ ev: "click", action: BAR_ACTION.PAUSE });
  assert.equal(h.haltFile.value, CODE_USER_PAUSED);
  assert.deepEqual(h.sent.at(-1).buttons.map((b) => b.action), [BAR_ACTION.RESUME, BAR_ACTION.END]);
  assert.equal(h.sent.at(-1).sub, TEXT.PAUSED_LIVE_SUB);
  h.ctl.onEvent({ ev: "hotkey", action: HOTKEY_ACTION.TOGGLE });
  assert.equal(h.haltFile.value, null);
  assert.equal(h.sent.at(-1).view, VIEW.RESUMED);
  assert.equal(h.sent.at(-1).sub, CARD_TEXT.RESUMED_SUB);
  h.ctl.end();
});

test("调用途中被暂停：后续步骤抛 HaltError；宿主报 FAILSAFE 等同中止", async () => {
  const h = harness();
  h.ctl.begin(T1, "pc.batch", {});
  await h.ctl.beforeStep("click", { x: 1, y: 1 });
  h.ctl.onEvent({ ev: "click", action: BAR_ACTION.PAUSE });
  await assert.rejects(h.ctl.beforeStep("click", { x: 2, y: 2 }), (e) => e instanceof HaltError && e.halt.code === CODE_USER_PAUSED);
  const mapped = h.ctl.mapError(Object.assign(new Error("USER_PAUSED: x"), { code: CODE_USER_PAUSED }));
  assert.ok(mapped instanceof HaltError);
  h.ctl.end();

  const h2 = harness();
  h2.ctl.begin(T1, "pc.move", { x: 3, y: 3 });
  const e = h2.ctl.mapError(Object.assign(new Error("FAILSAFE: parked"), { code: "FAILSAFE" }));
  assert.ok(e instanceof HaltError);
  assert.equal(e.halt.code, CODE_USER_STOPPED);
  assert.equal(h2.ctl.state.status, STATUS.STOPPED);
  assert.equal(h2.haltFile.value, CODE_USER_STOPPED);
});

test("禁点区：click / drag 任一端点 / scroll 坐标落在控制条上 → CONTROL_BAR_PROTECTED；不能发送控制快捷键", async () => {
  const h = harness();
  h.ctl.onEvent({ ev: "bar", rect: BAR });
  h.ctl.begin(T1, "pc.click", {});
  const bad = (e) => e.code === CODE_CONTROL_BAR_PROTECTED;
  await assert.rejects(h.ctl.beforeStep("click", { x: 1100, y: 20 }), bad);
  await assert.rejects(h.ctl.beforeStep("drag", { x1: 0, y1: 0, x2: 1100, y2: 20 }), bad);
  await assert.rejects(h.ctl.beforeStep("scroll", { x: 1100, y: 20, amount: 1 }), bad);
  await assert.rejects(h.ctl.beforeStep("hotkey", { keys: ["Control", "Alt", "Escape"] }), bad);
  await assert.rejects(h.ctl.beforeStep("hotkey", { keys: ["alt", "shift", "ctrl", "p"] }), bad);
  await h.ctl.beforeStep("click", { x: 10, y: 500 });
  await h.ctl.beforeStep("hotkey", { keys: ["ctrl", "s"] });
});

test("WDA 不可用时截图前后隐藏 / 恢复覆盖层；可用时不隐藏", async () => {
  const h = harness();
  h.ctl.begin(T1, "pc.screenshot", {});
  await h.ctl.beforeStep("screenshot", {});
  await h.ctl.afterStep("screenshot", null);
  assert.deepEqual(h.sent.filter((m) => m.t === "capture").map((m) => m.hide), [true, false]);
});

test("定时器驱动空闲淡出与覆盖层 view", () => {
  const h = harness();
  h.ctl.begin(T1, "pc.click", { x: 1, y: 2 }); h.ctl.end();
  h.c.add(SESSION_IDLE_EXIT_MS); h.timers.run();
  assert.equal(h.sent.at(-1).view, VIEW.IDLE);
  assert.ok(TICK_MS < SESSION_IDLE_EXIT_MS);
});

test("view 文案：运行中显示第 N 步；无轮次键的中止显示解除按钮且不淡出", () => {
  const run = buildView({ view: VIEW.RUNNING, step: 7, what: "点击 · 保存" });
  assert.equal(run.sub, `${TEXT.STEP_PREFIX}7${TEXT.STEP_SUFFIX}${TEXT.SEP}点击 · 保存`);
  assert.deepEqual(run.buttons.map((b) => b.action), [BAR_ACTION.PAUSE, BAR_ACTION.STOP]);
  const manual = buildView({ view: VIEW.STOPPED, manual: true });
  assert.deepEqual(manual.buttons.map((b) => b.action), [BAR_ACTION.RELEASE]);
  assert.equal(manual.fade, null);
  assert.ok(buildView({ view: VIEW.STOPPED }).fade);
});

test("暂停/继续快捷键是 Ctrl+Alt+Shift+P：pc.hotkey 发它（任意顺序/别名）被拒，旧的 Ctrl+Alt+P 放行", async () => {
  assert.equal(HOTKEY_PAUSE_LABEL, "Ctrl+Alt+Shift+P");
  assert.equal(HOTKEY_STOP_LABEL, "Ctrl+Alt+Esc");
  const h = harness();
  h.ctl.begin(T1, "pc.hotkey", {});
  const bad = (e) => e.code === CODE_CONTROL_BAR_PROTECTED;
  await assert.rejects(h.ctl.beforeStep("hotkey", { keys: ["ctrl", "alt", "shift", "p"] }), bad);
  await assert.rejects(h.ctl.beforeStep("hotkey", { keys: ["Shift", "Control", "P", "Alt"] }), bad);
  await assert.rejects(h.ctl.beforeStep("hotkey", { keys: ["ctrl", "alt", "esc"] }), bad);
  await h.ctl.beforeStep("hotkey", { keys: ["alt", "ctrl", "p"] });
  await h.ctl.beforeStep("hotkey", { keys: ["ctrl", "shift", "p"] });
});

test("热键注册失败：对应按钮不显示 kbd，tooltip 提示被占用；其它按钮照常", () => {
  const ok = buildView({ view: VIEW.RUNNING, step: 1 });
  assert.deepEqual(ok.buttons.map((b) => b.kbd), [HOTKEY_PAUSE_LABEL, HOTKEY_STOP_LABEL]);
  assert.deepEqual(ok.buttons.map((b) => b.tip), [HOTKEY_PAUSE_LABEL, HOTKEY_STOP_LABEL]);
  const hotkeys = [{ action: HOTKEY_ACTION.TOGGLE, ok: false }, { action: HOTKEY_ACTION.STOP, ok: true }];
  const [pause, stop] = buildView({ view: VIEW.RUNNING, step: 1, hotkeys }).buttons;
  assert.equal(pause.kbd, undefined);
  assert.equal(pause.tip, MSG_HOTKEY_UNAVAILABLE);
  assert.equal(stop.kbd, HOTKEY_STOP_LABEL);
  const [resume, end] = buildView({ view: VIEW.PAUSED, hotkeys }).buttons;
  assert.equal(resume.tip, MSG_HOTKEY_UNAVAILABLE);
  assert.equal(resume.kbd, undefined);
  assert.equal(end.tip, HOTKEY_STOP_LABEL);
  assert.equal(end.kbd, undefined);
  const [release] = buildView({ view: VIEW.STOPPED, manual: true, hotkeys }).buttons;
  assert.equal(release.tip, undefined);
});

test("启动清理：只删 halt-<已退出 pid>.flag(.tmp)，保留自身、存活 pid 与无关文件", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pc-halt-sweep-"));
  try {
    const SELF = 100, DEAD = 200, ALIVE = 300;
    const names = [`halt-${SELF}.flag`, `halt-${DEAD}.flag`, `halt-${DEAD}.flag.tmp`, `halt-${ALIVE}.flag.tmp`,
      "other.txt", "halt-abc.flag", `xhalt-${DEAD}.flag`, `halt-${DEAD}.flag.bak`];
    for (const n of names) fs.writeFileSync(path.join(dir, n), "x");
    const removed = sweepStaleHaltFiles(dir, { selfPid: SELF, isAlive: (pid) => pid === ALIVE });
    assert.deepEqual(removed.sort(), [`halt-${DEAD}.flag`, `halt-${DEAD}.flag.tmp`]);
    assert.deepEqual(fs.readdirSync(dir).sort(), names.filter((n) => !removed.includes(n)).sort());
    assert.deepEqual(sweepStaleHaltFiles(path.join(dir, "missing")), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

/* ---------- 覆盖会话：进入 / 保持 / 退出 ---------- */
const STEP_BELOW_EXIT_MS = 100;   // 19.9 秒 = 兜底时长差 100 毫秒

test("会话：第一次放行的调用进入，之后的调用保持同一会话", () => {
  const c = clock(); const s = createControlState({ now: c.now });
  assert.equal(s.session, null);
  const r1 = call(s, T1);
  assert.equal(r1.entered, true);
  assert.equal(s.session.turn, turnKey(T1));
  const r2 = call(s, T1);
  assert.equal(r2.entered, false);
  assert.equal(r2.exited, null);
  assert.equal(s.view(), VIEW.WAITING, "两次调用之间是等待态");
});

test("会话：两次调用之间不退出（假时钟走到 19.9 秒仍在会话中），20 秒兜底退出", () => {
  const c = clock(); const s = createControlState({ now: c.now });
  call(s, T1);
  c.add(SESSION_IDLE_EXIT_MS - STEP_BELOW_EXIT_MS);
  assert.equal(s.tick(), null);
  assert.ok(s.session, "19.9 秒仍在会话中");
  assert.equal(s.status, STATUS.RUNNING);
  assert.equal(s.view(), VIEW.WAITING);
  // 期间再来一次调用：兜底计时从头算
  call(s, T1);
  c.add(SESSION_IDLE_EXIT_MS - STEP_BELOW_EXIT_MS); assert.equal(s.tick(), null); assert.ok(s.session);
  c.add(STEP_BELOW_EXIT_MS); assert.equal(s.tick(), VIEW.IDLE);
  assert.equal(s.session, null);
  assert.equal(s.lastExit, SESSION_EXIT.IDLE);
  assert.equal(s.status, STATUS.IDLE);
});

test("会话：pc.release 立即退出；没有会话 / 别的轮次时不动，总不抛错", () => {
  const c = clock(); const s = createControlState({ now: c.now });
  assert.deepEqual(s.endSession(T1), { ended: false, skipped: RELEASE_SKIP.NO_SESSION });
  call(s, T1);
  assert.deepEqual(s.endSession(T1B), { ended: false, skipped: RELEASE_SKIP.OTHER_TURN });
  assert.ok(s.session);
  assert.deepEqual(s.endSession(T1), { ended: true });
  assert.equal(s.session, null);
  assert.equal(s.status, STATUS.IDLE);
  assert.equal(s.lastExit, SESSION_EXIT.RELEASE);
  // 退出后同轮再调用会重新进入
  assert.equal(call(s, T1).entered, true);
});

test("会话：暂停态下 pc.release 不收控制条、不受兜底计时影响，也不清暂停", () => {
  const h = harness();
  h.ctl.begin(T1, "pc.click", { x: 1, y: 1 }); h.ctl.end();
  h.ctl.onEvent({ ev: "click", action: BAR_ACTION.PAUSE });
  const before = h.sent.length;
  const r = h.ctl.release(T1);
  assert.deepEqual(r, { ok: true, released: false, skipped: RELEASE_SKIP.PAUSED, status: STATUS.PAUSED });
  assert.equal(h.sent.length, before, "暂停态 release 不重画、不收控制条");
  assert.equal(h.haltFile.value, CODE_USER_PAUSED, "暂停标志保留");
  h.c.add(SESSION_IDLE_EXIT_MS * 3); h.timers.run();
  assert.equal(h.ctl.state.status, STATUS.PAUSED);
  assert.ok(h.ctl.state.session, "暂停态会话保留到用户点继续或结束");
  // 用户点结束：立即退出
  h.ctl.onEvent({ ev: "click", action: BAR_ACTION.END });
  assert.equal(h.ctl.state.session, null);
  assert.equal(h.sent.at(-1).view, VIEW.STOPPED);
});

test("会话：pc.release 不清中止标志，中止仍只对本轮生效", () => {
  const h = harness();
  h.ctl.begin(T1, "pc.click", {}); h.ctl.end();
  h.ctl.onEvent({ ev: "click", action: BAR_ACTION.STOP });
  assert.deepEqual(h.ctl.release(T1), { ok: true, released: false, skipped: RELEASE_SKIP.NO_SESSION, status: STATUS.STOPPED });
  assert.equal(h.haltFile.value, CODE_USER_STOPPED);
  assert.equal(h.ctl.begin(T1, "pc.click", {}).code, CODE_USER_STOPPED);
  assert.equal(h.ctl.begin(T1B, "pc.click", {}), null, "换轮自动解除");
  assert.equal(h.ctl.state.session.turn, turnKey(T1B));
});

test("会话：新 stream_id 先退出旧会话再进入新会话（覆盖层先收到 idle 再收到带 enter 的新 view）", () => {
  const h = harness();
  h.ctl.begin(T1, "pc.click", { x: 1, y: 1 }); h.ctl.end();
  const first = h.sent.find((m) => m.t === "view");
  assert.deepEqual(first.enter, { fade_ms: ENTER_FADE_MS, sweep_ms: EDGE_SWEEP_MS });
  assert.equal(first.follow, true);
  const mark = h.sent.length;
  h.ctl.begin(T1B, "pc.click", { x: 2, y: 2 });
  const views = h.sent.slice(mark).filter((m) => m.t === "view");
  assert.deepEqual(views.map((v) => v.view), [VIEW.IDLE, VIEW.RUNNING]);
  assert.equal(views[0].exit_ms, EXIT_FADE_MS);
  assert.equal(views[0].follow, false);
  assert.ok(views[1].enter);
  assert.equal(h.ctl.state.lastExit, SESSION_EXIT.NEW_TURN);
  assert.equal(h.ctl.state.session.turn, turnKey(T1B));
  h.ctl.end();
});

test("会话：中止与 FAILSAFE 立即退出，保留红闪和中止文案", () => {
  const h = harness();
  h.ctl.begin(T1, "pc.click", {}); h.ctl.end();
  h.ctl.onEvent({ ev: "hotkey", action: HOTKEY_ACTION.STOP });
  assert.equal(h.ctl.state.session, null);
  assert.equal(h.ctl.state.lastExit, SESSION_EXIT.STOP);
  const v = h.sent.at(-1);
  assert.equal(v.view, VIEW.STOPPED); assert.ok(v.edge_flash_ms); assert.equal(v.title, TEXT.STOPPED_TITLE);
  assert.equal(v.follow, false);

  const h2 = harness();
  h2.ctl.begin(T1, "pc.move", { x: 3, y: 3 });
  h2.ctl.mapError(Object.assign(new Error("FAILSAFE: parked"), { code: "FAILSAFE" }));
  assert.equal(h2.ctl.state.session, null);
  assert.equal(h2.ctl.state.lastExit, SESSION_EXIT.FAILSAFE);
  assert.equal(h2.sent.at(-1).view, VIEW.STOPPED);
});

test("会话：调用结束切到等待态「思考下一步…」，边框照常呼吸、光标跟随不收", () => {
  const h = harness();
  h.ctl.begin(T1, "pc.click", { x: 1, y: 1 });
  assert.equal(h.sent.filter((m) => m.t === "view").at(-1).view, VIEW.RUNNING);
  h.ctl.end();
  const w = h.sent.at(-1);
  assert.equal(w.view, VIEW.WAITING);
  assert.equal(w.sub, TEXT.WAITING_SUB);
  assert.equal(w.edge, "run");
  assert.equal(w.follow, true);
  assert.equal(w.fade, null);
  assert.equal(w.enter, null, "只有进入时的第一条 view 带过渡");
});

test("会话：pc.release 退出时发 idle view，EXIT_FADE_MS 淡出并收起光标跟随层", () => {
  const h = harness();
  h.ctl.begin(T1, "pc.click", { x: 1, y: 1 }); h.ctl.end();
  const r = h.ctl.release(T1);
  assert.deepEqual(r, { ok: true, released: true, status: STATUS.IDLE });
  const v = h.sent.at(-1);
  assert.equal(v.view, VIEW.IDLE);
  assert.deepEqual(v.fade, { delay_ms: 0, ms: EXIT_FADE_MS });
  assert.equal(v.follow, false);
  assert.equal(h.ctl.status().last_exit, SESSION_EXIT.RELEASE);
});

test("会话：覆盖层进程退出 / Worker dispose 时一并收掉；暂停态在覆盖层重启前保留", () => {
  const h = harness();
  h.ctl.begin(T1, "pc.click", {}); h.ctl.end();
  h.ctl.onEvent({ ev: "gone" });
  assert.equal(h.ctl.state.session, null);
  assert.equal(h.ctl.state.lastExit, SESSION_EXIT.OVERLAY_GONE);
  h.ctl.begin(T1, "pc.click", {}); h.ctl.end();
  h.ctl.onEvent({ ev: "click", action: BAR_ACTION.PAUSE });
  h.ctl.onEvent({ ev: "gone" });
  assert.ok(h.ctl.state.session);
  h.ctl.dispose();
  assert.equal(h.ctl.state.session, null);
  assert.equal(h.ctl.state.lastExit, SESSION_EXIT.DISPOSE);
});

test("会话常量：时长具名、光标跟随配置随 init 下发", () => {
  assert.equal(SESSION_IDLE_EXIT_MS, 20000);
  assert.equal(ENTER_FADE_MS, 300);
  assert.equal(EXIT_FADE_MS, 400);
  const h = harness();
  assert.deepEqual(h.ctl.initMessage().follow, FOLLOW_CONFIG);
  assert.equal(FOLLOW_CONFIG.scale, 2);
  assert.equal(FOLLOW_CONFIG.interval_ms, 16);
  assert.equal(FOLLOW_CONFIG.user, true);
});
