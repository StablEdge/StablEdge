//! 协作门槛 → 终端桥错误 `TUI_BRIDGE_COLLAB_*`（不是登录失效）。
//!
//! 同事协作族、转发卡的 `question.confirm`、内容审计通知共用；从 `manage::collab` 挪出（D12b），
//! 个人版剥掉协作族以后这里照样在。

use crate::collab_types::gate::Gate;
use crate::tui_bridge::protocol::collab::codes;
use crate::tui_bridge::protocol::BridgeError;
use crate::tui_bridge::text::localized;

/// 文案键（`src/i18n/locales/<lang>/tui.json`）。
pub(in crate::tui_bridge) mod text_keys {
    pub const NOT_ENTERPRISE: &str = "tui:bridge.collab.notEnterprise";
    pub const REAL_NAME_REQUIRED: &str = "tui:bridge.collab.realNameRequired";
    pub const RATE_LIMITED: &str = "tui:bridge.collab.rateLimited";
}

pub(in crate::tui_bridge) fn gate_error(gate: Gate) -> BridgeError {
    let (code, key) = match gate {
        Gate::NotEnterprise => (codes::NOT_ENTERPRISE, text_keys::NOT_ENTERPRISE),
        Gate::RealNameRequired => (codes::REAL_NAME_REQUIRED, text_keys::REAL_NAME_REQUIRED),
        Gate::RateLimited => (codes::RATE_LIMITED, text_keys::RATE_LIMITED),
    };
    localized(code, key, &[])
}
