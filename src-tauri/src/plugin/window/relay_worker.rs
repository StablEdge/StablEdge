//! `worker.lifecycle_changed`（插件平台 #10b）投给插件窗口：宿主自己发（经窗口中继事件
//! `plugin_window_relay_event`），不绕主窗口。只投给同插件、壳页会话还在、没在关闭的窗口；
//! 是插件自己 Worker 的状态，不另要授权。主窗口里的界面实例由前端转发（`plugin-workspace`）。

#[cfg(feature = "gui")]
use tauri::Emitter;

#[cfg(feature = "gui")]
use super::relay_types::PluginWindowRelayEventPayload;
#[cfg(feature = "gui")]
use crate::ipc::constants::events::PLUGIN_WINDOW_RELAY_EVENT;
#[cfg(feature = "gui")]
use crate::plugin::generated_workspace_protocol::events as wire_events;
use crate::plugin_worker::lifecycle_notify::WorkerLifecycleChange;
use crate::plugin_worker::progress::WorkerProgress;

/// 一个打开中的窗口在投递时要看的几项。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct WorkerEventWindow {
    pub plugin_id: String,
    pub label: String,
    /// 壳页会话的实例；网页窗口没有壳页，为 `None`。
    pub instance_id: Option<String>,
    pub closing: bool,
}

/// 投递目标：`(label, instance_id)`。
pub(super) fn targets(windows: &[WorkerEventWindow], plugin_id: &str) -> Vec<(String, String)> {
    windows
        .iter()
        .filter(|window| window.plugin_id == plugin_id && !window.closing)
        .filter_map(|window| Some((window.label.clone(), window.instance_id.clone()?)))
        .collect()
}

fn open_windows() -> Vec<WorkerEventWindow> {
    super::snapshot()
        .into_iter()
        .map(|entry| WorkerEventWindow {
            plugin_id: entry.plugin_id,
            label: entry.label,
            instance_id: entry.session.map(|session| session.instance_id),
            closing: entry.closing.is_some(),
        })
        .collect()
}

/// 纯终端宿主没有插件窗口：不投。
#[cfg(not(feature = "gui"))]
pub(crate) fn forward(_: &WorkerLifecycleChange) {}

/// 把一次（已合并的）状态变化投给同插件的插件窗口。
#[cfg(feature = "gui")]
pub(crate) fn forward(change: &WorkerLifecycleChange) {
    let Some(app) = super::app_handle() else {
        return;
    };
    let payload = change.bridge_payload();
    for (label, instance_id) in targets(&open_windows(), &change.plugin_id) {
        let body = PluginWindowRelayEventPayload {
            instance_id,
            event: wire_events::WORKER_LIFECYCLE_CHANGED.to_owned(),
            payload: payload.clone(),
        };
        if let Err(error) = app.emit_to(label.as_str(), PLUGIN_WINDOW_RELAY_EVENT, &body) {
            tracing::warn!(%error, "emit worker lifecycle to plugin window failed");
        }
    }
}

/// 进度只投 `instance_id` 匹配的那一个窗口会话（同一插件的其它窗口不收）。
pub(super) fn progress_target(
    windows: &[WorkerEventWindow],
    plugin_id: &str,
    instance_id: &str,
) -> Option<String> {
    windows
        .iter()
        .find(|window| {
            window.plugin_id == plugin_id
                && !window.closing
                && window.instance_id.as_deref() == Some(instance_id)
        })
        .map(|window| window.label.clone())
}

/// 纯终端宿主没有插件窗口：不投。
#[cfg(not(feature = "gui"))]
pub(crate) fn forward_progress(_: &WorkerProgress) {}

/// 把一条进度投给发起调用的那个插件窗口会话；窗口不在或已换会话就丢弃（不补发）。
#[cfg(feature = "gui")]
pub(crate) fn forward_progress(progress: &WorkerProgress) {
    let Some(app) = super::app_handle() else {
        return;
    };
    let Some(label) = progress_target(&open_windows(), &progress.plugin_id, &progress.instance_id)
    else {
        return;
    };
    let body = PluginWindowRelayEventPayload {
        instance_id: progress.instance_id.clone(),
        event: wire_events::WORKER_PROGRESS.to_owned(),
        payload: progress.bridge_payload(),
    };
    if let Err(error) = app.emit_to(label.as_str(), PLUGIN_WINDOW_RELAY_EVENT, &body) {
        tracing::warn!(%error, "emit worker progress to plugin window failed");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn window(
        plugin_id: &str,
        label: &str,
        instance: Option<&str>,
        closing: bool,
    ) -> WorkerEventWindow {
        WorkerEventWindow {
            plugin_id: plugin_id.into(),
            label: label.into(),
            instance_id: instance.map(Into::into),
            closing,
        }
    }

    #[test]
    fn only_open_shell_windows_of_the_same_plugin_get_it() {
        let windows = [
            window("com.a", "plugin-window-1", Some("inst-1"), false),
            window("com.a", "plugin-window-2", Some("inst-2"), true),
            window("com.a", "plugin-window-3", None, false),
            window("com.b", "plugin-window-4", Some("inst-4"), false),
        ];
        assert_eq!(
            targets(&windows, "com.a"),
            vec![("plugin-window-1".to_owned(), "inst-1".to_owned())]
        );
        assert!(targets(&windows, "com.c").is_empty());
    }

    #[test]
    fn progress_goes_only_to_the_matching_window_session() {
        let windows = [
            window("com.a", "plugin-window-1", Some("inst-1"), false),
            window("com.a", "plugin-window-2", Some("inst-2"), false),
            window("com.a", "plugin-window-3", Some("inst-3"), true),
            window("com.b", "plugin-window-4", Some("inst-1"), false),
            window("com.a", "plugin-window-5", None, false),
        ];
        assert_eq!(
            progress_target(&windows, "com.a", "inst-2"),
            Some("plugin-window-2".to_owned())
        );
        // 同 instance 但插件不同、正在关闭、没有壳页会话的都不算。
        assert_eq!(
            progress_target(&windows, "com.a", "inst-1"),
            Some("plugin-window-1".to_owned())
        );
        assert_eq!(progress_target(&windows, "com.a", "inst-3"), None);
        assert_eq!(progress_target(&windows, "com.c", "inst-1"), None);
    }
}
