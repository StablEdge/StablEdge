//! 企业通知内容上限（系统通知方案 R9）：前端启动时读一次，之后订 `notify_policy_changed`。
//! 上限由同步域 `policy` 拉来，只在宿主内存里，见 [`crate::notify::policy_cap`]。

use crate::commands::error::CommandResult;
use crate::notify::policy_cap::{self, NotifyPolicy};

/// 当前上限；个人账号、未登录、企业没设过都是 `preview_max: null`。
#[tauri::command]
#[specta::specta]
pub async fn notify_policy_get() -> CommandResult<NotifyPolicy> {
    Ok(policy_cap::get())
}
