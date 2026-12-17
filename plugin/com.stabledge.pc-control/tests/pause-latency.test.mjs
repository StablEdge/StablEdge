/* 暂停即停：可唤醒等待（control.wait）、各等待点的暂停延迟上限、暂停时间线日志（只记时刻与操作名）。
 * 运行：node --test plugin/com.stabledge.pc-control/tests/pause-latency.test.mjs */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createControl, HaltError } from "../payload/worker/control.mjs";
import { BAR_ACTION, CODE_USER_PAUSED, CODE_USER_STOPPED, CODE_FAILSAFE } from "../payload/worker/overlay-constants.mjs";
import { PAUSE_LOG_PREFIX, PAUSE_LOG_EVENT } from "../payload/worker/pause-constants.mjs";
import { measureAll } from "./pause-latency-lib.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKER = path.join(HERE, "..", "payload", "worker");
const read = (f) => fs.readFileSync(path.join(WORKER, f), "utf8");
const T1 = { thread_id: "t1", stream_id: "s1" };
/* 修后上限：暂停 → 调用返回（Agent 得知）；实测 1–3 ms，留足调度抖动 */
const RETURN_LIMIT_MS = 100;
const LONG_WAIT_MS = 60000;

function harness() {
  const logs = [];
  const haltFile = { value: null, set(c) { this.value = c; }, clear() { this.value = null; } };
  const makeError = (code, msg) => Object.assign(new Error(`${code}: ${msg}`), { code });
  const ctl = createControl({ overlay: null, haltFile, makeError, log: (...a) => logs.push(a.join(" ")) });
  return { ctl, logs, haltFile };
}

async function rejectsWith(p, code) {
  await assert.rejects(p, (e) => e instanceof HaltError && e.halt.code === code);
}

test("control.wait：等满就 resolve", async () => {
  const { ctl } = harness();
  ctl.begin(T1, "pc.wait", {});
  await ctl.wait(5);
  ctl.end(); ctl.dispose();
});

test("control.wait：等待中暂停 / 中止 / FAILSAFE 立即以 HaltError 结束（不等满）", async () => {
  for (const [fire, code] of [
    [(c) => c.onEvent({ ev: "click", action: BAR_ACTION.PAUSE }), CODE_USER_PAUSED],
    [(c) => c.onEvent({ ev: "click", action: BAR_ACTION.STOP }), CODE_USER_STOPPED],
    [(c) => c.onEvent({ ev: "hotkey", action: "stop" }), CODE_USER_STOPPED],
    [(c) => c.mapError(Object.assign(new Error("FAILSAFE: parked"), { code: CODE_FAILSAFE })), CODE_USER_STOPPED],
  ]) {
    const { ctl } = harness();
    ctl.begin(T1, "pc.wait", {});
    const t0 = Date.now();
    const p = ctl.wait(LONG_WAIT_MS);
    setTimeout(() => fire(ctl), 5);
    await rejectsWith(p, code);
    assert.ok(Date.now() - t0 < RETURN_LIMIT_MS);
    ctl.end(); ctl.dispose();
  }
});

test("control.wait：开始时已暂停 → 立即拒绝；并行的多个等待一起被唤醒", async () => {
  const { ctl } = harness();
  ctl.begin(T1, "pc.batch", {});
  const a = ctl.wait(LONG_WAIT_MS); const b = ctl.wait(LONG_WAIT_MS);
  ctl.onEvent({ ev: "click", action: BAR_ACTION.PAUSE });
  await rejectsWith(a, CODE_USER_PAUSED); await rejectsWith(b, CODE_USER_PAUSED);
  await rejectsWith(ctl.wait(1), CODE_USER_PAUSED);
  ctl.end(); ctl.dispose();
});

test("Worker 层延迟：pc.wait / batch wait_ms / scroll_until 稳定等待，暂停后不再发输入且立即返回", async () => {
  const rows = await measureAll();
  for (const r of rows) {
    assert.equal(r.code, CODE_USER_PAUSED, r.name);
    assert.equal(r.inputs_after, 0, r.name);
    assert.ok(r.return_ms < RETURN_LIMIT_MS, `${r.name}: ${r.return_ms} ms`);
  }
});

test("暂停时间线日志：前缀是常量，只有时刻、事件名、状态码 / pc 方法名 / 宿主 op，没有目标内容", async () => {
  const { ctl, logs } = harness();
  ctl.begin(T1, "pc.type", { text: "机密文字" });
  await ctl.beforeStep("type", { text: "机密文字" });
  ctl.onEvent({ ev: "click", action: BAR_ACTION.PAUSE });
  ctl.mapError(Object.assign(new Error("USER_PAUSED: halted"), { code: CODE_USER_PAUSED }));
  await assert.rejects(ctl.beforeStep("click", { x: 123, y: 456 }));
  ctl.end(); ctl.dispose();
  const ours = logs.filter((l) => l.startsWith(PAUSE_LOG_PREFIX));
  const events = ours.map((l) => l.split(" ")[2]);
  for (const ev of [PAUSE_LOG_EVENT.EVENT, PAUSE_LOG_EVENT.FLAG, PAUSE_LOG_EVENT.HOST, PAUSE_LOG_EVENT.GATE]) assert.ok(events.includes(ev), ev);
  for (const l of ours) {
    assert.match(l, new RegExp(`^${PAUSE_LOG_PREFIX} t=\\d+ [a-z_]+ [A-Za-z_.:]*$`));
    assert.ok(!l.includes("机密") && !l.includes("123") && !l.includes("456"), l);
  }
});

test("静态：控制条暂停 / 中止 / 结束按下即触发；ui_action 在 Act 前、Focus 后检查暂停；ScrollPattern 每步检查", () => {
  const bar = read("overlay-bar.cs");
  const consts = read("overlay-constants.mjs");
  assert.match(bar, /ACT_PAUSE = "pause", ACT_STOP = "stop", ACT_END = "end"/);
  assert.match(consts, /PAUSE: "pause", RESUME: "resume", STOP: "stop", END: "end"/);
  const down = bar.slice(bar.indexOf("case Native.WM_LBUTTONDOWN"), bar.indexOf("case Native.WM_LBUTTONUP"));
  assert.match(down, /FiresOnPress\(buttons\[pressed\]\.Action\)/);
  assert.match(down, /if \(firedOnPress\) OnClick\(buttons\[pressed\]\.Action\);/);
  assert.match(bar, /else if \(!firedOnPress && !exiting/);
  const host = read("host.ps1");
  const ui = host.slice(host.indexOf("function Ui-Action"), host.indexOf("function Invoke-Cmd"));
  assert.ok(ui.indexOf("Assert-NotHalted") < ui.indexOf("[PcUia]::Act("), "Act 之前检查");
  const focusAt = ui.indexOf("[PcNative]::Focus($wh)");
  assert.ok(focusAt > 0 && ui.indexOf("Assert-NotHalted", focusAt) < ui.indexOf("if ($r.ContainsKey('click_at')) {", focusAt), "Focus 之后检查");
  assert.match(host, /\[PcScroll\.PcUiaScroll\]::HaltCheck = \[Action\]\{ Assert-NotHalted \}/);
  assert.match(read("uia-scroll.cs"), /if \(HaltCheck != null\) HaltCheck\(\);/);
  // pc.wait / batch wait_ms / scroll_until 不再有不可打断的 setTimeout 等待
  const ops = read("pc-ops.mjs");
  assert.match(ops, /sleep = \(ms\) => control\.wait\(ms\)/);
  assert.doesNotMatch(read("main.mjs"), /const sleep = /);
});
