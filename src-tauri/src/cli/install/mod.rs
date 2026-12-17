//! Agent 两段式安装本地 CLI（W4b cli_install）：来源只有 winget、npm（全局 / npx）、pip。
//!
//! - [`preview`]：校验名字与包名、定位安装器、套命令模板、评估风险，签发一次性票据（不执行、不写盘）；
//! - [`commit`]：凭票据和用户在安装审批卡（kind=`ability_install`，subject=`cli`）上的选择执行安装，
//!   再登记进 `cli_tools.json`：新条目一律停用，已有同名条目只重新检测；
//! - [`dto`]：两条 secure 路由的请求 / 响应；[`token`]：票据表；[`template`]：命令模板与风险码；
//! - [`resolve`]：安装计划（定位安装器、白名单）；[`locate`]：安装后定位；[`effects`]：副作用注入点。
//!
//! npm 全局安装固定带 `--prefix <user_root>/runtime/npm-global`：命令行参数的优先级高于环境变量
//! `NPM_CONFIG_PREFIX` 和各级 .npmrc，用户自己的 npm 配置不影响落点，也不会装进安装目录里的内置 node。
//!
//! 安装器不经 shell、stdin 置空、超时 [`constants::CLI_INSTALL_TIMEOUT_SECS`]。
//! **中断（超时、sidecar 取消）可能留下装了一半的状态**，可以重新安装覆盖。

pub mod commit;
#[cfg(test)]
mod commit_tests;
pub mod constants;
#[cfg(test)]
mod contract_tests;
pub mod dto;
pub mod effects;
pub mod locate;
pub mod package;
pub mod preview;
pub mod resolve;
#[cfg(test)]
mod resolve_tests;
pub mod template;
#[cfg(test)]
mod tests;
pub mod token;

use super::events::catalog_changed;
use dto::{
    CliInstallCommitRequest, CliInstallCommitResponse, CliInstallPreviewRequest,
    CliInstallPreviewResponse,
};
use effects::{Effects, SystemEffects};
use std::path::{Path, PathBuf};
use std::time::Instant;
use token::CLI_INSTALL_TOKENS;

/// 路由入口：预览只读一个小 JSON、按 PATH 找文件，放进阻塞线程池。
pub async fn install_preview(
    user_root: PathBuf,
    resource_dir: PathBuf,
    request: CliInstallPreviewRequest,
) -> CliInstallPreviewResponse {
    let task = move || {
        let effects = SystemEffects {
            resource_dir,
            user_root: user_root.clone(),
        };
        let env = effects.env();
        preview::preview(&user_root, &CLI_INSTALL_TOKENS, &request, &env)
    };
    tokio::task::spawn_blocking(task)
        .await
        .unwrap_or_else(|error| super::codes::CliError::storage(error).into())
}

/// 路由入口：执行安装并登记；写成功后广播 `cli_catalog_changed`。
pub async fn install_commit(
    user_root: &Path,
    resource_dir: PathBuf,
    request: CliInstallCommitRequest,
) -> CliInstallCommitResponse {
    let effects = SystemEffects {
        resource_dir,
        user_root: user_root.to_path_buf(),
    };
    commit::commit(
        user_root,
        &CLI_INSTALL_TOKENS,
        &request,
        &effects,
        &catalog_changed,
        Instant::now(),
    )
    .await
}
