/* 手动端到端：真起 main.mjs，只发不产生输入的调用（pc.wait / pc.probe / pc.release），检查覆盖层启动、步数计数、换轮归零
 * 以及覆盖会话：调用之间保持、pc.release 退出。
 * 运行：node plugin/com.stabledge.pc-control/tests/worker-e2e-readonly.mjs */
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MAIN = path.join(HERE, "..", "payload", "worker", "main.mjs");
const WAIT_MS = 50;
const OVERLAY_SETTLE_MS = 8000;
const CTX1 = { thread_id: "t-e2e", stream_id: "s1" };
const CTX2 = { thread_id: "t-e2e", stream_id: "s2" };

const proc = spawn(process.execPath, [MAIN], { stdio: ["pipe", "pipe", "inherit"] });
const pending = new Map();
let buf = ""; let seq = 1;
proc.stdout.setEncoding("utf8");
proc.stdout.on("data", (c) => {
  buf += c; let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
    pending.get(m.id)?.(m); pending.delete(m.id);
  }
});
const rpc = (method, params) => new Promise((r) => { const id = seq++; pending.set(id, r); proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`); });
const invoke = (operation, input, context) => rpc("worker.invoke", { operation, input, context });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failed = 0;
const check = (label, ok, detail = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${label} ${detail}`); };

const init = (await rpc("worker.initialize", {})).result;
const HOST_ONLY = ["control.turn_end", "control.resume", "control.status"];
check("initialize lists host-only methods", HOST_ONLY.every((m) => init.methods.includes(m)), JSON.stringify(init.methods.filter((m) => m.startsWith("control."))));
await invoke("pc.wait", { ms: WAIT_MS }, CTX1);
await invoke("pc.wait", { ms: WAIT_MS }, CTX1);
let p = (await invoke("pc.probe", {}, CTX1)).result.output.control;
check("step counts per turn", p.step === 2, JSON.stringify({ step: p.step, status: p.status }));
await invoke("pc.wait", { ms: WAIT_MS }, CTX2);
p = (await invoke("pc.probe", {}, CTX2)).result.output.control;
check("new turn resets step", p.step === 1, JSON.stringify({ step: p.step }));
await sleep(OVERLAY_SETTLE_MS);
p = (await invoke("pc.probe", {}, CTX2)).result.output.control;
check("overlay ready", p.overlay?.ready === true, JSON.stringify(p.overlay));
// 原断言「idle after fade」锁的是旧的 3 秒空闲淡出；现在会话在调用之间保持，由 pc.release 退出后才是 idle
check("session kept between calls", p.status === "running" && p.session !== null, JSON.stringify({ status: p.status, session: p.session }));
const rel = (await invoke("pc.release", {}, CTX2)).result.output;
check("pc.release ok", rel.ok === true && rel.released === true, JSON.stringify(rel));
p = (await invoke("pc.probe", {}, CTX2)).result.output.control;
check("idle after fade", p.status === "idle" && p.last_exit === "release", JSON.stringify({ status: p.status, last_exit: p.last_exit }));
const rel2 = (await invoke("pc.release", {}, CTX2)).result.output;
check("pc.release without session still ok", rel2.ok === true && rel2.released === false, JSON.stringify(rel2));

// 模拟宿主：origin=host 调 control.turn_end / control.status；结果都在 output 里，不走 JSON-RPC error
const CTX3 = { thread_id: "t-e2e", stream_id: "s3" };
const HOST3 = { ...CTX3, origin: "host" };
await invoke("pc.wait", { ms: WAIT_MS }, CTX3);
const deny = await invoke("control.turn_end", { reason: "completed" }, { ...CTX3, origin: "agent" });
check("turn_end from agent is HOST_ONLY_METHOD output", !deny.error && deny.result.output.ok === false && deny.result.output.code === "HOST_ONLY_METHOD", JSON.stringify(deny));
const stale = (await invoke("control.turn_end", { reason: "completed" }, { ...HOST3, stream_id: "s-old" })).result.output;
check("turn_end other stream skipped", stale.ok === true && stale.ended === false && stale.skipped === "other_stream", JSON.stringify(stale));
const te = await invoke("control.turn_end", { reason: "completed" }, HOST3);
check("turn_end ends session", !te.error && te.result.output.ok === true && te.result.output.ended === true, JSON.stringify(te));
p = (await invoke("pc.probe", {}, CTX3)).result.output.control;
check("idle after turn_end", p.status === "idle" && p.last_exit === "turn_end", JSON.stringify({ status: p.status, last_exit: p.last_exit }));
const te2 = (await invoke("control.turn_end", { reason: "completed" }, HOST3)).result.output;
check("turn_end repeated skipped", te2.ok === true && te2.ended === false && te2.skipped === "no_session", JSON.stringify(te2));
const st = await invoke("control.status", { resume_token: "nope" }, HOST3);
check("status unknown token expired", !st.error && JSON.stringify(st.result.output) === JSON.stringify({ ok: true, state: "expired" }), JSON.stringify(st));
const rs = await invoke("control.resume", { resume_token: "nope" }, HOST3);
check("resume unknown token RESUME_EXPIRED output", !rs.error && JSON.stringify(rs.result.output) === JSON.stringify({ ok: false, code: "RESUME_EXPIRED" }), JSON.stringify(rs));
await rpc("worker.shutdown", {});
await new Promise((r) => proc.on("exit", r));
console.log(failed ? `FAILED: ${failed}` : "ALL OK");
process.exit(failed ? 1 : 0);
