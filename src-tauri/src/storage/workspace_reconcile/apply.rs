//! 已确认的对账计划在单个 user.db 事务内落地：重绑定真相表、重建派生索引并做级联校验。

use super::super::db::constants::WORKSPACE_KIND_LOCAL;
use super::super::db::{workspace_get, workspace_set_archived_at, WorkspaceRow};
use super::dry_run::normalized_path;
use super::{WorkspaceReconcileAction, WorkspaceReconcileApplyResult, WorkspaceReconcilePlan};
use chrono::Utc;
use rusqlite::{params, Transaction};
use std::path::{Path, PathBuf};

/// 归在目标项目下的对话，其检索索引行改标到目标项目。
const SQL_SYNC_SEARCH_INDEX: &str = "UPDATE conversation_visible_fts SET workspace_uuid=?1 \
     WHERE thread_id IN (SELECT id FROM thread WHERE workspace_uuid=?1) \
       AND (workspace_uuid IS NULL OR workspace_uuid<>?1)";
/// 目标项目下对话的检索索引行里，项目标得不对的行数。
const SQL_SEARCH_INDEX_MISMATCH: &str = "SELECT COUNT(*) FROM conversation_visible_fts f \
     JOIN thread t ON t.id=f.thread_id \
     WHERE t.workspace_uuid=?1 \
       AND (f.workspace_uuid IS NULL OR f.workspace_uuid<>?1)";

/// 返回 `(结果, 是否真的清掉了归档)`。
pub(super) fn apply_transaction(
    tx: &Transaction<'_>,
    plan: &WorkspaceReconcilePlan,
    restore_archived: bool,
) -> Result<(WorkspaceReconcileApplyResult, bool), String> {
    let thread_count_before = tx
        .query_row("SELECT COUNT(*) FROM thread", [], |row| {
            row.get::<_, u64>(0)
        })
        .map_err(|error| format!("count threads before: {error}"))?;
    let existing_target = workspace_get(tx, &plan.proposed_uuid)
        .map_err(|error| format!("read target workspace: {error}"))?;
    let existing_source = plan
        .source_uuid
        .as_deref()
        .map(|uuid| workspace_get(tx, uuid))
        .transpose()
        .map_err(|error| format!("read source workspace: {error}"))?
        .flatten();
    let template = existing_target.as_ref().or(existing_source.as_ref());
    let now = Utc::now().to_rfc3339();
    let name = plan.requested_name.clone().unwrap_or_else(|| {
        template
            .map(|workspace| workspace.name.clone())
            .or_else(|| {
                Path::new(&plan.canonical_path)
                    .file_name()
                    .and_then(|name| name.to_str())
                    .map(str::to_owned)
            })
            .unwrap_or_else(|| "project".to_owned())
    });
    let row = WorkspaceRow {
        uuid: plan.proposed_uuid.clone(),
        path: PathBuf::from(&plan.canonical_path),
        name,
        created_at: template
            .map(|workspace| workspace.created_at.clone())
            .unwrap_or_else(|| now.clone()),
        last_opened_at: now,
        is_pinned: template.is_some_and(|workspace| workspace.is_pinned),
        kind: template
            .map(|workspace| workspace.kind.clone())
            .unwrap_or_else(|| WORKSPACE_KIND_LOCAL.to_owned()),
        ssh_profile_id: template.and_then(|workspace| workspace.ssh_profile_id.clone()),
        sort_order: template.and_then(|workspace| workspace.sort_order),
        // 归档状态跟着模板走（只在新插入时生效；目标行已存在时 ON CONFLICT 不动这一列）。
        archived_at: template.and_then(|workspace| workspace.archived_at.clone()),
    };
    tx.execute(
        "INSERT INTO workspace \
           (uuid,path,name,created_at,last_opened_at,is_pinned,kind,ssh_profile_id,sort_order,\
            archived_at) \
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10) \
         ON CONFLICT(uuid) DO UPDATE SET \
           path=excluded.path,name=excluded.name,last_opened_at=excluded.last_opened_at",
        params![
            row.uuid,
            row.path.to_string_lossy(),
            row.name,
            row.created_at,
            row.last_opened_at,
            row.is_pinned as i64,
            row.kind,
            row.ssh_profile_id,
            row.sort_order,
            row.archived_at,
        ],
    )
    .map_err(|error| format!("upsert target workspace: {error}"))?;
    // Move：本地项目真的换了根才改写其余路径列（同一事务，失败整体回滚）。
    let relocated = match existing_target.as_ref() {
        Some(old)
            if plan.action == WorkspaceReconcileAction::Move
                && old.kind == WORKSPACE_KIND_LOCAL
                && normalized_path(&old.path) != normalized_path(&row.path) =>
        {
            Some(super::relocate_db::rewrite_paths(
                tx, &row.uuid, &old.path, &row.path,
            )?)
        }
        _ => None,
    };
    let archive_restored = restore_archived
        && workspace_set_archived_at(tx, &plan.proposed_uuid, None)
            .map_err(|error| format!("restore archived workspace: {error}"))?;

    let mut rebound_thread_ids = Vec::new();
    let mut updated_output_count = 0u64;
    if let Some(source_uuid) = plan
        .source_uuid
        .as_deref()
        .filter(|source| *source != plan.proposed_uuid)
    {
        let mut statement = tx
            .prepare("SELECT id FROM thread WHERE workspace_uuid=?1 ORDER BY id")
            .map_err(|error| format!("prepare rebound threads: {error}"))?;
        rebound_thread_ids = statement
            .query_map([source_uuid], |row| row.get::<_, String>(0))
            .map_err(|error| format!("query rebound threads: {error}"))?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| format!("decode rebound threads: {error}"))?;
        tx.execute(
            "UPDATE thread SET workspace_uuid=?2 WHERE workspace_uuid=?1",
            params![source_uuid, plan.proposed_uuid],
        )
        .map_err(|error| format!("rebind threads: {error}"))?;
        updated_output_count +=
            tx.execute(
                "UPDATE output SET workspace_uuid=?2 WHERE workspace_uuid=?1",
                params![source_uuid, plan.proposed_uuid],
            )
            .map_err(|error| format!("rebind outputs: {error}"))? as u64;
        tx.execute(
            "UPDATE workspace_member SET member_uuid=?2 WHERE member_uuid=?1",
            params![source_uuid, plan.proposed_uuid],
        )
        .map_err(|error| format!("rebind composite member: {error}"))?;
        tx.execute(
            "UPDATE workspace_member SET composite_uuid=?2 WHERE composite_uuid=?1",
            params![source_uuid, plan.proposed_uuid],
        )
        .map_err(|error| format!("rebind composite owner: {error}"))?;
        tx.execute(
            "UPDATE runtime_state SET value=?2 WHERE value=?1",
            params![source_uuid, plan.proposed_uuid],
        )
        .map_err(|error| format!("rebind runtime state: {error}"))?;
        tx.execute("DELETE FROM workspace WHERE uuid=?1", [source_uuid])
            .map_err(|error| format!("remove source workspace: {error}"))?;
    }

    tx.execute(
        "DELETE FROM workspace_thread \
         WHERE workspace_uuid=?1 OR thread_id IN \
           (SELECT id FROM thread WHERE workspace_uuid=?1)",
        [&plan.proposed_uuid],
    )
    .map_err(|error| format!("clear derived workspace index: {error}"))?;
    tx.execute(
        "INSERT INTO workspace_thread(workspace_uuid,thread_id) \
         SELECT workspace_uuid,id FROM thread WHERE workspace_uuid=?1",
        [&plan.proposed_uuid],
    )
    .map_err(|error| format!("rebuild workspace index: {error}"))?;
    updated_output_count +=
        tx.execute(
            "UPDATE output SET workspace_uuid=?1 \
             WHERE thread_id IN (SELECT id FROM thread WHERE workspace_uuid=?1) \
               AND (workspace_uuid IS NULL OR workspace_uuid<>?1)",
            [&plan.proposed_uuid],
        )
        .map_err(|error| format!("synchronize outputs: {error}"))? as u64;
    // 检索索引按 workspace_uuid 过滤（「只搜本项目」）：不跟着改，改绑过来的对话在新项目里搜不到。
    // FTS5 的 UPDATE 保留 rowid，段映射表（conversation_visible_fts_key）不用动。
    tx.execute(SQL_SYNC_SEARCH_INDEX, [&plan.proposed_uuid])
        .map_err(|error| format!("synchronize search index: {error}"))?;
    let mismatch_count = tx
        .query_row(
            "SELECT COUNT(*) FROM thread t \
             LEFT JOIN workspace_thread wt \
               ON wt.thread_id=t.id AND wt.workspace_uuid=t.workspace_uuid \
             WHERE t.workspace_uuid=?1 AND wt.thread_id IS NULL",
            [&plan.proposed_uuid],
            |row| row.get::<_, u64>(0),
        )
        .map_err(|error| format!("validate workspace index: {error}"))?;
    if mismatch_count != 0 {
        return Err("workspace index validation failed".to_owned());
    }
    let output_mismatch_count = tx
        .query_row(
            "SELECT COUNT(*) FROM output o \
             JOIN thread t ON t.id=o.thread_id \
             WHERE t.workspace_uuid=?1 \
               AND (o.workspace_uuid IS NULL OR o.workspace_uuid<>?1)",
            [&plan.proposed_uuid],
            |row| row.get::<_, u64>(0),
        )
        .map_err(|error| format!("validate output workspace bindings: {error}"))?;
    if output_mismatch_count != 0 {
        return Err("output workspace binding validation failed".to_owned());
    }
    let search_mismatch_count = tx
        .query_row(SQL_SEARCH_INDEX_MISMATCH, [&plan.proposed_uuid], |row| {
            row.get::<_, u64>(0)
        })
        .map_err(|error| format!("validate search index workspace bindings: {error}"))?;
    if search_mismatch_count != 0 {
        return Err("search index workspace binding validation failed".to_owned());
    }
    if let Some(source_uuid) = plan
        .source_uuid
        .as_deref()
        .filter(|source| *source != plan.proposed_uuid)
    {
        let stale_reference_count = tx
            .query_row(
                "SELECT \
                   (SELECT COUNT(*) FROM workspace WHERE uuid=?1) + \
                   (SELECT COUNT(*) FROM thread WHERE workspace_uuid=?1) + \
                   (SELECT COUNT(*) FROM output WHERE workspace_uuid=?1) + \
                   (SELECT COUNT(*) FROM workspace_member \
                      WHERE composite_uuid=?1 OR member_uuid=?1) + \
                   (SELECT COUNT(*) FROM runtime_state WHERE value=?1)",
                [source_uuid],
                |row| row.get::<_, u64>(0),
            )
            .map_err(|error| format!("validate source workspace references: {error}"))?;
        if stale_reference_count != 0 {
            return Err("source workspace references remain after reconciliation".to_owned());
        }
    }
    let thread_count_after = tx
        .query_row("SELECT COUNT(*) FROM thread", [], |row| {
            row.get::<_, u64>(0)
        })
        .map_err(|error| format!("count threads after: {error}"))?;
    if thread_count_before != thread_count_after {
        return Err("thread count changed during workspace reconciliation".to_owned());
    }
    let result = WorkspaceReconcileApplyResult {
        workspace_uuid: plan.proposed_uuid.clone(),
        rebound_thread_ids,
        updated_output_count,
        thread_count_before,
        thread_count_after,
        relocated,
    };
    Ok((result, archive_restored))
}

#[cfg(test)]
#[path = "apply_tests.rs"]
mod tests;
