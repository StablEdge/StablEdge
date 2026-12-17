//! 代码托管账号与平台联动的命令体（方案 C 支10b）：图形版 `commands::forge` 的 tauri 命令与
//! 终端桥 `forge.account.*` / `forge.platform.*` 共用，两种宿主都编（不按 `gui` 门控）。
//!
//! 根边界由调用方给：图形版按窗口算（`window_allowed_roots`），终端桥按项目算
//! （`tui_bridge::git::target`）。账号写入前的作用域核对 / 写锁也由调用方负责，这里只做业务。
//! 令牌只在宿主内存与 OS Keyring 之间流转，任何返回值都不含令牌。

use std::path::{Path, PathBuf};

use super::forge::store;
use crate::forge::gh_reference_health;
use crate::forge::types::{
    ForgeAccountInfo, ForgeCiStatus, ForgeCloneProtocol, ForgeMergeRequest, ForgeNamespace,
    ForgeRepoInfo, ForgeResult, ForgeVisibility, RepoCreateSpec,
};
use crate::forge::workflow::{self, MergeRequestInput};
use crate::state::AppState;

/// 已连接的账号；跟随 GitHub CLI 登录的账号核对不了时带上原因（`cliCheckIssue`）。
pub fn accounts(state: &AppState) -> ForgeResult<Vec<ForgeAccountInfo>> {
    let store = store(state);
    let accounts = store.list()?;
    Ok(gh_reference_health::annotate(&store, accounts))
}

/// 断开账号（同时删除 Keyring 条目），返回剩余账号。调用方先持账号写锁。
///
/// CI/CD 项目绑定里引用了这个账号的条目一并清掉（下次自动重新选择）；清理失败只记日志，不影响断开。
pub fn remove_account(state: &AppState, key: &str) -> ForgeResult<Vec<ForgeAccountInfo>> {
    let remaining = store(state).remove(key)?;
    if let Err(e) = crate::cicd::store::CicdStore::new(&state.user_root()).forget_account(key) {
        tracing::warn!(target: crate::cicd::constants::LOG_TARGET, code = %e.code, "清理 CI/CD 绑定失败");
    }
    Ok(remaining)
}

/// 可创建仓库的命名空间（个人 + 有权限的组织 / 群组）。`account` 优先，否则按 `root` 的远端选账号。
pub async fn namespaces(
    state: &AppState,
    root: Option<&Path>,
    account: Option<&str>,
    allowed_roots: &[PathBuf],
) -> ForgeResult<Vec<ForgeNamespace>> {
    workflow::namespaces(&store(state), root, account, allowed_roots).await
}

/// 建仓请求（两种宿主的入参同形）。
pub struct RepoCreateRequest {
    pub account: String,
    pub namespace: Option<String>,
    pub name: String,
    pub visibility: Option<ForgeVisibility>,
    pub protocol: Option<ForgeCloneProtocol>,
    pub use_existing: bool,
}

impl RepoCreateRequest {
    /// 仓库名去掉首尾空白，可见性 / 协议不给时取默认（私有 / HTTPS）。
    pub fn spec(&self) -> RepoCreateSpec {
        RepoCreateSpec {
            namespace: self.namespace.clone(),
            name: self.name.trim().to_string(),
            visibility: self.visibility.unwrap_or_default(),
            protocol: self.protocol.unwrap_or_default(),
        }
    }
}

/// 创建空的远端仓库（或 `use_existing` 时查询已有仓库），返回克隆地址。不执行 git 操作。
pub async fn repo_create(
    state: &AppState,
    root: &Path,
    request: &RepoCreateRequest,
    allowed_roots: &[PathBuf],
) -> ForgeResult<ForgeRepoInfo> {
    workflow::repo_create(
        &store(state),
        root,
        &request.account,
        &request.spec(),
        request.use_existing,
        allowed_roots,
    )
    .await
}

/// 查从 `source` 分支发起、仍打开的合并请求；没有返回 `None`。
pub async fn merge_request_find(
    state: &AppState,
    root: &Path,
    source: &str,
    allowed_roots: &[PathBuf],
) -> ForgeResult<Option<ForgeMergeRequest>> {
    workflow::merge_request_find(&store(state), root, source, allowed_roots).await
}

/// 创建合并请求（同仓库分支）；`target` 为空时取平台默认分支。
pub async fn merge_request_create(
    state: &AppState,
    root: &Path,
    input: MergeRequestInput<'_>,
    allowed_roots: &[PathBuf],
) -> ForgeResult<ForgeMergeRequest> {
    workflow::merge_request_create(&store(state), root, input, allowed_roots).await
}

/// 提交的 CI 汇总（`pending | success | failure | none`）与运行页面链接。
pub async fn ci_status(
    state: &AppState,
    root: &Path,
    commit: &str,
    allowed_roots: &[PathBuf],
) -> ForgeResult<ForgeCiStatus> {
    workflow::ci_status(&store(state), root, commit, allowed_roots).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repo_spec_trims_name_and_defaults_to_private_https() {
        let request = RepoCreateRequest {
            account: "github:github.com:alice".into(),
            namespace: None,
            name: "  demo  ".into(),
            visibility: None,
            protocol: None,
            use_existing: false,
        };
        let spec = request.spec();
        assert_eq!(spec.name, "demo");
        assert_eq!(spec.visibility, ForgeVisibility::Private);
        assert_eq!(spec.protocol, ForgeCloneProtocol::Https);
        assert!(spec.namespace.is_none());
    }
}
