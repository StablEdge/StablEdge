use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    Json,
};
use serde::Serialize;
use std::path::{Path, PathBuf};

use crate::security::sandbox::ProtectedRoots;
use crate::security::server::{auth, SecurityState};
use crate::security::skill_script::{
    BuiltinGrantRequest, BuiltinGrantResponse, BuiltinRevokeRequest, BuiltinRevokeResponse,
    ScriptWorkspace, SealedScriptExecuteRequest, SkillScriptError, SkillScriptExecuteRequest,
    SkillScriptExecuteResponse,
};
use crate::security::thread_scope::ThreadScope;

type RouteResult<T> = Result<Json<T>, (StatusCode, Json<GatewayError>)>;

fn script_workspace(
    scope: &ThreadScope,
    configured_projects_home: Option<&Path>,
) -> Option<PathBuf> {
    scope
        .default_local_root()
        .map(Path::to_path_buf)
        .or_else(|| {
            matches!(scope, ThreadScope::Global)
                .then(|| configured_projects_home.map(Path::to_path_buf))
                .flatten()
        })
}

/// 插件数据根（与 `PluginManager::data_root` 同口径）：插件网页窗口的 WebView2 数据目录在
/// 它下面，存着插件网页的登录态。用户可以把它配到应用数据根外，所以单独按应用数据类保护。
fn plugin_data_root(state: &SecurityState) -> PathBuf {
    let user_root = state.account_scope.snapshot().user_root;
    crate::security::UserConfig::load(&user_root)
        .plugin_data_path
        .unwrap_or_else(|| user_root.join(crate::state::paths::PLUGINDATA))
}

/// 受保护目录名单取宿主真实值（再加插件数据根），豁免子树与文件通道同源（`product_exempt_subtrees`）。
async fn resolve_script_workspace(
    state: &SecurityState,
    thread_id: &str,
) -> Result<ScriptWorkspace, (StatusCode, Json<GatewayError>)> {
    let (resolver, projects_home, exempt_subtrees) = {
        let guard = state.fs_guard.read().await;
        (
            guard.thread_scope_resolver(),
            guard
                .projects_home_configured()
                .then(|| guard.projects_home().to_path_buf()),
            guard.product_exempt_subtrees(),
        )
    };
    let scope = resolver.resolve_async(thread_id).await;
    let root = script_workspace(&scope, projects_home.as_deref())
        .ok_or_else(|| route_error(SkillScriptError::WorkspaceUnavailable))?;
    Ok(ScriptWorkspace {
        root,
        protected: ProtectedRoots::detect()
            .with_app_data_roots(vec![plugin_data_root(state)])
            .with_exempt_subtrees(exempt_subtrees),
    })
}

#[derive(Serialize)]
pub(crate) struct GatewayError {
    code: String,
    message: String,
    retryable: bool,
    /// 仅 `SKILL_SCRIPT_SANDBOX_PREPARING` / `_PREPARE_RESUMING`：铺授权已处理的对象数，Sidecar 据此显示进度。
    #[serde(skip_serializing_if = "Option::is_none")]
    progress: Option<u64>,
}

pub(crate) async fn execute(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<SkillScriptExecuteRequest>,
) -> RouteResult<SkillScriptExecuteResponse> {
    authorize(&state, &headers)?;
    exec_gate(&state, &request.thread_id).await?;
    let workspace = resolve_script_workspace(&state, &request.thread_id).await?;
    let scope = state.account_scope.snapshot();
    state
        .skill_script
        .execute(&scope, &state.resource_dir, &workspace, request)
        .await
        .map(Json)
        .map_err(route_error)
}

/// sealed 企业 Skill 的 `run_script`：本地表校验 → 防重放账本 → 解密到临时目录 → 沙盒。
pub(crate) async fn execute_sealed(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<SealedScriptExecuteRequest>,
) -> RouteResult<SkillScriptExecuteResponse> {
    authorize(&state, &headers)?;
    exec_gate(&state, &request.thread_id).await?;
    #[cfg(not(feature = "me"))]
    {
        let workspace = resolve_script_workspace(&state, &request.thread_id).await?;
        state
            .skill_script
            .execute_sealed(&state.user_root(), &state.resource_dir, &workspace, request)
            .await
            .map(Json)
            .map_err(route_error)
    }
    // Me 没有 sealed 企业 Skill：路由留着（门禁表一致），一律报不支持。
    #[cfg(feature = "me")]
    Err(route_error(SkillScriptError::UnsupportedRuntime))
}

pub(crate) async fn grant(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<BuiltinGrantRequest>,
) -> RouteResult<BuiltinGrantResponse> {
    authorize(&state, &headers)?;
    state
        .skill_script
        .grant_builtin(&state.account_scope.snapshot(), request)
        .await
        .map(Json)
        .map_err(route_error)
}

pub(crate) async fn revoke(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<BuiltinRevokeRequest>,
) -> RouteResult<BuiltinRevokeResponse> {
    authorize(&state, &headers)?;
    Ok(Json(state.skill_script.revoke_builtin(request)))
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
                code: "SKILL_SCRIPT_UNAUTHORIZED".to_string(),
                message: "Security Gateway authentication failed".to_string(),
                retryable: false,
                progress: None,
            }),
        ))
    }
}

/// 外部任务执行封顶（Q315）：`no_exec` 下不跑 Skill 脚本，403 + `ISSUE_EXEC_CAP_DENIED`。
/// 判约束用请求的 `thread_id`（子代理 / 工作树作用域沿严格归属链找到父对话）。
async fn exec_gate(
    state: &SecurityState,
    thread_id: &str,
) -> Result<(), (StatusCode, Json<GatewayError>)> {
    use crate::issues::exec_cap::{guard, ExecCategory, ExecOrigin};
    let thread = Some(thread_id.to_owned());
    guard(
        state.user_root(),
        thread,
        ExecOrigin::Agent,
        ExecCategory::SkillScript,
    )
    .await
    .map_err(|denied| {
        (
            StatusCode::FORBIDDEN,
            Json(GatewayError {
                code: denied.code.to_string(),
                message: denied.message,
                retryable: false,
                progress: None,
            }),
        )
    })
}

fn route_error(error: SkillScriptError) -> (StatusCode, Json<GatewayError>) {
    let status = error.status();
    // 快照准备超时（Q-94）、首次铺授权可重试：后台任务继续，稍后再调接上它。
    let retryable = matches!(
        error,
        SkillScriptError::SandboxUnavailable
            | SkillScriptError::SnapshotPrepareTimeout
            | SkillScriptError::SandboxPreparing { .. }
            | SkillScriptError::SandboxPrepareResuming { .. }
            | SkillScriptError::SandboxNetworkBusy
    ) || error.sealed_key_unavailable();
    let progress = match &error {
        SkillScriptError::SandboxPreparing { processed }
        | SkillScriptError::SandboxPrepareResuming { processed } => Some(*processed),
        _ => None,
    };
    (
        status,
        Json(GatewayError {
            code: error.code().to_string(),
            message: error.to_string(),
            retryable,
            progress,
        }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_network_setup_is_not_marked_retryable() {
        let (status, Json(error)) = route_error(SkillScriptError::SandboxNetworkSetupRequired);
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(error.code, "SKILL_SCRIPT_SANDBOX_NETWORK_SETUP_REQUIRED");
        assert!(!error.retryable);
    }

    #[test]
    fn protected_workspace_is_unprocessable_and_not_retryable() {
        let (status, Json(error)) = route_error(SkillScriptError::WorkspaceProtected);
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(error.code, "SKILL_SCRIPT_WORKSPACE_PROTECTED");
        assert!(!error.retryable);
    }

    #[test]
    fn snapshot_prepare_timeout_is_retryable() {
        let (status, Json(error)) = route_error(SkillScriptError::SnapshotPrepareTimeout);
        assert_eq!(status, StatusCode::GATEWAY_TIMEOUT);
        assert_eq!(error.code, "SKILL_SCRIPT_SNAPSHOT_PREPARE_TIMEOUT");
        assert!(error.retryable);
    }

    #[test]
    fn sandbox_preparing_is_retryable_and_reports_progress() {
        let (status, Json(error)) =
            route_error(SkillScriptError::SandboxPreparing { processed: 7 });
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(error.code, "SKILL_SCRIPT_SANDBOX_PREPARING");
        assert!(error.retryable);
        assert_eq!(error.progress, Some(7));
        let (_, Json(busy)) = route_error(SkillScriptError::SandboxNetworkBusy);
        assert!(busy.retryable && busy.progress.is_none());
    }

    #[test]
    fn resumed_preparation_is_retryable_reports_progress_and_says_so() {
        let (status, Json(error)) =
            route_error(SkillScriptError::SandboxPrepareResuming { processed: 11 });
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(error.code, "SKILL_SCRIPT_SANDBOX_PREPARE_RESUMING");
        assert!(error.retryable);
        assert_eq!(error.progress, Some(11));
        assert!(error.message.contains("interrupted"));
    }

    #[test]
    fn incomplete_mask_is_not_retryable() {
        let (status, Json(error)) = route_error(SkillScriptError::SandboxMaskIncomplete);
        assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(error.code, "SKILL_SCRIPT_SANDBOX_MASK_INCOMPLETE");
        assert!(!error.retryable);
    }

    #[test]
    fn configured_projects_home_is_the_global_script_workspace() {
        let home = Path::new("D:/projects");
        assert_eq!(
            script_workspace(&ThreadScope::Global, Some(home)),
            Some(home.to_path_buf())
        );
        assert_eq!(script_workspace(&ThreadScope::Global, None), None);
    }

    #[test]
    fn project_scope_keeps_its_bound_workspace() {
        let root = PathBuf::from("D:/project-a");
        let global_home = Path::new("D:/projects");
        assert_eq!(
            script_workspace(
                &ThreadScope::Local { root: root.clone() },
                Some(global_home)
            ),
            Some(root)
        );
    }
}
