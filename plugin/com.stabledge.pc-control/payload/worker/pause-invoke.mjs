/* 一次门控 pc.* 调用的完整流程（从 main.mjs 拆出，依赖注入便于单测）：
 *   门控 begin → 执行 runOne → 暂停时挂起等待（pause-hold.mjs）→ 按挂起结果给出 output。
 * - 挂起中的「继续」一律不执行挂起中的调用：「停止生成」后宿主不发任何通知，turn_end 要排队等 Worker 槽位锁、
 *   最坏晚到一个挂起周期，Worker 无法判断这一轮是否还有效，所以由 Agent 截图后重新调用。
 * - 到达时已暂停（或 batch 下一步还没开始）：挂起；用户继续 → USER_RESUMED，step_state=not_started；
 * - 执行中被暂停打断：挂起；用户继续 → USER_RESUMED，step_state=interrupted；
 *   两者都不带 control / resume_token，batch 附已完成步骤。中止 / FAILSAFE → USER_STOPPED；到期 → USER_PAUSED（带 token）。
 * - 作废（turn_end / $/cancelRequest）→ {cancelled}，main.mjs 以 JSON-RPC WORKER_CANCELLED 应答，不执行任何输入。
 * - 带 token 的 USER_PAUSED 一旦交回 Agent（markIssued），之后的暂停结果不再挂起，其余挂起一并到期返回。 */
import { HaltError } from "./control.mjs";
import { CODE_USER_PAUSED } from "./overlay-constants.mjs";
import {
  HOLD_OUTCOME, CODE_USER_RESUMED, MSG_USER_RESUMED, MSG_USER_RESUMED_NOT_STARTED, PAUSED_MS_FIELD, STEP_STATE_FIELD, STEP_STATE,
} from "./pause-constants.mjs";
import { stepStateOf } from "./pc-ops.mjs";

const RESUMED_MSG = Object.freeze({ [STEP_STATE.NOT_STARTED]: MSG_USER_RESUMED_NOT_STARTED, [STEP_STATE.INTERRUPTED]: MSG_USER_RESUMED });

/* invoke 的作废结果标记（不是 output，main.mjs 据此回 JSON-RPC 错误） */
export const CANCELLED = Symbol("cancelled");


/* batch 被打断时已完成的步骤（pc-ops.mjs 挂在 HaltError.partial 上） */
function partialOf(e) {
  const p = e?.partial;
  return p ? { completed: p.completed, total: p.total, results: p.results } : {};
}

/* 挂起中又继续：{ok:false, code:USER_RESUMED, message, step, action, target?, paused_ms, step_state, completed?, total?, results?} */
export function resumedResult(halt, pausedMs, stepState, partial = {}) {
  const out = { ok: false, code: CODE_USER_RESUMED, message: RESUMED_MSG[stepState],
                step: halt?.control?.step ?? 0, action: halt?.control?.action ?? null };
  if (halt?.target) out.target = halt.target;
  out[PAUSED_MS_FIELD] = pausedMs;
  out[STEP_STATE_FIELD] = stepState;
  return { ...out, ...partial };
}

/* deps: {control, holds, runOne} */
export function createInvoker({ control, holds, runOne }) {
  /* 交回 Agent 前：带 token 的 USER_PAUSED 记为已发出（卡片开关此后生效），其余挂起一并到期 */
  function issue(output) {
    const token = output?.code === CODE_USER_PAUSED ? output?.control?.resume_token : null;
    if (token) { control.markIssued(token); holds.timeoutAll(); }
    return output;
  }

  /* 暂停结果 halt 出现后挂起；返回 {output} 表示调用就此结束，{resumed, pausedMs} 表示用户继续了 */
  async function holdFor(halt, id, context, receivedAt) {
    if (halt.code !== CODE_USER_PAUSED || control.state.tokenIssued) return { output: halt };
    const r = await holds.hold({ id, context, receivedAt });
    switch (r.outcome) {
      case HOLD_OUTCOME.RESUMED: return { resumed: true, pausedMs: r.pausedMs };
      case HOLD_OUTCOME.VOID: return { output: { [CANCELLED]: r.reason } };
      case HOLD_OUTCOME.HALT: return { output: control.state.haltResult() ?? halt };
      default: return { output: control.state.haltResult() ?? halt };   // TIMEOUT：仍暂停 → 带 token 的 USER_PAUSED
    }
  }

  async function run(id, operation, input, context, receivedAt) {
    try {
      return await runOne(operation, input);
    } catch (e0) {
      const e = control.mapError(e0);
      if (!(e instanceof HaltError)) throw e;
      const r = await holdFor(e.halt, id, context, receivedAt);
      return r.resumed ? resumedResult(e.halt, r.pausedMs, stepStateOf(e, operation), partialOf(e)) : r.output;
    } finally {
      control.end();
    }
  }

  /* 门控调用；返回 output（或 {[CANCELLED]: reason}），非暂停类错误原样抛出。
   * 到达时已暂停：挂起；用户继续后不执行，返回 not_started 的 USER_RESUMED（runOne 从未调用，不会发出任何输入） */
  async function invoke({ id = null, operation, input = {}, context, receivedAt }) {
    const halt = control.begin(context, operation, input);
    if (!halt) return issue(await run(id, operation, input, context, receivedAt));
    const r = await holdFor(halt, id, context, receivedAt);
    if (!r.resumed) return issue(r.output);
    // 没执行的是这次调用本身：action 取它的方法名；target（暂停时那一步的目标）不属于这次调用，不带
    const self = { control: { step: halt.control?.step ?? 0, action: operation } };
    return resumedResult(self, r.pausedMs, STEP_STATE.NOT_STARTED);
  }

  return { invoke };
}
