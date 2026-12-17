//! `host.shutdown`：纯终端宿主 `stabledge-host` 接（角色见 `crate::host::role`）；终端版自检拉起的
//! 图形版宿主也接（见 `tui_bridge::self_check`），自检结束时客户端靠它让宿主体面退出。
//!
//! 先回 `{stopping: true}`。纯终端宿主由 `host::headless` 收到进程内通知后退出（会先等一小会儿，
//! 让这条应答写出去）；自检的图形版宿主等同样一小会儿后走应用自身的退出入口，照常跑退出收尾
//! （停 sidecar 等）。普通图形版有窗口和托盘，退出走它自己的入口，这里回 `TUI_BRIDGE_UNSUPPORTED`。

use serde_json::json;

use super::protocol::{codes, methods, BridgeResult};
use super::{text, LOG_TARGET};

/// 自检的图形版宿主收到请求后等多久再退出：让 `{stopping: true}` 先写出去（同纯终端宿主的等待）。
#[cfg(feature = "gui")]
const GUI_REPLY_GRACE: std::time::Duration = std::time::Duration::from_millis(200);

/// 本进程接不接 `host.shutdown`：纯终端宿主，或终端版自检宿主。
fn accepts() -> bool {
    crate::host::role::is_terminal_host() || super::is_self_check()
}

/// `hello.host.capabilities` 里的 `host.shutdown`：只有真正接这个方法的宿主列。
pub(super) fn capability() -> Option<&'static str> {
    accepts().then_some(methods::HOST_SHUTDOWN)
}

pub(super) fn handle() -> BridgeResult {
    if !accepts() {
        return Err(text::localized(
            codes::UNSUPPORTED,
            text::keys::HOST_SHUTDOWN_UNSUPPORTED,
            &[],
        ));
    }
    match request() {
        Ok(()) => {
            tracing::info!(target: LOG_TARGET, "host shutdown requested over the bridge");
            Ok(json!({ "stopping": true }))
        }
        Err(detail) => {
            tracing::warn!(target: LOG_TARGET, error = %detail, "host shutdown request not delivered");
            Err(text::localized(
                codes::UNSUPPORTED,
                text::keys::HOST_SHUTDOWN_FAILED,
                &[("error", &detail)],
            ))
        }
    }
}

/// 让本宿主开始体面退出（调用方已确认 [`accepts`]；自检的兜底超时也走这里）。
pub(super) fn request() -> Result<(), String> {
    #[cfg(feature = "gui")]
    if !crate::host::role::is_terminal_host() {
        let handle = crate::host::gui::app_handle()?;
        std::thread::spawn(move || {
            std::thread::sleep(GUI_REPLY_GRACE);
            handle.exit(0);
        });
        return Ok(());
    }
    crate::host::shutdown::request().map_err(|error| error.to_string())
}
