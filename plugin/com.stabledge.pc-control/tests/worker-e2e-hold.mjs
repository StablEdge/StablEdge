/* 手动端到端：真起 main.mjs 和覆盖层，用全局快捷键 Ctrl+Alt+Shift+P（keybd_event 合成，覆盖层 RegisterHotKey 吞掉，
 * 不会到达前台程序）暂停 / 继续，验证同轮继续：
 *   1) 暂停中到达的 pc.wait 挂起，继续后不执行，返回 USER_RESUMED（step_state=not_started，带 paused_ms）
 *   2) 执行中被暂停打断的 pc.wait，继续后返回 USER_RESUMED（step_state=interrupted）
 *   两者都无 control / resume_token。
 * 只调用 pc.wait / pc.probe / pc.release，不发任何鼠标键盘操作（除了那个快捷键）。
 * 运行：node plugin/com.stabledge.pc-control/tests/worker-e2e-hold.mjs */
import { spawn, execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HOTKEYS, HOTKEY_ACTION } from "../payload/worker/overlay-constants.mjs";
import { CODE_USER_RESUMED, PAUSED_MS_FIELD, STEP_STATE_FIELD, STEP_STATE } from "../payload/worker/pause-constants.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MAIN = path.join(HERE, "..", "payload", "worker", "main.mjs");
const CTX = { thread_id: "t-e2e-hold", stream_id: "s1" };
const READY_WAIT_MS = 20000;
const HELD_MS = 1500;
const LONG_WAIT_MS = 5000;
const INTERRUPT_AT_MS = 300;
const STATE_SETTLE_MS = 300;
const VK = { ctrl: 0x11, alt: 0x12, shift: 0x10 };
const KEYUP = 2;

const toggle = HOTKEYS.find((h) => h.action === HOTKEY_ACTION.TOGGLE);
function pressToggle() {
  const vks = [...toggle.keys.slice(0, -1).map((k) => VK[k]), toggle.vk];
  const down = vks.map((v) => `[K]::keybd_event(${v},0,0,[UIntPtr]::Zero)`).join(";");
  const up = [...vks].reverse().map((v) => `[K]::keybd_event(${v},0,${KEYUP},[UIntPtr]::Zero)`).join(";");
  const ps = "Add-Type -Name K -Namespace '' -MemberDefinition '[DllImport(\"user32.dll\")] public static extern void keybd_event(byte b, byte s, uint f, UIntPtr e);';" +
    `${down};Start-Sleep -Milliseconds 30;${up}`;
  execFileSync("powershell.exe", ["-NoProfile", "-Command", ps]);
}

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
const invoke = (operation, input) => rpc("worker.invoke", { operation, input, context: CTX });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const probe = async () => (await invoke("pc.probe", {})).result.output.control;

let failed = 0;
const check = (label, ok, detail = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${label} ${detail}`); };

await rpc("worker.initialize", {});
await invoke("pc.wait", { ms: 50 });
const t0 = Date.now();
let p = await probe();
while (!(p.overlay?.ready && Array.isArray(p.overlay?.hotkeys)) && Date.now() - t0 < READY_WAIT_MS) { await sleep(200); p = await probe(); }
const hk = p.overlay?.hotkeys?.find((h) => h.action === HOTKEY_ACTION.TOGGLE);
check("overlay ready, toggle hotkey registered", hk?.ok === true, JSON.stringify(p.overlay?.hotkeys));

// 1) 暂停中到达 → 挂起 → 继续后不执行（第 5 步改：原来是继续后照常执行、返回 {waited_ms, paused_ms}）
pressToggle(); await sleep(STATE_SETTLE_MS);
check("paused by hotkey", (await probe()).status === "paused");
const held = invoke("pc.wait", { ms: 50 });
await sleep(HELD_MS);
check("call held while paused (probe still answers)", (await probe()).status === "paused");
pressToggle();
const r1 = (await held).result?.output;
check("held call not run after resume: USER_RESUMED not_started", r1?.ok === false && r1?.code === CODE_USER_RESUMED &&
  r1?.action === "pc.wait" && r1?.[STEP_STATE_FIELD] === STEP_STATE.NOT_STARTED && r1?.waited_ms === undefined &&
  r1?.[PAUSED_MS_FIELD] >= HELD_MS - STATE_SETTLE_MS && r1?.control === undefined && !JSON.stringify(r1).includes("resume_token"),
  JSON.stringify(r1));

// 2) 执行中被打断 → 挂起 → 继续后 USER_RESUMED（step_state=interrupted）
const long = invoke("pc.wait", { ms: LONG_WAIT_MS });
await sleep(INTERRUPT_AT_MS);
pressToggle(); await sleep(HELD_MS);
pressToggle();
const r2 = (await long).result?.output;
check("interrupted call returns USER_RESUMED", r2?.ok === false && r2?.code === CODE_USER_RESUMED && r2?.action === "pc.wait" &&
  r2?.[STEP_STATE_FIELD] === STEP_STATE.INTERRUPTED && r2?.control === undefined && !JSON.stringify(r2).includes("resume_token"), JSON.stringify(r2));
await sleep(STATE_SETTLE_MS);
check("running again after resume", (await probe()).status === "running");
check("pc.wait works after USER_RESUMED", (await invoke("pc.wait", { ms: 50 })).result?.output?.waited_ms === 50);

const rel = (await invoke("pc.release", {})).result.output;
check("pc.release ok", rel.ok === true, JSON.stringify(rel));
await rpc("worker.shutdown", {});
await new Promise((r) => proc.on("exit", r));
console.log(failed ? `FAILED: ${failed}` : "ALL OK");
process.exit(failed ? 1 : 0);
