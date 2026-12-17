//! 会话状态视图与租约请求语境。

use super::*;

impl BrokerSession {
    /// 会话是否处于企业上下文。
    ///
    /// 以 `company_user_uuid` 而非 `enterprise_access` 判定：企业 token 可能还没换到
    /// （刚安装、刚切企业、上一次交换失败），但上下文归属在那之前就已经确定了。
    pub(super) fn is_company_scoped(&self) -> bool {
        !self.company_user_uuid.is_empty() || !self.company_uuid.is_empty()
    }

    /// 实际用于 `Authorization` 的 token：企业上下文用企业 token，否则用用户 token。
    ///
    /// 企业上下文下企业 token 缺失时返回空串，而**不是**回落到 user token。回落会把
    /// 个人凭据发到企业作用域的请求上——DAB 只会以 403 拒绝，而调用方看到的是一次
    /// 莫名的权限错误，真正的原因（企业 token 没换到）被掩盖了。
    pub(super) fn effective_token(&self) -> &str {
        if self.is_company_scoped() {
            &self.enterprise_access
        } else {
            &self.user_access
        }
    }

    /// `effective_token` 的失效时刻。缺 token 时为 0，任何 TTL 判定都不满足，从而强制
    /// 走续期而不是签出一份不可用的租约。
    pub(super) fn effective_expires_at(&self) -> i64 {
        if !self.is_company_scoped() {
            return self.user_expires_at;
        }
        if self.enterprise_access.is_empty() {
            return 0;
        }
        self.enterprise_expires_at
    }

    pub(super) fn op_context(&self) -> OpContext {
        OpContext {
            base_url: self.base_url.clone(),
            device_id: Some(self.device_id.clone()),
        }
    }

    pub(super) fn persisted(&self) -> PersistedSession {
        PersistedSession {
            user_access: self.user_access.clone(),
            refresh_token: self.refresh_token.clone(),
            username: self.username.clone(),
            refresh_expires_at: self.refresh_expires_at.clone(),
            must_change_password: self.must_change_password,
        }
    }

    pub(super) fn to_lease(&self, now: i64, scope: TokenScope) -> CredentialLease {
        let (token, expires_at) = match scope {
            TokenScope::Effective => (self.effective_token(), self.effective_expires_at()),
            TokenScope::UserFirst => (self.user_access.as_str(), self.user_expires_at),
        };
        CredentialLease {
            lease_id: uuid::Uuid::new_v4().to_string(),
            generation: self.generation,
            auth_context_id: self.auth_context_id.clone(),
            user_uuid: self.user_uuid.clone(),
            company_uuid: self.company_uuid.clone(),
            token: token.to_string(),
            backend_url: self.backend_url.clone(),
            agent_backend_url: self.agent_backend_url.clone(),
            device_uuid: self.device_id.clone(),
            issued_at: now,
            expires_at,
        }
    }
}

/// Sidecar / 宿主内部申请租约时的语境。
#[derive(Debug, Clone, Default)]
pub struct LeaseRequest {
    /// 调用方认为自己属于哪个登录上下文。`None` 表示"接受当前上下文"。
    ///
    /// 长任务必须填写：它在第一轮拿到 `auth_context_id` 后一直带着，用户中途登出
    /// 或切账号时后续轮次会被明确拒绝，而不是静默落到新身份下继续跑。
    pub auth_context_id: Option<String>,
    /// 调用方认为自己属于哪个企业。`None` 表示"接受当前企业"。
    pub company_uuid: Option<String>,
    /// 要求的最小剩余有效期。`None` 用 [`DEFAULT_MINIMUM_TTL_SECS`]。
    pub minimum_ttl_secs: Option<i64>,
    /// 要哪一种 token。默认 [`TokenScope::Effective`]。
    pub scope: TokenScope,
}

/// 租约里该放哪一个 token。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum TokenScope {
    /// 用于访问 DAB：企业上下文下是企业 token，个人上下文下是用户 token。
    #[default]
    Effective,
    /// 用于访问 userbackend 的 `op` 接口（列企业、切企业、读本人资料）。
    ///
    /// 必须与 `Effective` 分开：userbackend 只认 user-first token，把企业 token 发过去
    /// 会被拒；而 DAB 只认企业 token。两者混用是一类隐蔽的鉴权失败。
    UserFirst,
}

impl LeaseRequest {
    pub(super) fn ttl(&self) -> i64 {
        self.minimum_ttl_secs
            .unwrap_or(DEFAULT_MINIMUM_TTL_SECS)
            .clamp(0, MAX_MINIMUM_TTL_SECS)
    }
}

/// 宿主凭据状态的只读视图，供前端展示与宿主自身的 REST 调用使用。
#[derive(Debug, Clone)]
pub struct CredentialSnapshot {
    pub auth_context_id: String,
    pub generation: u64,
    /// 形如 `{origin}/api/v1`；「重置应用」据此定位本机受信设备凭证。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub base_url: String,
    pub user_uuid: String,
    pub username: Option<String>,
    pub company_uuid: String,
    pub backend_url: String,
    pub agent_backend_url: String,
    pub token_expires_at: i64,
    /// 当前会话是否处于 UB 强制改密状态（Q-91）。
    pub must_change_password: bool,
}
