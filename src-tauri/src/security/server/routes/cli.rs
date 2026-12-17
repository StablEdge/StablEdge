//! `/secure/cli/index`：sidecar 取「可用 CLI」名单（写 head 的 `<cli_index>`）的唯一入口。
//!
//! 只读登记表，不跑检测、不开新执行通道：CLI 的调用仍走 shell / terminal 路由与它们的审批档位。
//! 路由自查 sidecar token（主端口中间件之外再守一道）；请求体宽进，多带的字段忽略。
//!
//! | 路径 | 请求 | 返回 |
//! |---|---|---|
//! | `/secure/cli/index` | `{thread_id?}` | `{tools:[{name, summary, secret_env_names, invocation}]}`；外部会话（含渠道、缺 thread）不返回带本人身份的条目 |
//! | `/secure/cli/install/preview` | `{thread_id, name, source, package, npm_mode?, unattended?}` | `status: ok {preview_token, command, args, source, risk} / error` |
//! | `/secure/cli/install/approval` | `{approval_id, thread_id, preview_token, gate_thread_id?}` | `200 {registered:true}` / `400·403 {code, message, retryable, reason?}`；外部任务会话 403，装带本人身份的 CLI 时渠道会话 / 缺 thread 也 403 |
//! | `/secure/cli/install/commit` | `{thread_id, preview_token, approval:{approval_id?, decision}, unattended?, turn_id?, gate_thread_id?}` | `status: ok {installed, version?, path?, npx?} / error`；审批核验拒绝 `403` |
//!
//! install 两条（W4b）业务结果一律 HTTP 200 + `status`；缺 token / token 不符走 401。commit 不套
//! 路由超时：安装器自己有 [`crate::cli::install::constants::CLI_INSTALL_TIMEOUT_SECS`] 的上限。

use super::super::route_timeout::timed;
use super::super::{auth, SecurityState};
use super::install_approval_gate::{cli_origin_denied, external_session, register_cli_with};
use super::install_approval_ticket::{
    verify, ApprovalRegisterRequest, ApprovalRegistered, InstallRouteError, Peeked,
};
use crate::cli::codes::CliError;
use crate::cli::gateway_types::{IndexRequest, IndexResponse, IndexTool};
use crate::cli::install::dto::{
    CliInstallCommitRequest, CliInstallCommitResponse, CliInstallPreviewRequest,
    CliInstallPreviewResponse, InstallDecision,
};
use crate::cli::install::token::CLI_INSTALL_TOKENS;
use crate::cli::service;
use crate::cli::{identity_gate, identity_rules};
use crate::issues::exec_cap::{self, ExecCategory, ExecOrigin};
use crate::issues::external_gate::gate_thread;
use crate::security::approval_ticket::decide::InstallKind;
use crate::security::approval_ticket::gate::InstallClaim;
use crate::security::approval_ticket::{now_secs, tickets, TicketBinding};
use crate::security::error::SecurityError;
use axum::http::HeaderMap;
use axum::routing::post;
use axum::{extract::State, Json, Router};
use std::time::{Duration, Instant};

pub(crate) const ROUTE_INDEX: &str = "/secure/cli/index";
pub(crate) const ROUTE_INSTALL_PREVIEW: &str = "/secure/cli/install/preview";
pub(crate) const ROUTE_INSTALL_COMMIT: &str = "/secure/cli/install/commit";
pub(crate) const ROUTE_INSTALL_APPROVAL: &str = "/secure/cli/install/approval";

/// 只读一个小 JSON 文件。
const INDEX_TIMEOUT: Duration = Duration::from_secs(4);

/// 由合并人接进 routes/mod.rs 的本地能力聚合函数（server/mod.rs 已到行数上限，不在那里另挂）。
pub(crate) fn router() -> Router<SecurityState> {
    Router::new()
        .route(ROUTE_INDEX, timed(post(index), INDEX_TIMEOUT))
        .route(ROUTE_INSTALL_PREVIEW, post(install_preview))
        .route(ROUTE_INSTALL_COMMIT, post(install_commit))
        .route(ROUTE_INSTALL_APPROVAL, post(install_approval))
}

/// 宿主按预览票据推导的绑定：候选 id = 登记名，hash = 冻结计划的哈希。
pub(crate) fn peek_cli(preview_token: &str, thread_id: &str) -> Option<Peeked> {
    let (install, host_risk_codes) =
        CLI_INSTALL_TOKENS.peek(preview_token, thread_id, Instant::now())?;
    let binding = TicketBinding::Candidate {
        hash: install.plan_hash(),
        id: install.name,
    };
    Some(Peeked {
        binding,
        host_risk_codes,
    })
}

/// sidecar 弹安装卡前登记审批票据（Q359）；作答只能由用户经 Tauri 命令写入。
async fn install_approval(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<ApprovalRegisterRequest>,
) -> Result<Json<ApprovalRegistered>, InstallRouteError> {
    require_sidecar_token(&state.security_token, &headers)?;
    // 0.4.7 P3 §3.2 第三道（纵深）：与 preview / commit 同一口径（Q400），外部任务会话不登记票据、不弹卡；
    // 装的是带本人身份的 CLI 时再按 identity_gate 口径（含 IM 渠道 / 远程控制会话）拒。
    let thread = gate_thread(request.gate_thread_id.clone(), &request.thread_id);
    let mut external = external_session(state.user_root(), thread.clone()).await;
    if !external && identity_install(&request.preview_token, &request.thread_id) {
        external = identity_gate::external_session(state.user_root(), thread).await;
    }
    let binding = peek_cli(&request.preview_token, &request.thread_id).map(|peeked| peeked.binding);
    let registered = register_cli_with(&request, binding, external, tickets(), now_secs())?;
    Ok(Json(registered))
}

/// 预览票据里的安装计划是不是带本人身份的 CLI（登记名或包名命中规则表）；票据无效时为 `false`
/// （登记随后按票据无效拒）。
fn identity_install(preview_token: &str, thread_id: &str) -> bool {
    CLI_INSTALL_TOKENS
        .peek(preview_token, thread_id, Instant::now())
        .is_some_and(|(install, _)| {
            identity_rules::entry_of_registered(&install.name, None, Some(&install.package))
                .is_some()
        })
}

fn require_sidecar_token(token: &str, headers: &HeaderMap) -> Result<(), SecurityError> {
    if auth::token_matches(auth::supplied_token(headers), token) {
        Ok(())
    } else {
        Err(SecurityError::Unauthorized(
            "cli route requires sidecar token".into(),
        ))
    }
}

async fn index(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<IndexRequest>,
) -> Result<Json<IndexResponse>, SecurityError> {
    require_sidecar_token(&state.security_token, &headers)?;
    tracing::debug!(
        thread_id = request.thread_id.as_deref().unwrap_or_default(),
        "cli gateway index"
    );
    let user_root = state.user_root();
    // 0.4.7 P3 §3.2 第二道：外部会话（含渠道、缺 thread、查不清）不返回带本人身份的 CLI。
    let root = user_root.clone();
    let mut response = tokio::task::spawn_blocking(move || service::index(&root))
        .await
        .map_err(|error| SecurityError::SandboxExecution(error.to_string()))?
        .map_err(|error| error.to_security())?;
    let bearing = |tool: &IndexTool| identity_gate::index_tool_identity_bearing(tool);
    if response.tools.iter().any(bearing)
        && identity_gate::external_session(user_root, request.thread_id.clone()).await
    {
        response.tools.retain(|tool| !bearing(tool));
    }
    Ok(Json(response))
}

async fn install_preview(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<CliInstallPreviewRequest>,
) -> Result<Json<CliInstallPreviewResponse>, SecurityError> {
    require_sidecar_token(&state.security_token, &headers)?;
    tracing::info!(
        thread_id = %request.thread_id,
        source = ?request.source,
        unattended = request.unattended.is_some(),
        "cli install preview"
    );
    // Q400：外部任务会话永久不能安装 CLI；在签发预览票据前拒绝，不弹卡。
    let thread = gate_thread(request.gate_thread_id.clone(), &request.thread_id);
    if let Some(denied) = cli_origin_denied(state.user_root(), thread).await {
        return Ok(Json(denied.into()));
    }
    let response = crate::cli::install::install_preview(
        state.user_root(),
        state.resource_dir.clone(),
        request,
    )
    .await;
    Ok(Json(response))
}

async fn install_commit(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<CliInstallCommitRequest>,
) -> Result<Json<CliInstallCommitResponse>, InstallRouteError> {
    require_sidecar_token(&state.security_token, &headers)?;
    // 外部任务执行封顶（Q315 / Q359）在前：判约束用 `gate_thread_id`，缺失时用 `thread_id`；不碰票据。
    let thread = gate_thread(request.gate_thread_id.clone(), &request.thread_id);
    // Q400 兜底：外部会话在执行封顶之前按来源拒绝（封顶放开也不放行），不消费票据。
    if let Some(denied) = cli_origin_denied(state.user_root(), thread.clone()).await {
        return Ok(Json(CliInstallCommitResponse::failed(denied, false)));
    }
    let (origin, category) = (ExecOrigin::Agent, ExecCategory::CliInstall);
    let capped = exec_cap::guard(state.user_root(), thread.clone(), origin, category).await;
    if let Err(denied) = capped {
        return Ok(Json(CliInstallCommitResponse::failed(
            CliError::coded(denied.code, denied.message),
            false,
        )));
    }
    // 宿主审批核验（Q359）：在兑现预览票据与执行安装器之前核销审批票据。
    let claim = InstallClaim {
        approval_id: request.approval.approval_id.clone(),
        thread_id: Some(request.thread_id.clone()),
        turn_id: request.turn_id.clone(),
    };
    // 用户拒绝不执行安装，照旧走 commit 的 `deny` 分支（作废预览票据）。
    if request.approval.decision == InstallDecision::Once {
        let peeked = peek_cli(&request.preview_token, &request.thread_id);
        let token = request.preview_token.clone();
        verify(
            state.user_root(),
            thread,
            InstallKind::Cli,
            claim,
            &token,
            peeked,
        )
        .await?;
    }
    let user_root = state.user_root();
    let response =
        crate::cli::install::install_commit(&user_root, state.resource_dir.clone(), request).await;
    Ok(Json(response))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    #[test]
    fn token_is_required() {
        assert!(matches!(
            require_sidecar_token("secret", &HeaderMap::new()),
            Err(SecurityError::Unauthorized(_))
        ));
        let mut right = HeaderMap::new();
        right.insert(
            auth::SECURITY_TOKEN_HEADER,
            HeaderValue::from_static("secret"),
        );
        assert!(require_sidecar_token("secret", &right).is_ok());
    }

    #[test]
    fn route_lives_under_secure_cli() {
        assert!(ROUTE_INDEX.starts_with("/secure/cli/"));
        for route in [
            ROUTE_INSTALL_PREVIEW,
            ROUTE_INSTALL_COMMIT,
            ROUTE_INSTALL_APPROVAL,
        ] {
            assert!(route.starts_with("/secure/cli/install/"), "{route}");
        }
    }

    /// 不经 server/mod.rs 的挂载直接装配：路径非法或与自身冲突时 axum 会在这里 panic。
    #[test]
    fn router_builds_and_merges_with_the_mcp_router() {
        let _alone = router();
        let _merged = super::super::mcp::router().merge(router());
    }
}
