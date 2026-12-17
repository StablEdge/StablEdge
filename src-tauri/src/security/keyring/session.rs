//! Auth Session 域（P2-4）：整份登录会话 JSON 存单条 keyring 键，v2 按账号作用域登记。

use crate::security::credential_registry::CredentialLocator;
use crate::security::error::SecurityError;
use serde::{Deserialize, Serialize};
use specta::Type;

use super::ApiKeyStore;

/// 会话删不掉时要不要先记账、照常退出。只有 Linux 会碰上锁着或不应答的钥匙串；其余平台
/// 删失败照旧报错。
const DEFER_FAILED_SESSION_DELETE: bool = cfg!(target_os = "linux");
const SESSION_RESOURCE: &str = "userbackend";
const SESSION_SLOT: &str = "session";

/// 清掉会话的结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ClearOutcome {
    /// 从钥匙串里删掉了。
    Deleted,
    /// 钥匙串暂时不能用，条目记在待删账上；从现在起当作已删，以后补删。
    Deferred,
}

pub(super) fn session_locator(
    scope: &crate::state::AccountScopeSnapshot,
) -> Result<CredentialLocator, SecurityError> {
    CredentialLocator::for_scope(
        scope,
        crate::security::credential_registry::CredentialKind::AuthSession,
        SESSION_RESOURCE,
        SESSION_SLOT,
    )
}

/// 登录会话在 keyring 中的序列化形状。
///
/// 整份 JSON 存入**单条** keyring 键（user 字段 = `<tenant_id>:<user_hash>:<slot>`），
/// 避免 access_token / refresh_token 分开存储导致 RT rotation 时的一致性窗口。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AuthSession {
    pub access_token: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refresh_token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
    /// 服务端签发 refresh session 时确定的固定截止时间（RFC 3339）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refresh_expires_at: Option<String>,
    /// UB 强制改密标志（Q-91）。旧版本写入的会话没有这个字段，按 false 读。
    #[serde(default)]
    pub must_change_password: bool,
    pub saved_at: f64,
}

impl ApiKeyStore {
    /// 组装 keyring user 字段：`<tenant_id>:<user_hash>:<slot>`。
    ///
    /// `tenant_id` / `user_hash` 均来自宿主持久化的 active identity。
    pub(super) fn session_key(tenant_id: &str, user_hash: &str) -> String {
        format!("{tenant_id}:{user_hash}:session")
    }

    /// 该用户名下所有 slot 的前缀（含尾部 `:`），用于 `clear` 时的前缀匹配。
    pub(super) fn session_prefix(tenant_id: &str, user_hash: &str) -> String {
        format!("{tenant_id}:{user_hash}:")
    }

    /// 从 OS keyring 读取并反序列化 [`AuthSession`]。
    ///
    /// 条目不存在时返回 `Ok(None)` 而非错误——首次使用或已登出均为正常场景。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub fn load_auth_session(
        &self,
        tenant_id: &str,
        user_hash: &str,
    ) -> Result<Option<AuthSession>, SecurityError> {
        let key = Self::session_key(tenant_id, user_hash);
        if self.is_delete_pending(&key) {
            return Ok(None);
        }
        self.read_raw(&key)?
            .map(|json| {
                serde_json::from_str(&json)
                    .map_err(|e| SecurityError::Keyring(format!("deserialize: {e}")))
            })
            .transpose()
    }

    pub fn store_v2_auth_session(
        &self,
        scope: &crate::state::AccountScopeSnapshot,
        session: &AuthSession,
    ) -> Result<(), SecurityError> {
        let registry = crate::security::credential_registry::CredentialRegistry::for_scope(scope)?;
        let locator = session_locator(scope)?;
        let legacy = Self::session_key(&scope.tenant_id, &scope.user_hash);
        let json = serde_json::to_string(session)
            .map_err(|error| SecurityError::Keyring(format!("serialize: {error}")))?;
        // 先补删旧账：否则下面刚写进去的会话会被以后的补删误删。
        self.purge_pending_deletes();
        registry.store_secret(
            self,
            &locator,
            &json,
            Some(&legacy),
            crate::security::credential_registry::LEGACY_KEY_GC_MIN_VERSION,
        )?;
        self.forget_pending_delete(&locator.keyring_key()?);
        Ok(())
    }

    pub fn load_v2_auth_session(
        &self,
        scope: &crate::state::AccountScopeSnapshot,
    ) -> Result<Option<AuthSession>, SecurityError> {
        let registry = crate::security::credential_registry::CredentialRegistry::for_scope(scope)?;
        let locator = session_locator(scope)?;
        if self.has_pending_deletes() {
            self.purge_pending_deletes();
        }
        // 记了账的会话当作已经退出：不读、也不从旧槽搬回来。
        if self.is_delete_pending(&locator.keyring_key()?) {
            return Ok(None);
        }
        let legacy: Vec<String> = [Self::session_key(&scope.tenant_id, &scope.user_hash)]
            .into_iter()
            .filter(|key| !self.is_delete_pending(key))
            .collect();
        registry
            .load_with_legacy(
                self,
                &locator,
                &legacy,
                crate::security::credential_registry::LEGACY_KEY_GC_MIN_VERSION,
            )?
            .map(|json| {
                serde_json::from_str(&json)
                    .map_err(|error| SecurityError::Keyring(format!("deserialize: {error}")))
            })
            .transpose()
    }

    /// 退出登录时清掉会话。Linux 上钥匙串锁着或不应答时不卡住、不弹框：把条目记账后
    /// 返回 [`ClearOutcome::Deferred`]，从此读不出这份会话，等钥匙串能用时补删。
    pub(crate) fn clear_v2_auth_session(
        &self,
        scope: &crate::state::AccountScopeSnapshot,
    ) -> Result<ClearOutcome, SecurityError> {
        self.clear_session_with_policy(scope, DEFER_FAILED_SESSION_DELETE)
    }

    /// `defer` 单独成参数，是为了在 Windows 上也能测记账这条路。
    pub(super) fn clear_session_with_policy(
        &self,
        scope: &crate::state::AccountScopeSnapshot,
        defer: bool,
    ) -> Result<ClearOutcome, SecurityError> {
        let registry = crate::security::credential_registry::CredentialRegistry::for_scope(scope)?;
        let locator = session_locator(scope)?;
        let legacy = [Self::session_key(&scope.tenant_id, &scope.user_hash)];
        let error = match registry.delete_secret(self, &locator, &legacy) {
            Ok(()) => return Ok(ClearOutcome::Deleted),
            Err(error) => error,
        };
        if !(defer && error.is_keyring_access()) {
            return Err(error);
        }
        let keys = [locator.keyring_key()?, legacy[0].clone()];
        if !self.defer_deletes(&keys)? {
            return Err(error);
        }
        tracing::warn!(error = %error, "session delete deferred until the keyring is usable");
        Ok(ClearOutcome::Deferred)
    }
}

#[cfg(test)]
mod tests {
    use super::AuthSession;

    #[test]
    fn auth_session_serializes_in_camel_case() {
        let session = AuthSession {
            access_token: "AT".into(),
            refresh_token: Some("RT".into()),
            username: Some("alice".into()),
            refresh_expires_at: Some("2026-09-30T00:00:00Z".into()),
            must_change_password: true,
            saved_at: 12.5,
        };
        let json = serde_json::to_string(&session).expect("serialize");
        // Field naming is camelCase per the `#[serde(rename_all)]` attribute.
        assert!(json.contains(r#""accessToken":"AT""#));
        assert!(json.contains(r#""refreshToken":"RT""#));
        assert!(json.contains(r#""username":"alice""#));
        assert!(json.contains(r#""refreshExpiresAt":"2026-09-30T00:00:00Z""#));
        assert!(json.contains(r#""mustChangePassword":true,"savedAt":12.5"#));
    }

    #[test]
    fn auth_session_round_trips_through_serde() {
        let session = AuthSession {
            access_token: "AT".into(),
            refresh_token: Some("RT".into()),
            username: Some("alice".into()),
            refresh_expires_at: Some("2026-09-30T00:00:00Z".into()),
            must_change_password: false,
            saved_at: 12.5,
        };
        let json = serde_json::to_string(&session).expect("serialize");
        let parsed: AuthSession = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(parsed.access_token, session.access_token);
        assert_eq!(parsed.refresh_token, session.refresh_token);
        assert_eq!(parsed.username, session.username);
        assert_eq!(parsed.refresh_expires_at, session.refresh_expires_at);
        assert_eq!(parsed.saved_at, session.saved_at);
    }

    #[test]
    fn auth_session_skips_optional_fields_when_absent() {
        let session = AuthSession {
            access_token: "only".into(),
            refresh_token: None,
            username: None,
            refresh_expires_at: None,
            must_change_password: false,
            saved_at: 0.0,
        };
        let json = serde_json::to_string(&session).expect("serialize");
        assert!(!json.contains("refreshToken"));
        assert!(!json.contains("username"));
        assert!(!json.contains("refreshExpiresAt"));
        assert!(json.contains(r#""accessToken":"only""#));
    }

    #[test]
    fn auth_session_accepts_payload_without_optional_fields() {
        let parsed: AuthSession =
            serde_json::from_str(r#"{"accessToken":"AT","savedAt":1.0}"#).expect("deserialize");
        assert_eq!(parsed.access_token, "AT");
        assert!(parsed.refresh_token.is_none());
        assert!(parsed.username.is_none());
        assert!(parsed.refresh_expires_at.is_none());
        assert!(!parsed.must_change_password, "旧会话缺字段时按 false 读");
        assert_eq!(parsed.saved_at, 1.0);
    }
}
