//! Skill 域错误码、错误构造器与共享 wire shape DTO（仅 `sync_*` /
//! `marketplace_*` 域消费；`skill_db_*` 域有自己的单 code，登记在
//! [`super::db::codes`]）。
//!
//! - [`codes`]：`SKILL_SYNC_OP_FAILED` / `SKILL_MARKETPLACE_OP_FAILED`，
//!   与 `src/platform/errorCodes.ts` 同名常量一一对齐。
//! - [`sync_err`] / [`marketplace_err`]：把内部 helper 的 `String` 错误
//!   转为 `SerializableError`，`message` 前缀形如 `"<op>.<step>: <e>"`。
//! - [`SyncResult`] / [`MarketplaceItem`] / [`MarketplaceResult`] /
//!   [`BrowseParams`]：wire shape，与 P7-5 之前完全一致。

use crate::commands::error::SerializableError;
use crate::credentials::password_change_required;
use serde::{Deserialize, Serialize};

/// 域级错误 code，与 `src/platform/errorCodes.ts` 中同名常量一一对齐。
pub mod codes {
    /// `skill_sync_*`（`skill_sync_now` / `skill_sync_from_sidecar`）统一
    /// operational 失败 code。
    pub const SYNC_OP_FAILED: &str = "SKILL_SYNC_OP_FAILED";
    /// `skill_marketplace_*`（`browse` / `install` / `uninstall`）统一
    /// operational 失败 code。
    pub const MARKETPLACE_OP_FAILED: &str = "SKILL_MARKETPLACE_OP_FAILED";
    /// `skill_thirdparty_*`（`install` / `uninstall`）统一 operational 失败
    /// code——第三方开源仓库（GitHub 等）拉取 / 解压 / 落盘 / 注册表回写失败。
    pub const THIRDPARTY_OP_FAILED: &str = "SKILL_THIRDPARTY_OP_FAILED";
    /// `skill_install_uninstall`：该 Skill 已发布到部门 / 企业，调用方必须先让用户在
    /// `enterprise_action = keep | delete` 之间选择；不能隐式删除全员正在用的企业 Skill。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const UNINSTALL_REQUIRES_ENTERPRISE_ACTION: &str =
        "SKILL_UNINSTALL_REQUIRES_ENTERPRISE_ACTION";
    /// `skill_install_uninstall` 在读取本机登记表 / 执行企业侧处置时的 operational 失败。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const UNINSTALL_ENTERPRISE_FAILED: &str = "SKILL_UNINSTALL_ENTERPRISE_FAILED";
}

/// 带强制改密标记（`helpers::backend_client` 打的，Q-91）的错误保留宿主统一 code，其余用域 code。
fn gated_err(code: &'static str, op_step: &str, e: impl std::fmt::Display) -> SerializableError {
    let message = format!("{}: {}", op_step, e);
    if password_change_required::is_tagged(&message) {
        return SerializableError::new(password_change_required::HOST_ERROR_CODE, message);
    }
    SerializableError::new(code, message)
}

/// `skill_sync_*` 域内部错误构造器。
pub(super) fn sync_err(op_step: &str, e: impl std::fmt::Display) -> SerializableError {
    gated_err(codes::SYNC_OP_FAILED, op_step, e)
}

/// `skill_marketplace_*` 域内部错误构造器。
pub(super) fn marketplace_err(op_step: &str, e: impl std::fmt::Display) -> SerializableError {
    gated_err(codes::MARKETPLACE_OP_FAILED, op_step, e)
}

/// `skill_thirdparty_*` 域内部错误构造器。
pub(super) fn thirdparty_err(op_step: &str, e: impl std::fmt::Display) -> SerializableError {
    SerializableError::new(codes::THIRDPARTY_OP_FAILED, format!("{}: {}", op_step, e))
}

#[derive(Serialize, specta::Type)]
pub struct SyncResult {
    pub synced: u32,
    pub installed: u32,
    pub removed: u32,
    pub offline: bool,
}

// 下面三个只给 Skill 市场用，StablEdge Me 已剥市场命令（3.12）；D12c 整剥时连同标注一起去掉。
#[cfg_attr(feature = "me", allow(dead_code))]
#[derive(Serialize, specta::Type)]
pub struct MarketplaceItem {
    pub uid: String,
    pub slug: String,
    pub name: String,
    pub description: String,
    pub scope_type: String,
    pub owner_name: String,
    pub category: String,
    pub tags: serde_json::Value,
    pub icon_url: String,
    pub latest_hash: String,
    pub visibility: String,
    pub install_count: i64,
}

#[cfg_attr(feature = "me", allow(dead_code))]
#[derive(Serialize, specta::Type)]
pub struct MarketplaceResult {
    pub items: Vec<MarketplaceItem>,
    pub page: u32,
    pub total: u32,
    pub pages: u32,
}

#[cfg_attr(feature = "me", allow(dead_code))]
#[derive(Deserialize, specta::Type)]
pub struct BrowseParams {
    #[specta(optional)]
    pub page: Option<u32>,
    #[specta(optional)]
    pub size: Option<u32>,
    #[specta(optional)]
    pub q: Option<String>,
    #[specta(optional)]
    pub category: Option<String>,
    #[specta(optional)]
    pub scope_type: Option<String>,
}
