//! 调用方鉴权：按宿主给的窗口 label 查登记表，再核窗口会话的 `instance_id`。
//! 请求里的 `instance_id` 只用来和登记表比对，身份（`plugin_id`）一律取自登记表。

use crate::commands::error::SerializableError;
use crate::ipc::constants::windows::is_plugin_window;
use crate::plugin::window::codes;

/// 判定所需的登记表字段（纯数据，便于单测）。
#[derive(Debug, Clone, Copy)]
pub(crate) struct CallerView<'a> {
    pub closing: bool,
    pub plugin_id: &'a str,
    /// 壳页会话的实例；网页窗口没有壳页，为 `None`。
    pub session_instance: Option<&'a str>,
}

/// 通过返回调用方插件 id。
pub(crate) fn authorize(
    label: &str,
    view: Option<CallerView<'_>>,
    instance_id: &str,
) -> Result<String, SerializableError> {
    if !is_plugin_window(label) {
        return Err(codes::relay_denied("caller"));
    }
    let view = view
        .filter(|view| !view.closing)
        .ok_or_else(|| codes::relay_denied("caller"))?;
    let session = view
        .session_instance
        .ok_or_else(|| codes::relay_denied("caller"))?;
    if session != instance_id {
        return Err(codes::relay_denied("surface session"));
    }
    Ok(view.plugin_id.to_string())
}

/// 按 label 查当前登记表后鉴权。
pub(crate) fn caller_plugin(label: &str, instance_id: &str) -> Result<String, SerializableError> {
    let entry = crate::plugin::window::get(label);
    let view = entry.as_ref().map(|entry| CallerView {
        closing: entry.closing.is_some(),
        plugin_id: &entry.plugin_id,
        session_instance: entry
            .session
            .as_ref()
            .map(|session| session.instance_id.as_str()),
    });
    authorize(label, view, instance_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ipc::constants::windows::{MAIN, PLUGIN_WINDOW_PREFIX};
    use crate::plugin::generated_workspace_protocol::errors as wire;

    fn label() -> String {
        format!("{PLUGIN_WINDOW_PREFIX}1-1")
    }

    fn view(closing: bool, session: Option<&str>) -> Option<CallerView<'_>> {
        Some(CallerView {
            closing,
            plugin_id: "acme.notes",
            session_instance: session,
        })
    }

    #[test]
    fn open_plugin_window_with_matching_session_passes() {
        let plugin = authorize(&label(), view(false, Some("inst-1")), "inst-1").unwrap();
        assert_eq!(plugin, "acme.notes");
    }

    #[test]
    fn non_plugin_window_callers_are_denied() {
        let error = authorize(MAIN, view(false, Some("inst-1")), "inst-1").unwrap_err();
        assert_eq!(error.code, wire::PLUGIN_WORKSPACE_PERMISSION_DENIED);
    }

    #[test]
    fn unknown_closing_or_web_windows_are_denied() {
        for candidate in [None, view(true, Some("inst-1")), view(false, None)] {
            let error = authorize(&label(), candidate, "inst-1").unwrap_err();
            assert_eq!(error.code, wire::PLUGIN_WORKSPACE_PERMISSION_DENIED);
        }
    }

    #[test]
    fn stale_or_forged_instance_is_denied() {
        let error = authorize(&label(), view(false, Some("inst-1")), "inst-2").unwrap_err();
        assert_eq!(error.code, wire::PLUGIN_WORKSPACE_PERMISSION_DENIED);
    }
}
