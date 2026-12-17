//! 验收与越档审批（[`super::review`]）发给执行会话的提示。

/// 验收通过且需要合并时，发给执行会话的补充说明。
pub const MERGE_APPROVED_NOTE: &str = "验收已通过，合并已获授权，可以合并。";
/// 越档请求被本人批准后发给执行会话的说明。
pub const ESCALATION_APPROVED_NOTE: &str = "本人已批准刚才被拦下的动作，可以重试。";
pub const ESCALATION_DENIED_NOTE: &str = "本人没有批准刚才被拦下的动作，请换一种不越档的做法。";
/// 外部交接任务的越档被批准（Q196）：只放行刚才那一次，原样重试一次即可。
pub const ONE_SHOT_APPROVED_NOTE: &str =
    "本人只批准了刚才被拦下的那一次动作，请原样重试一次；之后同类动作仍会转给本人审批。";
/// 外部交接任务被拦下的动作原文超长、被截断过（Q196）：批准也不放行，请拆短后重试。
pub const ONE_SHOT_TOO_LONG_NOTE: &str =
    "刚才被拦下的命令太长，不能一次性放行。请把它拆成几条更短的命令后重试，每条会分别转给本人审批。";
