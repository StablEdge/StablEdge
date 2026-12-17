//! 发送请求的 canonical 模式签名：宿主自己按请求字段推导，不信任调用方携带的派生值。

use super::defaults;
use super::SendMessageRequest;

/// Agent Lite（ReAct）的 canonical 签名；插件来源的一轮只能是它（`plugin_refs`）。
pub(crate) const MODE_SIGNATURE_AGENT_LITE: &str = "agent:lite";

impl SendMessageRequest {
    /// 与前端 `toModeSignature`、Sidecar `resolved_mode_signature` 一致的
    /// canonical 签名。宿主不信任调用方携带的派生值，避免旧客户端或异常值
    /// 污染 thread 当前分段并让后续普通请求反复触发 cache boundary。
    pub(crate) fn canonical_mode_signature(&self) -> &'static str {
        if self.task_builder.unwrap_or(false) {
            return "agent:task_builder";
        }
        match self
            .chat_mode
            .as_deref()
            .unwrap_or(defaults::DEFAULT_CHAT_MODE)
        {
            "chat" => "chat",
            "plan" => "plan",
            _ if self.team.is_some() => "agent:team",
            _ if self.focus.is_some() => "agent:focus",
            _ if self.harness.unwrap_or(false) => "agent:complex",
            _ => MODE_SIGNATURE_AGENT_LITE,
        }
    }
}
