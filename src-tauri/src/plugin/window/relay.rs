//! 窗口中继（Q459 契约 §2、§3.1、§3.5、§4，第 10 节第 18、20、21 条）。
//!
//! 插件窗口是独立 webview，发送引擎、对话与额度数据都只在主窗口。窗口里的
//! `agent.lite.*`、`agent.trigger`、`account.*` 经这里转给主窗口代发：
//!
//! 1. 窗口壳页 `plugin_window_relay_invoke` → 宿主按调用方 label 查登记表、核实例、
//!    按窗口会话核授权（界面规则 + 授权表），不靠前端；
//! 2. 宿主 `emit_to(main, plugin_window_relay_request)` 后挂起等应答；主窗口经
//!    `plugin_window_relay_main { op: "respond" }` 回结论，宿主清洗后回窗口；
//! 3. 事件：主窗口 `op: "emit"` → 宿主只 `emit_to` 目标窗口（`plugin_window_relay_event`）。
//!
//! 主窗口没装中继、已关、已重载或到时限仍不应答，一律 `PLUGIN_AGENT_LITE_UNAVAILABLE`。
//! 判定规则（时限、方法 → 能力、清洗、投递目标）在 [`super::relay_policy`]。

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex, MutexGuard};

#[cfg(feature = "gui")]
use tauri::{AppHandle, Emitter};
use tokio::sync::oneshot;

use super::chip_drag::relay_hook;
use super::codes;
use super::relay_policy::{
    admit_method, plan_event_targets, relay_timeout, sanitize_outcome, RelayWindow,
    FOCUS_MAIN_ON_SUCCESS_METHODS, RELAY_CAPABILITIES,
};
use super::relay_types::{
    PluginWindowRelayEventPayload, PluginWindowRelayInvokeRequest, PluginWindowRelayMainRequest,
    PluginWindowRelayMainResult, PluginWindowRelayOutcome, PluginWindowRelayRequestPayload,
};
use crate::commands::error::SerializableError;
use crate::commands::window_form::bring_main_to_front;
use crate::ipc::constants::events::{PLUGIN_WINDOW_RELAY_EVENT, PLUGIN_WINDOW_RELAY_REQUEST};
use crate::ipc::constants::windows::{is_plugin_window, MAIN};
use crate::plugin::generated_workspace_protocol::events as wire_events;
use crate::state::AppState;

/// 中继挂起表与主窗口就绪标记（进程级，主窗口只有一个）。
#[derive(Default)]
struct RelayState {
    ready: bool,
    /// 每次 `ready` 加一；只有当前代数的 `offline` 生效。
    epoch: u64,
    pending: HashMap<String, oneshot::Sender<PluginWindowRelayOutcome>>,
}

static STATE: LazyLock<Mutex<RelayState>> = LazyLock::new(Mutex::default);

fn state() -> MutexGuard<'static, RelayState> {
    STATE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 主窗口就绪时登记一条挂起请求；未就绪返回 `None`。
pub(super) fn register(relay_id: &str) -> Option<oneshot::Receiver<PluginWindowRelayOutcome>> {
    let mut guard = state();
    if !guard.ready {
        return None;
    }
    let (sender, receiver) = oneshot::channel();
    guard.pending.insert(relay_id.to_string(), sender);
    Some(receiver)
}

pub(super) fn take(relay_id: &str) -> Option<oneshot::Sender<PluginWindowRelayOutcome>> {
    state().pending.remove(relay_id)
}

/// 应答一条挂起请求；`relay_id` 不存在（已超时、主窗口重载过）返回 `false`。
fn answer(relay_id: &str, outcome: PluginWindowRelayOutcome) -> bool {
    take(relay_id).is_some_and(|sender| sender.send(outcome).is_ok())
}

/// 主窗口装好中继：换新代数。挂起的请求属于重载前的页面，一律丢掉发送端，
/// 等待方随即以「主窗口不可用」结束。
fn mark_ready() -> u64 {
    let mut guard = state();
    guard.ready = true;
    guard.epoch += 1;
    guard.pending.clear();
    guard.epoch
}

/// 主窗口卸下中继；`epoch` 为 `None`（主窗口销毁）时无条件生效。返回当前代数。
fn mark_offline(epoch: Option<u64>) -> u64 {
    let mut guard = state();
    if epoch.is_none_or(|epoch| epoch == guard.epoch) {
        guard.ready = false;
        guard.pending.clear();
    }
    guard.epoch
}

fn current_epoch() -> u64 {
    state().epoch
}

/// 主窗口销毁（`app_lifecycle::run_events`）。
pub(crate) fn on_main_destroyed() {
    mark_offline(None);
}

/// 发起中继的插件窗口（由登记表查出，不来自请求）。
pub(crate) struct RelayCaller {
    pub(crate) plugin_id: String,
    pub(crate) workspace_id: String,
    pub(crate) instance_id: String,
}

pub(super) fn caller_of(
    caller_label: &str,
    instance_id: &str,
) -> Result<RelayCaller, SerializableError> {
    if !is_plugin_window(caller_label) {
        return Err(codes::relay_denied("caller"));
    }
    let entry = super::get(caller_label)
        .filter(|entry| entry.closing.is_none())
        .ok_or_else(|| codes::relay_denied("caller"))?;
    let session = entry
        .session
        .as_ref()
        .ok_or_else(|| codes::relay_denied("caller"))?;
    if session.instance_id != instance_id {
        return Err(codes::relay_denied("surface session"));
    }
    Ok(RelayCaller {
        plugin_id: entry.plugin_id.clone(),
        workspace_id: entry.workspace_id.clone(),
        instance_id: session.instance_id.clone(),
    })
}

/// `plugin_window_relay_invoke`：校验、核授权后转主窗口，等应答回窗口。
pub(crate) async fn invoke(
    app: &AppHandle,
    state: &AppState,
    caller_label: &str,
    request: PluginWindowRelayInvokeRequest,
) -> Result<PluginWindowRelayOutcome, SerializableError> {
    let caller = caller_of(caller_label, &request.instance_id)?;
    let params = request
        .params
        .unwrap_or_else(|| serde_json::Value::Object(serde_json::Map::new()));
    let user_activated = request.user_activated.unwrap_or(false);
    let capability = admit_method(&request.method, &params, user_activated)?;
    let granted = state
        .plugin_workspace
        .window_relay_grants(&caller.instance_id, RELAY_CAPABILITIES)
        .map_err(codes::relay_session_error)?;
    // `None`：不核能力，主窗口按宿主给的 plugin_id 核清单声明（`profile.set_status`）。
    let missing = capability.filter(|wanted| !granted.iter().any(|item| item == wanted));
    if let Some(capability) = missing {
        return Err(codes::relay_denied(capability));
    }
    let (params, drag_end) =
        relay_hook::stamp(app, caller_label, &caller, &request.method, params)?;
    let relay_id = uuid::Uuid::new_v4().simple().to_string();
    let receiver = register(&relay_id).ok_or_else(codes::relay_unavailable)?;
    let payload = PluginWindowRelayRequestPayload {
        relay_id: relay_id.clone(),
        plugin_id: caller.plugin_id,
        workspace_id: caller.workspace_id,
        instance_id: caller.instance_id,
        method: request.method.clone(),
        params,
        granted,
        user_activated,
    };
    if let Err(error) = app.emit_to(MAIN, PLUGIN_WINDOW_RELAY_REQUEST, &payload) {
        take(&relay_id);
        tracing::warn!(%error, "emit plugin_window_relay_request failed");
        return Err(codes::relay_unavailable());
    }
    let outcome = match tokio::time::timeout(relay_timeout(&request.method), receiver).await {
        Ok(Ok(outcome)) => sanitize_outcome(outcome),
        // 发送端被丢（主窗口重载 / 卸下 / 销毁）或到时限；迟到的应答在 `answer` 落空丢弃。
        _ => {
            take(&relay_id);
            return Err(codes::relay_unavailable());
        }
    };
    if outcome.ok && FOCUS_MAIN_ON_SUCCESS_METHODS.contains(&request.method.as_str()) {
        bring_main_to_front(app);
    }
    relay_hook::focus_main_after_drop(app, drag_end, &outcome);
    Ok(outcome)
}

fn open_relay_windows() -> Vec<RelayWindow> {
    super::snapshot()
        .into_iter()
        .filter(|entry| entry.closing.is_none())
        .filter_map(|entry| {
            let session = entry.session?;
            Some(RelayWindow {
                label: entry.label,
                instance_id: session.instance_id,
            })
        })
        .collect()
}

/// 事件回推；返回是否投递到了至少一个窗口（窗口已关、没有授权就丢）。
fn emit_event(
    app: &AppHandle,
    state: &AppState,
    event: &str,
    instance_id: Option<&str>,
    payload: Option<serde_json::Value>,
) -> Result<bool, SerializableError> {
    let targets = plan_event_targets(event, instance_id, &open_relay_windows(), |id, caps| {
        state
            .plugin_workspace
            .window_relay_grants(id, caps)
            .is_ok_and(|granted| !granted.is_empty())
    })?;
    // `account.changed` 的载荷恒为 `{}`（契约 §4.2），不转主窗口给的内容。
    let payload = if event == wire_events::ACCOUNT_CHANGED {
        serde_json::Value::Object(serde_json::Map::new())
    } else {
        payload.unwrap_or(serde_json::Value::Null)
    };
    let mut delivered = false;
    for target in targets {
        let body = PluginWindowRelayEventPayload {
            instance_id: target.instance_id,
            event: event.to_string(),
            payload: payload.clone(),
        };
        match app.emit_to(target.label.as_str(), PLUGIN_WINDOW_RELAY_EVENT, &body) {
            Ok(()) => delivered = true,
            Err(error) => tracing::warn!(%error, "emit plugin_window_relay_event failed"),
        }
    }
    Ok(delivered)
}

/// `plugin_window_relay_main`：主窗口这一端的就绪、卸下、应答与事件回推。只许 `main` 调。
pub(crate) fn main_op(
    app: &AppHandle,
    state: &AppState,
    caller_label: &str,
    request: PluginWindowRelayMainRequest,
) -> Result<PluginWindowRelayMainResult, SerializableError> {
    if caller_label != MAIN {
        return Err(codes::relay_denied("caller"));
    }
    let (delivered, epoch) = match request {
        PluginWindowRelayMainRequest::Ready => (false, mark_ready()),
        PluginWindowRelayMainRequest::Offline { epoch } => (false, mark_offline(Some(epoch))),
        PluginWindowRelayMainRequest::Respond { relay_id, outcome } => {
            (answer(&relay_id, outcome), current_epoch())
        }
        PluginWindowRelayMainRequest::Emit {
            event,
            instance_id,
            payload,
        } => {
            let delivered = emit_event(app, state, &event, instance_id.as_deref(), payload)?;
            (delivered, current_epoch())
        }
    };
    Ok(PluginWindowRelayMainResult { delivered, epoch })
}

#[cfg(test)]
#[path = "relay_tests.rs"]
mod tests;
