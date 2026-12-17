//! `conversation(action="create")` 的目标项目解析：新对话建在哪个项目（或全局）。
//!
//! 不指定时沿用发起对话的项目（与以前一样）；指定时接受项目 uuid 或名称，或
//! [`GLOBAL_WORKSPACE`] 表示全局。只在当前账号的 `user.db` 项目登记里找——`user.db` 按账号
//! 作用域隔离，别的账号的项目在这里根本不存在，所以「找不到」同时就是跨账号拒绝。
//! 确认卡之前（`/secure/peer/create/target`）和真正建对话时各解析一次，后一次为准。

use rusqlite::Connection;

use super::service::{self, PeerError};
use super::types::{codes, WorkspaceRef};
use crate::storage::db::{workspace_get, workspace_list, WorkspaceRow};

/// `workspace` 参数取这个值表示建成全局对话；与 sidecar `CREATE_WORKSPACE_GLOBAL` 一致。
/// 带 `@` 前缀是为了不和用户起的项目名撞上。
pub const GLOBAL_WORKSPACE: &str = "@global";
/// 解析失败时回执里最多列出的候选项目数（按置顶、最近打开排序）。
pub const CANDIDATES_MAX: usize = 50;

/// 解析结果。`workspace` / `source` 为 `None` 表示全局。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Target {
    pub workspace: Option<WorkspaceRef>,
    pub source: Option<WorkspaceRef>,
    /// 目标与发起对话的项目不同（含项目 ↔ 全局）。
    pub cross_project: bool,
}

impl Target {
    pub fn workspace_uuid(&self) -> Option<&str> {
        self.workspace.as_ref().map(|item| item.uuid.as_str())
    }
}

fn db_err(error: rusqlite::Error) -> PeerError {
    PeerError::new(codes::STORE_FAILED, error.to_string())
}

fn to_ref(row: &WorkspaceRow) -> WorkspaceRef {
    WorkspaceRef {
        uuid: row.uuid.clone(),
        name: row.name.clone(),
    }
}

/// 发起对话所在项目；项目登记已被删掉时名称退回 uuid，仍按 uuid 比较是否跨项目。
fn source_ref(conn: &Connection, uuid: Option<&str>) -> Result<Option<WorkspaceRef>, PeerError> {
    let Some(uuid) = uuid else {
        return Ok(None);
    };
    let row = workspace_get(conn, uuid).map_err(db_err)?;
    Ok(Some(row.as_ref().map(to_ref).unwrap_or_else(|| {
        WorkspaceRef {
            uuid: uuid.to_owned(),
            name: uuid.to_owned(),
        }
    })))
}

fn candidates(rows: &[&WorkspaceRow]) -> Vec<WorkspaceRef> {
    rows.iter()
        .take(CANDIDATES_MAX)
        .map(|row| to_ref(row))
        .collect()
}

/// 按 uuid → 名称（精确）→ 名称（忽略大小写）依次匹配；同一级命中多个即为重名。
fn find_project(conn: &Connection, requested: &str) -> Result<WorkspaceRef, PeerError> {
    let rows = workspace_list(conn).map_err(db_err)?;
    if let Some(row) = rows.iter().find(|row| row.uuid == requested) {
        return Ok(to_ref(row));
    }
    let lowered = requested.to_lowercase();
    let exact: Vec<&WorkspaceRow> = rows
        .iter()
        .filter(|row| row.name.trim() == requested)
        .collect();
    let matches = if exact.is_empty() {
        rows.iter()
            .filter(|row| row.name.trim().to_lowercase() == lowered)
            .collect()
    } else {
        exact
    };
    match matches.as_slice() {
        [single] => Ok(to_ref(single)),
        [] => {
            let all: Vec<&WorkspaceRow> = rows.iter().collect();
            Err(PeerError::new(
                codes::WORKSPACE_NOT_FOUND,
                format!(
                    "no project named or identified by {requested:?}; {} projects registered \
                     (candidates list at most {CANDIDATES_MAX}); pass a name or uuid from \
                     candidates, or {GLOBAL_WORKSPACE:?} for a global conversation",
                    rows.len()
                ),
            )
            .with_candidates(candidates(&all)))
        }
        many => Err(PeerError::new(
            codes::WORKSPACE_AMBIGUOUS,
            format!(
                "{} projects are named {requested:?}; pass the uuid of the intended one",
                many.len()
            ),
        )
        .with_candidates(candidates(many))),
    }
}

/// 解析 `requested`（模型传入的 `workspace` 参数）。空白等同不指定。
pub fn resolve(
    conn: &Connection,
    source_workspace: Option<&str>,
    requested: Option<&str>,
) -> Result<Target, PeerError> {
    let source = source_ref(conn, source_workspace)?;
    let requested = requested.map(str::trim).filter(|value| !value.is_empty());
    let workspace = match requested {
        None => source.clone(),
        Some(GLOBAL_WORKSPACE) => None,
        Some(value) => Some(find_project(conn, value)?),
    };
    let cross_project = workspace.as_ref().map(|item| item.uuid.as_str())
        != source.as_ref().map(|item| item.uuid.as_str());
    Ok(Target {
        workspace,
        source,
        cross_project,
    })
}

/// 以发起对话为来源解析目标；发起对话不存在或是隐藏对话时与 `create` 同样拒绝。
pub fn resolve_for_thread(
    conn: &Connection,
    from_thread_id: &str,
    requested: Option<&str>,
) -> Result<Target, PeerError> {
    let source = service::visible_thread(conn, from_thread_id)?;
    resolve(conn, source.workspace_uuid.as_deref(), requested)
}

#[cfg(test)]
#[path = "target_tests.rs"]
mod tests;
