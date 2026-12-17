//! W4 窗口间通信：同一插件的 surface（侧栏面板、整页、顶栏、各插件窗口）互发消息。
//!
//! 设计见 `docs/mode/插件窗口能力方案.md`「W4 设计」。要点：
//! - 插件 id 由宿主裁定：插件窗口按调用方 label 查登记表，工作区窗口按 surface 会话反查；
//!   请求里没有 `plugin_id` 字段，插件无从伪造，也就发不到别的插件。
//! - 发送方身份 `from` 由宿主填写：插件窗口固定为 `window` + 自己的 handle。
//! - 只用 `emit_to` 投递给宿主工作区窗口与**同插件**的插件窗口，不全局广播；
//!   发送方自己的窗口不投递（同一 webview 内的其他 surface 由发送方前端在本地投递）。
//! - 消息体 ≤ [`MAX_MESSAGE_BYTES`]；每插件每 [`RATE_WINDOW`] 最多 [`MAX_MESSAGES_PER_PLUGIN`] 条。
//! - 目标窗口不存在 / 已关闭 / 不属于本插件：静默丢弃（不暴露别的插件的窗口是否存在）。

use std::collections::{HashMap, VecDeque};
use std::sync::{LazyLock, Mutex, MutexGuard};
use std::time::{Duration, Instant};

#[cfg(feature = "gui")]
use tauri::{AppHandle, Emitter, Manager};

use super::codes;
use super::messaging_types::{
    PluginMessageSurfaceKind, PluginSurfaceMessagePayload, PluginSurfaceMessageSender,
    PluginSurfaceMessageTarget, PluginSurfacePostMessageRequest, PluginSurfacePostMessageResult,
};
use crate::commands::error::SerializableError;
use crate::ipc::constants::events::PLUGIN_SURFACE_MESSAGE;
use crate::ipc::constants::windows::{is_plugin_window, is_workspace_window};
use crate::state::AppState;

/// 单条消息 `data` 序列化为 JSON 后的字节上限。
pub(crate) const MAX_MESSAGE_BYTES: usize = 64 * 1024;
/// 限频窗口长度。
pub(crate) const RATE_WINDOW: Duration = Duration::from_secs(1);
/// 每个插件（所有 surface 合计）在 [`RATE_WINDOW`] 内最多发送的消息数。
pub(crate) const MAX_MESSAGES_PER_PLUGIN: usize = 60;

static RATES: LazyLock<Mutex<HashMap<String, VecDeque<Instant>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn rates() -> MutexGuard<'static, HashMap<String, VecDeque<Instant>>> {
    RATES
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 调用方窗口的已知事实（由宿主登记表 / 会话表查出，不来自请求）。
#[derive(Debug, Clone)]
enum Caller {
    /// 插件独立窗口：登记表里的插件、handle 与当前 iframe 实例。
    PluginWindow {
        plugin_id: String,
        handle: String,
        instance_id: String,
    },
    /// 宿主工作区窗口（main / workspace-*）：按请求的 `instance_id` 反查到的会话插件。
    HostWindow { session_plugin_id: Option<String> },
    /// 其它窗口（浏览器标签、登录窗等）一律拒绝。
    Other,
}

/// 裁定插件 id 与发送方身份。插件窗口忽略请求里的 `sender_kind`。
fn resolve_sender(
    caller: Caller,
    request: &PluginSurfacePostMessageRequest,
) -> Result<(String, PluginSurfaceMessageSender), SerializableError> {
    match caller {
        Caller::PluginWindow {
            plugin_id,
            handle,
            instance_id,
        } => {
            if request.instance_id != instance_id {
                return Err(codes::permission_denied("surface session"));
            }
            let from = PluginSurfaceMessageSender {
                surface_kind: PluginMessageSurfaceKind::Window,
                window_handle: Some(handle),
            };
            Ok((plugin_id, from))
        }
        Caller::HostWindow { session_plugin_id } => {
            let plugin_id =
                session_plugin_id.ok_or_else(|| codes::permission_denied("surface session"))?;
            if request.sender_kind == PluginMessageSurfaceKind::Window {
                return Err(codes::message_invalid("sender is not a plugin window"));
            }
            let from = PluginSurfaceMessageSender {
                surface_kind: request.sender_kind,
                window_handle: None,
            };
            Ok((plugin_id, from))
        }
        Caller::Other => Err(codes::permission_denied("caller")),
    }
}

/// `window_handle` 只能与 `target = window` 搭配。
fn validate_target(request: &PluginSurfacePostMessageRequest) -> Result<(), SerializableError> {
    if request.window_handle.is_some() && request.target != PluginSurfaceMessageTarget::Window {
        return Err(codes::message_invalid(
            "window_handle requires target window",
        ));
    }
    Ok(())
}

/// 消息体大小（JSON 字节）与上限核对。
fn check_size(data: &serde_json::Value) -> Result<(), SerializableError> {
    let size = serde_json::to_vec(data)
        .map_err(|_| codes::message_invalid("data is not JSON"))?
        .len();
    if size > MAX_MESSAGE_BYTES {
        return Err(codes::message_too_large(size, MAX_MESSAGE_BYTES));
    }
    Ok(())
}

/// 滑动窗口限频（纯函数）：放行时记一次。
fn admit(history: &mut VecDeque<Instant>, now: Instant) -> bool {
    while history
        .front()
        .is_some_and(|at| now.saturating_duration_since(*at) >= RATE_WINDOW)
    {
        history.pop_front();
    }
    if history.len() >= MAX_MESSAGES_PER_PLUGIN {
        return false;
    }
    history.push_back(now);
    true
}

/// 记录按插件 id 保存，条目数以已安装插件数为界，不需要清理。
fn admit_plugin(plugin_id: &str) -> bool {
    let now = Instant::now();
    admit(rates().entry(plugin_id.to_string()).or_default(), now)
}

/// 一个打开中的插件窗口（投递候选）。
#[derive(Debug, Clone)]
struct RouteCandidate {
    label: String,
    handle: String,
    plugin_id: String,
}

/// 计算要 `emit_to` 的窗口 label（纯函数）。
///
/// - 带 `window_handle`：只投给本插件的那一个窗口；找不到即空（静默丢弃）。
/// - 目标可能在宿主窗口：投给全部宿主工作区窗口（接收端前端再按插件与种类过滤）。
/// - 目标可能在插件窗口：只投给**同插件**的插件窗口。
/// - 发送方自己的窗口一律不投。
fn plan_labels(
    plugin_id: &str,
    target: PluginSurfaceMessageTarget,
    window_handle: Option<&str>,
    caller_label: &str,
    host_labels: &[String],
    plugin_windows: &[RouteCandidate],
) -> Vec<String> {
    let own_plugin = plugin_windows
        .iter()
        .filter(|item| item.plugin_id == plugin_id && item.label != caller_label);
    if let Some(handle) = window_handle {
        return own_plugin
            .filter(|item| item.handle == handle)
            .map(|item| item.label.clone())
            .collect();
    }
    let mut labels = Vec::new();
    if target.reaches_host_windows() {
        labels.extend(
            host_labels
                .iter()
                .filter(|label| label.as_str() != caller_label)
                .cloned(),
        );
    }
    if target.reaches_plugin_windows() {
        labels.extend(own_plugin.map(|item| item.label.clone()));
    }
    labels
}

fn caller_of(state: &AppState, caller_label: &str, instance_id: &str) -> Caller {
    if is_plugin_window(caller_label) {
        // 网页窗口没有壳页与会话，不参与窗口间通信。
        return match super::get(caller_label) {
            Some(entry) => match entry.session {
                Some(session) => Caller::PluginWindow {
                    plugin_id: entry.plugin_id,
                    handle: entry.handle,
                    instance_id: session.instance_id,
                },
                None => Caller::Other,
            },
            None => Caller::Other,
        };
    }
    if is_workspace_window(caller_label) {
        return Caller::HostWindow {
            session_plugin_id: state.plugin_workspace.session_plugin_id(instance_id).ok(),
        };
    }
    Caller::Other
}

/// `plugin_surface_post_message`：校验、限频后转发给同插件的其他窗口。
///
/// 返回宿主裁定的发送方身份，发送方前端用它给同一 webview 内的其他 surface 本地投递。
pub(crate) fn post_message(
    app: &AppHandle,
    state: &AppState,
    caller_label: &str,
    request: PluginSurfacePostMessageRequest,
) -> Result<PluginSurfacePostMessageResult, SerializableError> {
    validate_target(&request)?;
    let caller = caller_of(state, caller_label, &request.instance_id);
    let (plugin_id, from) = resolve_sender(caller, &request)?;
    check_size(&request.data)?;
    if !admit_plugin(&plugin_id) {
        return Err(codes::message_rate_limited());
    }
    let host_labels: Vec<String> = app
        .windows()
        .into_keys()
        .filter(|label| is_workspace_window(label))
        .collect();
    let plugin_windows: Vec<RouteCandidate> = super::snapshot()
        .into_iter()
        .filter(|entry| entry.closing.is_none() && entry.session.is_some())
        .map(|entry| RouteCandidate {
            label: entry.label,
            handle: entry.handle,
            plugin_id: entry.plugin_id,
        })
        .collect();
    let labels = plan_labels(
        &plugin_id,
        request.target,
        request.window_handle.as_deref(),
        caller_label,
        &host_labels,
        &plugin_windows,
    );
    let payload = PluginSurfaceMessagePayload {
        plugin_id,
        target: request.target,
        from: from.clone(),
        data: request.data,
    };
    for label in labels {
        if let Err(error) = app.emit_to(label.as_str(), PLUGIN_SURFACE_MESSAGE, &payload) {
            tracing::warn!(%error, "emit plugin_surface_message failed");
        }
    }
    Ok(PluginSurfacePostMessageResult { from })
}

#[cfg(test)]
#[path = "messaging_tests.rs"]
mod tests;
