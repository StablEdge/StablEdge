//! 纯终端 git 面板的桥方法（方案 C 支10a）：`git.*`，常量在 `protocol::git`。
//!
//! 命令体和图形版共用 `commands::git_core` / `commands::git_parallel_core`，这里只做三件事：
//!
//! 1. 算根边界：按参数 `workspace`（项目 uuid，不给 = 宿主记住的当前项目）取项目运行时
//!    （`commands::git::project_runtime`，M6：不看窗口标签），规则同图形版按窗口算的那套；
//!    算不出本机根时回 `TUI_BRIDGE_GIT_ROOT_UNRESOLVED`（[`resolve`]）。
//! 2. 写操作先核对账号作用域（[`check_scope`]，不持锁：推送、拉取要走网络）；破坏性操作要
//!    `confirm: true`（`manage::require_confirm`）。
//! 3. 回包：DTO 原样转 JSON；`GIT_OPS_WORKSPACE_ACTIVE` 的错误对象附上这个根下正在跑的条目
//!    `units`（[`reply`]），客户端列给用户看，确认后带 `confirmed: true` 重发。
//!
//! 仓库变了的推送在 [`spawn_forwarder`]：宿主 `git_repo_changed` → 广播 `git.repo_changed`。
//!
//! - [`read`]：根、状态、基线、分支、身份、建议、「让 Agent 处理」的背景；
//! - [`write`]：启用版本管理、切换、恢复暂存、fetch、pull、提交、取消、推送、身份写入、远端；
//! - [`merge`]：合并、中止合并、标记已解决、删除暂存；
//! - [`worktree`]：运行占用与分支工作树。

mod merge;
mod read;
mod worktree;
mod write;

use std::path::PathBuf;

use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::Value;

use super::manage::{bad_param, check_scope, host_error, require_confirm, to_json, unsupported};
use super::protocol::git::{capabilities as caps, codes, events, fields, methods};
use super::protocol::{required_str, BridgeError, BridgeResult};
use super::text::localized;
use super::{broadcast, host_feed};
use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::git::{project_runtime, with_nested_repos, workspace_roots};
use crate::commands::git_parallel_core;
use crate::git_ops::codes::WORKSPACE_ACTIVE;
use crate::ipc::constants::events as host_events;
use crate::state::AppState;

/// 归这里分派的方法名前缀（桥里别的族都不用 `git.`）。
const METHOD_PREFIX: &str = "git.";
/// 作用域核对的操作名（只进日志）。
const OP_WRITE: &str = "tui_git_write";

/// 本族自己的文案键（`tui.json` 的 `bridge.*`）。
mod keys {
    pub const ROOT_UNRESOLVED: &str = "tui:bridge.gitRootUnresolved";
}

/// 这个方法归不归这里分派。
pub(super) fn handles(method: &str) -> bool {
    method.starts_with(METHOD_PREFIX)
}

/// 本族在 `hello.host.capabilities` 里声明的能力串（两种宿主都列）。
pub(super) fn capabilities() -> [&'static str; 3] {
    caps::ALL
}

/// 破坏性操作：要 `confirm: true`。在碍宿主状态之前就核对（[`precheck`]），没带就什么都不做。
const CONFIRM_METHODS: [&str; 6] = [
    methods::STASH_DROP,
    methods::PUSH_URL_REMOVE,
    methods::MERGE,
    methods::MERGE_ABORT,
    methods::WORKTREE_CLOSE,
    methods::WORKTREE_UNBIND,
];

/// 分派前的纯校验：破坏性操作没带 `confirm: true` 回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`。
pub(super) fn precheck(method: &str, params: &Value) -> Result<(), BridgeError> {
    if CONFIRM_METHODS.contains(&method) {
        require_confirm(params)?;
    }
    Ok(())
}

pub(super) async fn dispatch(method: &str, params: &Value) -> BridgeResult {
    precheck(method, params)?;
    let state = crate::host::app_state();
    match method {
        methods::ROOTS => read::roots(state, params).await,
        methods::STATUS => read::status(state, params).await,
        methods::FILE_BASELINE => read::file_baseline(state, params).await,
        methods::BRANCHES => read::branches(state, params).await,
        methods::IDENTITY_GET => read::identity_get(state, params).await,
        methods::SUGGEST => read::suggest(state, params).await,
        methods::ASSIST_CONTEXT => read::assist_context(state, params).await,
        methods::ENSURE_REPO => write::ensure_repo(state, params).await,
        methods::SWITCH => write::switch(state, params).await,
        methods::STASH_RESTORE => write::stash_restore(state, params).await,
        methods::FETCH => write::fetch(state, params).await,
        methods::PULL => write::pull(state, params).await,
        methods::COMMIT => write::commit(state, params).await,
        methods::CANCEL => write::cancel(state, params).await,
        methods::PUSH => write::push(state, params).await,
        methods::PUSH_ALL => write::push_all(state, params).await,
        methods::IDENTITY_SET => write::identity_set(state, params).await,
        methods::REMOTE_ADD => write::remote_add(state, params).await,
        methods::PUSH_URL_ADD => write::push_url_add(state, params).await,
        methods::PUSH_URL_REMOVE => write::push_url_remove(state, params).await,
        methods::MERGE => merge::merge(state, params).await,
        methods::MERGE_ABORT => merge::merge_abort(state, params).await,
        methods::MARK_RESOLVED => merge::mark_resolved(state, params).await,
        methods::STASH_DROP => merge::stash_drop(state, params).await,
        methods::ACTIVITY => worktree::activity(state, params).await,
        methods::WORKTREE_LIST => worktree::list(state, params).await,
        methods::WORKTREE_OPEN => worktree::open(state, params).await,
        methods::WORKTREE_CLOSE => worktree::close(state, params).await,
        methods::WORKTREE_BIND => worktree::bind(state, params).await,
        methods::WORKTREE_UNBIND => worktree::unbind(state, params).await,
        other => Err(unsupported(other)),
    }
}

/// 一次调用的目标。
pub(super) struct Target {
    /// 项目的工作区根（不含子仓库；`git.status` 自己补 `root` 下的子仓库）。
    pub base: Vec<PathBuf>,
    /// 允许操作的根：工作区根加子仓库根（同图形版 `window_allowed_roots`）。
    pub roots: Vec<PathBuf>,
    /// 要操作的仓库根（绝对路径，原样交给 core，越界由 core 拒绝）。
    pub root: String,
}

/// 项目的根边界：`(工作区根, 工作区根 + 子仓库根)`。读 sqlite、扫目录，放进阻塞线程池。
pub(super) async fn resolve(
    state: &AppState,
    params: &Value,
) -> Result<(Vec<PathBuf>, Vec<PathBuf>), BridgeError> {
    let user_root = state.user_root();
    let workspace = super::protocol::optional_str(params, fields::WORKSPACE).map(str::to_owned);
    let resolved = crate::runtime::spawn_blocking(move || {
        let base = workspace_roots(project_runtime(&user_root, workspace.as_deref()));
        let roots = with_nested_repos(base.clone());
        (base, roots)
    })
    .await
    .unwrap_or_default();
    if resolved.0.is_empty() {
        return Err(root_unresolved());
    }
    Ok(resolved)
}

/// 带 `root` 的方法：根边界加要操作的仓库根。
pub(super) async fn target(state: &AppState, params: &Value) -> Result<Target, BridgeError> {
    let raw = required_str(params, fields::ROOT)?;
    super::workspace::absolute(raw)?;
    let root = raw.to_owned();
    let (base, roots) = resolve(state, params).await?;
    Ok(Target { base, roots, root })
}

/// 写操作的 [`target`]：先核对账号作用域（不持锁）。
pub(super) async fn write_target(state: &AppState, params: &Value) -> Result<Target, BridgeError> {
    check_scope(state, OP_WRITE)?;
    target(state, params).await
}

pub(super) fn root_unresolved() -> BridgeError {
    localized(codes::GIT_ROOT_UNRESOLVED, keys::ROOT_UNRESOLVED, &[])
}

/// 必填的结构化参数（`request` 等）：照图形版同名命令的请求体反序列化。
pub(super) fn parsed<T: DeserializeOwned>(params: &Value, name: &str) -> Result<T, BridgeError> {
    let raw = params.get(name).cloned().ok_or_else(|| bad_param(name))?;
    serde_json::from_value(raw).map_err(|_| bad_param(name))
}

/// 可选的结构化参数：不给或 `null` 为 `None`，给了但不合法回参数错。
pub(super) fn parsed_opt<T: DeserializeOwned>(
    params: &Value,
    name: &str,
) -> Result<Option<T>, BridgeError> {
    match params.get(name) {
        None | Some(Value::Null) => Ok(None),
        Some(_) => parsed(params, name).map(Some),
    }
}

/// 必填字符串参数（取自有副本，交给 core）。
pub(super) fn text(params: &Value, name: &str) -> Result<String, BridgeError> {
    required_str(params, name).map(str::to_owned)
}

/// `confirmed`：目录里有对话 / 子代理在跑，仍要继续。不给为 `false`。
pub(super) fn confirmed(params: &Value) -> bool {
    params.get(fields::CONFIRMED).and_then(Value::as_bool) == Some(true)
}

/// 布尔开关参数（不给为 `false`）。
pub(super) fn flag(params: &Value, name: &str) -> bool {
    params.get(name).and_then(Value::as_bool) == Some(true)
}

/// core 的结果转回包。占用拦截（`GIT_OPS_WORKSPACE_ACTIVE`）附上这个根下正在跑的条目。
pub(super) async fn reply<T: Serialize>(
    state: &AppState,
    target: &Target,
    result: CommandResult<T>,
) -> BridgeResult {
    match result {
        Ok(value) => Ok(to_json(&value)),
        Err(error) => Err(git_error(state, target, error).await),
    }
}

/// 不走占用门控的 core 结果转回包。
pub(super) fn done<T: Serialize>(result: CommandResult<T>) -> BridgeResult {
    result.map(|value| to_json(&value)).map_err(host_error)
}

async fn git_error(state: &AppState, target: &Target, error: SerializableError) -> BridgeError {
    if error.code != WORKSPACE_ACTIVE {
        return host_error(error);
    }
    let activity = git_parallel_core::activity(state, &target.roots, target.root.clone()).await;
    let units = activity
        .map(|response| to_json(&response.items))
        .unwrap_or_else(|_| Value::Array(Vec::new()));
    with_units(error, units)
}

/// 占用拦截的错误对象：code / message 照搬，另带 `units`（`WorkspaceActivityItem[]`）。
pub(super) fn with_units(error: SerializableError, units: Value) -> BridgeError {
    host_error(error).with_field(fields::UNITS, units)
}

/// 起桥时挂一次：宿主 `git_repo_changed {root, reason}` → 广播 `git.repo_changed`（载荷原样）。
/// 没有终端连着时跳过；落后丢了事件不补（客户端下次打开面板会重拉）。
pub(super) fn spawn_forwarder() {
    host_feed::forward(
        host_events::GIT_REPO_CHANGED,
        |payload| {
            if broadcast::has_subscribers() {
                broadcast::publish(events::REPO_CHANGED, payload);
            }
        },
        |_| {},
    );
}

#[cfg(test)]
#[path = "mod_tests.rs"]
mod tests;
