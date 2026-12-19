//! 一条连接上账号与密钥入口（plan-c-t1b）的状态：协商出的客户端版本、挂起的改密登录、密钥卡登记表。
//!
//! 单独成文件挂到 [`super::connection::Connection`] 的 `account` 字段上，`connection.rs` 只多几行。

use std::sync::{Mutex, MutexGuard, OnceLock};

use semver::Version;

use super::account_gate::{self, PendingPasswordChange};
use super::secret_cards_registry::Registry;

#[derive(Default)]
pub(super) struct ConnAccount {
    /// `hello` 协商通过时记下（见 `version::reported`）；还没 `hello` 的连接按最旧算。
    client: OnceLock<Version>,
    /// `auth.login` 碰到带改密标志的账号时挂起的登录（StablEdge Me 没有登录，恒为空）。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub password_change: tokio::sync::Mutex<Option<PendingPasswordChange>>,
    secrets: Mutex<Registry>,
}

impl ConnAccount {
    pub fn set_client(&self, version: Version) {
        let _ = self.client.set(version);
    }

    /// 客户端协议版本不低于 `min`（命名常量，如 `CLIENT_PROTOCOL_SECRET_CARDS`）。
    pub fn client_at_least(&self, min: &str) -> bool {
        let Some(min) = super::version::parse(min) else {
            return false;
        };
        self.client.get().is_some_and(|client| *client >= min)
    }

    /// 密钥卡登记表；锁不跨 await。
    pub fn secrets(&self) -> MutexGuard<'_, Registry> {
        self.secrets.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// 终端客户端握手通过算用户在场：推送被挤下线后的重连时机之一（`sync::push::replaced`）。
/// 放在这里是为了 `connection.rs` 只多一行调用。
pub(super) fn on_hello() {
    if let Some(state) = crate::host::try_app_state() {
        crate::team_sync::on_tui_hello(state.credential_broker.clone());
    }
}

/// 连接断开：丢掉挂起的改密登录，收起密钥卡。
pub(super) async fn on_disconnect(conn: &super::connection::Connection) {
    account_gate::forget_password_change(conn).await;
    super::secret_cards::release(conn, None);
}

#[cfg(test)]
#[path = "conn_account_tests.rs"]
mod tests;
