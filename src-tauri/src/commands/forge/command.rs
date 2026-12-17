//! 代码托管平台联动的 tauri 命令（只在图形版里编）：只取窗口边界与作用域，命令体在
//! `commands::forge_platform_core`（与终端桥共用）；账号存储与错误映射在上一层。

use std::path::{Path, PathBuf};

use tauri::{State, Window};

use super::{map, store};
use crate::commands::error::CommandResult;
use crate::commands::forge_platform_core::{self as core, RepoCreateRequest};
use crate::commands::git::window_allowed_roots;
use crate::commands::scope_guard::{account_write_guard, require_current_scope};
use crate::forge::accounts::{add_account, AccountAddInput};
use crate::forge::types::{
    ForgeAccountInfo, ForgeCiStatus, ForgeCloneProtocol, ForgeMergeRequest, ForgeNamespace,
    ForgePlatform, ForgeRepoInfo, ForgeVisibility,
};
use crate::forge::workflow::MergeRequestInput;
use crate::state::{AccountScopeToken, AppState};

/// 已连接的代码托管账号（只含账号名、主机、权限范围与令牌掩码）。跟随 GitHub CLI 登录的账号
/// 核对不了 gh 的登录状态时带上原因（`cliCheckIssue`）。
#[tauri::command]
#[specta::specta]
pub async fn forge_accounts_list(
    state: State<'_, AppState>,
) -> CommandResult<Vec<ForgeAccountInfo>> {
    core::accounts(&state).map_err(map)
}

/// 用个人令牌连接账号：立即调平台「当前用户」接口校验，通过后令牌写入 Keyring。
#[tauri::command]
#[specta::specta]
pub async fn forge_account_add(
    state: State<'_, AppState>,
    platform: ForgePlatform,
    host: String,
    token: String,
    allow_insecure_http: bool,
    scope_token: AccountScopeToken,
) -> CommandResult<ForgeAccountInfo> {
    // 添加前要联网校验令牌，不能持有账号写锁跨网络 IO；只先拒绝过期作用域。
    // 存储的用户作用域在 `store(&state)` 时已固定，写入不会落到切换后的账号下。
    require_current_scope(&state, Some(&scope_token), "forge_account_add")?;
    let input = AccountAddInput {
        platform,
        host: &host,
        token: &token,
        allow_insecure_http,
    };
    add_account(&store(&state), input).await.map_err(map)
}

/// 断开账号（同时删除 Keyring 条目），返回剩余账号。
#[tauri::command]
#[specta::specta]
pub async fn forge_account_remove(
    state: State<'_, AppState>,
    key: String,
    scope_token: AccountScopeToken,
) -> CommandResult<Vec<ForgeAccountInfo>> {
    let _scope_guard = account_write_guard(&state, &scope_token, "forge_account_remove").await?;
    core::remove_account(&state, &key).map_err(map)
}

/// 可创建仓库的命名空间（个人 + 有权限的组织 / 群组）。`account` 优先，否则按 `root` 的远端选账号。
#[tauri::command]
#[specta::specta]
pub async fn forge_namespaces(
    state: State<'_, AppState>,
    window: Window,
    root: Option<String>,
    account: Option<String>,
) -> CommandResult<Vec<ForgeNamespace>> {
    let root = root.map(PathBuf::from);
    core::namespaces(
        &state,
        root.as_deref(),
        account.as_deref(),
        &window_allowed_roots(&state, &window),
    )
    .await
    .map_err(map)
}

/// 创建空的远端仓库（或 `use_existing` 时查询已有仓库），返回克隆地址。不执行 git 操作。
#[tauri::command]
#[specta::specta]
#[allow(clippy::too_many_arguments)]
pub async fn forge_repo_create(
    state: State<'_, AppState>,
    window: Window,
    root: String,
    account: String,
    namespace: Option<String>,
    name: String,
    visibility: Option<ForgeVisibility>,
    protocol: Option<ForgeCloneProtocol>,
    use_existing: bool,
) -> CommandResult<ForgeRepoInfo> {
    let request = RepoCreateRequest {
        account,
        namespace,
        name,
        visibility,
        protocol,
        use_existing,
    };
    core::repo_create(
        &state,
        Path::new(&root),
        &request,
        &window_allowed_roots(&state, &window),
    )
    .await
    .map_err(map)
}

/// 查从 `source` 分支发起、仍打开的合并请求；没有返回 `null`。
#[tauri::command]
#[specta::specta]
pub async fn forge_merge_request_find(
    state: State<'_, AppState>,
    window: Window,
    root: String,
    source: String,
) -> CommandResult<Option<ForgeMergeRequest>> {
    core::merge_request_find(
        &state,
        Path::new(&root),
        &source,
        &window_allowed_roots(&state, &window),
    )
    .await
    .map_err(map)
}

/// 创建合并请求（同仓库分支）；`target` 为空时取平台默认分支。
#[tauri::command]
#[specta::specta]
#[allow(clippy::too_many_arguments)]
pub async fn forge_merge_request_create(
    state: State<'_, AppState>,
    window: Window,
    root: String,
    source: String,
    target: Option<String>,
    title: String,
    body: String,
    draft: bool,
) -> CommandResult<ForgeMergeRequest> {
    let input = MergeRequestInput {
        source: &source,
        target: target.as_deref(),
        title: &title,
        body: &body,
        draft,
    };
    core::merge_request_create(
        &state,
        Path::new(&root),
        input,
        &window_allowed_roots(&state, &window),
    )
    .await
    .map_err(map)
}

/// 提交的 CI 汇总（`pending | success | failure | none`）与运行页面链接。
#[tauri::command]
#[specta::specta]
pub async fn forge_ci_status(
    state: State<'_, AppState>,
    window: Window,
    root: String,
    commit: String,
) -> CommandResult<ForgeCiStatus> {
    core::ci_status(
        &state,
        Path::new(&root),
        &commit,
        &window_allowed_roots(&state, &window),
    )
    .await
    .map_err(map)
}
