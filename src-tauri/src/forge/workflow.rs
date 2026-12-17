//! 命令层调用的域入口：边界校验 → 读远端 → 按主机选账号 → 调平台 API。
//!
//! 只读 git 配置（远端列表），不执行任何写入 git 的操作。
//!
//! 边界校验与选远端两种宿主都用（安全网关的 CI 路由、`cicd::resolve`）；选账号之后调平台 API 的
//! 那几步（[`platform`]）由图形版命令与终端桥共用（经 `commands::forge_platform_core`）。

use std::path::{Path, PathBuf};

use super::types::ForgeResult;
use crate::git_status::forge::GitProvider;
use crate::git_status::remotes::GitRemoteInfo;
use crate::git_status::security::resolve_allowed_path;

mod platform;
pub use platform::*;

/// 校验 `root` 在允许边界内。
pub fn resolve_root(root: &Path, allowed_roots: &[PathBuf]) -> ForgeResult<PathBuf> {
    resolve_allowed_path(root, allowed_roots)
}

/// 选第一个能识别出主机与仓库路径的远端（`origin` 已排在最前）。
pub fn pick_remote(remotes: &[GitRemoteInfo]) -> Option<&GitRemoteInfo> {
    remotes
        .iter()
        .find(|r| r.host.is_some() && r.repo_path.is_some() && r.provider != GitProvider::Local)
}
