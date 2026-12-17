/* 宿主专用方法 control.turn_end / control.resume / control.status 的分发（纯同步，不做任何 IO 等待）。
 * - 只有 context.origin === "host" 才执行；其它值或字段缺失一律返回 {ok:false, code:HOST_ONLY_METHOD}（fail closed）。
 * - 所有结果（含失败）都作为 invoke 的正常 output 返回，不走 JSON-RPC error：宿主按 output 解析。
 * - 宿主异步发送：turn_end 可能晚到、重复、排在下一轮 pc.* 之后，状态机按 stream 匹配判断，不匹配就 skipped。 */
import {
  HOST_METHOD, HOST_ONLY_METHODS, ORIGIN_HOST, TURN_END_REASONS, CONTROL_STATE,
  CODE_HOST_ONLY_METHOD, CODE_RESUME_EXPIRED, CODE_BAD_ARGS, MSG_BAD_TURN_END_REASON,
} from "./control-constants.mjs";

export function isHostMethod(operation) { return HOST_ONLY_METHODS.includes(operation); }

export function isHostOrigin(context) { return context?.origin === ORIGIN_HOST; }

const HOST_ONLY = Object.freeze({ ok: false, code: CODE_HOST_ONLY_METHOD });
const EXPIRED = Object.freeze({ ok: false, code: CODE_RESUME_EXPIRED });

/* control 由 createControl 创建；返回 output 对象（新对象，调用方可直接序列化） */
export function handleHostMethod(control, operation, input, context) {
  if (!isHostOrigin(context)) return { ...HOST_ONLY };
  switch (operation) {
    case HOST_METHOD.TURN_END: {
      if (!TURN_END_REASONS.includes(input?.reason)) return { ok: false, code: CODE_BAD_ARGS, message: MSG_BAD_TURN_END_REASON };
      const r = control.turnEnd(context);
      return r.ended ? { ok: true, ended: true } : { ok: true, ended: false, skipped: r.skipped };
    }
    case HOST_METHOD.RESUME: {
      const at = control.hostResume(input?.resume_token, context);
      return at ? { ok: true, step: at.step, action: at.action } : { ...EXPIRED };
    }
    case HOST_METHOD.STATUS:
      return { ok: true, state: control.pauseState(input?.resume_token) === CONTROL_STATE.PAUSED ? CONTROL_STATE.PAUSED : CONTROL_STATE.EXPIRED };
    default:
      return { ...HOST_ONLY };
  }
}
