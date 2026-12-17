//! CI/CD 命令（薄入口）：取本窗口工作区边界 → 校验仓库根 → 调 [`crate::cicd`] 用例 → 映射错误。
//!
//! 令牌只在宿主内使用，任何返回值与事件都不含令牌。

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{Emitter, State, Window};

use crate::cicd::actions::{self, CicdDispatchResult, DispatchInput, RunOp};
use crate::cicd::constants as c;
use crate::cicd::service;
use crate::cicd::types::{
    CicdBinding, CicdCommitStatus, CicdDownloadProgress, CicdLogExcerpt, CicdPreflight,
    CicdProject, CicdRun, CicdRunDetail, CicdTrackOrigin, CicdWorkflow,
};
use crate::commands::cicd_context::ctx;
use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::git::{to_serializable, window_allowed_roots};
use crate::forge::types::ForgeError;
use crate::forge::workflow::resolve_root;
use crate::ipc::constants::events as ipc_events;
use crate::state::{AccountScopeToken, AppState};

fn map(e: ForgeError) -> SerializableError {
    to_serializable(e)
}

fn root(state: &AppState, window: &Window, root: &str) -> CommandResult<PathBuf> {
    resolve_root(Path::new(root), &window_allowed_roots(state, window)).map_err(map)
}

/// 运行写操作类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum CicdRunOpKind {
    Cancel,
    RetryFailed,
    PlayJob,
}

/// 当前项目与 CI 平台的对齐结果（平台、账号、是否可写、是否有 CI 配置）。
#[tauri::command]
#[specta::specta]
pub async fn cicd_project(
    state: State<'_, AppState>,
    window: Window,
    root_path: String,
) -> CommandResult<CicdProject> {
    let repo = root(&state, &window, &root_path)?;
    service::project(&ctx(&state), &repo).await.map_err(map)
}

/// 项目设置：以哪个远端为准、用哪个账号（`None` 恢复自动）。
#[tauri::command]
#[specta::specta]
pub async fn cicd_project_set(
    state: State<'_, AppState>,
    window: Window,
    root_path: String,
    remote: Option<String>,
    account_key: Option<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<CicdProject> {
    let _scope_guard = state.account_scope_write_lock.read().await;
    crate::commands::scope_guard::require_current_scope(
        &state,
        Some(&scope_token),
        "cicd_project_set",
    )?;
    let repo = root(&state, &window, &root_path)?;
    service::set_binding(&ctx(&state), &repo, remote, account_key)
        .await
        .map_err(map)
}

/// 本地 CI 配置列表（含手动触发参数、静态检查、本地是否已修改）。
#[tauri::command]
#[specta::specta]
pub async fn cicd_workflows(
    state: State<'_, AppState>,
    window: Window,
    root_path: String,
) -> CommandResult<Vec<CicdWorkflow>> {
    let repo = root(&state, &window, &root_path)?;
    service::workflows(&ctx(&state), &repo).await.map_err(map)
}

/// 置顶任务 / 设置别名。
#[tauri::command]
#[specta::specta]
pub async fn cicd_workflow_pin(
    state: State<'_, AppState>,
    window: Window,
    root_path: String,
    workflow_id: String,
    pinned: bool,
    alias: Option<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<CicdBinding> {
    let _scope_guard = state.account_scope_write_lock.read().await;
    crate::commands::scope_guard::require_current_scope(
        &state,
        Some(&scope_token),
        "cicd_workflow_pin",
    )?;
    let repo = root(&state, &window, &root_path)?;
    service::set_pin(&ctx(&state), &repo, &workflow_id, pinned, alias).map_err(map)
}

/// 某个提交触发的运行（状态栏徽标）。
#[tauri::command]
#[specta::specta]
pub async fn cicd_commit_runs(
    state: State<'_, AppState>,
    window: Window,
    root_path: String,
    commit: String,
) -> CommandResult<CicdCommitStatus> {
    let repo = root(&state, &window, &root_path)?;
    service::commit_runs(&ctx(&state), &repo, &commit)
        .await
        .map_err(map)
}

/// 最近的运行（可按分支过滤）。
#[tauri::command]
#[specta::specta]
pub async fn cicd_recent_runs(
    state: State<'_, AppState>,
    window: Window,
    root_path: String,
    branch: Option<String>,
) -> CommandResult<Vec<CicdRun>> {
    let repo = root(&state, &window, &root_path)?;
    service::recent_runs(&ctx(&state), &repo, branch.as_deref())
        .await
        .map_err(map)
}

/// 运行详情：任务、步骤、产物。
#[tauri::command]
#[specta::specta]
pub async fn cicd_run_detail(
    state: State<'_, AppState>,
    window: Window,
    root_path: String,
    run_id: String,
) -> CommandResult<CicdRunDetail> {
    let repo = root(&state, &window, &root_path)?;
    service::run_detail(&ctx(&state), &repo, &run_id)
        .await
        .map_err(map)
}

/// 任务日志片段（已脱敏），附日志里能对齐到本地文件的位置。
#[tauri::command]
#[specta::specta]
pub async fn cicd_log_excerpt(
    state: State<'_, AppState>,
    window: Window,
    root_path: String,
    run_id: String,
    job_id: String,
) -> CommandResult<CicdLogExcerpt> {
    let repo = root(&state, &window, &root_path)?;
    service::log_excerpt(&ctx(&state), &repo, &run_id, &job_id, c::LOG_TAIL_BYTES)
        .await
        .map_err(map)
}

/// 手动运行前的本地预检。
#[tauri::command]
#[specta::specta]
pub async fn cicd_preflight(
    state: State<'_, AppState>,
    window: Window,
    root_path: String,
    workflow_id: String,
    branch: Option<String>,
) -> CommandResult<CicdPreflight> {
    let repo = root(&state, &window, &root_path)?;
    actions::preflight(&ctx(&state), &repo, &workflow_id, branch.as_deref())
        .await
        .map_err(map)
}

/// 手动运行（预检通过、警告项已确认后）。
#[tauri::command]
#[specta::specta]
pub async fn cicd_dispatch(
    state: State<'_, AppState>,
    window: Window,
    root_path: String,
    workflow_id: String,
    branch: String,
    inputs: BTreeMap<String, String>,
    acknowledged: bool,
) -> CommandResult<CicdDispatchResult> {
    let repo = root(&state, &window, &root_path)?;
    let pairs: Vec<(String, String)> = inputs.into_iter().collect();
    let input = DispatchInput {
        workflow_id: &workflow_id,
        branch: &branch,
        inputs: &pairs,
        origin: CicdTrackOrigin::Manual,
        thread_id: None,
        acknowledged,
    };
    actions::dispatch(&ctx(&state), &repo, input)
        .await
        .map_err(map)
}

/// 取消运行 / 重跑失败任务 / 运行 GitLab 手动任务。
#[tauri::command]
#[specta::specta]
pub async fn cicd_run_op(
    state: State<'_, AppState>,
    window: Window,
    root_path: String,
    run_id: String,
    op: CicdRunOpKind,
    job_id: Option<String>,
) -> CommandResult<()> {
    let repo = root(&state, &window, &root_path)?;
    let job = job_id.unwrap_or_default();
    let op = match op {
        CicdRunOpKind::Cancel => RunOp::Cancel,
        CicdRunOpKind::RetryFailed => RunOp::RetryFailed,
        CicdRunOpKind::PlayJob => RunOp::PlayJob(&job),
    };
    actions::run_op(
        &ctx(&state),
        &repo,
        &run_id,
        op,
        CicdTrackOrigin::Manual,
        None,
    )
    .await
    .map_err(map)
}

/// 推送成功后登记跟踪；项目未接入 CI/CD 时返回 `false`。
#[tauri::command]
#[specta::specta]
pub async fn cicd_track_push(
    state: State<'_, AppState>,
    window: Window,
    root_path: String,
    branch: String,
    commit: String,
) -> CommandResult<bool> {
    let repo = root(&state, &window, &root_path)?;
    actions::track_push(&ctx(&state), &repo, &branch, &commit)
        .await
        .map_err(map)
}

/// 下载产物到本机下载目录并解压，进度经 `cicd_download_progress` 发给本窗口；返回本地路径。
#[tauri::command]
#[specta::specta]
pub async fn cicd_artifact_download(
    state: State<'_, AppState>,
    window: Window,
    root_path: String,
    run_id: String,
    artifact_id: String,
) -> CommandResult<String> {
    let repo = root(&state, &window, &root_path)?;
    let mut last_sent: u64 = 0;
    let progress_window = window.clone();
    let progress_id = artifact_id.clone();
    let on_progress = move |received: u64, total: Option<u64>| {
        if received < last_sent + c::PROGRESS_STEP_BYTES {
            return;
        }
        last_sent = received;
        // Tauri 2 的 `Window::emit` 会广播到所有窗口，只发给发起下载的窗口要用 `emit_to`。
        let _ = progress_window.emit_to(
            progress_window.label(),
            ipc_events::CICD_DOWNLOAD_PROGRESS,
            CicdDownloadProgress {
                artifact_id: progress_id.clone(),
                received_bytes: received,
                total_bytes: total,
                path: None,
                done: false,
            },
        );
    };
    let path = actions::download(&ctx(&state), &repo, &run_id, &artifact_id, on_progress)
        .await
        .map_err(map)?;
    let path = path.to_string_lossy().to_string();
    let _ = window.emit_to(
        window.label(),
        ipc_events::CICD_DOWNLOAD_PROGRESS,
        CicdDownloadProgress {
            artifact_id,
            received_bytes: 0,
            total_bytes: None,
            path: Some(path.clone()),
            done: true,
        },
    );
    Ok(path)
}
