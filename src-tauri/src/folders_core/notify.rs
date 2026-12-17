//! 写入后的广播：发宿主事件 `folders_changed{workspace_id}`。图形版窗口直接收；终端桥与纯终端的
//! 手机投影经宿主订阅挂在同一个事件上（`tui_bridge::folder_sync`、`mobile::business::headless`），
//! 这里不直接依赖它们。

use super::constants::{FOLDERS_CHANGED, LOG_TARGET};
use super::types::FoldersChangedPayload;
use crate::host::context::HostContext;

/// 广播一个项目的分组变化；空串（全局对话）没有分组，不发。发送失败只记日志。
pub(crate) fn notify_changed(ctx: &HostContext, workspace_id: &str) {
    if workspace_id.is_empty() {
        return;
    }
    let payload = FoldersChangedPayload {
        workspace_id: workspace_id.to_owned(),
    };
    if let Err(error) = ctx.emit(FOLDERS_CHANGED, payload) {
        tracing::warn!(target: LOG_TARGET, %error, "folders_changed emit failed");
    }
}
