//! 项目管理的主体（不挂 gui）：图形版 `commands::workspace` 的命令只剩薄入口（拿作用域写守卫、登记
//! 窗口），终端桥 `tui_bridge::projects` 调同一份主体，两边行为一致。
//!
//! 调用方先拿账号作用域写守卫（图形版用前端带来的令牌，终端桥由宿主签发当前令牌），再调这里的函数。
//! 事件一律经 `crate::host::emit` 发（各窗口与宿主内订阅方都收得到），不经 `AppHandle`。
//!
//! - [`manage`]：改名、置顶、归档 / 恢复、侧栏排序；
//! - [`composite`]：联调组创建、成员增删改查、本地项目转联调组；
//! - [`relocate`]：项目重定位（预览 → 确认）；
//! - [`remote_register`]：登记 SSH 远程项目。
//!
//! 删项目在 `commands::workspace_host`（手机随行也用）。

pub mod codes;
pub(crate) mod composite;
mod info;
pub(crate) mod manage;
pub(crate) mod relocate;
pub(crate) mod remote_register;

use serde::Serialize;

use crate::commands::error::SerializableError;
use crate::commands::workspace_host::WorkspaceHostError;
use crate::storage::db::WorkspaceRow;

pub(crate) fn ws_err(op: &str, e: impl std::fmt::Display) -> SerializableError {
    SerializableError::new(codes::WORKSPACE_OP_FAILED, format!("{op}: {e}"))
}

/// 共用主体（`workspace_host`）的失败换回命令错误：码与 message 同搬迁前。
impl From<WorkspaceHostError> for SerializableError {
    fn from(error: WorkspaceHostError) -> Self {
        match error {
            WorkspaceHostError::Op { op, reason } => ws_err(op, reason),
            WorkspaceHostError::MemberInvalid(reason) => {
                SerializableError::new(codes::WORKSPACE_COMPOSITE_MEMBER_INVALID, reason)
            }
        }
    }
}

#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct WorkspaceInfo {
    pub uuid: String,
    pub path: String,
    pub name: String,
    pub created_at: String,
    pub last_opened_at: String,
    pub is_pinned: bool,
    /// 工作区类别：`local` / `ssh`（真相源 `storage::db::constants`）。
    pub kind: String,
    /// `kind == ssh` 时关联的 SSH profile id。
    pub ssh_profile_id: Option<String>,
    /// 本地目录实时可访问性；远程/联调工作区由各自运行时判定，返回 `unknown`。
    pub availability: String,
    /// 归档时间（RFC3339）；`None` = 没归档。已归档项目照常返回，由前端过滤（0.4.7）。
    pub archived_at: Option<String>,
}

pub(crate) fn row_to_info(row: &WorkspaceRow) -> WorkspaceInfo {
    WorkspaceInfo {
        uuid: row.uuid.clone(),
        path: row.path.to_string_lossy().to_string(),
        name: row.name.clone(),
        created_at: row.created_at.clone(),
        last_opened_at: row.last_opened_at.clone(),
        is_pinned: row.is_pinned,
        kind: row.kind.clone(),
        ssh_profile_id: row.ssh_profile_id.clone(),
        availability: info::availability(row),
        archived_at: row.archived_at.clone(),
    }
}

/// 广播一个事件；发不出去只记日志（同搬迁前 `app.emit` 失败的处理）。
pub(crate) fn broadcast<T: Serialize + Clone>(event: &str, payload: T, op: &str) {
    if let Err(error) = crate::host::emit(event, payload) {
        tracing::warn!("{op}: broadcast failed: {error}");
    }
}

/// 项目清单变了（顺序、改名、置顶、删除、联调组成员、新登记……）：广播已有的 `workspace_order_changed`
/// （无 payload），图形版各窗口（`useWorkspaceOrderSync`）据此重拉项目清单。不另造事件。
pub(crate) fn list_changed(op: &str) {
    broadcast(
        crate::ipc::constants::events::WORKSPACE_ORDER_CHANGED,
        (),
        op,
    );
}
