//! 用户主题（`.sdt`）的 Tauri 命令（方案 4.2）。只做薄入口：取路径、过 scope guard、
//! 把阻塞的文件 IO 放进 `spawn_blocking`、把 `ThemeError` 换成对外的错误信封、写操作后广播
//! `ui_theme_changed` 并刷新「跟随当前主题」的登录页副本。逻辑都在 `crate::theme`。

pub mod active;
pub mod asset_chunk;
pub mod import;
pub mod library;
pub mod login;
pub mod window_icon;

use crate::commands::error::{CommandResult, SerializableError, SerializableErrorDetails};
use crate::ipc::constants::events::UI_THEME_CHANGED;
use crate::state::AppState;
use crate::theme::codes::TASK_FAILED;
use crate::theme::error::{ThemeError, ThemeResult};
use crate::theme::report::ThemeChangedPayload;
use crate::theme::{login_copy, login_theme_root, themes_root};
use std::path::{Path, PathBuf};
#[cfg(feature = "gui")]
use tauri::{AppHandle, Emitter, Runtime};

/// 宿主版本，manifest 的 `minAppVersion` 拿它比。
pub(crate) const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

/// 主题核心错误 → 命令错误信封。磁盘空间不足时把需要 / 剩余字节放进 details
/// （`projectedBytes` = 需要，`limitBytes` = 剩余）。
pub(crate) fn to_command_error(error: ThemeError) -> SerializableError {
    let base = if error.retryable {
        SerializableError::retryable(error.code, error.message)
    } else {
        SerializableError::new(error.code, error.message)
    };
    match (error.required_bytes, error.available_bytes) {
        (None, None) => base,
        (required, available) => base.with_details(SerializableErrorDetails {
            projected_bytes: required,
            limit_bytes: available,
            ..SerializableErrorDetails::default()
        }),
    }
}

pub(crate) fn account_themes_root(state: &AppState) -> PathBuf {
    themes_root(&state.user_root())
}

pub(crate) fn device_login_root() -> PathBuf {
    login_theme_root(&crate::storage::data_root::config_dir())
}

/// 在阻塞线程池里跑主题核心的一步。
pub(crate) async fn blocking<T, F>(task: F) -> CommandResult<T>
where
    T: Send + 'static,
    F: FnOnce() -> ThemeResult<T> + Send + 'static,
{
    tokio::task::spawn_blocking(task)
        .await
        .map_err(|error| {
            SerializableError::retryable(TASK_FAILED, format!("主题任务没有完成：{error}"))
        })?
        .map_err(to_command_error)
}

/// 当前主题变了（应用、退回、重置、删除、更新了正在用的主题）：全窗口广播，并刷新
/// 「跟随当前主题」的登录页副本。副本刷新失败只记日志，不影响这次写入的结果。
pub(crate) fn notify_changed<R: Runtime>(
    app: &AppHandle<R>,
    user_root: &Path,
    theme_id: Option<String>,
    revision: u64,
) {
    let payload = ThemeChangedPayload { theme_id, revision };
    if let Err(error) = app.emit(UI_THEME_CHANGED, payload) {
        tracing::warn!(%error, "emit ui_theme_changed failed");
    }
    let user_root = user_root.to_path_buf();
    // 复制资源是阻塞 IO，放到阻塞线程池里做，不拖慢命令返回。
    tokio::task::spawn_blocking(move || {
        let key = login_copy::account_key(&user_root);
        if let Err(error) =
            login_copy::refresh_follow(&device_login_root(), &themes_root(&user_root), &key)
        {
            tracing::warn!(
                code = error.code,
                "refresh follow-active login theme failed"
            );
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::theme::codes;

    #[test]
    fn disk_space_details_carry_both_numbers() {
        let error = to_command_error(ThemeError::disk_space(110, 20));
        assert_eq!(error.code, codes::DISK_SPACE);
        let details = error.details.unwrap();
        assert_eq!(details.projected_bytes, Some(110));
        assert_eq!(details.limit_bytes, Some(20));
    }

    #[test]
    fn retryable_flag_is_kept() {
        assert!(to_command_error(ThemeError::io("x", "y")).retryable);
        let plain = to_command_error(ThemeError::new(codes::NOT_FOUND, "x"));
        assert!(!plain.retryable && plain.details.is_none());
    }
}
