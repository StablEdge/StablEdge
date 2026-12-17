//! `sandbox_network.status / configure`：沙箱联网助手，本体 `sandbox_network_core`（同图形版 Agent 设置页）。
//!
//! 与图形版对齐：只读状态加安装 / 修复 / 移除，不管域名白名单。本平台不支持时先回
//! `TUI_BRIDGE_SANDBOX_NETWORK_UNSUPPORTED`，再查 `confirm`。本机级设置，同图形版不拿账号写锁。

use serde_json::Value;

use super::host;
use crate::memory_core::SettingsInitiator;
use crate::sandbox_network_core::{self, SandboxNetworkAction};
use crate::tui_bridge::manage::{bad_param, require_confirm, to_json};
use crate::tui_bridge::protocol::{required_str, BridgeError, BridgeResult};
use crate::tui_bridge::protocol_settings_write::codes::SANDBOX_NETWORK_UNSUPPORTED;
use crate::tui_bridge::text::localized;

const PARAM_ACTION: &str = "action";
/// 本平台不支持时的文案键。
pub(super) const UNSUPPORTED_KEY: &str = "tui:sandboxNet.unsupported";

pub(super) fn action(params: &Value) -> Result<SandboxNetworkAction, BridgeError> {
    SandboxNetworkAction::parse(required_str(params, PARAM_ACTION)?)
        .ok_or_else(|| bad_param(PARAM_ACTION))
}

pub(super) async fn status() -> BridgeResult {
    Ok(to_json(&sandbox_network_core::status().await))
}

pub(super) async fn configure(params: &Value) -> BridgeResult {
    let action = action(params)?;
    if !sandbox_network_core::status().await.supported {
        return Err(localized(SANDBOX_NETWORK_UNSUPPORTED, UNSUPPORTED_KEY, &[]));
    }
    require_confirm(params)?;
    let status =
        sandbox_network_core::configure(host()?, action, SettingsInitiator::Terminal).await?;
    Ok(to_json(&status))
}
