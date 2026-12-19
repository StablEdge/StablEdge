//! 登记点（me-strip [registry]）：团队版统一同步 `sync/`（UB 推送、版本号调度、消息中心、审批、内容合规、
//! 派发白名单）对外的入口。团队版把 `sync/` 挂在这里（lib.rs 再 `use team_sync::sync`，内部的
//! `crate::sync::` 照旧可用）；StablEdge Me 不编译 `sync/`，下面每个入口给空实现。
//!
//! 本机提醒（待办、任务、定时结果）走 `crate::notify`，不经这里，Me 照常工作。

#[cfg(not(feature = "me"))]
#[path = "sync/mod.rs"]
pub(crate) mod sync;

use std::sync::Arc;

use serde_json::Value;

use crate::credentials::CredentialBroker;
use crate::state::AppState;

/// 内容合规告知变更的宿主事件（Q-314），并入 `codegen_ipc` 的事件表。
#[cfg(not(feature = "me"))]
pub(crate) const CONTENT_AUDIT_HOST_EVENTS: &[(&str, &str)] =
    sync::content_audit::notice::HOST_EVENTS;
#[cfg(feature = "me")]
pub(crate) const CONTENT_AUDIT_HOST_EVENTS: &[(&str, &str)] = &[];

/// 统一同步的前端类型（codegen 接入）；Me 没有。
#[cfg(feature = "codegen")]
pub(crate) fn register_specta_types(
    builder: tauri_specta::Builder<tauri::Wry>,
) -> tauri_specta::Builder<tauri::Wry> {
    #[cfg(not(feature = "me"))]
    let builder = sync::register_specta_types(builder);
    builder
}

/// 窗口回到前台：推送若已退出就自愈重建（只有图形版有窗口）。
#[cfg(feature = "gui")]
pub(crate) fn on_window_focused(app: &tauri::AppHandle) {
    #[cfg(not(feature = "me"))]
    sync::push::on_window_focused(app);
    #[cfg(feature = "me")]
    let _ = app;
}

/// 用户亲自发起一轮：推送被挤下线后的重连时机之一。
pub(crate) fn on_user_turn(broker: Arc<CredentialBroker>) {
    #[cfg(not(feature = "me"))]
    sync::push::on_user_presence(broker, sync::push::TRIGGER_USER_TURN);
    #[cfg(feature = "me")]
    drop(broker);
}

/// 终端握手：同上，报一声用户在场（`tui_bridge::conn_account::on_hello`）。
pub(crate) fn on_tui_hello(broker: Arc<CredentialBroker>) {
    #[cfg(not(feature = "me"))]
    sync::push::on_user_presence(broker, sync::push::TRIGGER_TUI_HELLO);
    #[cfg(feature = "me")]
    drop(broker);
}

/// 宿主自己消费的流的收尾帧版本号提示。
pub(crate) fn frame_hint(event: &Value, done: bool) {
    #[cfg(not(feature = "me"))]
    sync::frame_hints::note(event, done);
    #[cfg(feature = "me")]
    let _ = (event, done);
}

/// 别处改密的拦截解除。
pub(crate) fn on_password_change_cleared() {
    #[cfg(not(feature = "me"))]
    sync::password_gate::on_password_change_cleared();
}

/// UB 响应头里的版本号。
pub(crate) fn note_response_headers(headers: &reqwest::header::HeaderMap) {
    #[cfg(not(feature = "me"))]
    sync::service::note_response_headers(headers);
    #[cfg(feature = "me")]
    let _ = headers;
}

/// 退出时停推送。
pub(crate) fn push_stop() {
    #[cfg(not(feature = "me"))]
    sync::push::stop();
}

/// 激活统一同步（与图形版命令 `sync_activate` 同一入口）。
pub(crate) async fn activate(state: &AppState) {
    #[cfg(not(feature = "me"))]
    sync::activation::activate(state).await;
    #[cfg(feature = "me")]
    let _ = state;
}

/// 停用统一同步（与图形版命令 `sync_deactivate` 同一入口）。
pub(crate) async fn deactivate() -> crate::commands::error::CommandResult<bool> {
    #[cfg(not(feature = "me"))]
    {
        sync::commands::sync_deactivate().await
    }
    #[cfg(feature = "me")]
    {
        Ok(false)
    }
}

/// 纯终端宿主的网络看守要不要探测：同步已激活且推送链路不可用。
pub(crate) fn needs_reconnect_probe() -> bool {
    #[cfg(not(feature = "me"))]
    {
        sync::service::service().is_active()
            && sync::push::link_state() == sync::push::PushLinkState::Unavailable
    }
    #[cfg(feature = "me")]
    {
        false
    }
}

/// 网络恢复后的重连。
pub(crate) async fn reconnect(state: &AppState) {
    #[cfg(not(feature = "me"))]
    sync::reconnect::run(state).await;
    #[cfg(feature = "me")]
    let _ = state;
}

/// 企业开了内容合规检测时的告知（形状同图形版 `content_audit_notice_get`）；Me 没有。
#[cfg_attr(feature = "me", allow(dead_code))]
pub(crate) fn content_audit_notice(state: &AppState) -> Option<Value> {
    #[cfg(not(feature = "me"))]
    {
        sync::content_audit::notice::current(state)
            .and_then(|notice| serde_json::to_value(notice).ok())
    }
    #[cfg(feature = "me")]
    {
        let _ = state;
        None
    }
}

/// 存着的登录会话：纯终端宿主的启动恢复（`tui_bridge::session_resume`）和终端退出登录
/// （`tui_bridge::logout`）经这里读写当前身份槽位，实现在 `commands::auth`。Me 没有账号登录：
/// 读回来都是没有会话，写和清都不做事。
pub(crate) mod stored_login {
    use crate::commands::error::CommandResult;
    use crate::security::AuthSession;
    use crate::state::AppState;

    /// 读会话并记给终端版（同 `auth_load_session`）。
    pub(crate) async fn load(state: &AppState) -> CommandResult<Option<AuthSession>> {
        #[cfg(not(feature = "me"))]
        {
            crate::commands::auth::load_stored_session(state).await
        }
        #[cfg(feature = "me")]
        {
            let _ = state;
            Ok(None)
        }
    }

    /// 读会话但不记给终端版（退出登录前取 refresh token 用）。
    pub(crate) async fn peek(state: &AppState) -> CommandResult<Option<AuthSession>> {
        #[cfg(not(feature = "me"))]
        {
            crate::commands::auth::peek_stored_session(state).await
        }
        #[cfg(feature = "me")]
        {
            let _ = state;
            Ok(None)
        }
    }

    /// 把续期后的会话写回当前身份的槽位。
    pub(crate) async fn save(state: &AppState, session: AuthSession) -> CommandResult<()> {
        #[cfg(not(feature = "me"))]
        {
            crate::commands::auth::save_stored_session(state, session).await
        }
        #[cfg(feature = "me")]
        {
            let _ = (state, session);
            Ok(())
        }
    }

    /// 删存着的会话（同 `auth_clear_session`）。
    pub(crate) async fn clear(state: &AppState) -> CommandResult<()> {
        #[cfg(not(feature = "me"))]
        {
            crate::commands::auth::sign_out::clear_stored_session(state)
                .await
                .map(drop)
        }
        #[cfg(feature = "me")]
        {
            let _ = state;
            Ok(())
        }
    }

    /// 清当前身份、切回设备作用域（同 `auth_clear_active_identity`）。
    pub(crate) async fn clear_identity(state: &AppState, source_window: &str) -> CommandResult<()> {
        #[cfg(not(feature = "me"))]
        {
            crate::commands::auth::sign_out::clear_identity(state, source_window)
                .await
                .map(drop)
        }
        #[cfg(feature = "me")]
        {
            let _ = (state, source_window);
            Ok(())
        }
    }
}

/// 派发白名单（同事派活的白名单）。Me 没有同事，名单恒空，写操作不做事。
pub(crate) mod dispatch_prefs {
    #[cfg(not(feature = "me"))]
    pub(crate) use super::sync::constants::DOMAIN_DISPATCH_PREFS;
    #[cfg(not(feature = "me"))]
    pub(crate) use super::sync::dispatch_prefs::{
        ensure_loaded, list, remove, set, to_command_error,
    };

    /// 同步域名（Me 不会收到这个域的更新，留着让事件过滤照常编译）。
    #[cfg(feature = "me")]
    pub(crate) const DOMAIN_DISPATCH_PREFS: &str = "dispatch_prefs";

    #[cfg(feature = "me")]
    mod me {
        use crate::commands::error::SerializableError;
        use crate::issues::dispatch_allowlist::DispatchAllowlistView;
        use crate::state::AppState;

        fn empty() -> DispatchAllowlistView {
            DispatchAllowlistView {
                entries: Vec::new(),
                max_active: 0,
            }
        }

        #[cfg_attr(feature = "me", allow(dead_code))]
        pub(crate) async fn ensure_loaded(_state: &AppState) {}

        pub(crate) async fn list(
            _state: &AppState,
        ) -> Result<DispatchAllowlistView, SerializableError> {
            Ok(empty())
        }

        pub(crate) async fn set(
            _state: &AppState,
            _user_uuid: &str,
            _expires_at: Option<i64>,
        ) -> Result<DispatchAllowlistView, SerializableError> {
            Ok(empty())
        }

        pub(crate) async fn remove(
            _state: &AppState,
            _user_uuid: &str,
        ) -> Result<DispatchAllowlistView, SerializableError> {
            Ok(empty())
        }

        pub(crate) fn to_command_error(error: SerializableError) -> SerializableError {
            error
        }
    }
    #[cfg(feature = "me")]
    #[cfg_attr(feature = "me", allow(unused_imports))]
    pub(crate) use me::{ensure_loaded, list, remove, set, to_command_error};
}
