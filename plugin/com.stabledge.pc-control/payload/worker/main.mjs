/* pc-control Worker：NDJSON / JSON-RPC 2.0。stdout 只写协议帧，日志写 stderr。
 * 真正的鼠标/键盘/截屏由常驻子进程 host.ps1（Win32 SendInput）执行，
 * 因此本 Worker 声明 isolation=dev_unrestricted，需用户授予「本电脑模式」并以 policy=unrestricted 调用。 */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { createControl, HaltError } from "./control.mjs";
import { createOps } from "./pc-ops.mjs";
import { createOverlayClient } from "./overlay-client.mjs";
import { createHaltFile, haltFilePath, sweepStaleHaltFiles } from "./halt-file.mjs";
import { HALT_ENV } from "./overlay-constants.mjs";
import { HOST_ONLY_METHODS } from "./control-constants.mjs";
import { handleHostMethod, isHostMethod } from "./control-host.mjs";
import { createHolds } from "./pause-hold.mjs";
import { createInvoker, CANCELLED } from "./pause-invoke.mjs";
import { CANCEL_REQUEST_METHOD, RPC_CANCELLED, MSG_CANCELLED } from "./pause-constants.mjs";

const PROTOCOL_VERSION = "2.0";
const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOST_SCRIPT = path.join(HERE, "host.ps1");
const OVERLAY_SCRIPT = path.join(HERE, "overlay.ps1");
const PS_ARGS = ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"];
const READY_TIMEOUT_MS = 20000;
const CALL_TIMEOUT_MS = 30000;
const SHOT_KEEP = 30;

// operation -> host op（null 表示 Worker 内部实现）
const OPS = {
  "pc.probe": null,
  "pc.release": null,   // 结束本轮覆盖会话（不发输入、不过门控）
  "pc.batch": null,
  "pc.info": "info",
  "pc.screenshot": "screenshot",
  "pc.pixel": "pixel",
  "pc.move": "move",
  "pc.click": "click",
  "pc.mouse_button": "mouse_button",
  "pc.drag": "drag",
  "pc.scroll": "scroll",
  "pc.type": "type",
  "pc.key": "key",
  "pc.hotkey": "hotkey",
  "pc.windows": "windows",
  "pc.focus": "focus",
  "pc.window_state": "window_state",
  "pc.clipboard_get": "clipboard_get",
  "pc.clipboard_set": "clipboard_set",
  "pc.wait": null,
  // UI Automation：结构化控件树（结构优先、视觉兜底）
  "pc.ui_tree": "ui_tree",
  "pc.ui_find": "ui_find",
  "pc.ui_at": "ui_at",
  "pc.ui_focused": "ui_focused",
  "pc.ui_action": "ui_action",
  "pc.ui_scroll": "ui_scroll",
  "pc.scroll_until": null,
};
// control.*：只由应用宿主调用（manifest host_only_methods），不进 OPS、不过门控
const OPERATIONS = [...Object.keys(OPS), ...HOST_ONLY_METHODS].sort();
const RPC = { INVALID_REQUEST: -32600, METHOD_NOT_FOUND: -32601, INTERNAL: -32603, APP: -32000 };

const log = (...a) => process.stderr.write(`[pc-control] ${a.join(" ")}\n`);
const send = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`);
const reply = (id, result) => send({ jsonrpc: "2.0", id, result });
const fail = (id, code, message, data) => send({ jsonrpc: "2.0", id, error: { code, message, ...(data ? { data } : {}) } });

class PcError extends Error {
  constructor(code, message) { super(`${code}: ${message}`); this.code = code; }
}

function childAllowed() {
  const perm = process.permission;
  if (perm && typeof perm.has === "function") {
    try { return perm.has("child"); } catch { return false; }
  }
  return true; // 未启用 Permission Model
}

function dataDir() { return process.env.STABLEDGE_PLUGIN_DATA_DIR || path.join(os.tmpdir(), "stabledge-pc-control"); }
function shotDir() { return path.join(dataDir(), "shots"); }

/* ---------- 操控覆盖层 + 暂停/中止（状态只在本 Worker 内存，不主动调宿主） ---------- */
sweepStaleHaltFiles(dataDir(), { log });
const haltFile = createHaltFile(haltFilePath(dataDir()), log);
const overlay = createOverlayClient({
  spawnProc: () => {
    if (!childAllowed()) throw new Error("child_process denied");
    return spawn("powershell.exe", [...PS_ARGS, OVERLAY_SCRIPT], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  },
  init: () => control.initMessage(),
  onEvent: (m) => control.onEvent(m),
  log,
});
const control = createControl({ overlay, haltFile, log, makeError: (code, msg) => new PcError(code, msg) });

function pruneShots(dir) {
  try {
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".png"))
      .map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.t - a.t);
    for (const { f } of files.slice(SHOT_KEEP)) fs.unlinkSync(path.join(dir, f));
  } catch { /* 目录不存在等忽略 */ }
}

/* ---------- 常驻 PowerShell 宿主 ---------- */
let host = null; // { proc, pending: Map, buf, seq, ready: Promise }

function startHost() {
  if (!childAllowed()) {
    throw new PcError("CHILD_PROCESS_DENIED", "Worker 仍在沙箱内，child_process 被禁用；需授予本电脑模式并以 policy=unrestricted 调用");
  }
  const proc = spawn("powershell.exe", [...PS_ARGS, HOST_SCRIPT],
    { stdio: ["pipe", "pipe", "pipe"], windowsHide: true, env: { ...process.env, [HALT_ENV]: haltFile.path } });
  const h = { proc, pending: new Map(), buf: "", seq: 1, stderr: "" };
  h.ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new PcError("HOST_START_TIMEOUT", "控制宿主启动超时")), READY_TIMEOUT_MS);
    h.pending.set(0, { resolve: (r) => { clearTimeout(timer); resolve(r); }, reject: (e) => { clearTimeout(timer); reject(e); } });
  });
  proc.stdout.setEncoding("utf8");
  proc.stdout.on("data", (chunk) => {
    h.buf += chunk;
    let i;
    while ((i = h.buf.indexOf("\n")) >= 0) {
      const line = h.buf.slice(0, i).trim(); h.buf = h.buf.slice(i + 1);
      if (!line) continue;
      let msg; try { msg = JSON.parse(line); } catch { log("bad host line", line.slice(0, 200)); continue; }
      const p = h.pending.get(msg.id); if (!p) continue;
      h.pending.delete(msg.id);
      if (msg.ok) p.resolve(msg.result);
      else {
        const text = String(msg.error || "host error");
        const m = /^([A-Z_]+):\s*/.exec(text);
        p.reject(new PcError(m ? m[1] : "HOST_ERROR", m ? text.slice(m[0].length) : text));
      }
    }
  });
  proc.stderr.setEncoding("utf8");
  proc.stderr.on("data", (d) => { h.stderr = (h.stderr + d).slice(-2000); });
  const onDead = (why) => {
    if (host === h) host = null;
    const err = new PcError("HOST_EXITED", `控制宿主已退出（${why}）${h.stderr ? "：" + h.stderr.trim().slice(-400) : ""}`);
    for (const p of h.pending.values()) p.reject(err);
    h.pending.clear();
  };
  proc.on("exit", (code) => onDead(`exit ${code}`));
  proc.on("error", (e) => onDead(e.code || e.message));
  host = h;
  return h;
}

async function hostCall(op, args, extra = {}) {
  let h = host;
  if (!h) h = startHost();
  try { await h.ready; } catch (e) { try { h.proc.kill(); } catch { /* 宿主可能已退出，kill 失败可忽略 */ } if (host === h) host = null; throw e; }
  const id = h.seq++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      h.pending.delete(id);
      // 宿主是单线程的：卡死的调用（如无响应程序的 UIA 查询）会堵住后续所有命令，直接重启宿主
      try { h.proc.kill(); } catch { /* 宿主可能已退出，kill 失败可忽略 */ }
      if (host === h) host = null;
      reject(new PcError("HOST_TIMEOUT", `${op} 超时，控制宿主已重启（之前的 ui ref 全部失效）`));
    }, CALL_TIMEOUT_MS);
    h.pending.set(id, { resolve: (r) => { clearTimeout(timer); resolve(r); }, reject: (e) => { clearTimeout(timer); reject(e); } });
    h.proc.stdin.write(`${JSON.stringify({ id, op, args: args || {}, ...extra })}\n`);
  });
}

/* ---------- 业务 operation（执行层在 pc-ops.mjs） ---------- */
async function screenshot(input) {
  const dir = shotDir();
  fs.mkdirSync(dir, { recursive: true });
  pruneShots(dir);
  const file = path.join(dir, `shot-${Date.now()}.png`);
  const args = { ...input };
  if (args.max_width === undefined) args.max_width = 1920; // 默认缩小，省上下文
  const r = await pcOps.guardedCall("screenshot", args, { path: file });
  if (r.grid?.units === "window") {
    r.note = `网格标注是窗口内坐标（0,0 = 窗口${r.window?.client ? "客户区" : ""}左上角，间距 ${r.grid.step}px）；点击用的屏幕坐标 = origin + 窗口内坐标`;
  } else if (r.grid) {
    r.note = `网格线与标注数字就是屏幕坐标（间距 ${r.grid.step}px；上下边=x，左右边=y），可直接用于点击；其它位置换算：屏幕 = origin + 图片坐标/scale`;
  } else {
    r.note = "图片坐标 (ix,iy) → 屏幕坐标 (origin[0]+ix/scale, origin[1]+iy/scale)";
  }
  if (r.window?.occluded) r.note += "；该窗口被其它窗口遮挡，直接按坐标点击会点到上层窗口，先 pc.focus";
  return r;
}

async function probe(input) {
  return {
    node: process.version, platform: process.platform, pid: process.pid,
    permission_model: Boolean(process.permission), child_process: childAllowed(),
    data_dir_set: Boolean(process.env.STABLEDGE_PLUGIN_DATA_DIR),
    host_running: Boolean(host),
    host_ping: input?.ping ? await hostCall("ping").catch((e) => ({ error: e.message })) : undefined,
    control: control.status(),
  };
}

/* 不过门控、不进入覆盖会话的调用：自检与退出会话 */
const UNGATED = new Set(["pc.probe", "pc.release"]);
const pcOps = createOps({
  ops: OPS, ungated: UNGATED, control, hostCall, makeError: (code, msg) => new PcError(code, msg),
  handlers: { "pc.probe": probe, "pc.screenshot": screenshot },
});
const runOne = (operation, input) => pcOps.runOne(operation, input);
/* 暂停时把调用挂起等用户点继续（同轮继续）；本轮结束时作废这一轮的全部挂起 */
const holds = createHolds({ control, log });
control.onTurnEnd((context) => holds.voidTurn(context));
const invoker = createInvoker({ control, holds, runOne });

/* ---------- JSON-RPC ---------- */
async function handleInvoke(id, params) {
  const receivedAt = Date.now();
  const operation = params?.operation;
  // 宿主专用方法：同步处理，任何结果（含 HOST_ONLY_METHOD / RESUME_EXPIRED）都以 output 返回
  if (isHostMethod(operation)) { reply(id, { output: handleHostMethod(control, operation, params?.input ?? {}, params?.context) }); return; }
  if (typeof operation !== "string" || !(operation in OPS)) {
    fail(id, RPC.METHOD_NOT_FOUND, `unsupported operation: ${String(operation)}`); return;
  }
  const input = params?.input ?? {};
  // pc.release：任何状态下都返回 ok，只结束本轮会话，不碰暂停 / 中止标志
  if (operation === "pc.release") { reply(id, { output: control.release(params?.context) }); return; }
  if (UNGATED.has(operation)) {
    try { reply(id, { output: await runOne(operation, input) }); } catch (e) { fail(id, RPC.APP, e?.message || "operation failed", { code: e?.code || "ERROR" }); }
    return;
  }
  // 门控：暂停/中止时所有 pc.*（含只读）都不执行；暂停先挂起等继续，最终以 output 返回 {ok:false, code, ...}
  try {
    const output = await invoker.invoke({ id, operation, input, context: params?.context, receivedAt });
    if (output?.[CANCELLED]) fail(id, RPC_CANCELLED, MSG_CANCELLED, { code: output[CANCELLED] });
    else reply(id, { output });
  } catch (e0) {
    const e = control.mapError(e0);
    if (e instanceof HaltError) reply(id, { output: e.halt });
    else fail(id, RPC.APP, e?.message || "operation failed", { code: e?.code || "ERROR" });
  }
}

function handleFrame(frame) {
  if (!frame || frame.jsonrpc !== "2.0" || typeof frame.method !== "string") {
    fail(frame?.id ?? null, RPC.INVALID_REQUEST, "invalid JSON-RPC frame"); return;
  }
  const { id, method, params } = frame;
  switch (method) {
    case "worker.initialize":
      reply(id, {
        protocol_version: PROTOCOL_VERSION,
        plugin_id: params?.plugin_id ?? null,
        worker_id: params?.worker_id ?? null,
        methods: OPERATIONS,
        features: [],
      });
      break;
    case "worker.health": reply(id, { status: "ready" }); break;
    case "worker.invoke": handleInvoke(id, params); break;
    case "worker.cancel": reply(id, { cancelled: false }); break;
    // 通知（无 id、不应答）：按请求 id 结束挂起；当前宿主不发，是将来宿主支持时的接口
    case CANCEL_REQUEST_METHOD: holds.cancel(params?.id); break;
    case "worker.shutdown":
      reply(id, { stopped: true });
      try { host?.proc.kill(); } catch { /* 关停流程中，kill 失败可忽略 */ }
      cleanupControl();
      setTimeout(() => process.exit(0), 20);
      break;
    default: fail(id, RPC.METHOD_NOT_FOUND, `unknown method: ${method}`);
  }
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let i;
  while ((i = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, i).trim(); buffer = buffer.slice(i + 1);
    if (!line) continue;
    let frame; try { frame = JSON.parse(line); } catch { fail(null, RPC.INVALID_REQUEST, "invalid JSON"); continue; }
    try { handleFrame(frame); } catch (e) { fail(frame?.id ?? null, RPC.INTERNAL, e?.message || "internal error"); }
  }
});
function cleanupControl() {
  try { holds.dispose(); } catch { /* 挂起一律作废，失败不影响退出 */ }
  try { overlay.stop(); } catch { /* 覆盖层可能已退出 */ }
  try { control.dispose(); } catch { /* 标志文件可能已删除 */ }
}
process.stdin.on("end", () => { try { host?.proc.kill(); } catch { /* 即将退出，kill 失败可忽略 */ } cleanupControl(); process.exit(0); });
process.on("exit", () => { try { host?.proc.kill(); } catch { /* 进程退出中，kill 失败可忽略 */ } cleanupControl(); });