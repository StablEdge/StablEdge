//! 记忆管理的共用主体（支8b）：长期记忆（设置 > 记忆与提示词）与会话级记忆（「本对话记忆」面板）。
//!
//! 图形版命令（`commands::memory_admin` / `commands::thread_memory`）与终端桥（`tui_bridge::memory_admin`）
//! 都调这里，两边的校验、错误码、事件一致。作用域令牌与写锁由入口自己拿（图形版带令牌，桥现签）。
//!
//! 事件：长期记忆写成后发 `settings_changed{section: "memory"}`（支8a 的 `settings_core::notify::changed`，
//! 这里重导出为 [`notify_settings_changed`]，规则与沙箱联网 core 也从这里取）；会话级记忆照旧发
//! `thread_memory_changed`，不另发 `settings_changed`。日志不记记忆正文。

mod admin;
mod thread;

use std::path::PathBuf;

use rusqlite::Connection;

use crate::commands::error::{CommandResult, SerializableError};
use crate::host::context::HostContext;
use crate::state::AppState;

pub(crate) use crate::settings_core::notify::changed as notify_settings_changed;
pub(crate) use crate::settings_core::SettingsInitiator;
pub(crate) use crate::tui_bridge::protocol_settings_write::sections;
pub(crate) use admin::{create, delete, list, update, MemoryCreate, MemoryUpdate};
pub(crate) use thread::{thread_delete, thread_list, thread_update};

pub(crate) const MEMORY_REVISION_CONFLICT: &str = "MEMORY_REVISION_CONFLICT";
pub(crate) const MEMORY_NOT_FOUND: &str = "MEMORY_NOT_FOUND";
pub(crate) const MEMORY_STORAGE_UNAVAILABLE: &str = "MEMORY_STORAGE_UNAVAILABLE";
const MEMORY_CODE_PREFIX: &str = "MEMORY_";
/// 宿主状态还没就绪时的原文（进错误的 message，不给用户看）。
const STATE_NOT_READY: &str = "host state is not ready";

/// 支8b 各 section 写后通知的 `fields`（字段名，不带值）。
pub(crate) mod fields {
    /// 长期记忆条目。
    pub const MEMORY: &[&str] = &["entries"];
    /// 规则文件。
    pub const PROJECT_RULES: &[&str] = &["files"];
    /// 联网助手服务。
    pub const SANDBOX_NETWORK: &[&str] = &["helper"];
}

/// 记忆层的校验错误形如 `MEMORY_DEEP_TOO_LONG: ...`，把代码提出来，前端按代码给提示。
pub(crate) fn write_error(message: String) -> SerializableError {
    match message.split_once(':') {
        Some((code, _))
            if code.starts_with(MEMORY_CODE_PREFIX)
                && code.chars().all(|ch| ch.is_ascii_uppercase() || ch == '_') =>
        {
            SerializableError::new(code, message.clone())
        }
        _ => SerializableError::validation(message),
    }
}

/// 宿主的 `AppState`；还没就绪时回 `code`（不 panic：桥与图形版命令都可能在启动早期被调）。
pub(crate) fn ready_state<'a>(
    ctx: &'a HostContext,
    code: &'static str,
) -> Result<&'a AppState, SerializableError> {
    ctx.try_state()
        .ok_or_else(|| SerializableError::internal(code, STATE_NOT_READY))
}

/// 当前账号的用户根目录（`user.db` 所在）。
fn user_root(ctx: &HostContext) -> Result<PathBuf, SerializableError> {
    Ok(ready_state(ctx, MEMORY_STORAGE_UNAVAILABLE)?
        .account_scope_snapshot()
        .user_root)
}

/// 开 `user.db` 在阻塞线程里跑 `run`；`import_legacy` 为真时先导入旧的 Markdown 记忆（长期记忆路径要，
/// 会话级记忆不要）。记忆层返回的错误经 [`write_error`] 提出代码。
async fn with_db<T: Send + 'static>(
    ctx: &HostContext,
    import_legacy: bool,
    run: impl FnOnce(&mut Connection) -> Result<T, String> + Send + 'static,
) -> CommandResult<T> {
    let user_root = user_root(ctx)?;
    crate::runtime::spawn_blocking(move || {
        let mut conn = crate::storage::db::open_user_db(&user_root)
            .map_err(|error| SerializableError::internal(MEMORY_STORAGE_UNAVAILABLE, error))?;
        if import_legacy {
            crate::security::memory::import_legacy_markdown(&conn, &user_root)
                .map_err(|error| SerializableError::internal(MEMORY_STORAGE_UNAVAILABLE, error))?;
        }
        run(&mut conn).map_err(write_error)
    })
    .await
    .map_err(|error| SerializableError::internal(MEMORY_STORAGE_UNAVAILABLE, error))?
}

#[cfg(test)]
#[path = "mod_tests.rs"]
mod tests;
