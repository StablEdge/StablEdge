//! 宿主权威凭据域。
//!
//! 唯一对外入口是 [`CredentialBroker`]：所有需要访问 userbackend / DAB 的代码都
//! 必须先向它申请 [`CredentialLease`]，不允许自己持有或缓存 token。
//!
//! 设计背景与不变量见 [`broker`] 的模块文档。

mod broker;
pub mod codes;
#[cfg_attr(feature = "me", allow(dead_code))]
pub mod device_trust;
// 只由团队版统一同步推送发（Me 不编 `sync/`，D12b）。
#[cfg_attr(feature = "me", allow(dead_code))]
pub mod invalidated_event;
pub mod jwt;
mod lease;
pub mod origin_allowlist;
pub mod password_change_event;
pub mod password_change_report;
pub mod password_change_required;
pub mod password_changed;
#[cfg(not(feature = "me"))]
mod registered_origins;
#[cfg(not(feature = "me"))]
use registered_origins::REGISTERED_UB_ORIGINS;
/// 个人版没有账号后端，不登记任何 UB 源站；导出时生成的 `registered_origins.rs` 随剥离清单删掉。
#[cfg(feature = "me")]
const REGISTERED_UB_ORIGINS: &[&str] = &[];
pub mod userbackend;
/// 邀请码加入企业（终端桥与图形版入口共用）。
pub mod userbackend_invite;

pub use broker::{
    CredentialBroker, CredentialSnapshot, LeaseRequest, PersistedSession, SessionInit, SessionSink,
    TokenScope,
};
pub use lease::{CredentialLease, LeaseError};
pub use userbackend::UserBackendClient;

/// 命令签名带不出来、前端要用的登录会话事件 payload（会话失效、强制改密），
/// 由 `codegen::export_command_bindings` 一行接入，导出到 `src/generated/commands.ts`。
#[cfg(feature = "codegen")]
pub(crate) fn register_specta_types(
    builder: tauri_specta::Builder<tauri::Wry>,
) -> tauri_specta::Builder<tauri::Wry> {
    builder
        .typ::<invalidated_event::AuthSessionInvalidatedPayload>()
        .typ::<password_change_event::AuthPasswordChangePayload>()
}

use crate::security::{ApiKeyStore, AuthManager, AuthSession};
use crate::state::AccountScope;
use std::sync::Arc;

/// 把凭据会话落到 OS keyring 的 [`SessionSink`] 实现。
///
/// 复用 [`AuthSession`] 的单键整份 JSON 形状——access 与 refresh 分键存储会在 RT
/// 轮转时产生一致性窗口，这正是 keyring 层当初合并成一条记录的原因。
///
/// keyring 槽位每次写入时**重新**从 [`AccountScope`] 取，而不是构造时快照：作用域
/// 会随运行期切账号原子替换，用旧快照会把新账号的凭据写进旧账号的槽位。
pub struct KeyringSessionSink {
    keyring: Arc<ApiKeyStore>,
    account_scope: Arc<AccountScope>,
    auth: Arc<AuthManager>,
}

impl KeyringSessionSink {
    pub fn new(
        keyring: Arc<ApiKeyStore>,
        account_scope: Arc<AccountScope>,
        auth: Arc<AuthManager>,
    ) -> Self {
        Self {
            keyring,
            account_scope,
            auth,
        }
    }

    fn slot(&self) -> crate::state::AccountScopeSnapshot {
        self.account_scope.snapshot()
    }

    /// 删除 keyring 会话前把"登录名 → 存储作用域"落进 system.db。
    ///
    /// 升级后首启若续期失败会走撤销路径先清 keyring；这份会话里的登录名是新 ID
    /// 形态下认领旧数据根的唯一线索，不先记下来，用户重新登录就会拿到空目录。
    fn remember_owner(&self, scope: &crate::state::AccountScopeSnapshot) {
        let Ok(Some(identity)) = self.auth.load_active_identity() else {
            return;
        };
        let Ok(Some(session)) = self.keyring.load_v2_auth_session(scope) else {
            return;
        };
        let Some(username) = session.username.filter(|value| !value.trim().is_empty()) else {
            return;
        };
        if let Err(error) = self.auth.record_scope_owner(
            &username,
            &identity.scope_user_id,
            &identity.scope_tenant_id,
        ) {
            tracing::warn!(%error, "failed to record storage scope owner before revoking session");
        }
    }
}

impl SessionSink for KeyringSessionSink {
    /// 存文件时（Linux 终端版无钥匙串、Windows 无凭据集会话）写不进去不算失败
    /// （`unsaved_session::keep`）：登录与续期都照常换上新会话，只在内存里有效并在 `auth.status`
    /// 里明说；系统钥匙串 / 凭据管理器上照旧报错。
    fn persist(&self, session: &PersistedSession) -> Result<(), String> {
        use crate::security::keyring::unsaved_session;
        match self.store(session) {
            Ok(()) => {
                unsaved_session::forget();
                Ok(())
            }
            Err(detail) if unsaved_session::keep(&detail) => Ok(()),
            Err(detail) => Err(detail),
        }
    }

    fn clear(&self) {
        crate::security::keyring::unsaved_session::forget();
        self.clear_stored();
    }
}

impl KeyringSessionSink {
    fn store(&self, session: &PersistedSession) -> Result<(), String> {
        let scope = self.slot();
        self.keyring
            .store_v2_auth_session(
                &scope,
                &AuthSession {
                    access_token: session.user_access.clone(),
                    refresh_token: Some(session.refresh_token.clone()),
                    username: session.username.clone(),
                    refresh_expires_at: session.refresh_expires_at.clone(),
                    must_change_password: session.must_change_password,
                    // 前端 Date.now() 与历史 AuthSession 契约均使用毫秒。
                    saved_at: (jwt::now_secs() as f64) * 1000.0,
                },
            )
            .map_err(|error| error.to_string())
    }

    fn clear_stored(&self) {
        let scope = self.slot();
        self.remember_owner(&scope);
        // 登出的本地部分已经完成；keyring 清理失败只记日志，不阻塞用户。Linux 上钥匙串
        // 锁着时会话记进待删账本（Deferred），以后补删，期间读不出来。
        match self.keyring.clear_v2_auth_session(&scope) {
            Ok(crate::security::keyring::ClearOutcome::Deleted) => {}
            Ok(crate::security::keyring::ClearOutcome::Deferred) => {
                tracing::warn!("persisted credential session delete deferred");
            }
            Err(error) => {
                tracing::warn!("failed to clear persisted credential session: {error}");
            }
        }
    }
}
