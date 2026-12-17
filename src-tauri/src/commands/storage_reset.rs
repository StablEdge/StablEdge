//! Registry 驱动的当前账号 Reset（`docs/data-lifecycle.md`）。
//!
//! ## 范围
//!
//! [`storage_reset_preview`] 从 StorageDomainRegistry 与 CredentialRegistry
//! 生成可审阅、带哈希的计划；[`storage_reset_current_user_data`] 仅接受同一
//! 账号作用域中的新鲜计划，停机后清理登记凭据与当前 user_root。正式构建与
//! debug 构建使用同一条执行路径。
//!
//! ## 不动的边界（与 `data-lifecycle.md §3.2` 完全一致）
//!
//! - **本机身份层**不动：`<config_dir>/system.db` 内的 user / device 记录保留；
//!   后续可能的"身份重建"必须由独立入口触发，不允许复用本命令。
//! - **`<user_root>` 之外的自选知识库**不动：用户显式配置的外置数据，重置不替用户做主。账号默认知识库
//!   `<user_root>/KnowledgeBase`（0.4.5 起）随之删除，预览列在 `delete_domains`（见 `storage::reset`）。
//! - **其它 tenant / user 的容器**不动：本命令只清当前登录态对应的
//!   `<config_dir>/tenants/<tenant_id>/users/<user_hash>/`；单点判定见 `state::tenant_user_root`。
//!
//! ## 二次确认
//!
//! 此操作误触代价极高，命令**强制**前端把固定 confirm phrase（[`CONFIRM_PHRASE`]）作为参数传入，
//! 与"加密 token"无关——它就是 dead-man-switch：任何把命令接到普通按钮 onClick 的尝试
//! 都会立刻被 phrase 比对挡掉，提示开发者必须显式构造意图。
//!
//! ## 不在范围内
//!
//! - **跨 tenant / user 的批量清理**：P11 退租时再做；不允许本命令携带
//!   `tenant_id` / `user_id` 参数（同上：单点判定来自 `AppState`）。
//!
//! ## 错误码
//!
//! - `STORAGE_RESET_OP_FAILED`：join / remove / keyring 失败。
//! - `STORAGE_RESET_CONFIRM_REJECTED`：confirm phrase 不匹配。
//! - `STORAGE_RESET_PLAN_STALE`：账号、Registry 或凭据计数变化。
//! - `STORAGE_RESET_INTERRUPTED`：运行时已停机，但凭据与磁盘未动；只能重启恢复。
//! - `STORAGE_RESET_PARTIAL`：凭据可能已清理而 user_root 未删净；登录态失效，
//!   重启后可重新登录并再次重置（凭据清理幂等）。

// 预览与执行的命令体在 `storage_reset_core`（两种宿主共用，纯终端经桥 `account.reset_data.*`）；
// 本文件只留错误码、确认短语、执行报告、凭据清理，以及图形版的两个薄命令（要 `AppHandle`
// 关内嵌浏览器 WebView，见 `embedded_views`）。
#[cfg(feature = "gui")]
mod embedded_views;

#[cfg(feature = "gui")]
use crate::commands::error::CommandResult;
#[cfg(feature = "gui")]
use crate::commands::storage_reset_core::{self as core, ResetRequest};
#[cfg(feature = "gui")]
use crate::state::AccountScopeToken;
#[cfg(feature = "gui")]
use crate::storage::reset::StorageResetPlan;
#[cfg(feature = "gui")]
use embedded_views::BrowserTabCloser;
use serde::Serialize;
use std::collections::HashSet;
#[cfg(feature = "gui")]
use tauri::AppHandle;

pub mod codes {
    pub const RESET_OP_FAILED: &str = "STORAGE_RESET_OP_FAILED";
    pub const RESET_CONFIRM_REJECTED: &str = "STORAGE_RESET_CONFIRM_REJECTED";
    pub const RESET_PLAN_STALE: &str = "STORAGE_RESET_PLAN_STALE";
    pub const RESET_INTERRUPTED: &str = "STORAGE_RESET_INTERRUPTED";
    pub const RESET_PARTIAL: &str = "STORAGE_RESET_PARTIAL";
}

/// 必须由调用方显式提供的 confirm phrase。任何 ≠ 本字面量的输入立即
/// 返回 [`codes::RESET_CONFIRM_REJECTED`]，**不**进入磁盘 / keyring 路径。
pub const CONFIRM_PHRASE: &str = "RESET-USER-DATA";

/// 命令返回值：执行报告 + 需要前端配合清理的 localStorage key 列表。
///
/// `localstorage_keys_to_clear` 由前端收到响应后调 `localStorage.removeItem(...)` 清理；
/// 本命令不能跨进程清前端 storage。字段为静态白名单，避免本命令变成"删任意 key"的远端能力。
#[derive(Debug, Serialize, specta::Type)]
pub struct StorageResetReport {
    pub user_root_removed: bool,
    pub keyring_cleared: bool,
    pub keyring_items_cleared: usize,
    pub deleted_domain_ids: Vec<String>,
    pub preserved_external_domain_ids: Vec<String>,
    pub localstorage_keys_to_clear: Vec<String>,
}

/// 纯预览：由 StorageDomainRegistry 与当前账号 CredentialRegistry 生成执行计划。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn storage_reset_preview(
    scope_token: AccountScopeToken,
) -> CommandResult<StorageResetPlan> {
    core::preview(host()?, scope_token).await
}

/// **P4-4 隐藏重置入口。**
///
/// 删 `<user_root>/`、清 keyring 当前 user 的 session 槽，返回需前端清理的 localStorage key 列表。
/// 不动的边界（身份层、`<user_root>` 之外的自选知识库）及账号默认知识库的归属见模块文档。
///
/// **执行顺序**（评审第三轮修正：先 keyring 后磁盘）：
/// 1. confirm phrase 校验。
/// 2. **账号运行时停机**。失败 → `STORAGE_RESET_INTERRUPTED`，凭据与磁盘未动。
/// 3. **keyring 清理**：CredentialRegistry 登记项 + legacy session slot + 受信设备凭证。
///    失败 → `STORAGE_RESET_PARTIAL`，**磁盘原封不动**，清理幂等可重试。
/// 4. **磁盘清理**：`remove_dir_all(<user_root>)`。失败 → `STORAGE_RESET_PARTIAL`：
///    登录态已失效，前端必须清掉 `se_auth*` 并重启，避免 UI 仍显示已登录。
///
/// 停机后的任何失败都保持维护窗口直到重启。
///
/// **为什么 keyring 在前**：keyring 操作幂等且轻量，失败原地重试可救（OS
/// 临时不可用、密码管理器锁屏等）；磁盘 `remove_dir_all` 一旦半成功无法
/// 优雅回滚（部分文件已删）。把不可逆动作放最后，让"失败可重试"窗口最大化。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn storage_reset_current_user_data(
    app_handle: AppHandle,
    confirm_phrase: String,
    expected_plan_hash: String,
    scope_token: AccountScopeToken,
) -> CommandResult<StorageResetReport> {
    let closer = BrowserTabCloser { app: &app_handle };
    let request = ResetRequest {
        confirm_phrase,
        expected_plan_hash,
        scope_token,
    };
    core::run(host()?, &closer, request).await
}

/// 宿主上下文；未注册（只在启动早期）时回 `STORAGE_RESET_OP_FAILED`。
#[cfg(feature = "gui")]
fn host() -> CommandResult<&'static crate::host::context::HostContext> {
    crate::host::context().map_err(|error| {
        crate::commands::error::SerializableError::new(codes::RESET_OP_FAILED, error)
    })
}

/// 清当前账号在 CredentialRegistry 登记的 keyring 项（执行在 `storage_reset_core::run`）。
pub(crate) fn clear_registered_credentials(
    registry: &crate::security::credential_registry::CredentialRegistry,
    mut delete: impl FnMut(&str) -> Result<(), crate::security::error::SecurityError>,
) -> Result<usize, crate::security::error::SecurityError> {
    use crate::security::credential_registry::CredentialKind;

    let rows = registry.list_current_scope()?;
    let mut cleared = 0;
    let mut deleted_keys = HashSet::new();
    for row in rows {
        if deleted_keys.insert(row.keyring_key.clone()) {
            delete(&row.keyring_key)?;
            cleared += 1;
        }
        let Some(legacy_key) = row.legacy_key.as_deref() else {
            continue;
        };
        let preserve_global_browser_vault = row.locator.kind == CredentialKind::BrowserVault
            && legacy_key == crate::security::keyring::ApiKeyStore::BROWSER_VAULT_KEY_ENTRY;
        if !preserve_global_browser_vault && deleted_keys.insert(legacy_key.to_owned()) {
            delete(legacy_key)?;
            cleared += 1;
        }
    }
    Ok(cleared)
}

#[cfg(test)]
#[path = "storage_reset_tests.rs"]
mod tests;
