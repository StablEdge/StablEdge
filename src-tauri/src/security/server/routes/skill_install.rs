//! `/secure/skills/install/*`：sidecar 发起的 Skill 安装事务（与 UI command 共用同一服务）。
//!
//! | 路径 | 请求 | 返回 |
//! |---|---|---|
//! | `/secure/skills/install/preview` | `SkillInstallPreviewRequest` | `SkillInstallPreviewResult` |
//! | `/secure/skills/install/commit` | `SkillInstallCommitRequest` | `SkillInstallCommitResult` |
//! | `/secure/skills/install/commit-many` | `SkillInstallCommitManyRequest`（camelCase） | `SkillInstallBatchResult` |
//! | `/secure/skills/install/rescan` | — | `u32` |
//! | `/secure/skills/install/approval` | `ApprovalRegisterRequest` | `ApprovalRegistered` |
//!
//! commit / commit-many 先过宿主审批核验（`approval_ticket::gate`）：需要审批时必须有用户已批准、
//! 与本次提交内容一致的票据。设置页 Tauri 命令直接调服务层，不经过这里。

use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::post,
    Json, Router,
};
use serde::{Deserialize, Serialize};

use crate::security::approval_ticket::decide::InstallKind;
use crate::security::approval_ticket::gate::{
    check_commit, external_session_of, CommitTarget, GateRejection, InstallClaim,
};
use crate::security::approval_ticket::{
    codes as approval_codes, now_secs, tickets, turns, validate_registration, TicketBinding,
    TicketRequest,
};
use crate::security::server::{auth, SecurityState};
use crate::security::skill_install::{
    SkillInstallBatchResult, SkillInstallCommitManyRequest, SkillInstallCommitRequest,
    SkillInstallCommitResult, SkillInstallError, SkillInstallPreviewRequest,
    SkillInstallPreviewResult,
};

/// 与 `python/app/skills/constants.py` 的 `SKILL_INSTALL_*_ROUTE` 一致。
pub(crate) const ROUTE_PREVIEW: &str = "/secure/skills/install/preview";
pub(crate) const ROUTE_COMMIT: &str = "/secure/skills/install/commit";
pub(crate) const ROUTE_COMMIT_MANY: &str = "/secure/skills/install/commit-many";
pub(crate) const ROUTE_RESCAN: &str = "/secure/skills/install/rescan";
pub(crate) const ROUTE_APPROVAL: &str = "/secure/skills/install/approval";

/// 五条路由；由 `build_router` 并入总路由，鉴权中间件照旧作用于它们。
pub(crate) fn router() -> Router<SecurityState> {
    Router::new()
        .route(ROUTE_PREVIEW, post(preview))
        .route(ROUTE_COMMIT, post(commit))
        .route(ROUTE_COMMIT_MANY, post(commit_many))
        .route(ROUTE_RESCAN, post(rescan))
        .route(ROUTE_APPROVAL, post(register_approval))
}

/// sidecar 弹确认卡前登记票据：单个候选带 id + 哈希，批量带 id 列表。
#[derive(Debug, Deserialize)]
pub(crate) struct ApprovalRegisterRequest {
    approval_id: String,
    thread_id: String,
    preview_token: String,
    #[serde(default)]
    candidate_id: Option<String>,
    #[serde(default)]
    candidate_hash: Option<String>,
    #[serde(default)]
    candidate_ids: Option<Vec<String>>,
}

#[derive(Serialize)]
pub(crate) struct ApprovalRegistered {
    registered: bool,
}

type RouteResult<T> = Result<Json<T>, (StatusCode, Json<GatewayError>)>;

#[derive(Serialize)]
pub(crate) struct GatewayError {
    code: String,
    message: String,
    retryable: bool,
    /// 审批核验拒绝时 `decide()` 给出的原因码（如 `profile_insufficient`）；sidecar 据此映射提示。
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<String>,
}

fn gate_error(code: &'static str, reason: Option<&str>) -> (StatusCode, Json<GatewayError>) {
    let message = match reason {
        Some(reason) => format!("{code}: install requires user approval (reason={reason})"),
        None => code.to_string(),
    };
    // 缺必填参数是请求本身不合法；其余审批拒绝是权限问题。
    let status = if code == approval_codes::SKILL_INSTALL_APPROVAL_FIELD_REQUIRED {
        StatusCode::BAD_REQUEST
    } else {
        StatusCode::FORBIDDEN
    };
    (
        status,
        Json(GatewayError {
            code: code.to_string(),
            message,
            retryable: false,
            reason: reason.map(str::to_owned),
        }),
    )
}

fn rejection(rejection: GateRejection) -> (StatusCode, Json<GatewayError>) {
    gate_error(rejection.code, Some(rejection.reason))
}

async fn gate(
    state: &SecurityState,
    claim: InstallClaim,
    preview_token: &str,
    binding: TicketBinding,
) -> Result<(), (StatusCode, Json<GatewayError>)> {
    let risks = state.skill_install.preview_risk_codes(preview_token).await;
    let (user_root, thread) = (state.user_root(), claim.thread_id.clone());
    // 推导查库是阻塞 IO；中断按外部会话处理（fail closed）。
    let external_session = tokio::task::spawn_blocking(move || {
        external_session_of(Some(&user_root), thread.as_deref())
    })
    .await
    .unwrap_or(true);
    let target = CommitTarget {
        kind: InstallKind::Skill,
        preview_token,
        binding,
        host_risk_codes: &risks,
    };
    check_commit(
        &claim,
        target,
        external_session,
        turns::global(),
        tickets(),
        now_secs(),
    )
    .map(|_| ())
    .map_err(rejection)
}

pub(crate) async fn register_approval(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<ApprovalRegisterRequest>,
) -> RouteResult<ApprovalRegistered> {
    authorize(&state, &headers)?;
    validate_registration(
        InstallKind::Skill,
        &request.approval_id,
        &request.thread_id,
        &request.preview_token,
    )
    .map_err(|code| gate_error(code, None))?;
    let binding = match (
        request.candidate_ids,
        request.candidate_id,
        request.candidate_hash,
    ) {
        (Some(ids), None, None) => TicketBinding::batch(&ids),
        (None, Some(id), Some(hash)) => TicketBinding::Candidate { id, hash },
        _ => {
            return Err(gate_error(
                approval_codes::SKILL_INSTALL_APPROVAL_INVALID,
                None,
            ))
        }
    };
    if state
        .skill_install
        .preview_risk_codes_for(&request.preview_token, &binding)
        .await
        .is_none()
    {
        return Err(gate_error(
            approval_codes::SKILL_INSTALL_APPROVAL_PREVIEW_MISSING,
            None,
        ));
    }
    let ticket = TicketRequest {
        kind: InstallKind::Skill,
        approval_id: &request.approval_id,
        thread_id: &request.thread_id,
        preview_token: &request.preview_token,
        binding,
    };
    tickets()
        .register(ticket, now_secs())
        .map(|()| Json(ApprovalRegistered { registered: true }))
        .map_err(|code| gate_error(code, None))
}

pub(crate) async fn preview(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<SkillInstallPreviewRequest>,
) -> RouteResult<SkillInstallPreviewResult> {
    authorize(&state, &headers)?;
    state
        .skill_install
        .preview(request)
        .await
        .map(Json)
        .map_err(route_error)
}

pub(crate) async fn commit(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<SkillInstallCommitRequest>,
) -> RouteResult<SkillInstallCommitResult> {
    authorize(&state, &headers)?;
    let claim = InstallClaim {
        approval_id: request.approval_id.clone(),
        thread_id: request.thread_id.clone(),
        turn_id: request.turn_id.clone(),
    };
    let binding = TicketBinding::Candidate {
        id: request.candidate_id.clone(),
        hash: request.candidate_hash.clone(),
    };
    gate(&state, claim, &request.preview_token, binding).await?;
    state
        .skill_install
        .commit(request)
        .await
        .map(Json)
        .map_err(route_error)
}

pub(crate) async fn commit_many(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<SkillInstallCommitManyRequest>,
) -> RouteResult<SkillInstallBatchResult> {
    authorize(&state, &headers)?;
    let claim = InstallClaim {
        approval_id: request.approval_id.clone(),
        thread_id: request.thread_id.clone(),
        turn_id: request.turn_id.clone(),
    };
    let binding = TicketBinding::batch(&request.candidate_ids);
    gate(&state, claim, &request.preview_token, binding).await?;
    state
        .skill_install
        .commit_many(request)
        .await
        .map(Json)
        .map_err(route_error)
}

pub(crate) async fn rescan(
    State(state): State<SecurityState>,
    headers: HeaderMap,
) -> RouteResult<u32> {
    authorize(&state, &headers)?;
    state
        .skill_install
        .rescan()
        .await
        .map(Json)
        .map_err(route_error)
}

fn authorize(
    state: &SecurityState,
    headers: &HeaderMap,
) -> Result<(), (StatusCode, Json<GatewayError>)> {
    if auth::token_matches(auth::supplied_token(headers), &state.security_token) {
        Ok(())
    } else {
        Err((
            StatusCode::UNAUTHORIZED,
            Json(GatewayError {
                code: "SKILL_INSTALL_UNAUTHORIZED".to_string(),
                message: "Security Gateway authentication failed".to_string(),
                retryable: false,
                reason: None,
            }),
        ))
    }
}

fn route_error(error: SkillInstallError) -> (StatusCode, Json<GatewayError>) {
    let status = match error {
        SkillInstallError::SidecarUnavailable
        | SkillInstallError::ReloadFailed
        | SkillInstallError::RegistrySyncFailed => StatusCode::SERVICE_UNAVAILABLE,
        SkillInstallError::DownloadFailed | SkillInstallError::SourceUnavailable => {
            StatusCode::BAD_GATEWAY
        }
        SkillInstallError::Io(_)
        | SkillInstallError::RollbackFailed
        | SkillInstallError::BatchRolledBack => StatusCode::INTERNAL_SERVER_ERROR,
        SkillInstallError::BundleNotFound => StatusCode::NOT_FOUND,
        _ => StatusCode::BAD_REQUEST,
    };
    (
        status,
        Json(GatewayError {
            code: error.code().to_string(),
            message: error.to_string(),
            retryable: error.retryable(),
            reason: None,
        }),
    )
}
