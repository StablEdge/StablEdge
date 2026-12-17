/* 同轮继续：暂停时把 pc.* 调用挂起等待，而不是立刻把 USER_PAUSED 交回 Agent。
 * - 挂起时机：调用到达时已暂停（门控），或执行中被暂停打断（HaltError）。
 * - 挂起最长 min(PAUSE_HOLD_MS, 截止 − HOLD_DEADLINE_MARGIN_MS)；截止 = 收到调用时刻 + context 里的剩余预算，
 *   拿不到就按宿主默认调用超时 HOST_DEFAULT_TIMEOUT_MS 算（比 PAUSE_HOLD_MS 宽，等价于只用常量）。
 * - 结果：继续 → RESUMED；中止 / 结束 / FAILSAFE → HALT；到期 → TIMEOUT；本轮结束（turn_end）或 $/cancelRequest → VOID。
 *   TIMEOUT / VOID 之后调用已结束，用户再点继续也不会执行任何输入（没有僵尸调用）。
 * - 挂起中的调用计入在途（不触发会话空闲退出）；并行调用各自挂起、各自结束。 */
import { STATUS } from "./overlay-constants.mjs";
import { turnKey } from "./control-state.mjs";
import {
  PAUSE_HOLD_MS, HOLD_DEADLINE_MARGIN_MS, DEADLINE_CONTEXT_FIELD, HOLD_OUTCOME, HOLD_VOID, PAUSE_LOG_PREFIX, PAUSE_LOG_EVENT,
} from "./pause-constants.mjs";

/* 宿主默认调用超时（global_worker/manager/rpc.rs DEFAULT_TIMEOUT_MS）：context 没给预算时的截止时间 */
export const HOST_DEFAULT_TIMEOUT_MS = 30000;

/* context 里的剩余预算（正数毫秒）；没有或非法返回 null */
export function contextBudget(context) {
  const v = Number(context?.[DEADLINE_CONTEXT_FIELD]);
  return Number.isFinite(v) && v > 0 ? v : null;
}

/* deps: {control, now, timers:{setTimeout, clearTimeout}, holdMs?, marginMs?, hostTimeoutMs?, log}；后三个只供单测注入 */
export function createHolds({ control, now = Date.now, timers = globalThis, holdMs = PAUSE_HOLD_MS,
                              marginMs = HOLD_DEADLINE_MARGIN_MS, hostTimeoutMs = HOST_DEFAULT_TIMEOUT_MS, log = () => {} }) {
  const holds = new Set();
  const timeline = (ev, name) => log(PAUSE_LOG_PREFIX, `t=${now()}`, ev, String(name ?? ""));

  /* 当前状态下挂起该怎么结束；仍在暂停返回 null。暂停令牌过期（回到 idle）不算继续，按到期处理 */
  function classify() {
    switch (control.state.status) {
      case STATUS.PAUSED: return null;
      case STATUS.STOPPED: return HOLD_OUTCOME.HALT;
      case STATUS.RUNNING: return HOLD_OUTCOME.RESUMED;
      default: return HOLD_OUTCOME.TIMEOUT;
    }
  }

  function finish(h, outcome, reason = null) {
    if (!holds.delete(h)) return;
    timers.clearTimeout(h.timer);
    control.state.holdCall(-1);
    control.refresh();
    timeline(PAUSE_LOG_EVENT.HOLD_END, outcome);
    h.resolve({ outcome, reason, pausedMs: now() - h.start });
  }

  function check() {
    const outcome = classify();
    if (outcome) for (const h of [...holds]) finish(h, outcome);
  }
  control.onChange(check);

  /* 截止时间：收到调用时刻 + 预算（context 给的，或宿主默认超时） */
  const deadlineOf = (context, receivedAt) => receivedAt + (contextBudget(context) ?? hostTimeoutMs);

  /* 挂起等待；返回 {outcome, reason, pausedMs} */
  function hold({ id = null, context, receivedAt = now() }) {
    const start = now();
    const limit = Math.min(holdMs, deadlineOf(context, receivedAt) - marginMs - start);
    const ready = classify();
    if (ready) return Promise.resolve({ outcome: ready, reason: null, pausedMs: 0 });
    if (limit <= 0) return Promise.resolve({ outcome: HOLD_OUTCOME.TIMEOUT, reason: null, pausedMs: 0 });
    return new Promise((resolve) => {
      const h = { id, turn: turnKey(context), start, resolve };
      holds.add(h);
      control.state.holdCall(1);
      control.refresh();
      timeline(PAUSE_LOG_EVENT.HOLD, id);
      h.timer = timers.setTimeout(() => finish(h, HOLD_OUTCOME.TIMEOUT), limit);
    });
  }

  /* 本轮结束（control.turn_end）：作废这一轮的全部挂起；轮次键为 null 时无法判断，不动 */
  function voidTurn(context) {
    const key = turnKey(context);
    if (key === null) return 0;
    const hit = [...holds].filter((h) => h.turn === key);
    for (const h of hit) finish(h, HOLD_OUTCOME.VOID, HOLD_VOID.TURN_END);
    return hit.length;
  }

  /* $/cancelRequest {id}：按 JSON-RPC 请求 id 结束挂起（宿主将来支持时生效） */
  function cancel(id) {
    if (id === null || id === undefined) return 0;
    const hit = [...holds].filter((h) => h.id === id);
    for (const h of hit) finish(h, HOLD_OUTCOME.VOID, HOLD_VOID.CANCEL);
    return hit.length;
  }

  /* 带 token 的 USER_PAUSED 已交回 Agent：之后走对话里的「继续」，其余挂起一并按到期结束（同样返回 USER_PAUSED） */
  function timeoutAll() { for (const h of [...holds]) finish(h, HOLD_OUTCOME.TIMEOUT); }

  /* Worker 退出：全部作废 */
  function dispose() { for (const h of [...holds]) finish(h, HOLD_OUTCOME.VOID, HOLD_VOID.CANCEL); }

  return { hold, voidTurn, cancel, timeoutAll, dispose, get size() { return holds.size; } };
}
