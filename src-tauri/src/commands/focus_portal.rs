//! 专注模式「系统弹框选」的宿主命令（Linux Wayland 的 xdg-desktop-portal）：应用自己列不出别人的
//! 屏幕和窗口，用户点一下，由系统弹框选一块屏或一扇窗，宿主拿到一路画面流。
//!
//! 流与 restore token 的登记在 `focus::capture::linux::portal_sources`；开始盯梢时这一路没开的，
//! `focus_watch_start` 会凭 token 重开。别的平台上选取报 [`FOCUS_PORTAL_UNAVAILABLE`]，
//! 关流、撤弹框什么都不做。

use crate::commands::error::{CommandResult, SerializableError};
use crate::focus::capture::FocusTarget;
use crate::state::AppState;
use serde::Serialize;
use specta::Type;
use tauri::State;

/// 用户在系统弹框里取消了：前端不提示。
pub(crate) const FOCUS_PORTAL_CANCELLED: &str = "FOCUS_PORTAL_CANCELLED";
/// 这台机器、这个会话没有系统弹框选法。
pub(crate) const FOCUS_PORTAL_UNAVAILABLE: &str = "FOCUS_PORTAL_UNAVAILABLE";
/// 用户拒绝、流断了、协商失败、总线出错。
pub(crate) const FOCUS_PORTAL_FAILED: &str = "FOCUS_PORTAL_FAILED";

/// 系统弹框里选的是哪一类。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum FocusPortalKind {
    Monitor,
    Window,
}

/// 开好的一路画面。portal 不告诉应用窗口标题和进程，只有类别和尺寸。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
pub struct FocusPortalPicked {
    /// `{ kind: "portal", id }`，存进专注设定；跨重启不变。
    pub target: FocusTarget,
    pub kind: FocusPortalKind,
    pub width: Option<u32>,
    pub height: Option<u32>,
}

/// 弹系统框让用户选一块屏或一扇窗（`monitor` / `window` 限定能选哪几类）。用户选多久就等多久；
/// 取消时报 [`FOCUS_PORTAL_CANCELLED`]。选中的流一直开着，直到 `focus_portal_release`。
#[tauri::command]
#[specta::specta]
pub async fn focus_portal_select(
    state: State<'_, AppState>,
    monitor: bool,
    window: bool,
) -> CommandResult<FocusPortalPicked> {
    if !monitor && !window {
        return Err(SerializableError::new(
            FOCUS_PORTAL_FAILED,
            "至少要允许选屏幕或窗口中的一类".to_owned(),
        ));
    }
    let user_root = state.user_root();
    platform::select(user_root, monitor, window).await
}

/// 关掉一路系统弹框选的画面（选择器里取消、移除，专注结束）。`forget` 时连记住的选择一起删，
/// 下次要重新在系统弹框里选。不是 portal 目标或已经关了都算成功。
#[tauri::command]
#[specta::specta]
pub async fn focus_portal_release(
    state: State<'_, AppState>,
    target: FocusTarget,
    forget: bool,
) -> CommandResult<()> {
    if let FocusTarget::Portal { id } = target {
        // 关流要等 PipeWire 线程退出、忘掉要写文件，不占主线程。
        let user_root = state.user_root();
        tokio::task::spawn_blocking(move || platform::release(&user_root, &id, forget))
            .await
            .map_err(|error| SerializableError::new(FOCUS_PORTAL_FAILED, error.to_string()))?;
    }
    Ok(())
}

/// 撤掉正开着的系统选择框（选择弹窗关了）：正在等的 `focus_portal_select` 报
/// [`FOCUS_PORTAL_CANCELLED`]；用户刚选完、流正在开的也一并取消。之后的选取不受影响。不阻塞。
#[tauri::command]
#[specta::specta]
pub fn focus_portal_cancel() -> CommandResult<()> {
    platform::cancel_pending();
    Ok(())
}

/// 开始盯梢前确保这一路开着（`focus_watch_start` 用）：没开就凭记住的选择重开，桌面可能再弹一次框。
pub(crate) async fn ensure_open(user_root: std::path::PathBuf, id: String) -> CommandResult<()> {
    platform::ensure_open(user_root, id).await
}

#[cfg(target_os = "linux")]
mod platform {
    use super::*;
    use crate::focus::capture::linux::portal::PortalError;
    use crate::focus::capture::linux::portal_sources::{self, Opened};
    use crate::focus::capture::linux::PickedKind;
    use std::path::PathBuf;

    fn error_of(error: PortalError) -> SerializableError {
        match error {
            PortalError::Cancelled => {
                SerializableError::new(FOCUS_PORTAL_CANCELLED, "cancelled".to_owned())
            }
            PortalError::Unavailable(message) => {
                SerializableError::unavailable(FOCUS_PORTAL_UNAVAILABLE, message)
            }
            other => SerializableError::new(FOCUS_PORTAL_FAILED, format!("{other:?}")),
        }
    }

    fn picked(opened: Opened) -> FocusPortalPicked {
        FocusPortalPicked {
            target: FocusTarget::Portal { id: opened.id },
            kind: match opened.kind {
                PickedKind::Monitor => FocusPortalKind::Monitor,
                PickedKind::Window => FocusPortalKind::Window,
            },
            width: opened.size.map(|(width, _)| width),
            height: opened.size.map(|(_, height)| height),
        }
    }

    async fn blocking<T: Send + 'static>(
        f: impl FnOnce() -> Result<T, PortalError> + Send + 'static,
    ) -> CommandResult<T> {
        tokio::task::spawn_blocking(f)
            .await
            .map_err(|error| SerializableError::new(FOCUS_PORTAL_FAILED, error.to_string()))?
            .map_err(error_of)
    }

    pub(super) async fn select(
        user_root: PathBuf,
        monitor: bool,
        window: bool,
    ) -> CommandResult<FocusPortalPicked> {
        let opened = blocking(move || portal_sources::select(&user_root, monitor, window)).await?;
        Ok(picked(opened))
    }

    pub(super) async fn ensure_open(user_root: PathBuf, id: String) -> CommandResult<()> {
        blocking(move || portal_sources::ensure_open(&user_root, &id).map(|_| ())).await
    }

    pub(super) fn release(user_root: &std::path::Path, id: &str, forget: bool) {
        if forget {
            portal_sources::forget(user_root, id);
        } else {
            portal_sources::release(id);
        }
    }

    pub(super) fn cancel_pending() {
        crate::focus::capture::linux::portal::cancel_pending();
    }
}

#[cfg(not(target_os = "linux"))]
mod platform {
    use super::*;
    use std::path::PathBuf;

    fn unavailable() -> SerializableError {
        SerializableError::unavailable(
            FOCUS_PORTAL_UNAVAILABLE,
            "系统弹框选屏幕和窗口只在 Linux 上有".to_owned(),
        )
    }

    pub(super) async fn select(
        _user_root: PathBuf,
        _monitor: bool,
        _window: bool,
    ) -> CommandResult<FocusPortalPicked> {
        Err(unavailable())
    }

    pub(super) async fn ensure_open(_user_root: PathBuf, _id: String) -> CommandResult<()> {
        Err(unavailable())
    }

    pub(super) fn release(_user_root: &std::path::Path, _id: &str, _forget: bool) {}

    pub(super) fn cancel_pending() {}
}
