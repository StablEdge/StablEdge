//! 渠道轮次错误的安全回执白名单。
//!
//! 内部错误正文可能含模型或网络细节，通常只记宿主日志。唯一可安全路由的业务错误是
//! “尚未选择模型”：给渠道用户固定文案，不转发原始错误。

use crate::commands::agent::request::MODEL_SELECTION_REQUIRED;

const MODEL_SELECTION_REPLY: &str =
    "请先使用 !model 选择一个可用模型后重试（或在桌面端远程控制页给这个连接设置模型）。";

pub(super) fn safe_channel_error_reply(error: &str) -> Option<&'static str> {
    let code = error.split_once(':').map_or(error, |(code, _)| code).trim();
    (code == MODEL_SELECTION_REQUIRED).then_some(MODEL_SELECTION_REPLY)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_selection_failure_gets_only_the_fixed_safe_reply() {
        assert_eq!(
            safe_channel_error_reply(
                "AGENT_MODEL_SELECTION_REQUIRED: model_key contains internal details"
            ),
            Some(MODEL_SELECTION_REPLY)
        );
        assert_eq!(
            safe_channel_error_reply("AGENT_MODEL_SELECTION_REQUIRED"),
            Some(MODEL_SELECTION_REPLY)
        );
    }

    #[test]
    fn other_channel_turn_errors_remain_internal() {
        assert_eq!(
            safe_channel_error_reply("AGENT_OP_FAILED: provider secret"),
            None
        );
        assert_eq!(
            safe_channel_error_reply(
                "wrapper AGENT_MODEL_SELECTION_REQUIRED: must not match by substring"
            ),
            None
        );
    }
}
