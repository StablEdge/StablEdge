//! 手机随行设置（终端版）：中转开关、安全档公钥确认、设备安全档开关
//! （`mobile` 的子模块，从 `mobile.rs` 拆出以守行数线）。
//!
//! 同 `mobile.rs` 只做包装：每个方法调图形版命令拆出来的同一个宿主函数
//! （[`relay_switch::set_enabled`]、[`host::decide_safety_key`]、[`host::set_device_safety`]），
//! 两边行为一致；scope 守卫同图形版命令，在这里签当前账号的作用域令牌再取（[`write_scope`]）。
//! 总闸关着时三个方法都回 `MOBILE_UNAVAILABLE`。三个方法经 `mobile.rs` 再导出给 `connection.rs` 分派。

use serde_json::{json, Value};

use super::super::protocol::{required_str, BridgeResult};
use super::{
    bool_param, host_error, require_available, status_with_relay, write_scope, PARAM_ALLOW,
    PARAM_DEVICE_ID, PARAM_ENABLED, PARAM_REQUEST_ID,
};
use crate::mobile::commands as host;
use crate::mobile::events::MobileRelayStatePayload;
use crate::mobile::relay_switch::{self, MobileRelayUrl};

/// scope 守卫里记的操作名（区别于图形版命令，便于日志里分清是谁写的）。
const OP_RELAY_SET: &str = "tui_mobile_relay_set";
const OP_SAFETY_KEY_DECIDE: &str = "tui_mobile_safety_key_decide";
const OP_DEVICE_SAFETY_SET: &str = "tui_mobile_device_safety_set";
/// 参数名（其余的与 `mobile.rs` 共用）。
const PARAM_ALLOWED: &str = "allowed";
/// `mobile.status` 里的中转一项。
const RELAY_FIELD: &str = "relay";

/// 中转开关与连接现状 → `mobile.status.relay`：`{enabled, state, code}`。地址不出桥
/// （地址早已固定为内置默认，终端不提供改地址）。
pub(super) fn relay_view(url: &MobileRelayUrl, state: &MobileRelayStatePayload) -> Value {
    let state = serde_json::to_value(state).unwrap_or(Value::Null);
    json!({
        "enabled": url.enabled,
        "state": state.get("state").cloned().unwrap_or(Value::Null),
        "code": state.get("code").cloned().unwrap_or(Value::Null),
    })
}

/// 给已开闸的状态挂上中转一项（总闸关着的 `{available: false}` 不挂，什么都不露）。
pub(super) fn attach_relay(view: &mut Value, relay: Value) {
    let available = view.get("available").and_then(Value::as_bool) == Some(true);
    if let (true, Some(object)) = (available, view.as_object_mut()) {
        object.insert(RELAY_FIELD.to_owned(), relay);
    }
}

/// 当前账本与快照里的中转一项（生产路径；单测走纯函数 [`relay_view`]）。
pub(super) fn current_relay() -> Value {
    relay_view(&relay_switch::current(), &relay_switch::state())
}

/// `mobile.relay.set`：`{enabled}`，回同 `mobile.status`。落账本与收放中转控制连接全在
/// [`relay_switch::set_enabled`]（图形版 `mobile_relay_set_enabled` 走同一个）。
pub(in crate::tui_bridge) async fn relay_set(params: &Value) -> BridgeResult {
    require_available()?;
    let enabled = bool_param(params, PARAM_ENABLED)?;
    let _scope = write_scope(OP_RELAY_SET).await?;
    relay_switch::set_enabled(enabled)
        .await
        .map_err(host_error)?;
    Ok(status_with_relay(&host::status_of().await))
}

/// `mobile.safety_key.decide`：`{request_id, allow}` → `{resolved}`。判定只在
/// [`host::decide_safety_key`]（与图形版确认框同一个）：谁先回谁生效，后回的、已超时的得 `false`。
pub(in crate::tui_bridge) async fn safety_key_decide(params: &Value) -> BridgeResult {
    require_available()?;
    let request_id = required_str(params, PARAM_REQUEST_ID)?;
    let allow = bool_param(params, PARAM_ALLOW)?;
    let _scope = write_scope(OP_SAFETY_KEY_DECIDE).await?;
    Ok(json!({ "resolved": host::decide_safety_key(request_id, allow) }))
}

/// `mobile.devices.safety_set`：`{device_id, allowed}` → `{}`。关掉时宿主一并清除公钥、作废 nonce；
/// 账本改完宿主发 `mobile_devices_changed`，桥随即广播新的 `mobile_status`。
pub(in crate::tui_bridge) async fn device_safety_set(params: &Value) -> BridgeResult {
    require_available()?;
    let device_id = required_str(params, PARAM_DEVICE_ID)?;
    let allowed = bool_param(params, PARAM_ALLOWED)?;
    let _scope = write_scope(OP_DEVICE_SAFETY_SET).await?;
    host::set_device_safety(device_id, allowed)
        .await
        .map_err(host_error)?;
    Ok(json!({}))
}

#[cfg(test)]
#[path = "mobile_settings_tests.rs"]
mod tests;
