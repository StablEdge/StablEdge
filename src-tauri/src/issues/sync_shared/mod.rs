//! 任务库里和「任务同步」沾边、但本地待办自己也要用的部分（StablEdge Me Q-604 乙）。
//!
//! 团队同步的行为（UB 待办上云、GitHub / 飞书镜像、出站队列、路由校验等）全在 `issues::sync`，
//! Me 档不编、不进公开树；这里只放两边都要的东西：
//!
//! - [`schema`]：同步相关表的建表。任务库迁移按版本号逐档走，Me 也建，两边库结构一致。
//! - [`route`]：每任务同步路由的类型与常量（新建任务入参、待接入记录里带着它）。
//! - [`marker`]：外部评论的本机标记（接单完成回写也带它去重）。
//! - [`todo`]：本地待办写操作前后要调的同步钩子（只读守卫、删除 / 恢复、私密、立即上传、详情附加
//!   信息）。团队版就是 `issues::sync::todo_hooks`；Me 档换成 `todo_me.rs` 里只动本机的实现，
//!   两边接口一致。
//! - [`DeleteBlock`]、[`reopen_row`]：详情结构里的类型和「改回打开」这一条本机写，两边共用。

pub mod marker;
pub mod route;
pub mod schema;

#[cfg(not(feature = "me"))]
pub use crate::issues::sync::todo_hooks as todo;
#[cfg(feature = "me")]
#[path = "todo_me.rs"]
pub mod todo;

use crate::issues::model::{Activity, Phase};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

/// 为什么不能删（详情页置灰删除按钮并提示；宿主拦截时作为错误的 `key`）。只有同事派任务才有，
/// Me 档没有同事派任务，永远不会构造。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "me", allow(dead_code))]
pub enum DeleteBlock {
    /// 本机是接收方，任务还在进行中：先交回或拒绝。
    Assignee,
    /// 本机是派发方，同事还在做：先收回。
    Assigner,
}

/// 派任务没映射到本机任务的原因。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "me", allow(dead_code))]
pub enum UnmappedReason {
    /// 没有这条 share 的映射（还没接受 / 加入待办）。
    NoMapping,
    /// 有映射但任务行已不在（被清理）。
    IssueMissing,
}

/// 派任务在本机的映射状态（卡片「去恢复」据此显示）。`Deleted.restorable` 与详情页恢复按钮同一个
/// 判定（团队版 `stabledge_eligibility::restorable`，不看派任务状态），为假时卡片只提示已删除、不给
/// 恢复按钮。判定函数在团队版的 `sync::stabledge_delete`；Me 档没有同事派任务，只留类型。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(tag = "state", rename_all = "snake_case")]
#[cfg_attr(feature = "me", allow(dead_code))]
pub enum MappedState {
    None { reason: UnmappedReason },
    Mapped { issue_id: String },
    Deleted { issue_id: String, restorable: bool },
}

/// 只把行改回打开（空闲），不写历史；调用方（恢复删除的待办、UB 重开）各写自己的历史。
pub fn reopen_row(conn: &Connection, issue_id: &str, now: i64) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE issue SET phase = ?1, activity = ?2, activity_at = ?3, ended_by = NULL,
             outcome = NULL, end_reason = NULL, ended_at = NULL, updated_at = ?3,
             self_started_at = NULL WHERE id = ?4",
        params![Phase::Open.as_str(), Activity::Idle.as_str(), now, issue_id],
    )?;
    Ok(())
}
