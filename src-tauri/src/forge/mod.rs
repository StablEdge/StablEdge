//! 代码托管平台接入层（GitHub / GitLab / Gitee），与《云端构建方案》共用。
//!
//! 调用方向：前端 → `commands::forge`（薄入口）/ 终端桥 `forge.*` → `commands::forge_platform_core`
//! → [`workflow`] → 平台 HTTPS API；两种宿主编同一份代码（不按 `gui` 门控）。
//!
//! - 账号：令牌只存 OS Keyring（[`store::SecretStore`]），元数据存
//!   `<user_root>/forge_accounts.json`；返回值只给令牌掩码；
//! - 读本机命令行工具的登录：[`gh_import`] / [`glab_import`]（用户点了才读，校验后另存副本），
//!   [`gh_reference`]（高级选项：不另存独立副本，使用前向 gh 核对；核对不了时的提示在
//!   [`gh_reference_health`]），子进程运行在 [`cli`]；
//! - 客户端：只允许 https（用户确认过的 http 主机除外），超时 / 限流重试 / 退避均为常量，
//!   日志只记方法、主机、路径模板、状态码；
//! - 本域只调平台 API，不执行 git 写操作（添加远端与推送由 `git_ops` 负责）。
//!
//! 设计见 `docs/ability/Git状态栏分支切换与提交推送方案.md` §4.10、§7.1。

pub mod accounts;
pub mod api;
pub mod ci;
pub mod cli;
pub mod client;
pub mod codes;
pub mod constants;
pub mod gh_import;
pub mod gh_reference;
pub mod gh_reference_health;
pub mod gitee;
pub mod github;
pub mod gitlab;
pub mod glab_import;
pub mod oauth;
pub mod secret_slot;
pub mod store;
pub mod token_pages;
pub mod types;
pub mod workflow;

#[cfg(test)]
mod tests;
#[cfg(test)]
mod tests_account_select;
#[cfg(test)]
mod tests_cli_import;
#[cfg(test)]
mod tests_gh_reference_health;
#[cfg(test)]
mod tests_glab_import;
/// 本机 mock HTTP 服务，任务同步（`issues::sync`）与外部任务准入（`issues::intake`）的平台适配器测试都复用它。
#[cfg(test)]
pub(crate) mod tests_mock;
#[cfg(test)]
mod tests_oauth;
#[cfg(test)]
mod tests_oauth_http;
#[cfg(test)]
mod tests_onboard;
#[cfg(test)]
mod tests_platforms;
#[cfg(test)]
mod tests_refresh;
