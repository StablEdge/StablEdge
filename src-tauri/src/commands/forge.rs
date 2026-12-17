//! 代码托管平台联动命令（薄入口）：账号、命名空间、创建仓库、合并请求、CI 状态。
//!
//! 只做「取本窗口工作区边界 + 账号存储 → 调 [`crate::forge::workflow`] → 映射错误」。
//! 令牌只在宿主内存与 OS Keyring 之间流转，任何返回值都不含令牌。

use crate::commands::error::SerializableError;
use crate::commands::git::to_serializable;
use crate::forge::store::AccountStore;
use crate::forge::types::ForgeError;
use crate::state::AppState;

// tauri 命令在子模块里，只在图形版里编；命令体在 `forge_platform_core`（两种宿主共用）。
// 账号存储与错误映射留在这里，终端桥（设备码登录、`forge.*`）也要用。
#[cfg(feature = "gui")]
mod command;
#[cfg(feature = "gui")]
pub use command::*;

pub(crate) fn store(state: &AppState) -> AccountStore {
    AccountStore::keyring(
        &state.user_root(),
        state.user_hash(),
        &state.keyring.service_name,
    )
}

pub(crate) fn map(e: ForgeError) -> SerializableError {
    to_serializable(e)
}
