//! 登记点（me-strip [registry]）：终端桥的账号这一簇——登录、选企业、改密、登出、登录态广播、
//! 账号服务（邀请码、额度、知识库）、额度推送、办公室与团队。本体在同目录的 `auth.rs`、
//! `password_change*.rs`、`logout.rs`、`services_dispatch.rs`、`quota_feed.rs`、`team/` 等，团队版照常编；
//! StablEdge Me 不编译这些文件（`mod.rs` 里对应的 `mod` 行跟 `feature = "me"` 关掉）。
//!
//! 桥里别处要用到这一簇的，一律经这里：Me 下账号方法按未知方法回、能力不列、转发器不起；
//! `auth.status` 回本机身份（Me 没有登录，`principal_kind` 为 `local`），要求「已登录」的方法照常放行。

use std::sync::Arc;

use serde_json::Value;

use super::connection::Connection;
use super::protocol::BridgeResult;
use crate::state::AppState;

#[cfg(not(feature = "me"))]
use super::protocol::methods;
#[cfg(not(feature = "me"))]
use super::{auth, auth_watch, logout as sign_out, password_change, quota_feed};
#[cfg(not(feature = "me"))]
use super::{services_dispatch, session_days, team};
#[cfg(not(feature = "me"))]
#[path = "keyring_unlock.rs"]
mod keyring_unlock;

/// 一条连接上挂着的待选企业登录（`auth.login` 回了多家企业时）；Me 没有登录，这个类型没有值。
#[cfg(not(feature = "me"))]
pub(super) use super::auth::PendingLogin;
#[cfg(feature = "me")]
pub(super) enum PendingLogin {}

/// 一条连接上挂着的待改密登录；Me 没有登录，这个类型没有值。
#[cfg(not(feature = "me"))]
pub(super) use super::password_change::PendingPasswordChange;
#[cfg(feature = "me")]
pub(super) enum PendingPasswordChange {}

/// `auth.status`（也是 `hello.auth`）。Me：本机身份，没有账号、企业、服务器。
pub(super) async fn status() -> Value {
    #[cfg(not(feature = "me"))]
    {
        auth::status().await
    }
    #[cfg(feature = "me")]
    {
        me_local::status()
    }
}

/// 要求「有会话」的方法（发消息、专注、手机总闸）放不放行。Me 的数据归本机身份，总是放行。
pub(super) async fn session_ready(state: &AppState) -> bool {
    #[cfg(not(feature = "me"))]
    {
        state.credential_broker.snapshot().await.is_some()
    }
    #[cfg(feature = "me")]
    {
        let _ = state;
        true
    }
}

/// `hello.login`：登录页「保持登录」的档位。Me 没有登录页，不带。
pub(super) fn login_hello() -> Value {
    #[cfg(not(feature = "me"))]
    {
        session_days::hello()
    }
    #[cfg(feature = "me")]
    {
        Value::Null
    }
}

/// 归这一簇分派的方法（`routes.rs` 问）。
pub(super) fn handles(method: &str) -> bool {
    #[cfg(not(feature = "me"))]
    {
        matches!(method, methods::AUTH_LOGIN | methods::AUTH_SELECT_COMPANY)
            || team::handles(method)
            || services_dispatch::handles(method)
    }
    #[cfg(feature = "me")]
    {
        let _ = method;
        false
    }
}

/// 分派；只在 [`handles`] 为真时调。
pub(super) async fn dispatch(conn: &Arc<Connection>, method: &str, params: &Value) -> BridgeResult {
    #[cfg(not(feature = "me"))]
    {
        match method {
            methods::AUTH_LOGIN => auth::login(conn, params).await,
            methods::AUTH_SELECT_COMPANY => auth::select_company(conn, params).await,
            m if team::handles(m) => team::dispatch(conn, m, params).await,
            m => services_dispatch::dispatch(conn, m, params).await,
        }
    }
    #[cfg(feature = "me")]
    {
        let _ = (conn, params);
        Err(unknown(method))
    }
}

/// `auth.change_password`（从 `account_dispatch` 转来）。
pub(super) async fn change_password(conn: &Arc<Connection>, params: &Value) -> BridgeResult {
    #[cfg(not(feature = "me"))]
    {
        password_change::change(conn, params).await
    }
    #[cfg(feature = "me")]
    {
        let _ = (conn, params);
        Err(unknown(
            super::protocol::account::methods::AUTH_CHANGE_PASSWORD,
        ))
    }
}

/// `auth.keyring_unlock`（从 `account_dispatch` 转来，Q-323 甲）。Me 按未知方法回，解锁随 L9 另做。
pub(super) async fn keyring_unlock(params: &Value) -> BridgeResult {
    #[cfg(not(feature = "me"))]
    {
        keyring_unlock::unlock(params).await
    }
    #[cfg(feature = "me")]
    {
        let _ = params;
        Err(unknown(
            super::protocol::account::methods::AUTH_KEYRING_UNLOCK,
        ))
    }
}

/// `auth.logout`：丢掉挂起的改密登录（服务端尽力注销），再走原来的登出。
pub(super) async fn logout(conn: &Connection) -> BridgeResult {
    #[cfg(not(feature = "me"))]
    {
        password_change::forget(conn).await;
        sign_out::logout().await
    }
    #[cfg(feature = "me")]
    {
        let _ = conn;
        Err(unknown(super::protocol::methods::AUTH_LOGOUT))
    }
}

/// 连接断开时丢掉挂起的改密登录。
pub(super) async fn forget_password_change(conn: &Connection) {
    #[cfg(not(feature = "me"))]
    password_change::forget(conn).await;
    #[cfg(feature = "me")]
    let _ = conn;
}

/// 这一簇要往 `hello.host.capabilities` 里列的：办公室与团队、账号服务。顺序同原先 `SECTIONS` 里的两行。
pub(super) fn team_capabilities() -> Vec<&'static str> {
    #[cfg(not(feature = "me"))]
    {
        team::capabilities().to_vec()
    }
    #[cfg(feature = "me")]
    {
        Vec::new()
    }
}

/// 同上，账号服务那一段。
pub(super) fn services_capabilities() -> Vec<&'static str> {
    #[cfg(not(feature = "me"))]
    {
        services_dispatch::CAPABILITIES.to_vec()
    }
    #[cfg(feature = "me")]
    {
        Vec::new()
    }
}

/// `auth.change_password` 列不列（`account_dispatch::capabilities` 问）。
pub(super) const CHANGE_PASSWORD_LISTED: bool = !cfg!(feature = "me");

/// 起桥时挂上：登录态变化广播、一轮结束后的额度推送。
pub(super) fn spawn_forwarders() {
    #[cfg(not(feature = "me"))]
    {
        auth_watch::spawn();
        quota_feed::spawn_forwarder();
    }
}

/// 更新策略问哪台 DAB：终端登录同一张内置服务器表（[`super::servers`]）里选中的那台的智能体服务源站。
/// StablEdge Me 没有服务器表，回 `None`（Me 的更新策略读 GitHub 上的静态文件，见 `update_policy`）。
pub(super) async fn agent_backend_url() -> Option<String> {
    #[cfg(not(feature = "me"))]
    {
        super::servers::choose()
            .await
            .map(|chosen| chosen.agent_backend_url)
    }
    #[cfg(feature = "me")]
    {
        None
    }
}

/// `turn.send` 发到办公室对话时这一轮的模式参数和模型（见 `team::office_turn`）；不是办公室回 `None`。
/// Me 没有办公室，总是 `None`。
pub(super) async fn office_turn(
    state: &AppState,
    thread_id: &str,
    params: &Value,
) -> Result<Option<(super::mode::TurnOptions, Option<String>)>, super::protocol::BridgeError> {
    #[cfg(not(feature = "me"))]
    {
        let office = team::office_turn(state, thread_id, params).await?;
        Ok(office.map(|office| (office.options, office.model)))
    }
    #[cfg(feature = "me")]
    {
        let _ = (state, thread_id, params);
        Ok(None)
    }
}

/// 没绑办公室的对话要了团队模式、或带了 `team` 参数（`mode::resolve` / `parse_options`）。
/// StablEdge Me 没有办公室：按不认识的模式 `team` 回。
pub(super) fn not_office_error() -> super::protocol::BridgeError {
    #[cfg(not(feature = "me"))]
    {
        use super::protocol_team::{codes, keys};
        super::text::localized(codes::TEAM_NOT_OFFICE, keys::NOT_OFFICE, &[])
    }
    #[cfg(feature = "me")]
    {
        me_local::team_mode_unsupported()
    }
}

/// 办公室对话要了别的模式（`mode::resolve_office`）。StablEdge Me 走不到，同上。
pub(super) fn office_mode_conflict_error() -> super::protocol::BridgeError {
    #[cfg(not(feature = "me"))]
    {
        use super::protocol_team::{codes, keys};
        super::text::localized(codes::TEAM_MODE_CONFLICT, keys::MODE_CONFLICT, &[])
    }
    #[cfg(feature = "me")]
    {
        me_local::team_mode_unsupported()
    }
}

#[cfg(feature = "me")]
fn unknown(method: &str) -> super::protocol::BridgeError {
    use super::protocol::codes;
    use super::text;
    text::localized(
        codes::UNKNOWN_METHOD,
        text::keys::UNKNOWN_METHOD,
        &[("method", method)],
    )
}

/// Me 的本机身份应答。字段只取客户端认的几项；没有账号名、企业、服务器地址。
#[cfg(feature = "me")]
mod me_local {
    use serde_json::{json, Value};

    use crate::security::principal::PrincipalKind;
    use crate::tui_bridge::mode::{keys, names};
    use crate::tui_bridge::protocol::{codes, BridgeError};
    use crate::tui_bridge::text::localized;

    /// 团队模式在 Me 里就是不认识的模式。
    pub(super) fn team_mode_unsupported() -> BridgeError {
        localized(
            codes::MODE_UNSUPPORTED,
            keys::UNKNOWN,
            &[("mode", names::TEAM)],
        )
    }

    pub(super) fn status() -> Value {
        json!({
            "logged_in": true,
            "principal_kind": PrincipalKind::Local.as_str(),
            "credential_store": super::super::credential_store::current(false),
        })
    }
}

#[cfg(test)]
#[path = "account_gate_tests.rs"]
mod tests;
