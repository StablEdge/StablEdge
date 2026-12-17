//! 窗口中继（[`crate::plugin::window::relay`]）里 `chat.chip_drag` 的挂钩：转主窗口前打戳、
//! end 插入成功后把主窗口拉到前台，以及宿主确认松手后代发给主窗口的落点。
//! `relay.rs` 只留各一行调用，拖拽相关的判断都在这里。

use serde_json::Value;
#[cfg(feature = "gui")]
use tauri::{AppHandle, Emitter};

use super::{flow, focuses_main, is_drag_end, CHAT_CHIP_DRAG_METHOD};
use crate::commands::error::SerializableError;
use crate::commands::window_form::bring_main_to_front;
use crate::ipc::constants::events::PLUGIN_WINDOW_RELAY_REQUEST;
use crate::ipc::constants::windows::MAIN;
use crate::plugin::window::codes;
use crate::plugin::window::relay::{caller_of, register, take, RelayCaller};
use crate::plugin::window::relay_policy::{relay_timeout, sanitize_outcome};
use crate::plugin::window::relay_types::PluginWindowRelayOutcome;
use crate::plugin::window::relay_types::PluginWindowRelayRequestPayload;

/// 中继打戳：`chat.chip_drag` 开 / 结宿主拖拽会话，插件报的坐标换成宿主读系统光标算出的落点
/// （[`flow::stamp_relay`]），其余方法原样返回。另回这一条是不是拖拽的 end（参数移交前判定）。
pub(crate) fn stamp(
    app: &AppHandle,
    caller_label: &str,
    caller: &RelayCaller,
    method: &str,
    params: Value,
) -> Result<(Value, bool), SerializableError> {
    let drag_end = is_drag_end(method, &params);
    let params = flow::stamp_relay(
        app,
        caller_label,
        &caller.instance_id,
        &caller.plugin_id,
        method,
        params,
    )?;
    Ok((params, drag_end))
}

/// 拖拽只在 end 插入成功时拉主窗口（[`focuses_main`]）；start 拉会在拖拽中途盖住插件窗口。
pub(crate) fn focus_main_after_drop(
    app: &AppHandle,
    drag_end: bool,
    outcome: &PluginWindowRelayOutcome,
) {
    if focuses_main(drag_end, outcome) {
        bring_main_to_front(app);
    }
}

/// 宿主代发的拖拽落点（[`super::shell::signal`] 的 Release）：宿主已结束会话、确认真松手、
/// 读好主窗口内的落点，以 `chat.chip_drag` end 交主窗口并等应答。不再过入口校验与打戳（会话已由
/// 宿主结束）；插入成功同样把主窗口拉到前台。
pub(crate) async fn deliver_chip_drop(
    app: &AppHandle,
    caller_label: &str,
    instance_id: &str,
    params: Value,
) -> Result<PluginWindowRelayOutcome, SerializableError> {
    let caller = caller_of(caller_label, instance_id)?;
    let method = CHAT_CHIP_DRAG_METHOD;
    let relay_id = uuid::Uuid::new_v4().simple().to_string();
    let receiver = register(&relay_id).ok_or_else(codes::relay_unavailable)?;
    let payload = PluginWindowRelayRequestPayload {
        relay_id: relay_id.clone(),
        plugin_id: caller.plugin_id,
        workspace_id: caller.workspace_id,
        instance_id: caller.instance_id,
        method: method.to_string(),
        params,
        granted: Vec::new(),
        user_activated: false,
    };
    if let Err(error) = app.emit_to(MAIN, PLUGIN_WINDOW_RELAY_REQUEST, &payload) {
        take(&relay_id);
        tracing::warn!(%error, "emit chip drop relay request failed");
        return Err(codes::relay_unavailable());
    }
    let outcome = match tokio::time::timeout(relay_timeout(method), receiver).await {
        Ok(Ok(outcome)) => sanitize_outcome(outcome),
        _ => {
            take(&relay_id);
            return Err(codes::relay_unavailable());
        }
    };
    focus_main_after_drop(app, true, &outcome);
    Ok(outcome)
}
