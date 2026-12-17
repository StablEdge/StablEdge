/* pc.* 调用的执行层（从 main.mjs 拆出，依赖全部注入，便于单测和延迟测量）：
 * - guardedCall：每次真正发给宿主的调用都先过 control.beforeStep（暂停 / 中止 → HaltError，禁点区 → CONTROL_BAR_PROTECTED）
 * - runOne / batch：pc.wait、pc.batch、pc.scroll_until 在 Worker 内实现，其余直接转宿主
 * - handlers：main.mjs 里依赖进程环境的实现（pc.probe、pc.screenshot），按 operation 名注入
 * - 所有 Worker 内等待（pc.wait、batch 的 wait_ms、scroll_until 的稳定等待）默认走 control.wait：
 *   暂停 / 中止一到就以 HaltError 结束，不再等满再去发下一步输入 */
import { scrollUntil } from "./scroll-until.mjs";
import { HaltError } from "./control.mjs";
import { normalizeKeyArgs } from "./key-args.mjs";
import { STEP_STATE, MULTI_STEP_OPS } from "./pause-constants.mjs";

/* 被暂停打断时这一步做到了哪儿：门控拒绝（e.gate）且只发一次宿主调用的方法 → 没有执行；其余按可能做了一半 */
export function stepStateOf(e, operation) {
  if (e?.stepState) return e.stepState;
  return e?.gate && !MULTI_STEP_OPS.includes(operation) ? STEP_STATE.NOT_STARTED : STEP_STATE.INTERRUPTED;
}

export const MAX_BATCH = 40;
export const WAIT_DEFAULT_MS = 500;
export const WAIT_MAX_MS = 10000;          // pc.wait 与 batch 的 wait_ms 共用的上限
const CAPTURE_HOST_OPS = new Set(["screenshot", "pixel"]);

/* deps: {ops, ungated:Set, control, hostCall, makeError, now?, sleep?, handlers?}；sleep 只供单测注入 */
export function createOps({ ops, ungated, control, hostCall, makeError, now = Date.now, sleep = (ms) => control.wait(ms), handlers = {} }) {
  async function guardedCall(op, args, extra = {}) {
    await control.beforeStep(op, args);
    let r;
    try { r = await hostCall(op, args, extra); } finally { if (CAPTURE_HOST_OPS.has(op)) await control.afterStep(op, null); }
    if (!CAPTURE_HOST_OPS.has(op)) await control.afterStep(op, r);
    return r;
  }

  async function runOne(operation, input) {
    if (!(operation in ops)) throw makeError("UNKNOWN_OPERATION", operation);
    if (handlers[operation]) return handlers[operation](input || {});
    switch (operation) {
      case "pc.wait": {
        const ms = Math.max(0, Math.min(WAIT_MAX_MS, Number(input?.ms) || WAIT_DEFAULT_MS));
        await sleep(ms); return { waited_ms: ms };
      }
      case "pc.batch": return batch(input);
      case "pc.key": return guardedCall(ops[operation], normalizeKeyArgs(input, makeError));
      case "pc.scroll_until": return scrollUntil(input || {}, { hostCall: guardedCall, now, sleep, makeError });
      default: return guardedCall(ops[operation], input || {});
    }
  }

  async function batch(input) {
    const steps = Array.isArray(input?.steps) ? input.steps : null;
    if (!steps || !steps.length) throw makeError("BAD_ARGS", "steps 需要非空数组");
    if (steps.length > MAX_BATCH) throw makeError("BAD_ARGS", `steps 最多 ${MAX_BATCH} 步`);
    const results = [];
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i] || {};
      const op = String(s.op || "");
      const name = op.startsWith("pc.") ? op : `pc.${op}`;
      if (name === "pc.batch") throw makeError("BAD_ARGS", "batch 不能嵌套");
      if (ungated.has(name)) throw makeError("BAD_ARGS", `${name} 不能放进 batch`);
      try {
        results.push({ step: i, op: name, ok: true, result: await runOne(name, s.args || {}) });
      } catch (e0) {
        // 暂停/中止（含 FAILSAFE）不算步骤失败：整个 batch 直接返回拒绝结果，continue_on_error 也不继续
        const e = control.mapError(e0);
        // 同轮继续（USER_RESUMED）要附上已完成的步骤
        if (e instanceof HaltError) { e.partial ??= { completed: i, total: steps.length, results }; e.stepState ??= stepStateOf(e, name); }
        if (e instanceof HaltError) throw e;
        results.push({ step: i, op: name, ok: false, code: e.code || "ERROR", error: e.message });
        if (!input.continue_on_error) return { completed: i, total: steps.length, stopped_at: i, results };
      }
      if (s.wait_ms) {
        try { await sleep(Math.min(WAIT_MAX_MS, Number(s.wait_ms) || 0)); } catch (e) {
          // 步间等待中被打断：第 i 步已完成，下一步还没开始
          if (e instanceof HaltError) { e.partial ??= { completed: i + 1, total: steps.length, results }; e.stepState ??= STEP_STATE.NOT_STARTED; }
          throw e;
        }
      }
    }
    return { completed: steps.length, total: steps.length, results };
  }

  return { guardedCall, runOne, batch };
}
