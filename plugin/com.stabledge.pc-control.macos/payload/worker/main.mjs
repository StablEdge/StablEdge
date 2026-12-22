/* pc-control Worker（macOS）：NDJSON / JSON-RPC 2.0。stdout 只写协议帧，日志写 stderr。
 * 真正的鼠标/键盘/截屏/辅助功能树由常驻原生宿主 pc-host（Swift：CGEvent + AXUIElement +
 * ScreenCaptureKit）执行，与 Windows 版 host.ps1 同一套行协议。
 * 1.0.6 起完全静默：点击 / 输入 / 滚动 / 拖动只后台投递（不动用户真实光标、不抢前台、不切桌面），
 * 后台做不到时宿主报 BACKGROUND_UNAVAILABLE；参数 mode 原样透传（宿主只认 auto / background）。
 * 本 Worker 声明 isolation=dev_unrestricted，需用户授予「本电脑模式」并以 policy=unrestricted 调用；
 * 辅助功能 / 屏幕录制两项系统授权记在 StablEdge 名下（宿主是 StablEdge 的子进程）。 */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";

const PROTOCOL_VERSION = "2.0";
const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOST_BIN = path.join(HERE, "pc-host");
const READY_TIMEOUT_MS = 20000;
const CALL_TIMEOUT_MS = 30000;
const MAX_BATCH = 40;
const SHOT_KEEP = 30;

// operation -> host op（null 表示 Worker 内部实现）。必须是 Windows 版 OPS 的超集（门禁测试校验）。
const OPS = {
  "pc.probe": null,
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
  // 辅助功能控件树：结构化（结构优先、视觉兜底）
  "pc.ui_tree": "ui_tree",
  "pc.ui_find": "ui_find",
  "pc.ui_at": "ui_at",
  "pc.ui_focused": "ui_focused",
  "pc.ui_action": "ui_action",
  // macOS 新增
  "pc.app_state": "app_state",
  "pc.permissions": "permissions",
  "pc.cursor": "cursor", // 软件光标开关（后台输入时显示 Agent 自己的光标）
  // 与 Windows 0.4.5 对齐（Worker 内用 ui_find / ui_tree / scroll 组合实现，宿主不变）
  "pc.release": null, // Windows 版结束覆盖会话；mac 版没有覆盖会话，调用即返回
  "pc.ui_scroll": null,
  "pc.scroll_until": null,
  // 静默操作（保护清单 §42）：后台启动 / 打开文件（不抢前台）
  "pc.launch": "launch",
};
// 宿主专用（manifest host_only_methods）：轮次结束时收起视觉提示、清掉「用户点了关闭」。
// mac 版没有暂停 / 继续，不声明 control.resume / control.status。
const HOST_TURN_END = "control.turn_end";
const OPERATIONS = [...Object.keys(OPS), HOST_TURN_END].sort();
const RPC = { INVALID_REQUEST: -32600, METHOD_NOT_FOUND: -32601, INTERNAL: -32603, APP: -32000 };

const log = (...a) => process.stderr.write(`[pc-control] ${a.join(" ")}\n`);
const send = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`);
const reply = (id, result) => send({ jsonrpc: "2.0", id, result });
const fail = (id, code, message, data) => send({ jsonrpc: "2.0", id, error: { code, message, ...(data ? { data } : {}) } });

class PcError extends Error {
  constructor(code, message, data) {
    super(`${code}: ${message}`);
    this.code = code;
    // 宿主错误帧的结构化字段（reason / user_action_required / disturbed …），原样透传
    if (data && typeof data === "object") this.data = data;
  }
}

function childAllowed() {
  const perm = process.permission;
  if (perm && typeof perm.has === "function") {
    try { return perm.has("child"); } catch { return false; }
  }
  return true; // 未启用 Permission Model
}

function shotDir() {
  const base = process.env.STABLEDGE_PLUGIN_DATA_DIR || path.join(os.tmpdir(), "stabledge-pc-control");
  return path.join(base, "shots");
}

function pruneShots(dir) {
  try {
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".png"))
      .map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.t - a.t);
    for (const { f } of files.slice(SHOT_KEEP)) fs.unlinkSync(path.join(dir, f));
  } catch (e) {
    if (e?.code !== "ENOENT") log("prune shots failed:", e?.message || e);
  }
}

function newShotPath(prefix = "shot") {
  const dir = shotDir();
  fs.mkdirSync(dir, { recursive: true });
  pruneShots(dir);
  return path.join(dir, `${prefix}-${Date.now()}.png`);
}

const killQuietly = (proc) => {
  try { proc?.kill(); } catch (e) { log("kill host failed:", e?.message || e); }
};

/* ---------- 常驻原生宿主 ---------- */
let host = null; // { proc, pending: Map, buf, seq, ready: Promise }

/** 插件包会丢可执行位（ZIP 内统一 0644），启动前补上；签名嵌在 Mach-O 内不受影响。 */
function ensureExecutable() {
  if (!fs.existsSync(HOST_BIN)) {
    throw new PcError("HOST_MISSING", `控制宿主 ${HOST_BIN} 不存在，安装包不完整，请重新安装 StablEdge`);
  }
  try {
    fs.accessSync(HOST_BIN, fs.constants.X_OK);
  } catch {
    fs.chmodSync(HOST_BIN, 0o755);
  }
}

function startHost() {
  if (!childAllowed()) {
    throw new PcError("CHILD_PROCESS_DENIED", "Worker 仍在沙箱内，child_process 被禁用；需授予本电脑模式并以 policy=unrestricted 调用");
  }
  ensureExecutable();
  const proc = spawn(HOST_BIN, [], { stdio: ["pipe", "pipe", "pipe"] });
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
        p.reject(new PcError(m ? m[1] : "HOST_ERROR", m ? text.slice(m[0].length) : text, msg.data));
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
  proc.on("exit", (code, signal) => onDead(signal ? `signal ${signal}` : `exit ${code}`));
  proc.on("error", (e) => onDead(e.code || e.message));
  host = h;
  return h;
}

async function hostCall(op, args, extra = {}) {
  let h = host;
  if (!h) h = startHost();
  try { await h.ready; } catch (e) { killQuietly(h.proc); if (host === h) host = null; throw e; }
  const id = h.seq++;
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        h.pending.delete(id);
        // 宿主是单线程的：卡死的调用（如无响应应用的 AX 查询）会堵住后续所有命令，直接重启宿主
        killQuietly(h.proc);
        if (host === h) host = null;
        reject(new PcError("HOST_TIMEOUT", `${op} 超时，控制宿主已重启（之前的 ui ref / app_state 编号全部失效）`));
      }, CALL_TIMEOUT_MS);
      h.pending.set(id, { resolve: (r) => { clearTimeout(timer); resolve(r); }, reject: (e) => { clearTimeout(timer); reject(e); } });
      h.proc.stdin.write(`${JSON.stringify({ id, op, args: args || {}, ...extra })}\n`);
    });
  } catch (e) {
    // 进程内的屏幕录制授权状态可能缓存到进程退出：下次调用换一个新宿主重新检查
    if (e?.code === "PERMISSION_SCREEN_RECORDING" && host === h) { killQuietly(h.proc); host = null; }
    throw e;
  }
}

/* ---------- 业务 operation ---------- */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UNIT_NOTE = "坐标单位是「点」（不是物理像素，Retina 下 1 点 = 2 像素），与 pc.click / ui box 同一坐标系";

async function screenshot(input) {
  const args = { ...input };
  if (args.max_width === undefined) args.max_width = 1920; // 默认缩小，省上下文
  const r = await hostCall("screenshot", args, { path: newShotPath() });
  if (r.grid?.units === "window") {
    r.note = `网格标注是窗口内坐标（0,0 = 窗口${r.window?.client ? "内容区" : ""}左上角，间距 ${r.grid.step} 点）；点击用的屏幕坐标 = origin + 窗口内坐标`;
  } else if (r.grid) {
    r.note = `网格线与标注数字就是屏幕坐标（间距 ${r.grid.step} 点；上下边=x，左右边=y），可直接用于点击；其它位置换算：屏幕 = origin + 图片坐标/scale`;
  } else {
    r.note = "图片坐标 (ix,iy) → 屏幕坐标 (origin[0]+ix/scale, origin[1]+iy/scale)";
  }
  r.note += `。${UNIT_NOTE}`;
  if (r.window?.occluded) {
    r.note += `；该窗口被其它窗口遮挡：点击 / 输入时带上 handle=${r.window.handle ?? "窗口句柄"}（或 app）即可后台投递给它，不必 pc.focus`;
  }
  if (r.window && r.window.on_current_space === false) {
    r.note += `；该窗口在别的桌面空间（state=${r.window.state}），已不切屏截到；点击 / 输入带 handle=${r.window.handle} 后台投递即可，不要 pc.focus`;
  }
  return r;
}

async function appState(input) {
  const args = { ...(input || {}) };
  const extra = args.screenshot === false ? {} : { path: newShotPath("app") };
  const r = await hostCall("app_state", args, extra);
  if (r.screenshot) r.screenshot.note = `截图里的坐标与文本树 @[x,y,w,h] 同一坐标系（屏幕点）`;
  return r;
}

async function runOne(operation, input) {
  if (!(operation in OPS)) throw new PcError("UNKNOWN_OPERATION", operation);
  switch (operation) {
    case "pc.probe": {
      const out = {
        node: process.version, platform: process.platform, arch: process.arch, pid: process.pid,
        permission_model: Boolean(process.permission), child_process: childAllowed(),
        data_dir_set: Boolean(process.env.STABLEDGE_PLUGIN_DATA_DIR),
        host_binary: HOST_BIN, host_exists: fs.existsSync(HOST_BIN),
        host_running: Boolean(host),
      };
      if (input?.ping) {
        out.host_ping = await hostCall("ping").catch((e) => ({ error: e.message }));
        out.permissions = await hostCall("permissions").catch((e) => ({ error: e.message }));
      }
      return out;
    }
    case "pc.wait": {
      const ms = Math.max(0, Math.min(10000, Number(input?.ms) || 500));
      await sleep(ms); return { waited_ms: ms };
    }
    case "pc.screenshot": return screenshot(input || {});
    case "pc.app_state": return appState(input);
    case "pc.batch": return batch(input);
    case "pc.release":
      return { released: true, ...(await resetIndicator()) };
    case "pc.ui_scroll": return uiScroll(input || {});
    case "pc.scroll_until": return scrollUntil(input || {});
    default: return hostCall(OPS[operation], input || {});
  }
}

/** 收起视觉提示并清除「用户点了关闭」；宿主没在跑就什么都不用做（不为此拉起宿主）。 */
async function resetIndicator() {
  if (!host) return { indicator: "idle" };
  try {
    const r = await hostCall("indicator", { action: "reset" });
    return { indicator: "reset", user_stopped: Boolean(r?.was_stopped) };
  } catch (e) {
    return { indicator: "error", error: e?.message || String(e) };
  }
}

/* ---------- 滚动（pc.ui_scroll / pc.scroll_until） ---------- */
// pc.scroll 的一格约 3 行；「一页」按 8 格估算（macOS 没有 UIA ScrollPattern 的翻页语义）。
const PAGE_NOTCHES = 8;
const SCOPE_KEYS = ["app", "title", "handle", "window"];
const SELECTOR_KEYS = ["name", "name_contains", "automation_id", "type", "role", "class"];
const SCROLL_UNTIL_MAX_MS = 25000;

function pick(input, keys, prefix = "") {
  const out = {};
  for (const k of keys) {
    const v = input?.[prefix + k];
    if (v !== undefined && v !== null && v !== "") out[k] = v;
  }
  return out;
}

/** 滚动容器：给了 ref 直接用；否则按选择器（scroll_until 用 container_* 前缀）找，默认窗口里第一个滚动区。 */
async function resolveScrollContainer(input, prefix = "") {
  const scope = pick(input, SCOPE_KEYS);
  const ref = input[`${prefix}ref`] ?? (prefix ? undefined : input.ref);
  if (ref) return { ref, scope };
  const sel = pick(input, SELECTOR_KEYS, prefix);
  const index = Math.max(0, Number(prefix ? input.container_index : input.index) || 0);
  const queries = Object.keys(sel).length ? [sel] : [{ role: "AXScrollArea" }, { role: "AXWebArea" }];
  for (const q of queries) {
    const r = await hostCall("ui_find", { ...scope, ...q, max_results: index + 1 });
    const m = r.matches?.[index];
    if (m) return { ref: m.ref, box: m.box, scope };
  }
  throw new PcError("ELEMENT_NOT_FOUND", "没找到可滚动的容器；用 ref 或 name/type/role 指定，或先 pc.app_state 看控件树");
}

async function boxOf(ref) {
  const r = await hostCall("ui_tree", { ref, max_depth: 0, max_nodes: 1 });
  return r.elements?.[0]?.box;
}

/** 容器内的滚动条（AXScrollBar 的值 0..1）；竖条高大于宽。覆盖式滚动条没有尺寸时按出现顺序当竖条。 */
async function scrollBars(ref) {
  const r = await hostCall("ui_find", { ref, role: "AXScrollBar", max_depth: 3, max_results: 4, include_offscreen: true })
    .catch(() => ({ matches: [] }));
  let vertical = null;
  let horizontal = null;
  for (const m of r.matches || []) {
    const [, , w = 0, h = 0] = m.box || [];
    const isHorizontal = w > h && w > 0;
    if (isHorizontal) horizontal ??= m;
    else vertical ??= m;
  }
  const pct = (m) => {
    const v = Number(m?.value);
    return m && Number.isFinite(v) ? Math.round(v * 1000) / 10 : null;
  };
  return { vertical, horizontal, vertical_percent: pct(vertical), horizontal_percent: pct(horizontal) };
}

function positionOf(bars) {
  return {
    vertical_percent: bars.vertical_percent,
    horizontal_percent: bars.horizontal_percent,
    vertically_scrollable: Boolean(bars.vertical),
    horizontally_scrollable: Boolean(bars.horizontal),
  };
}

async function scrollStep(container, { direction = "down", unit = "page", amount = 1 }) {
  const box = container.box || (await boxOf(container.ref));
  if (!box) throw new PcError("NO_CLICK_POINT", "滚动容器没有屏幕位置（在屏幕外或窗口最小化）");
  const notches = Math.max(1, Math.round(Number(amount) || 1)) * (unit === "line" ? 1 : PAGE_NOTCHES);
  const horizontal = direction === "left" || direction === "right";
  const sign = direction === "up" || direction === "right" ? 1 : -1;
  const [x, y, w, h] = box;
  return hostCall("scroll", {
    ...container.scope, x: x + w / 2, y: y + h / 2, amount: sign * notches, horizontal,
  });
}

async function uiScroll(input) {
  const action = input.action || "get";
  const container = await resolveScrollContainer(input);
  const before = await scrollBars(container.ref);
  if (action === "get") return { ref: container.ref, ...positionOf(before) };
  if (action === "set_percent") {
    const out = { ref: container.ref };
    for (const [axis, key] of [["vertical", "vertical_percent"], ["horizontal", "horizontal_percent"]]) {
      if (input[key] === undefined || input[key] === null) continue;
      const bar = before[axis];
      if (!bar) throw new PcError("NOT_SUPPORTED", `该容器没有${axis === "vertical" ? "竖向" : "横向"}滚动条`);
      const value = Math.max(0, Math.min(100, Number(input[key]))) / 100;
      await hostCall("ui_action", { ref: bar.ref, action: "set_value", value: String(value) });
    }
    return { ...out, ...positionOf(await scrollBars(container.ref)) };
  }
  if (action !== "scroll") throw new PcError("BAD_ARGS", "action 取 get / scroll / set_percent");
  await scrollStep(container, input);
  await sleep(150);
  const after = await scrollBars(container.ref);
  const moved = before.vertical_percent !== after.vertical_percent || before.horizontal_percent !== after.horizontal_percent;
  return { ref: container.ref, scrolled: true, moved: before.vertical || before.horizontal ? moved : null, before: positionOf(before), after: positionOf(after) };
}

async function findVisibleTarget(container, input) {
  const index = Math.max(0, Number(input.index) || 0);
  const query = input.text_contains ? { name_contains: input.text_contains } : pick(input, SELECTOR_KEYS);
  if (!Object.keys(query).length) throw new PcError("BAD_ARGS", "给目标选择器（name/name_contains/automation_id/type/role/class）或 text_contains");
  const r = await hostCall("ui_find", { ref: container.ref, ...query, max_results: index + 1 });
  return r.matches?.[index] || null;
}

async function contentSignature(ref) {
  const r = await hostCall("ui_tree", { ref, max_depth: 4, max_nodes: 80 }).catch(() => ({ elements: [] }));
  return JSON.stringify((r.elements || []).map((e) => [e.name, e.value, e.box?.[1]]));
}

async function scrollUntil(input) {
  const started = Date.now();
  const budget = Math.min(SCROLL_UNTIL_MAX_MS, Math.max(1000, Number(input.timeout_ms) || 20000));
  const maxSteps = Math.max(1, Math.min(100, Number(input.max_steps) || 20));
  const container = await resolveScrollContainer(input, "container_");
  const step = { direction: input.direction || "down", unit: input.unit || "page", amount: input.step ?? 1 };
  for (let steps = 0; ; steps++) {
    const hit = await findVisibleTarget(container, input);
    if (hit) return { found: true, steps, element: hit, container: container.ref };
    if (steps >= maxSteps) return { found: false, reason: "max_steps", steps, container: container.ref };
    if (Date.now() - started > budget) return { found: false, reason: "timeout", steps, container: container.ref };
    const beforeBars = await scrollBars(container.ref);
    const beforeSig = beforeBars.vertical || beforeBars.horizontal ? null : await contentSignature(container.ref);
    await scrollStep(container, step);
    await sleep(200);
    const afterBars = await scrollBars(container.ref);
    const atEnd = beforeSig === null
      ? beforeBars.vertical_percent === afterBars.vertical_percent && beforeBars.horizontal_percent === afterBars.horizontal_percent
      : beforeSig === (await contentSignature(container.ref));
    if (atEnd) {
      const last = await findVisibleTarget(container, input);
      if (last) return { found: true, steps: steps + 1, element: last, container: container.ref };
      return { found: false, reason: "end", steps: steps + 1, container: container.ref, ...positionOf(afterBars) };
    }
  }
}

async function batch(input) {
  const steps = Array.isArray(input?.steps) ? input.steps : null;
  if (!steps || !steps.length) throw new PcError("BAD_ARGS", "steps 需要非空数组");
  if (steps.length > MAX_BATCH) throw new PcError("BAD_ARGS", `steps 最多 ${MAX_BATCH} 步`);
  const results = [];
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i] || {};
    const op = String(s.op || "");
    const name = op.startsWith("pc.") ? op : `pc.${op}`;
    if (name === "pc.batch") throw new PcError("BAD_ARGS", "batch 不能嵌套");
    try {
      results.push({ step: i, op: name, ok: true, result: await runOne(name, s.args || {}) });
    } catch (e) {
      results.push({ step: i, op: name, ok: false, code: e.code || "ERROR", error: e.message, ...(e.data ? { data: e.data } : {}) });
      if (!input.continue_on_error) return { completed: i, total: steps.length, stopped_at: i, results };
    }
    if (s.wait_ms) await sleep(Math.min(10000, Number(s.wait_ms) || 0));
  }
  return { completed: steps.length, total: steps.length, results };
}

/* ---------- JSON-RPC ---------- */
async function handleInvoke(id, params) {
  const operation = params?.operation;
  if (operation === HOST_TURN_END) {
    // 只认应用宿主发来的（fail closed）；结果一律以 output 返回，宿主按 output 解析。
    if (params?.context?.origin !== "host") { reply(id, { output: { ok: false, code: "HOST_ONLY_METHOD" } }); return; }
    reply(id, { output: { ok: true, ended: true, ...(await resetIndicator()) } });
    return;
  }
  if (typeof operation !== "string" || !(operation in OPS)) {
    fail(id, RPC.METHOD_NOT_FOUND, `unsupported operation: ${String(operation)}`); return;
  }
  try {
    reply(id, { output: await runOne(operation, params?.input ?? {}) });
  } catch (e) {
    fail(id, RPC.APP, e?.message || "operation failed", { ...(e?.data || {}), code: e?.code || "ERROR" });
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
    case "worker.shutdown":
      reply(id, { stopped: true });
      killQuietly(host?.proc);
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
process.stdin.on("end", () => { killQuietly(host?.proc); process.exit(0); });
process.on("exit", () => { if (host) killQuietly(host.proc); });
