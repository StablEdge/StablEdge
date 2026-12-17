/**
 * 企业通知入口的常量（单一来源）。通知操作值与宿主 `src-tauri/src/sync/constants.rs` 一致。
 */
/** 未读徽标的最大展示数字，超出显示为 `N+`。 */
export const NOTIFICATION_UNREAD_MAX = 9;

export const NOTIFICATION_OP_READ = "read";
export const NOTIFICATION_OP_DISMISS = "dismiss";
export type NotificationOp = typeof NOTIFICATION_OP_READ | typeof NOTIFICATION_OP_DISMISS;

/** 需要处理的通知（审批类）；本期只做展示标记，不做审批按钮。 */
export const NOTIFICATION_CATEGORY_ACTION = "action";

/**
 * `resolution.result` 的撤回值：撤回的通知不算未读、不显示蓝点（与宿主 NOTIFICATION_RESULT_REVOKED 一致）。
 * 前端只保留这一份定义：share 协议的 `SHARE_RESOLUTION_REVOKED` 反过来引这里（通知是通用入口，
 * 同事转发在 Me 里整块剥掉）。
 */
export const NOTIFICATION_RESULT_REVOKED = "revoked";

/**
 * A 类通知处理完后 UB 另发的「已处理」记录：kind 为原 kind 加此后缀，source 与原通知相同
 * （UB `RESOLVED_KIND_SUFFIX`，Q479）。
 */
export const NOTIFICATION_RESOLVED_KIND_SUFFIX = ".resolved";

/** 打开即已读（F14）：请求失败回滚成未读后静默重试的次数与间隔；重试仍失败就保持未读。 */
export const READ_ON_OPEN_RETRY_LIMIT = 1;
export const READ_ON_OPEN_RETRY_DELAY_MS = 3_000;

/** 文案复用公告的 namespace，key 统一带此前缀，避免新增 namespace。 */
export const NOTIFICATIONS_I18N_NS = "announcements";
