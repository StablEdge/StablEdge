//! 凭据租约与其错误分类。

use serde::{Deserialize, Serialize};

/// 一次 DAB 请求的凭据租约。
///
/// 租约把"token"与"它属于哪个登录上下文、哪个企业、哪一代凭据、什么时候失效"
/// 绑成一个不可分割的值。Sidecar 拿到租约即拿到完整的调用语境，不需要再从别处
/// 拼 `backend_url` 或企业身份——那正是旧推送通道产生错配的地方。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialLease {
    /// 本次签发的唯一标识，仅用于日志关联。
    pub lease_id: String,
    /// 凭据代号，单调递增。用于拒绝旧代提交，也用于判定"重试拿到的确实是更新的
    /// 凭据"而不是同一份过期 token。
    pub generation: u64,
    /// 登录上下文标识。登出、切账号会换新值，据此作废跨上下文的续租请求。
    pub auth_context_id: String,
    pub user_uuid: String,
    /// 租约绑定的企业。空串表示个人上下文。
    pub company_uuid: String,
    /// 用于 `Authorization: Bearer` 的实际 token（企业上下文下为企业 token）。
    pub token: String,
    /// userbackend 源站，供 Sidecar 组装非 DAB 的后端调用。
    pub backend_url: String,
    /// DAB 源站。
    pub agent_backend_url: String,
    /// 本机设备标识，供受保护 Skill 的 `X-Device-UUID` 使用。
    ///
    /// 随租约下发而不是单独推给 Sidecar：设备标识与 token 属于同一份签发语境，
    /// 分两条通道传就会出现"token 已换、设备标识还是上一份"的错配。
    pub device_uuid: String,
    pub issued_at: i64,
    pub expires_at: i64,
}

impl CredentialLease {
    /// 租约在 `now` 时刻的剩余有效秒数（不为负）。
    pub fn remaining_secs(&self, now: i64) -> i64 {
        // `saturating_sub` 只在 i64 边界饱和；过期租约必须显式夹到 0。
        self.expires_at.saturating_sub(now).max(0)
    }

    /// 是否满足调用方要求的最小 TTL。
    pub fn satisfies(&self, now: i64, minimum_ttl_secs: i64) -> bool {
        self.remaining_secs(now) >= minimum_ttl_secs
    }

    /// 构造一份指向 `origin` 的测试租约。
    ///
    /// 给那些"只是需要一个 DAB 客户端"的测试用，免得每处都手抄十个字段——手抄的代价
    /// 是字段增删时要改一堆无关测试。
    #[cfg(test)]
    pub fn for_tests(origin: &str) -> Self {
        Self {
            lease_id: "test-lease".to_string(),
            generation: 1,
            auth_context_id: "test-ctx".to_string(),
            user_uuid: "test-user".to_string(),
            company_uuid: "test-company".to_string(),
            token: "test-token".to_string(),
            backend_url: origin.to_string(),
            agent_backend_url: origin.to_string(),
            device_uuid: "test-device".to_string(),
            issued_at: 0,
            expires_at: i64::MAX,
        }
    }
}

/// 租约签发失败的分类。
///
/// 分类决定调用方能做什么，因此不能合并：`Transient` 可以重试，`SessionInvalid`
/// 必须重新登录，`ContextChanged` 意味着请求本身已经过时、重试也没有意义。
///
/// 所有分支都**不携带任何 token**——签发失败时返回旧 token 正是要根除的行为。
#[derive(Debug, Clone, thiserror::Error)]
pub enum LeaseError {
    /// 宿主当前没有登录会话。
    #[error("no active credential session")]
    NotAuthenticated,

    /// 请求绑定的登录上下文或企业与宿主当前作用域不符。
    ///
    /// 典型来源：用户已切企业/登出，但某条长任务的后续轮次仍在用旧语境申请续租。
    /// 必须拒绝而不是"就用当前作用域续一份"，否则长任务会静默串到新企业下执行。
    #[error("credential context changed: requested {requested}, active {active}")]
    ContextChanged { requested: String, active: String },

    /// 会话已不可恢复（refresh token 被拒 / 会话被撤销）。刷新无用，需重新登录。
    #[error("credential session is no longer valid: {0}")]
    SessionInvalid(String),

    /// 临时失败（网络、超时、服务端 5xx）。可以重试。
    #[error("credential renewal temporarily failed: {0}")]
    Transient(String),

    /// UB 首次登录强制改密门禁（Q-91）：会话仍有效，但改密前不签发访问 DAB / 业务接口的
    /// token。不可重试（改密前重试必然再被拒），也**不**要求重新登录。
    #[error("password change required: {0}")]
    PasswordChangeRequired(String),
}

impl LeaseError {
    /// 稳定 wire code，跨进程传给 Sidecar 与前端。
    pub fn code(&self) -> &'static str {
        match self {
            Self::NotAuthenticated => "CREDENTIAL_NOT_AUTHENTICATED",
            Self::ContextChanged { .. } => "CREDENTIAL_CONTEXT_CHANGED",
            Self::SessionInvalid(_) => "CREDENTIAL_SESSION_INVALID",
            Self::Transient(_) => "CREDENTIAL_TEMPORARILY_UNAVAILABLE",
            Self::PasswordChangeRequired(_) => super::password_change_required::HOST_ERROR_CODE,
        }
    }

    /// 同一条请求原地重试是否可能成功。
    ///
    /// 只有 `Transient` 为真。`ContextChanged` 虽然"换个语境会成功"，但那已是另
    /// 一条请求，原请求重试永远失败，因此为假。
    pub fn retryable(&self) -> bool {
        matches!(self, Self::Transient(_))
    }

    /// 是否需要用户重新登录。
    pub fn requires_reauth(&self) -> bool {
        matches!(self, Self::NotAuthenticated | Self::SessionInvalid(_))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lease(expires_at: i64) -> CredentialLease {
        CredentialLease {
            lease_id: "l1".into(),
            generation: 1,
            auth_context_id: "ctx".into(),
            user_uuid: "u".into(),
            company_uuid: "c".into(),
            token: "t".into(),
            backend_url: "https://api".into(),
            agent_backend_url: "https://dab".into(),
            device_uuid: "device".into(),
            issued_at: 0,
            expires_at,
        }
    }

    #[test]
    fn remaining_secs_clamps_at_zero() {
        assert_eq!(lease(100).remaining_secs(40), 60);
        assert_eq!(lease(100).remaining_secs(400), 0);
    }

    #[test]
    fn satisfies_requires_the_full_minimum_ttl() {
        let l = lease(100);
        assert!(l.satisfies(40, 60));
        assert!(!l.satisfies(41, 60));
        // 已过期的租约不能满足任何非零 TTL 要求。
        assert!(!lease(10).satisfies(20, 1));
    }

    #[test]
    fn only_transient_failures_are_retryable() {
        assert!(LeaseError::Transient("timeout".into()).retryable());
        assert!(!LeaseError::NotAuthenticated.retryable());
        assert!(!LeaseError::SessionInvalid("rt rejected".into()).retryable());
        assert!(!LeaseError::PasswordChangeRequired("4223".into()).retryable());
        assert!(!LeaseError::ContextChanged {
            requested: "a".into(),
            active: "b".into()
        }
        .retryable());
    }

    #[test]
    fn reauth_is_required_only_for_dead_sessions() {
        assert!(LeaseError::NotAuthenticated.requires_reauth());
        assert!(LeaseError::SessionInvalid("x".into()).requires_reauth());
        assert!(!LeaseError::Transient("x".into()).requires_reauth());
        // 强制改密不是会话失效：登出会把用户从改密页踢到登录页，再登录仍会被挡。
        assert!(!LeaseError::PasswordChangeRequired("x".into()).requires_reauth());
        assert!(!LeaseError::ContextChanged {
            requested: "a".into(),
            active: "b".into()
        }
        .requires_reauth());
    }

    /// 前端 `src/features/auth/credentialSessionInvalid.ts` 靠 message 里的 `code=4219` / `code=4220`
    /// 识别「refresh 会话已被服务端判死」并登出（预检直接拿到这段文本，流内经 sidecar 原样透传）。
    /// 这里锁住 Display 的文本形态；改格式必须同步前端判定，否则失效会话又会只出一张原始错误卡。
    #[test]
    fn session_invalid_display_keeps_the_business_code_segment() {
        use crate::credentials::userbackend::code;
        for business_code in [code::REFRESH_INVALID, code::REFRESH_REPLAYED] {
            // 与 `broker/renewal.rs::classify_op_error` 拼出的 detail 同形。
            let detail = format!("code={business_code} status=401: rejected");
            let error = LeaseError::SessionInvalid(detail.clone());
            assert_eq!(error.code(), "CREDENTIAL_SESSION_INVALID");
            assert_eq!(
                error.to_string(),
                format!("credential session is no longer valid: {detail}")
            );
            assert!(error
                .to_string()
                .contains(&format!(": code={business_code} status=")));
        }
        assert_eq!(code::REFRESH_INVALID, 4219);
        assert_eq!(code::REFRESH_REPLAYED, 4220);
    }

    #[test]
    fn codes_are_distinct_and_stable() {
        let codes = [
            LeaseError::NotAuthenticated.code(),
            LeaseError::SessionInvalid("x".into()).code(),
            LeaseError::Transient("x".into()).code(),
            LeaseError::PasswordChangeRequired("x".into()).code(),
            LeaseError::ContextChanged {
                requested: "a".into(),
                active: "b".into(),
            }
            .code(),
        ];
        assert_eq!(
            codes.iter().collect::<std::collections::HashSet<_>>().len(),
            codes.len()
        );
        assert_eq!(
            LeaseError::NotAuthenticated.code(),
            "CREDENTIAL_NOT_AUTHENTICATED"
        );
        assert_eq!(
            LeaseError::PasswordChangeRequired("x".into()).code(),
            "CREDENTIAL_PASSWORD_CHANGE_REQUIRED"
        );
    }
}
