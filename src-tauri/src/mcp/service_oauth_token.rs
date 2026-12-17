//! OAuth 的宿主侧状态与存取：服务级刷新单飞锁与进行中的登录登记、钥匙串里的令牌 / 注册信息读写、
//! 标 `needs_auth`。刷新与带令牌连接见 `service_oauth_refresh`。令牌不进日志、错误文本或网关响应。
//!
//! 钥匙串读写一律用**发起时**捕获的账号快照（[`OAuthVault`]），中途切换账号也不会把 A 的令牌写进 B。

use super::codes::{McpError, McpResult, LOCAL_MCP_AUTH_REQUIRED};
use super::config::remote::is_remote_transport;
use super::constants_oauth::{OAUTH_KEY_CLIENT, OAUTH_KEY_TOKEN};
use super::oauth::single_flight::SingleFlight;
use super::oauth::tokens::{StoredClient, StoredToken};
use super::secrets::McpSecrets;
use super::service::McpService;
use super::types::McpServerRecord;
use crate::security::keyring::ApiKeyStore;
use crate::state::AccountScopeSnapshot;
use futures_util::future::{AbortHandle, AbortRegistration};
use serde::{de::DeserializeOwned, Serialize};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

/// 服务级 OAuth 状态：刷新单飞锁、进行中的登录（新登录顶掉旧的）。
#[derive(Default)]
pub(super) struct OAuthState {
    pub refresh: SingleFlight,
    /// `server_id` → (登录序号, 取消句柄)；序号防止旧登录收尾时摘掉新登录的句柄。
    logins: Mutex<HashMap<String, (u64, AbortHandle)>>,
    seq: AtomicU64,
}

impl OAuthState {
    fn logins(&self) -> std::sync::MutexGuard<'_, HashMap<String, (u64, AbortHandle)>> {
        self.logins.lock().expect("mcp oauth logins poisoned")
    }

    /// 登记一次登录；同一服务器已有进行中的登录时先中止它（旧回调监听随之关闭）。
    pub fn begin_login(&self, server_id: &str) -> (u64, AbortRegistration) {
        let seq = self.seq.fetch_add(1, Ordering::Relaxed);
        let (handle, registration) = AbortHandle::new_pair();
        if let Some((_, old)) = self.logins().insert(server_id.to_owned(), (seq, handle)) {
            old.abort();
        }
        (seq, registration)
    }

    /// 登录结束：只摘自己那一条。
    pub fn end_login(&self, server_id: &str, seq: u64) {
        let mut logins = self.logins();
        if logins
            .get(server_id)
            .is_some_and(|(current, _)| *current == seq)
        {
            logins.remove(server_id);
        }
    }

    /// 登出 / 删除服务器：中止这台服务器进行中的登录。
    pub fn abort_login(&self, server_id: &str) {
        if let Some((_, handle)) = self.logins().remove(server_id) {
            handle.abort();
        }
    }

    /// 终端取消某一次登录：只在它仍是这台服务器当前那次时中止（不误伤之后新发起的）。
    pub fn abort_login_seq(&self, server_id: &str, seq: u64) {
        let mut logins = self.logins();
        if logins
            .get(server_id)
            .is_some_and(|(current, _)| *current == seq)
        {
            if let Some((_, handle)) = logins.remove(server_id) {
                handle.abort();
            }
        }
    }

    /// 账号切换 / 退出：中止全部进行中的登录（回调监听随之关闭）。
    pub fn abort_logins(&self) {
        for (_, (_, handle)) in self.logins().drain() {
            handle.abort();
        }
    }
}

pub(super) fn is_oauth(record: &McpServerRecord) -> bool {
    record.draft.oauth.is_some() && is_remote_transport(&record.draft.transport)
}

pub(super) fn auth_required() -> McpError {
    McpError::new(
        LOCAL_MCP_AUTH_REQUIRED,
        "sign in to this MCP server in Settings (MCP › Sign in / Re-authorize)",
    )
}

/// 捕获了账号快照的钥匙串访问（只读写 `oauth:*`）。
#[derive(Clone)]
pub(super) struct OAuthVault {
    keyring: Arc<ApiKeyStore>,
    pub scope: AccountScopeSnapshot,
}

impl OAuthVault {
    async fn run<T: Send + 'static>(
        &self,
        work: impl FnOnce(&McpSecrets<'_>) -> McpResult<T> + Send + 'static,
    ) -> McpResult<T> {
        let (keyring, scope) = (self.keyring.clone(), self.scope.clone());
        crate::runtime::spawn_blocking(move || {
            let secrets = McpSecrets::new(&keyring, &scope)?;
            work(&secrets)
        })
        .await
        .map_err(McpError::storage)?
    }

    async fn load<T: DeserializeOwned + Send + 'static>(
        &self,
        server_id: &str,
        key: &'static str,
    ) -> McpResult<Option<T>> {
        let id = server_id.to_owned();
        let raw = self.run(move |s| s.load_oauth(&id, key)).await?;
        Ok(raw.and_then(|raw| match serde_json::from_str(&raw) {
            Ok(value) => Some(value),
            Err(_) => {
                tracing::warn!(
                    server_id,
                    key,
                    "mcp oauth state is unreadable; sign-in required"
                );
                None
            }
        }))
    }

    async fn save<T: Serialize>(
        &self,
        server_id: &str,
        key: &'static str,
        value: &T,
    ) -> McpResult<()> {
        let raw = serde_json::to_string(value).map_err(McpError::storage)?;
        let id = server_id.to_owned();
        self.run(move |s| s.set_oauth(&id, key, &raw)).await
    }

    pub async fn load_token(&self, server_id: &str) -> McpResult<Option<StoredToken>> {
        self.load(server_id, OAUTH_KEY_TOKEN).await
    }

    pub async fn save_token(&self, server_id: &str, token: &StoredToken) -> McpResult<()> {
        self.save(server_id, OAUTH_KEY_TOKEN, token).await
    }

    pub async fn load_client(&self, server_id: &str) -> McpResult<Option<StoredClient>> {
        self.load(server_id, OAUTH_KEY_CLIENT).await
    }

    pub async fn save_client(&self, server_id: &str, client: &StoredClient) -> McpResult<()> {
        self.save(server_id, OAUTH_KEY_CLIENT, client).await
    }

    /// 登出：令牌与注册信息一起删。
    pub async fn clear(&self, server_id: &str) -> McpResult<()> {
        let id = server_id.to_owned();
        self.run(move |s| {
            s.delete_oauth(&id, OAUTH_KEY_TOKEN)?;
            s.delete_oauth(&id, OAUTH_KEY_CLIENT)
        })
        .await
    }
}

impl McpService {
    pub(super) fn oauth_vault(&self) -> OAuthVault {
        OAuthVault {
            keyring: self.keyring.clone(),
            scope: self.account_scope.snapshot(),
        }
    }

    /// 标「需要（重新）登录」：之后的调用不再联网，直接回 `LOCAL_MCP_AUTH_REQUIRED`，等用户在设置页登录。
    pub(super) fn mark_needs_auth(&self, server_id: &str) {
        self.with_runtime(server_id, |rt| {
            rt.needs_auth = true;
            rt.last_error = Some(auth_required());
        });
        self.emit_status(server_id);
    }
}
