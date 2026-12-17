//! 窗口中继的线上类型（Q459 契约 §2：独立窗口、悬浮窗里的 `agent.lite.*`、`agent.trigger`、
//! `account.*` 由宿主转主窗口代发）。
//!
//! 窗口与插件身份（`plugin_id`、`workspace_id`、`granted`）一律由宿主按调用方 label 与会话填写，
//! 请求里不收这些字段，插件无从伪造。

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

/// `plugin_window_relay_invoke`：窗口壳页代 iframe 里的插件发一条中继请求。
///
/// - `instance_id`：壳页从已核对 nonce 的会话里取，宿主再与窗口登记表比对；
/// - `user_activated`：壳页按 `window.open` 同一判法核出的用户手势（`agent.lite.reveal` 要求）。
#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginWindowRelayInvokeRequest {
    pub instance_id: String,
    pub method: String,
    #[serde(default)]
    #[specta(optional)]
    pub params: Option<serde_json::Value>,
    #[serde(default)]
    #[specta(optional)]
    pub user_activated: Option<bool>,
}

/// 方法报错。`details` 只留契约第 10 节第 5 条的三个字段，值须是代码式短字符串。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
pub struct PluginWindowRelayError {
    pub code: String,
    pub message: String,
    #[serde(default)]
    pub retryable: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub details: Option<BTreeMap<String, String>>,
}

/// 一次中继的结论：`ok = true` 带 `result`，否则带 `error`，原样回给窗口里的插件。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, PartialEq)]
pub struct PluginWindowRelayOutcome {
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub result: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub error: Option<PluginWindowRelayError>,
}

/// `plugin_window_relay_main`：主窗口这一端的四种操作（只许 `main` 调）。
#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum PluginWindowRelayMainRequest {
    /// 主窗口装好中继：换一个新代数，此前挂起的请求全部以「主窗口不可用」结束
    /// （主窗口重载过）。返回的 `epoch` 供之后的 `offline` 使用。
    Ready,
    /// 主窗口卸下中继（登出、页面卸载）：只在 `epoch` 仍是当前代数时生效，挂起的请求同样结束，
    /// 之后的请求立即拒绝。迟到的旧代数 `offline` 不会把新装好的中继卸掉。
    Offline { epoch: u64 },
    /// 应答一条请求。`relay_id` 已作废（等满时限、主窗口重载过）时返回 `delivered: false`，
    /// 窗口已被告知失败：应答若是一轮已发出，主窗口必须把这一轮停掉（契约第 23 条）。
    Respond {
        relay_id: String,
        outcome: PluginWindowRelayOutcome,
    },
    /// 事件回推：只许 `agent.lite.run`（必带 `instance_id`）和 `account.changed`（不带）。
    Emit {
        event: String,
        #[serde(default)]
        #[specta(optional)]
        instance_id: Option<String>,
        #[serde(default)]
        #[specta(optional)]
        payload: Option<serde_json::Value>,
    },
}

/// 宿主事件 `plugin_window_relay_request` 的 payload：只 `emit_to` 主窗口。
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct PluginWindowRelayRequestPayload {
    pub relay_id: String,
    pub plugin_id: String,
    pub workspace_id: String,
    /// 发起窗口的 surface 实例；主窗口以它作为这一轮的来源实例。
    pub instance_id: String,
    pub method: String,
    pub params: serde_json::Value,
    /// 宿主按窗口会话核出的中继权限（授权表 + 界面规则），主窗口据此放行 `account.*` 投影。
    pub granted: Vec<String>,
    pub user_activated: bool,
}

/// 宿主事件 `plugin_window_relay_event` 的 payload：只 `emit_to` 目标插件窗口。
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct PluginWindowRelayEventPayload {
    pub instance_id: String,
    pub event: String,
    pub payload: serde_json::Value,
}

/// `plugin_window_relay_main` 的返回。
///
/// - `delivered`：`emit` 时是否投递到了至少一个窗口；`respond` 时是否对上了挂起请求；其余为 `false`。
/// - `epoch`：当前就绪代数。
#[derive(Debug, Clone, Serialize, specta::Type, PartialEq, Eq)]
pub struct PluginWindowRelayMainResult {
    pub delivered: bool,
    pub epoch: u64,
}
