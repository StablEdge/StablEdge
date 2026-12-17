//! 局域网监听与出码的就绪判断、两种宿主共用的启动入口（方案 C 第 2 步）。
//!
//! 监听器的 accept 循环、证书名、应用标识都走宿主上下文（`host::*`），不再要 `AppHandle`：
//! 图形版与纯终端宿主 `stabledge-host` 都在 `host::startup::spawn_background_services` 里调
//! [`autostart`]，开监听与出码行为一致。宿主还没登记 `AppState`（单测进程、启动早期）时，
//! 开监听与出码回 [`MOBILE_LISTENER_UNAVAILABLE`]。
use super::devices::CompanionFile;
use super::service::ensure_listener;
use crate::commands::error::SerializableError;

/// 宿主还没就绪（`AppState` 未登记）时，开监听 / 出码回的码。
pub(crate) const MOBILE_LISTENER_UNAVAILABLE: &str = "MOBILE_LISTENER_UNAVAILABLE";
const MOBILE_LISTENER_UNAVAILABLE_MESSAGE: &str =
    "Phone pairing and listening are not available until the host is ready";
const MOBILE_LISTEN_FAILED_MESSAGE: &str = "Could not start listening for phones";

/// 宿主已登记 `AppState`：账本、钥匙串、证书都读得到，可以开监听、出码。
pub(super) fn ready() -> bool {
    crate::host::try_app_state().is_some()
}

/// 启动时（两种宿主同一处，`AppState` 已登记之后）：没人登记业务帧处理方就登记终端宿主的
/// （[`super::business`]），离线推送订宿主提醒事件（`host::attention`；本进程有界面窗口时不订，
/// 见 [`super::push_watch`]），再在后台按条件恢复监听——「手机连接（Beta）」与「允许手机连接」
/// 都开着且有已配对设备才监听，手机才能重连。
pub fn autostart() {
    super::business::install_default();
    super::push_watch::spawn();
    crate::runtime::spawn_background(async move {
        let file = CompanionFile::load(&super::feature::ledger_path());
        if !super::feature::should_autostart(&file) {
            return;
        }
        if let Err(error) = ensure_listener().await {
            tracing::warn!(%error, "mobile companion autostart failed");
        }
    });
}

/// [`ready`] 为假时给调用方的错误。
pub(super) fn unavailable_error() -> SerializableError {
    SerializableError::new(
        MOBILE_LISTENER_UNAVAILABLE,
        MOBILE_LISTENER_UNAVAILABLE_MESSAGE,
    )
}

/// `ensure_listener` 失败的两种原因。
#[derive(Debug)]
pub(super) enum ListenError {
    /// 宿主还没就绪（`AppState` 未登记）。
    Unavailable,
    /// 开端口、读证书或总闸拒绝；内部原因只进日志。
    Failed(String),
}

impl ListenError {
    /// 转成命令错误：`Unavailable` → [`MOBILE_LISTENER_UNAVAILABLE`]；`Failed` 记 warn 后回
    /// `MOBILE_LISTEN_FAILED`（与改造前同一条日志、同一个码）。
    pub(super) fn into_command_error(self) -> SerializableError {
        match self {
            Self::Unavailable => unavailable_error(),
            Self::Failed(error) => {
                tracing::warn!(%error, "mobile companion listen failed");
                SerializableError::new(
                    super::commands::MOBILE_LISTEN_FAILED,
                    MOBILE_LISTEN_FAILED_MESSAGE,
                )
            }
        }
    }
}

impl std::fmt::Display for ListenError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Unavailable => f.write_str(MOBILE_LISTENER_UNAVAILABLE_MESSAGE),
            Self::Failed(error) => f.write_str(error),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn block_on<F: std::future::Future>(future: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("runtime")
            .block_on(future)
    }

    #[test]
    fn host_not_ready_refuses_listening_with_named_code() {
        // 单测进程不跑启动，`AppState` 从不登记，等同宿主还没就绪。
        assert!(!ready());
        let error = block_on(super::super::service::ensure_listener()).expect_err("not ready");
        assert!(matches!(error, ListenError::Unavailable));
        assert_eq!(error.into_command_error().code, MOBILE_LISTENER_UNAVAILABLE);
    }

    #[test]
    fn host_not_ready_refuses_pairing_code_with_named_code() {
        let error = block_on(super::super::pairing::issue_code()).expect_err("not ready");
        assert_eq!(error.code, MOBILE_LISTENER_UNAVAILABLE);
    }

    #[test]
    fn listen_failure_keeps_the_old_code() {
        let error = ListenError::Failed("port busy".into()).into_command_error();
        assert_eq!(error.code, super::super::commands::MOBILE_LISTEN_FAILED);
    }
}
