//! 旧 localStorage 分组（`se_sidebar_folders_v1`）的一次性导入。
//!
//! 一个 IMMEDIATE 事务：先看 `runtime_state` 标记，导过就回 0；否则逐条插入（同 id 已在不覆盖）、
//! 名字与样式规范化、每个项目最多 [`MAX_FOLDERS_PER_WORKSPACE`] 个（多的截掉并记 warn），归属只导
//! 「分组在、对话在且两者在同一项目」的；最后写标记再提交。几个窗口同时导时，写锁加标记保证只导
//! 一次。事务失败整体回滚、不写标记，错误统一成 [`FolderError::ImportFailed`]。

use std::collections::BTreeSet;

use rusqlite::{params, Transaction};

use super::constants::{
    IMPORTED_MARK, LOG_TARGET, MAX_FOLDERS_PER_WORKSPACE, RUNTIME_KEY_FOLDERS_IMPORTED,
};
use super::normalize::{color_or_default, folder_name, icon_or_default};
use super::store::{
    folder_count, in_tx, insert_folder, next_position, prune_orphans, read_folder, workspace_exists,
};
use super::types::{FolderError, FolderImportEntry, SidebarFolder};
use crate::storage::db::{runtime_get, runtime_set, thread_workspace_binding, ThreadBinding};

/// 导入结果：新写入的分组数与有改动的项目（提交后逐个广播）。
#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct ImportOutcome {
    pub imported: u32,
    pub workspaces: BTreeSet<String>,
}

/// 旧数据里名字为空的分组，前端一直按 id 显示；导入时照旧，id 也不合法就跳过这一条。
fn import_name(entry: &FolderImportEntry) -> Option<String> {
    folder_name(&entry.name)
        .or_else(|_| folder_name(&entry.id))
        .ok()
}

/// 插入一个分组；同 id 已在、项目已满、项目不在时不插。返回是否新写入。
fn insert_entry(
    tx: &Transaction<'_>,
    entry: &FolderImportEntry,
    now: i64,
    dropped: &mut usize,
) -> Result<bool, FolderError> {
    if read_folder(tx, &entry.id)?.is_some() {
        return Ok(false);
    }
    let Some(name) = import_name(entry) else {
        return Ok(false);
    };
    if folder_count(tx, &entry.workspace_id)? >= MAX_FOLDERS_PER_WORKSPACE {
        *dropped += 1;
        return Ok(false);
    }
    let folder = SidebarFolder {
        id: entry.id.clone(),
        workspace_id: entry.workspace_id.clone(),
        name,
        icon: icon_or_default(entry.icon.as_deref()).to_owned(),
        color: color_or_default(entry.color.as_deref()).to_owned(),
        pinned: entry.pinned.unwrap_or(false),
        position: next_position(tx, &entry.workspace_id)?,
        created_at: now,
        updated_at: now,
    };
    Ok(insert_folder(tx, &folder)? > 0)
}

/// 导入一个分组下的归属：只认库里这个 id 的分组在同一项目里、对话也在这个项目里的；对话已有
/// 归属的不覆盖。返回写入条数。
fn insert_assignments(
    tx: &Transaction<'_>,
    entry: &FolderImportEntry,
    now: i64,
) -> Result<usize, FolderError> {
    let Some(folder) = read_folder(tx, &entry.id)? else {
        return Ok(0);
    };
    if folder.workspace_id != entry.workspace_id {
        return Ok(0);
    }
    let mut written = 0;
    for thread_id in &entry.thread_ids {
        let same_project = matches!(
            thread_workspace_binding(tx, thread_id)?,
            ThreadBinding::Workspace(ws) if ws == folder.workspace_id
        );
        if same_project {
            written += tx.execute(
                "INSERT OR IGNORE INTO thread_folder (thread_id, folder_id, updated_at) \
                 VALUES (?1, ?2, ?3)",
                params![thread_id, folder.id, now],
            )?;
        }
    }
    Ok(written)
}

fn import_in_tx(
    tx: &Transaction<'_>,
    entries: &[FolderImportEntry],
    now: i64,
) -> Result<ImportOutcome, FolderError> {
    let mut outcome = ImportOutcome::default();
    if runtime_get(tx, RUNTIME_KEY_FOLDERS_IMPORTED)?.is_some() {
        return Ok(outcome);
    }
    let mut dropped = 0;
    for entry in entries {
        if entry.workspace_id.is_empty()
            || entry.id.is_empty()
            || !workspace_exists(tx, &entry.workspace_id)?
        {
            continue;
        }
        let inserted = insert_entry(tx, entry, now, &mut dropped)?;
        let assigned = insert_assignments(tx, entry, now)?;
        if inserted {
            outcome.imported += 1;
        }
        if inserted || assigned > 0 {
            outcome.workspaces.insert(entry.workspace_id.clone());
        }
    }
    if dropped > 0 {
        tracing::warn!(
            target: LOG_TARGET,
            dropped,
            limit = MAX_FOLDERS_PER_WORKSPACE,
            "legacy sidebar folders over the per-project limit were not imported"
        );
    }
    prune_orphans(tx)?;
    runtime_set(tx, RUNTIME_KEY_FOLDERS_IMPORTED, IMPORTED_MARK)?;
    Ok(outcome)
}

/// 一次性导入；已导入过回空结果（`imported == 0`）。
pub(super) fn import(
    conn: &rusqlite::Connection,
    entries: &[FolderImportEntry],
    now: i64,
) -> Result<ImportOutcome, FolderError> {
    in_tx(conn, |tx| import_in_tx(tx, entries, now)).map_err(|error| match error {
        FolderError::Storage(detail) => FolderError::ImportFailed(detail),
        other => other,
    })
}
