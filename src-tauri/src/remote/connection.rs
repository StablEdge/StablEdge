//! russh 会话建立与复用（每 profile 一条连接，懒连接 + 退避重连）。
//!
//! [`ConnectionManager`] 挂在 `AppState`（落地标准 §8.1 第 4 条：异步资源绑定
//! 生命周期），SFTP 分流与 SSH 终端都从这里取会话；连接状态经
//! `ssh_connection_state` 事件推前端。

use super::codes;
use super::constants::{
    CONNECT_TIMEOUT_SECS, KEEPALIVE_INTERVAL_SECS, KEEPALIVE_MAX_MISSED, RECONNECT_BACKOFF_BASE_MS,
    RECONNECT_BACKOFF_MAX_MS, RECONNECT_MAX_RETRIES, SFTP_MAX_CONCURRENT_OPS, SFTP_TIMEOUT_SECS,
};
use super::error::RemoteError;
use super::key_path;
use super::known_hosts::{self, HostKeyStatus};
use super::profile::{self, SshProfileRecord};
use crate::security::ApiKeyStore;
use crate::state::{AccountScope, AccountScopeSnapshot};
use russh::client::{self, AuthResult};
use russh::keys::{HashAlg, PrivateKeyWithHashAlg};
use russh_sftp::client::SftpSession;
use serde::Serialize;
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex as StdMutex, OnceLock};
use std::time::Duration;

/// 连接状态 wire 值（`ssh_connection_state` 事件 payload.status）。
pub mod status {
    pub const CONNECTING: &str = "connecting";
    pub const CONNECTED: &str = "connected";
    pub const RECONNECTING: &str = "reconnecting";
    pub const DISCONNECTED: &str = "disconnected";
    pub const FAILED: &str = "failed";
}

/// `ssh_connection_state` 事件 payload。
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct SshConnectionStatePayload {
    pub profile_id: String,
    pub status: String,
    pub message: Option<String>,
}

/// `check_server_key` 观察到的服务器公钥（供上层组装结构化错误 / 指纹确认）。
#[derive(Debug, Clone)]
pub struct SeenHostKey {
    pub fingerprint: String,
    pub key_type: String,
    pub status: HostKeyStatus,
}

/// TOFU 校验 handler：对照 `ssh_known_host` 表判定，并把服务器出示的指纹
/// 存入共享槽，供连接失败路径生成 `SSH_HOST_KEY_UNKNOWN` / `_MISMATCH`。
pub struct SshSessionHandler {
    expected: Option<known_hosts::KnownHostRow>,
    seen: Arc<StdMutex<Option<SeenHostKey>>>,
}

impl client::Handler for SshSessionHandler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        server_public_key: &russh::keys::PublicKey,
    ) -> Result<bool, Self::Error> {
        let fingerprint = server_public_key.fingerprint(HashAlg::Sha256).to_string();
        let key_type = server_public_key.algorithm().to_string();
        let status = known_hosts::evaluate(self.expected.as_ref(), &fingerprint);
        let accept = status == HostKeyStatus::Trusted;
        *self.seen.lock().expect("seen host key lock") = Some(SeenHostKey {
            fingerprint,
            key_type,
            status,
        });
        Ok(accept)
    }
}

fn host_key_error(seen: &Arc<StdMutex<Option<SeenHostKey>>>, e: russh::Error) -> RemoteError {
    let observed = seen.lock().expect("seen host key lock").clone();
    match observed {
        Some(SeenHostKey {
            fingerprint,
            key_type,
            status: HostKeyStatus::Unknown,
        }) => RemoteError::new(
            codes::SSH_HOST_KEY_UNKNOWN,
            "host key is not trusted yet (first connection)",
        )
        .with_host_key(fingerprint, key_type),
        Some(SeenHostKey {
            fingerprint,
            key_type,
            status: HostKeyStatus::Mismatch {
                stored_fingerprint, ..
            },
        }) => RemoteError::new(
            codes::SSH_HOST_KEY_MISMATCH,
            format!("host key changed (trusted {stored_fingerprint})"),
        )
        .with_host_key(fingerprint, key_type),
        _ => RemoteError::transient(codes::SSH_CONNECT_FAILED, format!("connect: {e}")),
    }
}

/// 建立并认证一条 russh 会话（单次尝试，不含重试）。
pub async fn establish(
    user_root: &Path,
    record: &SshProfileRecord,
    secret: Option<&str>,
) -> Result<client::Handle<SshSessionHandler>, RemoteError> {
    let expected = known_hosts::lookup(user_root, &record.host, record.port)?;
    let seen: Arc<StdMutex<Option<SeenHostKey>>> = Arc::new(StdMutex::new(None));
    let handler = SshSessionHandler {
        expected,
        seen: seen.clone(),
    };
    let config = Arc::new(client::Config {
        keepalive_interval: Some(Duration::from_secs(KEEPALIVE_INTERVAL_SECS)),
        keepalive_max: KEEPALIVE_MAX_MISSED,
        ..Default::default()
    });

    let connect = client::connect(config, (record.host.as_str(), record.port), handler);
    let mut handle = tokio::time::timeout(Duration::from_secs(CONNECT_TIMEOUT_SECS), connect)
        .await
        .map_err(|_| {
            RemoteError::transient(
                codes::SSH_CONNECT_FAILED,
                format!("connect timeout after {CONNECT_TIMEOUT_SECS}s"),
            )
        })?
        .map_err(|e| host_key_error(&seen, e))?;

    let auth = if record.auth_method == profile::AUTH_METHOD_KEY {
        let key_path = record.private_key_path.as_deref().ok_or_else(|| {
            RemoteError::new(codes::SSH_AUTH_FAILED, "private key path is not configured")
        })?;
        let key = russh::keys::load_secret_key(key_path::expand_home(key_path), secret)
            .map_err(|e| RemoteError::new(codes::SSH_AUTH_FAILED, format!("load key: {e}")))?;
        let hash_alg = handle
            .best_supported_rsa_hash()
            .await
            .ok()
            .flatten()
            .flatten();
        handle
            .authenticate_publickey(
                record.username.clone(),
                PrivateKeyWithHashAlg::new(Arc::new(key), hash_alg),
            )
            .await
    } else {
        let password = secret.ok_or_else(|| {
            RemoteError::new(codes::SSH_AUTH_FAILED, "password is not configured")
        })?;
        handle
            .authenticate_password(record.username.clone(), password)
            .await
    }
    .map_err(|e| {
        RemoteError::transient(codes::SSH_CONNECT_FAILED, format!("auth transport: {e}"))
    })?;

    match auth {
        AuthResult::Success => Ok(handle),
        AuthResult::Failure { .. } => Err(RemoteError::new(
            codes::SSH_AUTH_FAILED,
            "authentication rejected by server",
        )),
    }
}

/// 持有 SFTP 会话与并发许可：drop 时归还 handle 槽位。
///
/// `Deref` 到 [`SftpSession`]，现有 `sftp::list_dir(&guard, …)` 调用无需改签名。
pub struct SftpGuard {
    inner: Arc<SftpSession>,
    _permit: tokio::sync::OwnedSemaphorePermit,
}

impl std::ops::Deref for SftpGuard {
    type Target = SftpSession;

    fn deref(&self) -> &SftpSession {
        &self.inner
    }
}

/// 一条已认证的 SSH 会话：russh handle + 懒初始化的 SFTP 子系统。
pub struct RemoteSession {
    pub profile_id: String,
    handle: client::Handle<SshSessionHandler>,
    sftp: tokio::sync::Mutex<Option<Arc<SftpSession>>>,
    /// 限制同时占用 SFTP handle 的操作数（见 `SFTP_MAX_CONCURRENT_OPS`）。
    sftp_handles: Arc<tokio::sync::Semaphore>,
    /// 远端 OS（`uname -s` 首行，如 `Linux`）；连接建立后探测一次。
    os: tokio::sync::OnceCell<String>,
}

impl RemoteSession {
    /// 打开一个新的 session channel（终端 / exec 用）。
    pub async fn open_channel(&self) -> Result<russh::Channel<client::Msg>, RemoteError> {
        tracing::debug!(profile_id = %self.profile_id, "open ssh session channel");
        self.handle
            .channel_open_session()
            .await
            .map_err(|e| RemoteError::transient(codes::SSH_DISCONNECTED, format!("channel: {e}")))
    }

    async fn open_sftp(&self) -> Result<Arc<SftpSession>, RemoteError> {
        let channel = self.open_channel().await?;
        channel.request_subsystem(true, "sftp").await.map_err(|e| {
            RemoteError::transient(codes::SSH_DISCONNECTED, format!("sftp subsystem: {e}"))
        })?;
        let sftp = SftpSession::new(channel.into_stream()).await.map_err(|e| {
            RemoteError::transient(codes::SSH_DISCONNECTED, format!("sftp init: {e}"))
        })?;
        sftp.set_timeout(SFTP_TIMEOUT_SECS);
        Ok(Arc::new(sftp))
    }

    /// 取（或初始化）SFTP 子系统会话。
    pub async fn sftp(&self) -> Result<Arc<SftpSession>, RemoteError> {
        let mut slot = self.sftp.lock().await;
        if let Some(existing) = slot.as_ref() {
            return Ok(existing.clone());
        }
        let created = self.open_sftp().await?;
        *slot = Some(created.clone());
        Ok(created)
    }

    /// 丢掉缓存的 SFTP 子系统，下次 [`sftp`] 会新开通道。
    ///
    /// 不主动 `close`：仍持有旧 `Arc` 的进行中操作可以收尾； russh-sftp 客户端
    /// handle 计数器一旦因 `close_nowait` 泄漏，只有新子系统能恢复 `list_dir`。
    pub async fn recycle_sftp(&self) {
        let dropped = self.sftp.lock().await.take().is_some();
        if dropped {
            tracing::info!(profile_id = %self.profile_id, "recycle cached sftp subsystem");
        }
    }

    /// 取 SFTP 会话并占用一个 handle 槽位，直到 [`SftpGuard`] drop。
    pub async fn sftp_guard(&self) -> Result<SftpGuard, RemoteError> {
        let inner = self.sftp().await?;
        let permit = self
            .sftp_handles
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| {
                RemoteError::transient(codes::SSH_DISCONNECTED, "sftp handle semaphore closed")
            })?;
        Ok(SftpGuard {
            inner,
            _permit: permit,
        })
    }

    /// 远端 OS（首次调用经 exec 探测，之后取缓存）。失败归 unknown，不报错。
    pub async fn remote_os(&self) -> String {
        self.os
            .get_or_init(|| super::exec::detect_os(self))
            .await
            .clone()
    }

    /// 远端 OS 缓存值（未探测完成时 `None`），不触发探测。
    pub fn os_cached(&self) -> Option<String> {
        self.os.get().cloned()
    }
}

/// 连接状态事件的发射通道。`initialize` 阶段注入"emit `ssh_connection_state`
/// 到主窗口"的闭包；manager 自身不依赖具体 Runtime（保持可单测）。
type StateEmitter = Box<dyn Fn(&SshConnectionStatePayload) + Send + Sync>;

/// 每 profile 一条复用会话的连接管理器。
pub struct ConnectionManager {
    account_scope: Arc<AccountScope>,
    keyring: Arc<ApiKeyStore>,
    emitter: OnceLock<StateEmitter>,
    sessions: tokio::sync::Mutex<HashMap<String, CachedSession>>,
}

struct CachedSession {
    scope: AccountScopeSnapshot,
    session: Arc<RemoteSession>,
}

impl ConnectionManager {
    pub fn new(account_scope: Arc<AccountScope>, keyring: Arc<ApiKeyStore>) -> Self {
        Self {
            account_scope,
            keyring,
            emitter: OnceLock::new(),
            sessions: tokio::sync::Mutex::new(HashMap::new()),
        }
    }

    /// setup 阶段注入事件发射闭包。重复调用无效果。
    pub fn attach_emitter(
        &self,
        emitter: impl Fn(&SshConnectionStatePayload) + Send + Sync + 'static,
    ) {
        let _ = self.emitter.set(Box::new(emitter));
    }

    fn emit_state(&self, profile_id: &str, state: &str, message: Option<String>) {
        if let Some(emit) = self.emitter.get() {
            emit(&SshConnectionStatePayload {
                profile_id: profile_id.to_string(),
                status: state.to_string(),
                message,
            });
        }
    }

    /// 取（或建立）该 profile 的会话。瞬时错误按具名常量指数退避重试。
    pub async fn session(&self, profile_id: &str) -> Result<Arc<RemoteSession>, RemoteError> {
        let scope = self.account_scope.snapshot();
        let mut sessions = self.sessions.lock().await;
        if let Some(existing) = sessions.get(profile_id) {
            if existing.scope == scope {
                return Ok(existing.session.clone());
            }
        }
        if sessions.remove(profile_id).is_some() {
            self.emit_state(profile_id, status::DISCONNECTED, None);
        }
        self.emit_state(profile_id, status::CONNECTING, None);
        let record = profile::get_profile(&scope.user_root, profile_id)?;
        let secret = profile::load_secret(&self.keyring, &scope, &record)?;

        let mut attempt = 0usize;
        let handle = loop {
            match establish(&scope.user_root, &record, secret.as_deref()).await {
                Ok(handle) => break handle,
                Err(e) if e.retryable && attempt < RECONNECT_MAX_RETRIES => {
                    let backoff = (RECONNECT_BACKOFF_BASE_MS << attempt.min(31))
                        .min(RECONNECT_BACKOFF_MAX_MS);
                    tracing::warn!(profile_id, attempt, backoff_ms = backoff, "ssh reconnect");
                    self.emit_state(profile_id, status::RECONNECTING, Some(e.message.clone()));
                    tokio::time::sleep(Duration::from_millis(backoff)).await;
                    attempt += 1;
                }
                Err(e) => {
                    self.emit_state(profile_id, status::FAILED, Some(e.message.clone()));
                    return Err(e);
                }
            }
        };

        let session = Arc::new(RemoteSession {
            profile_id: profile_id.to_string(),
            handle,
            sftp: tokio::sync::Mutex::new(None),
            sftp_handles: Arc::new(tokio::sync::Semaphore::new(SFTP_MAX_CONCURRENT_OPS)),
            os: tokio::sync::OnceCell::new(),
        });
        if self.account_scope.snapshot() != scope {
            self.emit_state(profile_id, status::DISCONNECTED, None);
            return Err(RemoteError::new(
                codes::SSH_DISCONNECTED,
                "account scope changed while establishing SSH connection",
            ));
        }
        sessions.insert(
            profile_id.to_string(),
            CachedSession {
                scope,
                session: session.clone(),
            },
        );
        self.emit_state(profile_id, status::CONNECTED, None);
        // 连接建立即探测远端 OS（一次 exec，失败归 unknown），让 scope 查询
        // 可同步取缓存值，不必为读取 OS 触发建连。
        let os = session.remote_os().await;
        tracing::debug!(profile_id, os = %os, "remote os probed");
        Ok(session)
    }

    /// 已连接会话的远端 OS 缓存值；无活跃连接（或尚未探测完成）返回 `None`，
    /// **不**触发建连（供 scope 查询等只读路径使用）。
    pub async fn cached_os(&self, profile_id: &str) -> Option<String> {
        let scope = self.account_scope.snapshot();
        let sessions = self.sessions.lock().await;
        let cached = sessions.get(profile_id)?;
        (cached.scope == scope)
            .then(|| cached.session.os_cached())
            .flatten()
    }

    /// 取该 profile 的 SFTP 会话（懒建立底层连接，占用一个 handle 槽位）。
    pub async fn sftp(&self, profile_id: &str) -> Result<SftpGuard, RemoteError> {
        let session = self.session(profile_id).await?;
        match session.sftp_guard().await {
            Ok(sftp) => Ok(sftp),
            Err(e) => {
                // SFTP 通道打不开通常意味着底层连接已死：作废缓存，让下次调用重连。
                self.invalidate(profile_id).await;
                Err(e)
            }
        }
    }

    /// 丢掉该 profile 缓存的 SFTP 子系统（SSH 连接保留）。下次 [`sftp`] 会重开。
    pub async fn recycle_sftp(&self, profile_id: &str) {
        let session = {
            let sessions = self.sessions.lock().await;
            sessions
                .get(profile_id)
                .map(|cached| cached.session.clone())
        };
        if let Some(session) = session {
            session.recycle_sftp().await;
        }
    }

    /// 作废该 profile 的缓存会话（连接错误后调用；下次访问触发重连）。
    pub async fn invalidate(&self, profile_id: &str) {
        let removed = self.sessions.lock().await.remove(profile_id);
        if removed.is_some() {
            self.emit_state(profile_id, status::DISCONNECTED, None);
        }
    }

    /// 断开全部会话（登出 / 退出时调用）。
    pub async fn disconnect_all(&self) {
        let mut sessions = self.sessions.lock().await;
        for (profile_id, _session) in sessions.drain() {
            self.emit_state(&profile_id, status::DISCONNECTED, None);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn snapshot(user_id: &str, user_root: std::path::PathBuf) -> AccountScopeSnapshot {
        AccountScopeSnapshot {
            tenant_id: "tenant".into(),
            user_id: user_id.into(),
            user_hash: format!("hash-{user_id}"),
            user_root,
            ..Default::default()
        }
    }

    #[tokio::test]
    async fn manager_observes_replaced_account_scope() {
        let dir = tempfile::tempdir().unwrap();
        let scope = Arc::new(AccountScope::new(snapshot("user-a", dir.path().join("a"))));
        let manager = ConnectionManager::new(
            Arc::clone(&scope),
            Arc::new(ApiKeyStore::new("stabledge-test-remote-scope".into())),
        );

        scope.replace(snapshot("user-b", dir.path().join("b")));

        assert_eq!(manager.account_scope.snapshot().user_id, "user-b");
        assert!(manager.cached_os("missing").await.is_none());
        manager.disconnect_all().await;
    }
}
