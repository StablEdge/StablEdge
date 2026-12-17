/**
 * 越档待批的动作原文被宿主截断过时的结尾标记（与宿主 `one_shot_fingerprint::DETAIL_TRUNCATED_MARK`
 * 一致）。外部交接任务的这类动作批准也不放行，详情里提示拆短重试。
 */
export const ESCALATION_DETAIL_TRUNCATED_MARK = "\u2060…[truncated]";
export const ESCALATION_TOO_LONG_HINT_KEY = "issues.detail.escalationTooLong";
