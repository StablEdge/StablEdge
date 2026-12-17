//! Sidecar → Host 凭据租约路由。
//!
//! Sidecar 在**每次**访问 DAB 之前打这条路由取一份满足最小 TTL 的凭据。它取代了
//! 旧的"宿主异步把 token 推给 Sidecar"通道：推送是广播值，存在宿主已刷新但
//! Sidecar 尚未收到的窗口，而这条路由是同步的——拿到租约即保证 TTL 达标，拿不到
//! 就是结构化失败，不存在"拿到一份过期 token"的第三种结果。
//!
//! 鉴权沿用 Security Gateway 既有的 broker token 头，不新增未鉴权 loopback 接口。

use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    Json,
};
use serde::{Deserialize, Serialize};

use crate::credentials::{LeaseError, LeaseRequest, TokenScope};
use crate::security::server::{auth, SecurityState};

#[derive(Debug, Deserialize)]
pub(crate) struct CredentialLeaseRequest {
    /// 调用方所属登录上下文。长任务必须回填首轮拿到的值。
    #[serde(default)]
    auth_context_id: Option<String>,
    /// 调用方所属企业。`None` 表示接受宿主当前企业。
    #[serde(default)]
    company_uuid: Option<String>,
    /// 要求的最小剩余有效期（秒）。
    #[serde(default)]
    minimum_ttl_seconds: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CredentialLeaseResponse {
    lease_id: String,
    generation: u64,
    auth_context_id: String,
    user_uuid: String,
    company_uuid: String,
    token: String,
    backend_url: String,
    agent_backend_url: String,
    /// 本机设备标识，供受保护 Skill 的 `X-Device-UUID` 使用。随租约下发而不是单
    /// 独推给 Sidecar：它与 token 同属一份签发语境，分通道传就会错配。
    device_uuid: String,
    issued_at: i64,
    expires_at: i64,
}

/// 签发失败的结构化响应。
///
/// **绝不携带 token**——降级返回旧凭据正是本次改造要根除的行为。Sidecar 只能依据
/// `code` 与 `retryable` 决定重试或放弃。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CredentialLeaseError {
    code: String,
    message: String,
    retryable: bool,
    requires_reauth: bool,
}

type RouteResult = Result<Json<CredentialLeaseResponse>, (StatusCode, Json<CredentialLeaseError>)>;

pub(crate) async fn issue_credential_lease(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<CredentialLeaseRequest>,
) -> RouteResult {
    authorize(&state, &headers)?;

    let lease = state
        .credential_broker
        .ensure_lease(LeaseRequest {
            auth_context_id: request.auth_context_id,
            company_uuid: request.company_uuid,
            minimum_ttl_secs: request.minimum_ttl_seconds,
            // 这条路由只服务 Sidecar 访问 DAB；userbackend 的 `op` 接口由宿主自己
            // 用 UserFirst 直连，不经过 Sidecar，因此这里不开放 scope 协商。
            scope: TokenScope::Effective,
        })
        .await
        .map_err(lease_error)?;

    Ok(Json(CredentialLeaseResponse {
        lease_id: lease.lease_id,
        generation: lease.generation,
        auth_context_id: lease.auth_context_id,
        user_uuid: lease.user_uuid,
        company_uuid: lease.company_uuid,
        token: lease.token,
        backend_url: lease.backend_url,
        agent_backend_url: lease.agent_backend_url,
        device_uuid: lease.device_uuid,
        issued_at: lease.issued_at,
        expires_at: lease.expires_at,
    }))
}

fn authorize(
    state: &SecurityState,
    headers: &HeaderMap,
) -> Result<(), (StatusCode, Json<CredentialLeaseError>)> {
    if auth::token_matches(auth::supplied_token(headers), &state.security_token) {
        return Ok(());
    }
    Err((
        StatusCode::UNAUTHORIZED,
        Json(CredentialLeaseError {
            code: "CREDENTIAL_LEASE_UNAUTHORIZED".to_string(),
            message: "Security Gateway authentication failed".to_string(),
            retryable: false,
            requires_reauth: false,
        }),
    ))
}

/// 把租约错误映射成 HTTP 状态码。
///
/// 状态码的选择要让 Sidecar 的 HTTP 层在**不看 body** 的情况下也不会做错事：
/// - `401` 未登录 / 会话失效：Sidecar 的通用重试策略把 401 列为不可重试；
/// - `409` 上下文已变：语义上是"请求前提已不成立"，重试无用；
/// - `403` 强制改密（Q-91）：与 UB 同口径，不是 401——会话仍有效，不得走登出；
/// - `503` 临时故障：可重试。
fn lease_error(error: LeaseError) -> (StatusCode, Json<CredentialLeaseError>) {
    let status = match &error {
        LeaseError::NotAuthenticated | LeaseError::SessionInvalid(_) => StatusCode::UNAUTHORIZED,
        LeaseError::ContextChanged { .. } => StatusCode::CONFLICT,
        LeaseError::Transient(_) => StatusCode::SERVICE_UNAVAILABLE,
        LeaseError::PasswordChangeRequired(_) => StatusCode::FORBIDDEN,
    };
    let body = CredentialLeaseError {
        code: error.code().to_string(),
        message: error.to_string(),
        retryable: error.retryable(),
        requires_reauth: error.requires_reauth(),
    };
    tracing::warn!(
        "credential lease denied code={} retryable={} status={}",
        body.code,
        body.retryable,
        status.as_u16()
    );
    (status, Json(body))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dead_sessions_map_to_401_and_are_not_retryable() {
        for error in [
            LeaseError::NotAuthenticated,
            LeaseError::SessionInvalid("rt replayed".into()),
        ] {
            let (status, body) = lease_error(error);
            assert_eq!(status, StatusCode::UNAUTHORIZED);
            assert!(!body.0.retryable);
            assert!(body.0.requires_reauth);
        }
    }

    #[test]
    fn context_change_maps_to_conflict_and_is_not_retryable() {
        let (status, body) = lease_error(LeaseError::ContextChanged {
            requested: "old".into(),
            active: "new".into(),
        });
        assert_eq!(status, StatusCode::CONFLICT);
        assert!(!body.0.retryable);
        assert!(!body.0.requires_reauth);
    }

    #[test]
    fn password_change_required_maps_to_403_without_reauth() {
        let (status, body) = lease_error(LeaseError::PasswordChangeRequired("4223".into()));
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(body.0.code, "CREDENTIAL_PASSWORD_CHANGE_REQUIRED");
        assert!(!body.0.retryable);
        assert!(!body.0.requires_reauth);
    }

    #[test]
    fn transient_failure_maps_to_503_and_is_retryable() {
        let (status, body) = lease_error(LeaseError::Transient("connection reset".into()));
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
        assert!(body.0.retryable);
        assert!(!body.0.requires_reauth);
    }

    /// 成功响应的字段集是跨进程契约，由 `python/app/credentials/lease.py` 逐字段解析。
    ///
    /// 漏掉 `deviceUuid` 的后果不是解析失败而是静默降级：Sidecar 会得到空设备标识，
    /// 受保护 Skill 于是在本地被拒，错误看起来像权限问题而与租约无关。
    #[test]
    fn success_body_carries_every_field_the_sidecar_parses() {
        let body = CredentialLeaseResponse {
            lease_id: "l1".into(),
            generation: 3,
            auth_context_id: "ctx".into(),
            user_uuid: "u".into(),
            company_uuid: "c".into(),
            token: "jwt".into(),
            backend_url: "https://api".into(),
            agent_backend_url: "https://dab".into(),
            device_uuid: "device".into(),
            issued_at: 100,
            expires_at: 700,
        };

        let json: serde_json::Value =
            serde_json::from_str(&serde_json::to_string(&body).expect("serialize")).expect("parse");

        for key in [
            "leaseId",
            "generation",
            "authContextId",
            "userUuid",
            "companyUuid",
            "token",
            "backendUrl",
            "agentBackendUrl",
            "deviceUuid",
            "issuedAt",
            "expiresAt",
        ] {
            assert!(json.get(key).is_some(), "missing wire field {key}");
        }
    }

    #[test]
    fn error_bodies_never_carry_a_token() {
        // 失败响应的字段集里没有 token 位；这条测试锁住形状，防止后来者
        // "顺手"加一个 fallback token 字段把旧行为带回来。
        let (_, body) = lease_error(LeaseError::Transient("x".into()));
        let json = serde_json::to_string(&body.0).expect("serialize");
        assert!(!json.contains("token"));
        assert!(json.contains("\"code\""));
        assert!(json.contains("\"retryable\""));
    }
}
