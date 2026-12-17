/* 宿主专用方法（control.*）与「继续」卡片的常量单一来源。
 * 这三个方法只由应用宿主调用（context.origin === "host"），Agent / 控制面 / 渠道 / 事件 / 触发器调用一律拒绝。
 * 宿主在 Rust 侧先拦一道，这里是第二道防线：字段缺失或取值不是 host 都按拒绝处理（fail closed）。 */

/* 宿主卡片是否已上线（宿主 Q312/Q319 已合入）。false：控制条上的「继续」直接继续（退化方案）；
 * true：带 token 的 USER_PAUSED 交回 Agent 之后，控制条不再提供「继续」，只显示「结束」并提示用户回到对话里点卡片上的「继续」；
 * 在那之前（Agent 还没收到暂停结果）控制条「继续」仍直接生效，Agent 在同一轮里接着做 */
export const HOST_RESUME_CARD = true;

/* manifest workers[].host_only_methods 与 worker.initialize 的 methods 里必须同名 */
export const HOST_METHOD = Object.freeze({
  TURN_END: "control.turn_end",
  RESUME: "control.resume",
  STATUS: "control.status",
});
export const HOST_ONLY_METHODS = Object.freeze([HOST_METHOD.TURN_END, HOST_METHOD.RESUME, HOST_METHOD.STATUS]);

/* context.origin 里唯一放行的值 */
export const ORIGIN_HOST = "host";

/* control.turn_end 的 reason 枚举 */
export const TURN_END_REASON = Object.freeze({ COMPLETED: "completed", CANCELLED: "cancelled", ERROR: "error" });
export const TURN_END_REASONS = Object.freeze(Object.values(TURN_END_REASON));

/* 暂停令牌：每次进入暂停用 crypto.randomBytes 生成，只在 Worker 内存里，不落盘 */
export const RESUME_TOKEN_BYTES = 32;
export const RESUME_TOKEN_ENCODING = "hex";
export const RESUME_TOKEN_TTL_MS = 2 * 60 * 60 * 1000;   // 2 小时：到期自动回到空闲，控制条撤掉

/* USER_PAUSED / USER_STOPPED 结果里 control.state；control.status 的 state */
export const CONTROL_STATE = Object.freeze({ PAUSED: "paused", STOPPED: "stopped", EXPIRED: "expired" });
/* 结果里 control 对象只允许这几个键（宿主据此生成卡片，不能混入从界面读来的文字） */
export const CONTROL_KEYS = Object.freeze(["state", "step", "action", "resume_token"]);

/* 谁让暂停结束的：控制条 / 快捷键，或宿主卡片。
 * LIVE：控制条 / 快捷键，且 Agent 还没收到带 token 的 USER_PAUSED、本轮也没结束——Agent 会在同一轮里接着做 */
/* REDO：控制条 / 快捷键，且当时有调用在挂起——挂起的调用不执行，Agent 收到 USER_RESUMED 后重新做这一步 */
export const RESUMED_BY = Object.freeze({ BAR: "bar", HOST: "host", LIVE: "bar_live", REDO: "bar_redo" });

/* control.turn_end 没有结束会话的原因 */
export const TURN_END_SKIP = Object.freeze({
  NO_SESSION: "no_session",       // 没有会话（已退出、从未进入，或重复通知）
  OTHER_STREAM: "other_stream",   // 会话属于别的 stream（晚到的通知）
});

/* 错误码：都作为 invoke 的正常 output 返回 {ok:false, code}，不走 JSON-RPC error（宿主按 output 解析） */
export const CODE_HOST_ONLY_METHOD = "HOST_ONLY_METHOD";
export const CODE_RESUME_EXPIRED = "RESUME_EXPIRED";
export const CODE_BAD_ARGS = "BAD_ARGS";
export const MSG_BAD_TURN_END_REASON = `reason 只能是 ${TURN_END_REASONS.join(" / ")}`;

/* 控制条文案（继续卡片相关） */
export const CARD_TEXT = Object.freeze({
  PAUSED_HINT: "请回到对话里点『继续』",
  RESUMED_SUB: "Agent 会接着做",
  RESUMED_REDO_SUB: "Agent 会重新做这一步",   // 挂起中点继续：挂起的调用不执行，Agent 截图后重新调用
});
