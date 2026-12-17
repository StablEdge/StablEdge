//! 审批结论的取值与理由上限（单一来源）。UB 审批就地处理（`sync::approval`，团队版）和外部平台审批项
//! （`issues::platform::item`，两种形态都有）共用；`sync::approval::protocol` 从这里再导出。
//!
//! 依据：UB `src/core/notifications/constants.py`（DECISION_*、`REASON_MAX_LENGTH`）。

pub const DECISION_APPROVE: &str = "approve";
pub const DECISION_REJECT: &str = "reject";
/// 退回给发起人（Q-163）：UB 只给 `workflow_record` 来源的额度扩展通知提供，
/// 其他类型硬传得到 5902；与驳回一样必须带理由（缺理由 400/5905）。
pub const DECISION_RETURN: &str = "return";

/// 必须带理由的决定（与 UB `actions[].requires_reason` 一致）。
pub const DECISIONS_REQUIRING_REASON: &[&str] = &[DECISION_REJECT, DECISION_RETURN];

/// UB `REASON_MAX_LENGTH`。
pub const REASON_MAX_CHARS: usize = 500;
