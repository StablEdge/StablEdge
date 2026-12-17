/* Worker 层暂停延迟测量（真实计时器 + 真实 control + 假宿主，不发任何真实输入）。不是测试文件本身：
 * pause-latency.mjs（打印表格）和 pause-latency.test.mjs（断言修后上限）共用。
 * 指标：
 *   input_after_ms  收到暂停事件（覆盖层 click/hotkey 进入 control.onEvent）→ 之后最后一次「注入输入」的宿主调用开始；没有就是 null
 *   inputs_after    暂停之后还发出的输入类宿主调用个数
 *   return_ms       收到暂停事件 → 这次 pc.* 调用把结果交回（Agent 得知暂停）
 *   flag_ms         收到暂停事件 → 标志文件写入（宿主下一次检查就会拒绝） */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createControl } from "../payload/worker/control.mjs";
import { createOps } from "../payload/worker/pc-ops.mjs";
import { createHaltFile } from "../payload/worker/halt-file.mjs";
import { BAR_ACTION } from "../payload/worker/overlay-constants.mjs";

const CTX = { thread_id: "t-lat", stream_id: "s-lat" };
/* 与 main.mjs 的 OPS 同名（只取测量用到的） */
const OPS = {
  "pc.wait": null, "pc.batch": null, "pc.scroll_until": null, "pc.click": "click", "pc.key": "key", "pc.type": "type",
};
const UNGATED = new Set(["pc.probe", "pc.release"]);
const INPUT_OPS = new Set(["move", "click", "mouse_button", "drag", "scroll", "type", "key", "hotkey"]);
const isInput = (op, args) => INPUT_OPS.has(op) || (op === "ui_action" && args?.action !== "get_value") ||
  (op === "ui_scroll" && args?.action === "scroll");

const HOST_COST_MS = 20;
const makeError = (code, msg) => Object.assign(new Error(`${code}: ${msg}`), { code });

/* 假宿主：每次调用耗时 HOST_COST_MS；scroll_until 走滚轮兜底（ui_scroll get 报 NOT_SUPPORTED），目标永不出现 */
function fakeHostCall(rec, t0) {
  return async (op, args) => {
    if (isInput(op, args)) rec.inputs.push(performance.now() - t0);
    await new Promise((r) => setTimeout(r, HOST_COST_MS));
    switch (op) {
      case "info": return { active_window: { handle: 4242, title: "记事本" } };
      case "ui_find": return { matches: [] };
      case "ui_scroll": throw makeError("NOT_SUPPORTED", "x");
      case "ui_tree": return { elements: [{ ref: "e1", box: [100, 100, 400, 300] }] };
      default: return { ok: true };
    }
  };
}

/* 跑一次：pauseAtMs 后模拟用户按下暂停；返回各项毫秒数（相对暂停时刻） */
export async function measure(operation, input, pauseAtMs) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pc-lat-"));
  const flagPath = path.join(dir, "halt.flag");
  const real = createHaltFile(flagPath);
  const rec = { inputs: [], flagAt: null, pausedAt: null };
  const t0 = performance.now();
  const haltFile = {
    path: flagPath, get value() { return real.value; },
    set(code) { real.set(code); if (rec.flagAt === null && fs.existsSync(flagPath)) rec.flagAt = performance.now() - t0; },
    clear() { real.clear(); },
  };
  const control = createControl({ overlay: null, haltFile, makeError });
  const ops = createOps({ ops: OPS, ungated: UNGATED, control, hostCall: fakeHostCall(rec, t0), makeError });
  const timer = setTimeout(() => {
    rec.pausedAt = performance.now() - t0;
    control.onEvent({ ev: "click", action: BAR_ACTION.PAUSE });
  }, pauseAtMs);
  let output;
  try {
    const halt = control.begin(CTX, operation, input);
    output = halt ?? await ops.runOne(operation, input);
  } catch (e) {
    const m = control.mapError(e);
    output = m?.halt ?? { error: m?.code ?? String(m) };
  } finally { control.end(); }
  const doneAt = performance.now() - t0;
  clearTimeout(timer);
  control.dispose();
  fs.rmSync(dir, { recursive: true, force: true });
  const p = rec.pausedAt;
  const after = p === null ? [] : rec.inputs.filter((t) => t >= p);
  const r1 = (v) => (v === null ? null : Math.round(v));
  return {
    code: output?.code ?? (output?.error ? output.error : "ok"),
    inputs_after: after.length,
    input_after_ms: after.length ? r1(after.at(-1) - p) : null,
    return_ms: p === null ? null : r1(doneAt - p),
    flag_ms: p === null || rec.flagAt === null ? null : r1(rec.flagAt - p),
  };
}

/* 测量场景：暂停都落在「Worker 自己在等」的区间里（等待 / batch 的 wait_ms / scroll_until 的稳定等待） */
export const SCENARIOS = Object.freeze([
  { name: "pc.wait 5000ms，500ms 时暂停", op: "pc.wait", input: { ms: 5000 }, pauseAt: 500 },
  { name: "pc.batch [key, wait_ms 5000, click]，500ms 时暂停", op: "pc.batch",
    input: { steps: [{ op: "key", args: { key: "a" }, wait_ms: 5000 }, { op: "click", args: { x: 5, y: 5 } }] }, pauseAt: 500 },
  { name: "pc.scroll_until 滚轮兜底，第一次稳定等待中暂停", op: "pc.scroll_until",
    input: { title: "记事本", name: "不存在", max_steps: 20, timeout_ms: 20000 }, pauseAt: 150 },
]);

export async function measureAll() {
  const rows = [];
  for (const s of SCENARIOS) rows.push({ name: s.name, ...(await measure(s.op, s.input, s.pauseAt)) });
  return rows;
}
