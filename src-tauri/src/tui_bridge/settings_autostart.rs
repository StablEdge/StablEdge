//! N22 纯终端宿主开机自启（方案 C 支10b；按 Q-270 用户已定：默认关，终端 `/settings` 里可以打开）：
//! `settings.autostart.get` / `.set`，常量在 `protocol_settings.rs`，前缀 `settings.` 归 [`super::settings`]
//! 分派，再转到这里。
//!
//! 业务在两种构建都编的 `crate::autostart`：纯终端宿主用自己的 Run 值（产品名 + `TerminalHost`），
//! 和图形版那一项互斥（打开时顺带关掉图形版的，应答 `other_disabled`）。只有纯终端宿主列能力、接这两个方法；
//! 图形版宿主回 `TUI_BRIDGE_UNSUPPORTED`（图形版的自启在图形版设置里改，且它的 exe 不一定是本进程）。
//! 自启项是本机 / 本 OS 用户级配置，不是账号数据，不拿账号写入守卫（同 `app_autostart_set`）。
//! 写成后 `autostart::set` 发 `settings_changed{section: "autostart"}`。

use serde_json::{json, Value};

use super::protocol::settings::{capabilities, fields};
use super::protocol::{codes as bridge_codes, BridgeError, BridgeResult};
use super::text::localized;
use crate::autostart::{self, codes, sides::Side, AutostartStatus};
use crate::commands::error::SerializableError;
use crate::settings_core::SettingsInitiator;

/// 文案键（`tui.json` 的 `bridge.*`）。
pub(super) mod keys {
    pub const HOST_ONLY: &str = "tui:bridge.settingsAutostartHostOnly";
}

/// 本族的能力串：只有纯终端宿主列。
pub(super) fn capabilities() -> Vec<&'static str> {
    if crate::host::role::is_terminal_host() {
        vec![capabilities::AUTOSTART]
    } else {
        Vec::new()
    }
}

/// 应答（纯函数）：`scope` 是这一项属于哪个宿主。
pub(super) fn reply(status: &AutostartStatus, scope: &str) -> Value {
    json!({
        fields::SUPPORTED: status.supported,
        fields::ENABLED: status.enabled,
        fields::SCOPE: scope,
        fields::OTHER_ENABLED: status.other_enabled,
        fields::OTHER_DISABLED: status.other_disabled,
    })
}

fn ensure_terminal_host() -> Result<(), BridgeError> {
    if crate::host::role::is_terminal_host() {
        Ok(())
    } else {
        Err(localized(bridge_codes::UNSUPPORTED, keys::HOST_ONLY, &[]))
    }
}

/// `{enabled}`：必须是布尔值。
pub(super) fn parse_enabled(params: &Value) -> Result<bool, BridgeError> {
    params
        .get(fields::ENABLED)
        .and_then(Value::as_bool)
        .ok_or_else(|| {
            localized(
                bridge_codes::BAD_REQUEST,
                super::text::keys::MISSING_PARAM,
                &[("name", fields::ENABLED)],
            )
        })
}

/// 注册表读写放进阻塞线程池（同 `commands::autostart`）。
async fn blocking<F>(code: &'static str, work: F) -> Result<AutostartStatus, BridgeError>
where
    F: FnOnce() -> Result<AutostartStatus, SerializableError> + Send + 'static,
{
    let joined = crate::runtime::spawn_blocking(work)
        .await
        .map_err(|e| SerializableError::internal(code, e))?;
    Ok(joined?)
}

pub(super) async fn get() -> BridgeResult {
    ensure_terminal_host()?;
    let status = blocking(codes::AUTOSTART_READ_FAILED, autostart::status).await?;
    Ok(reply(&status, Side::current().scope()))
}

pub(super) async fn set(params: &Value) -> BridgeResult {
    ensure_terminal_host()?;
    let enabled = parse_enabled(params)?;
    let status = blocking(codes::AUTOSTART_WRITE_FAILED, move || {
        autostart::set(enabled, SettingsInitiator::Terminal)
    })
    .await?;
    Ok(reply(&status, Side::current().scope()))
}

#[cfg(test)]
#[path = "settings_autostart_tests.rs"]
mod tests;
