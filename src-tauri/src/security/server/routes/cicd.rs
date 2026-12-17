//! `/secure/cicd` — Agent 的 CI/CD 工具（薄路由，用例在 [`crate::cicd::agent`]）。
//!
//! 只认对话绑定的单个本地项目：仓库根必须落在该项目目录内（与前端命令的窗口边界同一校验）。
//! 写操作的用户确认在 sidecar 审批层完成；令牌只在宿主内使用，返回值不含令牌。

use super::super::SecurityState;
use crate::cicd::agent::{self, AgentRequest};
use crate::cicd::service::Ctx;
use crate::cicd::store::CicdStore;
use crate::cicd::token_env;
use crate::forge::store::AccountStore;
use crate::forge::types::ForgeError;
use crate::forge::workflow::resolve_root;
use crate::security::error::SecurityError;
use crate::security::secret_env::SecretValue;
use crate::security::thread_scope::ThreadScope;
use axum::{extract::State, Json};
use serde::Deserialize;
use serde_json::Value;
use std::path::Path;

#[derive(Deserialize)]
pub(crate) struct CicdAgentBody {
    thread_id: String,
    #[serde(flatten)]
    request: AgentRequest,
}

fn to_security_error(error: ForgeError) -> SecurityError {
    SecurityError::Validation(format!("{}: {}", error.code, error.message))
}

fn ctx(state: &SecurityState) -> Ctx {
    let user_root = state.user_root();
    Ctx {
        accounts: AccountStore::keyring(
            &user_root,
            state.account_scope.snapshot().user_hash,
            &state.keyring.service_name,
        ),
        store: CicdStore::new(&user_root),
    }
}

/// `/secure/shell/execute` 的密钥变量过滤与代码托管令牌（方案 §13.3）：外部任务会话全部丢掉；
/// 其余会话拆出 `GH_TOKEN` / `GITLAB_TOKEN`，
/// 先确认有可用账号、再检查本对话已授权，最后按仓库远端对齐账号取值。返回（其余变量名，令牌）。
/// `exec_pass` 是本次调用里 gate 认出的一次性放行（Q196）：本人放行了这条命令的推送时不拦令牌。
pub(crate) async fn token_env_values(
    state: &SecurityState,
    names: &[String],
    cwd: &Path,
    thread_id: Option<&str>,
    exec_pass: &crate::issues::one_shot::ExecPass,
) -> Result<(Vec<String>, Vec<SecretValue>), SecurityError> {
    let allowed = session_secret_names(state, names, thread_id).await;
    let (tokens, rest) = token_env::split(&allowed);
    if tokens.is_empty() {
        return Ok((rest, Vec::new()));
    }
    // 受任务约束、授权不到推送档的会话不注入真实令牌（Q136-C9 P0）。
    if !exec_pass.covers_push() {
        crate::issues::push_guard::deny_forge_tokens(state.user_root(), thread_id)
            .await
            .map_err(SecurityError::Unauthorized)?;
    }
    let ctx = ctx(state);
    let values = token_env::prepare_values(&ctx, &tokens, cwd, thread_id)
        .await
        .map_err(to_security_error)?;
    Ok((rest, values))
}

/// 本会话允许注入的 secret_env 变量名（本地与 SSH 远端 oneshot 共用）：外部任务会话不注入任何
/// secret_env（Q315）——令牌与手工条目都不注入，放开到 local_edit 也不注入；复用 ExecCap 推导，
/// 查不清按外部（[`token_env::names_for_session`]）。没请求变量时不查库。
pub(crate) async fn session_secret_names(
    state: &SecurityState,
    names: &[String],
    thread_id: Option<&str>,
) -> Vec<String> {
    if names.is_empty() {
        return Vec::new();
    }
    let external = external_session(state.user_root(), thread_id).await;
    token_env::names_for_session(names, external)
}

// 会话是不是外部任务会话；判定中断按外部。实现在 issues::exec_cap，这里只为原调用路径转出。
pub(crate) use crate::issues::exec_cap::external_session;

/// `POST /secure/cicd` — `{ thread_id, action, ... }`，`action` 见 [`AgentRequest`]。
pub(crate) async fn cicd_agent(
    State(state): State<SecurityState>,
    Json(body): Json<CicdAgentBody>,
) -> Result<Json<Value>, SecurityError> {
    let thread_id = body.thread_id.trim();
    if thread_id.is_empty() {
        return Err(SecurityError::Validation("thread_id is required".into()));
    }
    let resolver = state.fs_guard.read().await.thread_scope_resolver();
    let scope = resolver.resolve_async(thread_id).await;
    let ThreadScope::Local { root } = &*scope else {
        return Err(SecurityError::Validation(format!(
            "{}: CI/CD 工具只支持绑定单个本地项目的对话",
            crate::cicd::codes::NOT_AVAILABLE
        )));
    };
    let ctx = ctx(&state);
    // CI/CD 对话按绑定的仓库（可能是项目里的子仓库）；其余对话用项目根。都限制在项目之内。
    let bound = ctx
        .store
        .conversation(thread_id)
        .map_err(to_security_error)?
        .map(|binding| std::path::PathBuf::from(binding.repo_root));
    let target = bound.as_deref().unwrap_or(root);
    let repo = resolve_root(target, std::slice::from_ref(root)).map_err(to_security_error)?;
    // 写操作会触发平台上的外部动作：受任务约束的会话按「对外发消息」档重校（Q136-C9 P2）。
    crate::issues::external_gate::guard_cicd(state.user_root(), thread_id, &body.request)
        .await
        .map_err(SecurityError::Unauthorized)?;
    let handled = agent::handle(&ctx, &repo, thread_id, body.request).await;
    // CI/CD 写操作（提交、推送、建分支）会改仓库状态；只读查询多作废一次也无妨。
    crate::git_status::status_cache::invalidate(&repo);
    handled.map(Json).map_err(to_security_error)
}
