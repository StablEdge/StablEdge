/* 暂停即停（可唤醒等待、暂停时间线日志）的常量单一来源。 */

/* Worker stderr 上的暂停时间线：只记时刻（毫秒）与操作名，不记目标内容（坐标、文字、控件名） */
export const PAUSE_LOG_PREFIX = "pause-timeline";
export const PAUSE_LOG_EVENT = Object.freeze({
  EVENT: "event",          // 覆盖层 / 快捷键事件到达 Worker（暂停、中止、结束、继续）
  FLAG: "flag",            // 标志文件写入（宿主下一次检查即拒绝）
  WOKE: "woke",            // 可唤醒等待被暂停 / 中止打断
  GATE: "gate_refused",    // Worker 门控拒绝了一步（没有发给宿主）
  HOST: "host_refused",    // 宿主检查标志后拒绝了一步
  HOLD: "hold",            // 调用进入挂起等待（暂停中到达，或执行中被暂停打断）
  HOLD_END: "hold_end",    // 挂起结束（后跟结果：resumed / halt / timeout / void）
});

/* ---- 同轮继续：暂停时 Worker 先把这次调用挂起，等用户点继续 ---- */
// 必须比宿主默认调用超时 30s（global_worker/manager/rpc.rs 的 DEFAULT_TIMEOUT_MS）短；
// 等 0.4.6 宿主支持在 manifest 里给单个方法声明超时（Q325）后可以调大
export const PAUSE_HOLD_MS = 25000;
/* 宿主给出截止时间时，挂起最多到「截止 − 余量」，余量留给应答回传 */
export const HOLD_DEADLINE_MARGIN_MS = 3000;
/* invoke context 里的剩余时间预算（毫秒，相对 Worker 收到调用的时刻）；当前宿主不下发，拿不到就只用 PAUSE_HOLD_MS */
export const DEADLINE_CONTEXT_FIELD = "deadline_ms";

/* 挂起结果 */
export const HOLD_OUTCOME = Object.freeze({
  RESUMED: "resumed",      // 用户在挂起中点了继续
  HALT: "halt",            // 挂起中中止 / 结束 / FAILSAFE
  TIMEOUT: "timeout",      // 挂起到期（PAUSE_HOLD_MS 或截止时间）
  VOID: "void",            // 作废：本轮结束（turn_end）或宿主取消（$/cancelRequest）
});
export const HOLD_VOID = Object.freeze({ TURN_END: "turn_end", CANCEL: "cancel_request" });

/* 执行中被打断、挂起中用户又点了继续：作为 output 返回 {ok:false, code, message, step, action, ...}，不带 control / resume_token */
export const CODE_USER_RESUMED = "USER_RESUMED";
export const MSG_USER_RESUMED = "用户暂停后又点了继续。被打断的那一步可能只做了一半：先截图确认界面，再接着调用 pc.*（本轮可以继续）。";
/* USER_RESUMED 结果里的挂起时长字段 */
export const PAUSED_MS_FIELD = "paused_ms";
/* USER_RESUMED 里这一步做到了哪儿：NOT_STARTED = 没有执行（挂起中继续一律不补做，Agent 截图后重新调用）；
 * INTERRUPTED = 执行中被暂停打断，可能只做了一半。挂起中的「继续」一律不执行挂起中的调用：
 * 「停止生成」后宿主不发任何通知、turn_end 可能晚到，Worker 无法判断这一轮是否还有效 */
export const STEP_STATE_FIELD = "step_state";
export const STEP_STATE = Object.freeze({ NOT_STARTED: "not_started", INTERRUPTED: "interrupted" });
/* 一次调用里会发多次宿主调用的方法：门控拒绝时前面的步骤可能已经做过，不能算 NOT_STARTED（pc.batch 自己按步判断） */
export const MULTI_STEP_OPS = Object.freeze(["pc.batch", "pc.scroll_until"]);
export const MSG_USER_RESUMED_NOT_STARTED = "这一步没有执行。用户暂停后点了继续：先截图确认界面，再重新调用这一步（本轮可以继续）。";

/* JSON-RPC：$/cancelRequest 通知（按请求 id 结束挂起）；被作废的调用以 WORKER_CANCELLED 应答 */
export const CANCEL_REQUEST_METHOD = "$/cancelRequest";
export const RPC_CANCELLED = -32003;
export const MSG_CANCELLED = "调用已被作废（本轮已结束或宿主取消），没有执行任何输入";
