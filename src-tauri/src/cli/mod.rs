//! 本地 CLI 登记（0.4.5 W4a，契约 `mcp-cli-结构.md` 与 `w4a-cli-contract.md`）。
//!
//! 宿主是登记表的唯一持有者：`<user_root>/cli_tools.json`（存储域 `user.cli_tools`），不进 user.db。
//! - [`detect`]：PATH 定位 + `--version`（3 秒超时、不经 shell、无控制台窗口）；
//! - [`service`]：列表 / 扫描 / 添加 / 修改 / 启用 / 删除 / 重新检测，写后广播 `cli_catalog_changed`；
//! - [`filter`]：唯一的「可用」筛选（已启用且 installed / on_demand），`/secure/cli/index` 与 `cli_list_available` 共用。
//!
//! - [`install`]：Agent 两段式安装（W4b，winget / npm / pip），装好后登记为停用。npm 全局包装进
//!   `<user_root>/runtime/npm-global`；
//! - [`shim`]：为可用条目在 `runtime/cli-bin` 生成 `.cmd`，Agent 终端里可以按名字直接调用；
//! - [`catalog`]：官方 CLI / 远程 MCP 推荐目录（0.4.7 P2），用户点「安装」一键安装并登记为启用，
//!   登录（设备码 / 可见终端）与登录状态广播 `cli_auth_changed`。
//!
//! 调用 CLI 仍走现有 shell / terminal 工具与 Security Gateway 审批。
//!
//! - [`identity_rules`] / [`identity_gate`]（0.4.7 P3）：带本人身份的 CLI / 远程 MCP 规则表与外部会话闸。

pub mod catalog;
pub mod codes;
pub mod constants;
pub mod detect;
pub mod events;
pub mod exe_name;
pub mod filter;
#[cfg(test)]
mod filter_tests;
pub mod gateway_types;
#[cfg(test)]
mod gateway_types_contract_tests;
pub mod identity_gate;
mod identity_judge;
pub mod identity_rules;
pub mod install;
pub mod npx;
pub mod service;
#[cfg(test)]
mod service_tests;
pub mod shim;
// mac 分支：`shim_macos` 是 POSIX shim（`shim.rs` 的 macos 钩子选用）；两个 `*_macos_tests` 是
// mac 上 ignore 掉的 Windows 用例的对应版本。
#[cfg(all(test, target_os = "macos"))]
mod npm_prefix_macos_tests;
#[cfg(target_os = "macos")]
pub mod shim_macos;
#[cfg(all(test, target_os = "macos"))]
mod shim_macos_tests;
#[cfg(test)]
mod shim_tests;
#[cfg(test)]
mod source_tests;
pub mod store;
pub mod types;
pub mod validate;
