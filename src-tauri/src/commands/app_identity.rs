//! 本机身份与应用级命令：设备号、当前作用域身份、作用域 token、内置网关端口、受控重启。
//!
//! 两种形态都要用（StablEdge Me 也注册）。团队版账号登录相关的会话存取、身份持久化与切换在
//! [`super::auth`]，Me 不编（`#[cfg(not(feature = "me"))]`，公开导出树里也不带）。
//! 命令名沿用 `auth_*`，前端调用与生成的绑定都不变。
//!
//! `SerializableError.code` 字面量只在 [`codes`] 定义一次（`docs/工程化落地标准.md` §2.5），
//! 与前端 `src/platform/errorCodes.ts` 的 `ERROR_CODE.AUTH_*` 一一对齐。

use serde::Serialize;
use specta::Type;

/// 账号域的 `SerializableError.code` 常量。
pub mod codes {
    /// auth session keyring 操作失败（store / load / clear）。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const SESSION_OP_FAILED: &str = "AUTH_SESSION_OP_FAILED";
    /// 后端账号身份无法持久化或字段非法。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const IDENTITY_OP_FAILED: &str = "AUTH_IDENTITY_OP_FAILED";
    /// Host 运行期账号作用域 teardown / rebind / sidecar 重启失败。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const SCOPE_SWITCH_FAILED: &str = "AUTH_SCOPE_SWITCH_FAILED";
    pub const SCOPE_WRITE_FROZEN: &str = crate::commands::scope_guard::SCOPE_WRITE_FROZEN;
}

#[derive(Serialize, Type)]
pub struct ActiveIdentityView {
    pub user_id: String,
    pub tenant_id: String,
    pub device_id: String,
}

#[cfg(feature = "gui")]
mod command {
    use super::{codes, ActiveIdentityView};
    use crate::commands::error::{CommandResult, SerializableError};
    use crate::state::AppState;
    use tauri::State;

    /// 读取本机 `device_id`。
    #[tauri::command]
    #[specta::specta]
    pub async fn auth_get_device_id(state: State<'_, AppState>) -> CommandResult<String> {
        Ok(state.auth.device_id())
    }

    #[tauri::command]
    #[specta::specta]
    pub async fn auth_get_active_identity(
        state: State<'_, AppState>,
    ) -> CommandResult<ActiveIdentityView> {
        Ok(ActiveIdentityView {
            user_id: state.user_id().to_owned(),
            tenant_id: state.tenant_id().to_owned(),
            device_id: state.auth.device_id(),
        })
    }

    #[tauri::command]
    #[specta::specta]
    pub async fn auth_get_scope_token(
        state: State<'_, AppState>,
    ) -> CommandResult<crate::state::AccountScopeToken> {
        state.issue_account_scope_token().ok_or_else(|| {
            SerializableError::retryable(
                codes::SCOPE_WRITE_FROZEN,
                "账号切换进行中，暂时无法签发作用域 token",
            )
        })
    }

    /// 读取宿主内置 Security Gateway 监听的本地端口。
    #[tauri::command]
    #[specta::specta]
    pub async fn auth_get_gateway_port(state: State<'_, AppState>) -> CommandResult<u16> {
        Ok(state.security_port)
    }

    /// 受控重启应用；`RunEvent::Exit` 会执行既有 sidecar / plugin 清理；退出原因在重启前先落盘。
    #[tauri::command]
    #[specta::specta]
    pub fn app_relaunch(app: tauri::AppHandle) -> CommandResult<()> {
        crate::crash::end_session(crate::crash::ExitReason::Relaunch);
        app.restart()
    }
}

#[cfg(feature = "gui")]
pub use command::*;
