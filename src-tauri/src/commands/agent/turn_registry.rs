//! 发流入口把本轮状态登记进宿主 turn 表（`security::approval_ticket::turns`），供安装判定读取。
//!
//! 从 `stream.rs` / `headless.rs` 拆出：两处都已在行数上限附近，各只改一行调用。登记挂在
//! [`TurnEndNotice`] 上，单飞登记成功之后才创建，所以 `ThreadBusy` 早退不会覆盖正在跑的那一轮。
//! 状态只取宿主已经算好的值（`prepare_turn_request` 覆盖过的安全开关、渠道权限档），
//! sidecar 随后自报的同名字段不参与安装判定。

use super::headless::HeadlessTurn;
use super::request::{PluginBindingKind, PluginBindingRequest, SendMessageRequest};
use super::stream_turn_end::TurnEndNotice;
use crate::plugin_worker::control::agent_event::spawn_turn_started;
use crate::security::approval_ticket::turns::{self, TurnGuard, TurnRecord, TurnSource};
use crate::state::AppState;

/// 本轮的安全确认开关：对话有覆盖用覆盖，否则用宿主缓存的全局值；缓存还没读到全局值时为 `None`。
fn effective_safety(state: &AppState, turn_override: Option<bool>) -> Option<bool> {
    turn_override.or_else(|| {
        crate::thread_safety::with_cache(state, |cache| {
            cache.global_level.map(|level| level.enabled())
        })
    })
}

/// 桌面一轮的 turn 记录（`prepare_turn_request` 之后，安全开关已由宿主覆盖）。
pub(super) fn desktop_record(request: &SendMessageRequest, safety: Option<bool>) -> TurnRecord {
    let turn_id = request
        .assistant_turn_id
        .as_deref()
        .unwrap_or(&request.stream_id);
    let unattended = request.unattended.unwrap_or(false);
    let source = if unattended {
        TurnSource::TaskNode
    } else {
        TurnSource::Desktop
    };
    let mut record = TurnRecord::new(&request.thread_id, turn_id, source);
    record.unattended = unattended;
    record.unattended_profile = request.unattended_profile.clone();
    record.allowed_tools = request.allowed_tools.clone().unwrap_or_default();
    record.safety_enabled = safety;
    record
}

/// 渠道一轮：恒为无人值守，权限档取渠道账号配置，不带白名单。渠道轮次没有
/// `assistant_turn_id`，turn 即 `stream_id`（与 sidecar 提交时带的 turn 一致）。
pub(super) fn headless_record(turn: &HeadlessTurn<'_>, safety: Option<bool>) -> TurnRecord {
    let mut record = TurnRecord::new(turn.thread_id, turn.stream_id, TurnSource::ChannelHeadless);
    record.unattended = true;
    record.unattended_profile = Some(turn.permission.profile().to_owned());
    record.safety_enabled = safety;
    record
}

fn begin(record: TurnRecord) -> TurnGuard {
    turns::global().begin(record)
}

/// 本轮带了界面绑定的插件，同一插件只列一次。
///
/// 只算界面绑定：有界面、Worker、Skill 的插件在面板没开时，桌面端每条对话的每一轮都带后台
/// 绑定；若也推，获授 `agent.events` 的 Worker 就能拿到用户所有对话的 id 和活动时间。
pub(super) fn turn_start_plugins(bindings: &[PluginBindingRequest]) -> Vec<String> {
    let mut plugins: Vec<String> = Vec::new();
    for binding in bindings {
        if binding.kind == PluginBindingKind::Surface && !plugins.contains(&binding.plugin_id) {
            plugins.push(binding.plugin_id.clone());
        }
    }
    plugins
}

/// 单飞登记成功、这一轮确实发出时给绑定的插件推 `turn_started`（7c-3，异步、不阻塞）。
fn announce_turn_start(
    state: &AppState,
    thread_id: &str,
    stream_id: &str,
    bindings: &[PluginBindingRequest],
) {
    let plugins = turn_start_plugins(bindings);
    spawn_turn_started(state.worker_broker.clone(), thread_id, stream_id, plugins);
}

/// `agent_send_message`：轮次结束通知 + 宿主 turn 登记。定时轮在此转 running（单飞登记已成，
/// 这一轮确实发出）。
pub(super) async fn desktop_turn_end(
    state: &AppState,
    request: &SendMessageRequest,
) -> TurnEndNotice {
    super::schedule_turn::mark_running(state, request).await;
    let safety = effective_safety(state, request.safety_confirmation);
    let notice = TurnEndNotice::new(
        state.worker_broker.clone(),
        &request.thread_id,
        &request.stream_id,
    );
    let notice = notice.with_agent_browser(state.agent_browser.clone());
    let bindings = request.plugin_bindings.as_deref().unwrap_or_default();
    announce_turn_start(state, &request.thread_id, &request.stream_id, bindings);
    notice.with_turn(begin(desktop_record(request, safety)))
}

/// `run_headless_turn`：轮次结束通知 + 宿主 turn 登记。`safety` 是 `headless_safety` 的结果。
pub(super) fn headless_turn_end(
    state: &AppState,
    turn: &HeadlessTurn<'_>,
    safety: Option<bool>,
) -> TurnEndNotice {
    let notice = TurnEndNotice::new(state.worker_broker.clone(), turn.thread_id, turn.stream_id);
    let notice = notice.with_agent_browser(state.agent_browser.clone());
    // 渠道轮次读不到对话覆盖时同样回落全局缓存（缓存还没读到全局值时保持未知）。
    let safety = effective_safety(state, safety);
    announce_turn_start(state, turn.thread_id, turn.stream_id, &turn.plugin_bindings);
    notice.with_turn(begin(headless_record(turn, safety)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::channel::config::RemotePermission;

    fn headless(permission: RemotePermission) -> HeadlessTurn<'static> {
        HeadlessTurn {
            thread_id: "channel-1",
            stream_id: "stream-1",
            message: "",
            system_origin: None,
            history: Vec::new(),
            cache_epoch: 1,
            model_key: None,
            permission,
            images: Vec::new(),
            plugin_bindings: Vec::new(),
        }
    }

    fn binding(plugin_id: &str, kind: PluginBindingKind) -> PluginBindingRequest {
        serde_json::from_value(serde_json::json!({
            "kind": kind,
            "instance_id": format!("{plugin_id}-instance"),
            "plugin_id": plugin_id,
            "plugin_version": "1.0.0",
            "skill_name": format!("plugin.{plugin_id}"),
        }))
        .unwrap()
    }

    #[test]
    fn turn_start_lists_each_surface_bound_plugin_once_and_skips_background_only() {
        let bindings = [
            binding("com.example.a", PluginBindingKind::Activation),
            binding("com.example.b", PluginBindingKind::Activation),
            binding("com.example.a", PluginBindingKind::Surface),
            binding("com.example.a", PluginBindingKind::Surface),
            binding("com.example.c", PluginBindingKind::Surface),
        ];
        assert_eq!(
            turn_start_plugins(&bindings),
            ["com.example.a".to_owned(), "com.example.c".to_owned()]
        );
        let background_only = [binding("com.example.b", PluginBindingKind::Activation)];
        assert!(turn_start_plugins(&background_only).is_empty());
        assert!(turn_start_plugins(&[]).is_empty());
    }

    #[test]
    fn headless_record_is_unattended_with_channel_profile() {
        let record = headless_record(&headless(RemotePermission::WorkspaceWrite), Some(false));
        assert!(record.unattended);
        assert_eq!(record.turn_id, "stream-1");
        assert_eq!(
            record.unattended_profile.as_deref(),
            Some("workspace-write")
        );
        assert!(record.allowed_tools.is_empty());
        assert_eq!(record.source, TurnSource::ChannelHeadless);
    }
}
