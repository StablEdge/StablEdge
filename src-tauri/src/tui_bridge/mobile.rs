//! 手机随行（终端版）：开关、配对二维码、已配对设备与吊销。
//!
//! 只做包装，不另写配对、令牌和账本：每个方法调 `crate::mobile::commands` 里从图形版命令拆出的
//! 内部函数（[`host::start_pairing`] 等），图形版命令也改为调同一个函数，两边行为一致。
//! 带 scope 守卫的写操作（开关、吊销）在这里签当前账号的作用域令牌再取守卫，同宿主定时任务的做法。
//!
//! 生产开关就是图形版那一个：账号目录 `mobile/companion.json` 的 `beta_enabled`
//! （[`feature::beta_enabled`]）。关着时 `hello.mobile` 与 `mobile.status` 只回 `{available: false}`，
//! 其余方法回 [`codes::MOBILE_UNAVAILABLE`]；终端版据此把命令、面板和状态栏标记全部藏起来。
//! 总闸本身经 [`beta_set`]（`mobile.beta_set`）开关，和设置页命令走同一个 [`feature::apply_beta`]；
//! 两种形状都带能力位 `beta_settable: true`，客户端据此知道可以在终端里开闸（老宿主没有这一项）。
//!
//! 状态推送：宿主每次设备增删、上下线、开关变化都会发 `mobile_devices_changed`（图形版据此重拉），
//! 桥在起监听时经宿主订阅挂上，有终端连着就重算一份状态广播成 [`events::MOBILE_STATUS`]；
//! 订阅落后丢了事件时同样重算一份（状态是整份重算，不怕少听几次）。
//!
//! 配对确认：宿主 `server.rs` 收到手机配对请求时发 `mobile_pair_request`、了结时发
//! `mobile_pair_resolved`（图形版的确认框就听这两个）。桥同样挂监听转成同名事件，只发给已认证的
//! 本机连接、总闸关着不发（见子模块 `mobile_pair.rs`）。终端的决定走 [`host::decide_pairing`]——图形版
//! `mobile_pair_decide` 拆出来的同一个函数：谁先回谁生效，后回的拿不到挂起项、得 `false`。
//! 安全档公钥登记的确认（`mobile_safety_key_request` / `_resolved`）同样转发。
//!
//! 中转开关、公钥确认、设备安全档开关三个设置方法在子模块 `mobile_settings.rs`；中转状态变化
//! （`mobile_relay_state`）也触发一次 [`events::MOBILE_STATUS`]（状态里带 `relay` 一项）。

use serde_json::{json, Value};
use tokio::sync::RwLockReadGuard;

use super::mode::keys::BAD_PARAM;
use super::protocol::{codes, events, required_str, BridgeError, BridgeResult};
use super::text::{keys as text_keys, localized};
use super::{broadcast, host_feed};
use crate::commands::error::SerializableError;
use crate::commands::scope_guard::account_write_guard;
use crate::ipc::constants::events as host_events;
use crate::mobile::commands::{
    self as host, MobilePairingCode, MobileStatus, MOBILE_DEVICE_UNKNOWN, MOBILE_LISTEN_FAILED,
    MOBILE_NO_LAN_ADDRESS, MOBILE_QR_RENDER,
};
use crate::mobile::feature::{self, MOBILE_FEATURE_DISABLED};
use crate::mobile::listener_host::MOBILE_LISTENER_UNAVAILABLE;
use crate::qr::render_modules;

#[path = "mobile_pair.rs"]
mod pair;
use pair::{forward_pair_event, PairEvent};
#[path = "mobile_settings.rs"]
mod settings;
pub(super) use settings::{device_safety_set, relay_set, safety_key_decide};

/// scope 守卫里记的操作名（区别于图形版命令，便于日志里分清是谁写的）。
const OP_SET_ENABLED: &str = "tui_mobile_set_enabled";
const OP_DEVICE_REVOKE: &str = "tui_mobile_device_revoke";
const OP_BETA_SET: &str = "tui_mobile_beta_set";
/// 能力位：宿主支持 `mobile.beta_set`。
pub(super) const BETA_SETTABLE_FIELD: &str = "beta_settable";
/// 参数名。
const PARAM_ENABLED: &str = "enabled";
const PARAM_DEVICE_ID: &str = "device_id";
const PARAM_REQUEST_ID: &str = "request_id";
const PARAM_ALLOW: &str = "allow";

/// 文案键（`src/i18n/locales/<lang>/tui.json` 的 `mobile` 组）。
pub(super) mod keys {
    pub const UNAVAILABLE: &str = "tui:mobile.error.unavailable";
    pub const LISTEN_FAILED: &str = "tui:mobile.error.listenFailed";
    /// 宿主还没就绪（`AppState` 未登记），开监听 / 出码不可用。
    pub const LISTENER_UNAVAILABLE: &str = "tui:mobile.error.listenerUnavailable";
    pub const NO_LAN: &str = "tui:mobile.error.noLan";
    pub const DEVICE_UNKNOWN: &str = "tui:mobile.error.deviceUnknown";
    pub const QR_FAILED: &str = "tui:mobile.error.qrFailed";
    /// 账号正在切换，签不出作用域令牌。
    pub const BUSY: &str = "tui:mobile.error.busy";
    /// `{{code}}`：宿主原错误码。
    pub const FAILED: &str = "tui:mobile.error.failed";
}

/// 必填的布尔参数。
fn bool_param(params: &Value, name: &'static str) -> Result<bool, BridgeError> {
    params
        .get(name)
        .and_then(Value::as_bool)
        .ok_or_else(|| localized(codes::BAD_REQUEST, BAD_PARAM, &[("name", name)]))
}

/// 签当前账号的作用域令牌并取写守卫（同宿主定时任务的做法）；账号正在切换时回 `NOT_READY`。
async fn write_scope(operation: &'static str) -> Result<RwLockReadGuard<'static, ()>, BridgeError> {
    let state = crate::host::app_state();
    let token = state
        .issue_account_scope_token()
        .ok_or_else(|| localized(codes::NOT_READY, keys::BUSY, &[]))?;
    account_write_guard(state, &token, operation)
        .await
        .map_err(host_error)
}

fn unavailable() -> BridgeError {
    localized(codes::MOBILE_UNAVAILABLE, keys::UNAVAILABLE, &[])
}

/// 宿主命令的错误 → 带语言键的桥错误。码照搬（总闸关着换成桥自己的 `MOBILE_UNAVAILABLE`）。
pub(super) fn host_error(error: SerializableError) -> BridgeError {
    let code = error.code.as_str();
    match code {
        MOBILE_FEATURE_DISABLED => unavailable(),
        MOBILE_LISTEN_FAILED => localized(code, keys::LISTEN_FAILED, &[]),
        MOBILE_LISTENER_UNAVAILABLE => localized(code, keys::LISTENER_UNAVAILABLE, &[]),
        MOBILE_NO_LAN_ADDRESS => localized(code, keys::NO_LAN, &[]),
        MOBILE_DEVICE_UNKNOWN => localized(code, keys::DEVICE_UNKNOWN, &[]),
        _ => localized(code, keys::FAILED, &[("code", code)]),
    }
}

/// 总闸关着就拒绝（不进宿主命令）。
fn require_available() -> Result<(), BridgeError> {
    if feature::beta_enabled() {
        Ok(())
    } else {
        Err(unavailable())
    }
}

/// 宿主状态 → 线上形状。总闸关着只给 `available: false`，设备一项都不露。
pub(super) fn status_view(status: &MobileStatus) -> Value {
    if !status.beta_enabled {
        return json!({ "available": false, BETA_SETTABLE_FIELD: true });
    }
    let devices: Vec<Value> = status
        .devices
        .iter()
        .map(|view| {
            let device = &view.device;
            json!({
                "device_id": device.device_id,
                "name": device.name,
                "model": device.model,
                "os": device.os,
                "paired_at": device.paired_at,
                "last_seen_at": device.last_seen_at,
                "online": view.online,
                // 公钥指纹不出桥，只说登记了没有（确认时的指纹见 `mobile_safety_key_request`）。
                "safety_allowed": view.safety_allowed,
                "safety_key_registered": view.safety_key_fingerprint.is_some(),
            })
        })
        .collect();
    let online = status.devices.iter().filter(|view| view.online).count();
    json!({
        "available": true,
        BETA_SETTABLE_FIELD: true,
        "enabled": status.enabled,
        "listening": status.listening,
        "online": online,
        "devices": devices,
    })
}

/// 配对码 → 线上形状；`modules` / `short_modules` 由宿主编码（终端没有二维码依赖）。
pub(super) fn pairing_view(code: &MobilePairingCode) -> BridgeResult {
    let matrix = |uri: &str| {
        render_modules(uri).map_err(|_| localized(MOBILE_QR_RENDER, keys::QR_FAILED, &[]))
    };
    let short_modules = code.short_uri.as_deref().map(matrix).transpose()?;
    Ok(json!({
        "uri": code.uri,
        "modules": matrix(&code.uri)?,
        "expires_at": code.expires_at,
        "hosts": code.hosts,
        "port": code.port,
        "relay_url": code.relay_url,
        "short_uri": code.short_uri,
        "short_modules": short_modules,
        "short_min_app": code.short_min_app,
    }))
}

/// [`status_view`] 再挂上当前的中转一项（读账本与中转快照；总闸关着不挂）。
fn status_with_relay(status: &MobileStatus) -> Value {
    let mut view = status_view(status);
    if status.beta_enabled {
        settings::attach_relay(&mut view, settings::current_relay());
    }
    view
}

/// `hello` 的 `mobile` 能力位（形状同 `mobile.status`）。
pub(super) async fn hello() -> Value {
    status_with_relay(&host::status_of().await)
}

pub(super) async fn status() -> BridgeResult {
    Ok(hello().await)
}

pub(super) async fn set_enabled(params: &Value) -> BridgeResult {
    require_available()?;
    let enabled = bool_param(params, PARAM_ENABLED)?;
    let _scope = write_scope(OP_SET_ENABLED).await?;
    let status = host::set_enabled(enabled).await.map_err(host_error)?;
    Ok(status_with_relay(&status))
}

/// 「手机连接（Beta）」总闸：`{enabled}`，回同 `mobile.status`。不看总闸现状（关着时正是要开它）；
/// 要求已登录（没有账号目录就没有账本可写）。落盘与收放监听全在 [`feature::apply_beta`]。
pub(super) async fn beta_set(params: &Value) -> BridgeResult {
    let enabled = bool_param(params, PARAM_ENABLED)?;
    let state = crate::host::app_state();
    if !super::account_gate::session_ready(state).await {
        return Err(localized(codes::NOT_READY, text_keys::NOT_LOGGED_IN, &[]));
    }
    let _scope = write_scope(OP_BETA_SET).await?;
    let status = feature::apply_beta(enabled).await.map_err(host_error)?;
    Ok(status_with_relay(&status))
}

pub(super) async fn pair_start() -> BridgeResult {
    require_available()?;
    let code = host::start_pairing().await.map_err(host_error)?;
    pairing_view(&code)
}

/// 不看总闸：关着时本来就没有码，作废一次也无妨（关闸那一刻正开着二维码的终端要能收起）。
pub(super) async fn pair_cancel() -> BridgeResult {
    host::cancel_pairing().await;
    Ok(json!({}))
}

pub(super) async fn revoke(params: &Value) -> BridgeResult {
    require_available()?;
    let device_id = required_str(params, PARAM_DEVICE_ID)?;
    let _scope = write_scope(OP_DEVICE_REVOKE).await?;
    host::revoke(device_id).await.map_err(host_error)?;
    Ok(json!({}))
}

/// 终端对配对请求的决定：`{request_id, allow}` → `{resolved}`。
/// 判定只在 [`host::decide_pairing`]（与图形版同一个），这里只校验参数。
pub(super) fn pair_decide(params: &Value) -> BridgeResult {
    require_available()?;
    let request_id = required_str(params, PARAM_REQUEST_ID)?;
    let allow = bool_param(params, PARAM_ALLOW)?;
    Ok(json!({ "resolved": host::decide_pairing(request_id, allow) }))
}

/// 有终端连着时广播一份当前状态（没人听就不查宿主）。
async fn notify_status() {
    if !broadcast::has_subscribers() {
        return;
    }
    let view = status_with_relay(&host::status_of().await);
    broadcast::publish(events::MOBILE_STATUS, view);
}

/// 在后台重算并广播一次状态（订阅回调是同步的）。
fn spawn_notify_status() {
    crate::runtime::spawn_background(notify_status());
}

/// 起桥时挂一次：宿主的 `mobile_devices_changed` / `mobile_relay_state` → 桥广播 `mobile_status`；
/// 配对与公钥登记的请求 / 了结 → 同名桥事件（都只发给已认证连接）。
pub(super) fn spawn_forwarders() {
    for host_event in [
        host_events::MOBILE_DEVICES_CHANGED,
        host_events::MOBILE_RELAY_STATE,
    ] {
        host_feed::forward(
            host_event,
            |_| spawn_notify_status(),
            |_| spawn_notify_status(),
        );
    }
    for kind in PairEvent::ALL {
        forward_pair_event(kind);
    }
}

#[cfg(test)]
#[path = "mobile_tests.rs"]
mod tests;
