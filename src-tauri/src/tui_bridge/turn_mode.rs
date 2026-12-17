//! `turn.send` 这一轮按什么模式发：专注中跳过模式校验，否则照 `mode.rs` 的规则。
//!
//! 这条对话正在专注（runner 登记表里有会话）时，用户手动发的一句由宿主带上 focus head
//! （`focus::apply_manual_focus`，签名 `agent:focus`），所以不看 `mode` 和附带参数，也不走
//! 「专注对话没带 mode 就拒」那条；应答的 `mode` 是 `focus`。没在专注时照 `parse_options` 原样走。
//! 客户端对应的钩子是 `App::mode_param`（专注对话没明确选过模式时不带 `mode`）。

use serde_json::{json, Value};

use super::mode::{names, parse_options, TurnOptions};
use super::protocol::BridgeError;
use crate::commands::agent::request::SendMessageRequest;

/// 这一轮的发送方式。
#[derive(Clone, Debug)]
pub(super) enum SendPlan {
    /// 正在专注：模式字段由 focus head 定。
    Focus,
    /// 没在专注：按 `turn.send` 的 `mode` 与附带参数。
    Mode(TurnOptions),
}

impl SendPlan {
    /// 定这一轮怎么发。`focusing` 为真时不读参数也不看签名；否则 `signature` 是对话当前记下的签名。
    pub fn decide(
        focusing: bool,
        params: &Value,
        signature: Option<&str>,
    ) -> Result<Self, BridgeError> {
        if focusing {
            return Ok(Self::Focus);
        }
        parse_options(params, signature).map(Self::Mode)
    }

    /// 落库的用户气泡显示哪句；`None` 表示就用发给模型的原文。
    pub fn inbound<'a>(&'a self, text: &'a str) -> Option<&'a str> {
        match self {
            Self::Focus => None,
            Self::Mode(options) => Some(options.shown(text)),
        }
    }

    /// 填模式字段。专注这一支什么都不填，focus head 由 `apply_manual_focus` 填。
    pub fn apply(&self, request: &mut SendMessageRequest) {
        if let Self::Mode(options) = self {
            options.apply(request);
        }
    }

    /// 应答里的 `mode`。
    pub fn name(&self) -> &'static str {
        match self {
            Self::Focus => names::FOCUS,
            Self::Mode(options) => options.mode.name(),
        }
    }
}

/// `turn.send` 的应答。
pub(super) fn reply(
    stream_id: &str,
    thread_id: &str,
    model: &str,
    effort: Option<String>,
    plan: &SendPlan,
) -> Value {
    let mut reply = json!({
        "stream_id": stream_id, "thread_id": thread_id, "model": model, "mode": plan.name(),
    });
    if let Some(effort) = effort {
        reply["effort"] = Value::from(effort);
    }
    reply
}

#[cfg(test)]
#[path = "turn_mode_tests.rs"]
mod tests;
