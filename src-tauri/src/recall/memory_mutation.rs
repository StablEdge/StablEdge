use rusqlite::{params, Connection};

use super::generated_memory_contract::{
    MemoryEntry, MemoryKind, MemoryScope, MemorySource, SCHEMA_VERSION,
};
use super::memory::{
    current_millis, db_error, json_error, normalize_tags, validate_text, workspace_for_scope,
};
#[cfg(test)]
use super::memory_kind::derive_title;
use super::memory_kind::{ensure_deep_budget, kind_text, validate_kind_fields};
use super::memory_mutation_store::*;
use crate::storage::db::constants::{TABLE_MEMORY_ENTRY, TABLE_MEMORY_ENTRY_FTS};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MutationResult<T> {
    Applied { value: T, revision: i64 },
    NotFound,
    Conflict { actual_revision: i64 },
}

/// 新增记忆的内容；经验记忆必须带标题。
#[derive(Clone, Copy)]
pub struct MemoryDraft<'a> {
    pub kind: MemoryKind,
    pub title: Option<&'a str>,
    pub text: &'a str,
    pub tags: &'a [String],
}

/// 修改记忆的内容；`kind` / `title` 为 `None` 时沿用原值。
#[derive(Clone, Copy)]
pub struct MemoryChange<'a> {
    pub kind: Option<MemoryKind>,
    pub title: Option<&'a str>,
    pub text: &'a str,
    pub tags: &'a [String],
}

#[cfg(test)]
pub fn append(
    conn: &mut Connection,
    scope: MemoryScope,
    workspace_uuid: Option<&str>,
    text: &str,
    tags: &[String],
    source: MemorySource,
    source_ref: Option<&str>,
) -> Result<MemoryEntry, String> {
    let title = derive_title(text);
    let draft = MemoryDraft {
        kind: MemoryKind::Experience,
        title: Some(&title),
        text,
        tags,
    };
    append_inner(conn, scope, workspace_uuid, draft, source, source_ref, None)
}

pub fn append_approved(
    conn: &mut Connection,
    scope: MemoryScope,
    workspace_uuid: Option<&str>,
    draft: MemoryDraft<'_>,
    source: MemorySource,
    source_ref: Option<&str>,
    audit: MemoryAuditContext<'_>,
) -> Result<MemoryEntry, String> {
    append_inner(
        conn,
        scope,
        workspace_uuid,
        draft,
        source,
        source_ref,
        Some(audit),
    )
}

fn append_inner(
    conn: &mut Connection,
    scope: MemoryScope,
    workspace_uuid: Option<&str>,
    draft: MemoryDraft<'_>,
    source: MemorySource,
    source_ref: Option<&str>,
    audit: Option<MemoryAuditContext<'_>>,
) -> Result<MemoryEntry, String> {
    let workspace = workspace_for_scope(scope, workspace_uuid)?;
    let text = validate_text(draft.text)?;
    let title = validate_kind_fields(draft.kind, draft.title, &text)?;
    let now = current_millis();
    let entry = MemoryEntry {
        schema_version: SCHEMA_VERSION,
        id: format!("mem-{}", uuid::Uuid::new_v4()),
        scope,
        kind: draft.kind,
        workspace_uuid: workspace.map(str::to_string),
        title,
        text,
        tags: normalize_tags(draft.tags)?,
        source,
        source_ref: clean_source_ref(source_ref),
        created_at: now,
        updated_at: now,
    };
    let tx = immediate(conn)?;
    if entry.kind == MemoryKind::Deep {
        ensure_deep_budget(&tx, scope, workspace, None, &entry.text)?;
    }
    insert_main(&tx, &entry)?;
    insert_snapshot(&tx, &entry, 1, None)?;
    index_entry(&tx, &entry)?;
    insert_audit(&tx, &entry, 1, "append", now, audit)?;
    tx.commit().map_err(db_error)?;
    Ok(entry)
}

#[cfg(test)]
pub fn update(
    conn: &mut Connection,
    id: &str,
    workspace_uuid: Option<&str>,
    text: &str,
    tags: &[String],
) -> Result<Option<MemoryEntry>, String> {
    match update_inner(conn, id, workspace_uuid, None, keep_kind(text, tags), None)? {
        MutationResult::Applied { value, .. } => Ok(Some(value)),
        MutationResult::NotFound => Ok(None),
        MutationResult::Conflict { actual_revision } => Err(conflict_error(actual_revision)),
    }
}

#[cfg(test)]
pub fn update_if_revision(
    conn: &mut Connection,
    id: &str,
    workspace_uuid: Option<&str>,
    expected_revision: i64,
    text: &str,
    tags: &[String],
) -> Result<MutationResult<MemoryEntry>, String> {
    update_inner(
        conn,
        id,
        workspace_uuid,
        Some(expected_revision),
        keep_kind(text, tags),
        None,
    )
}

#[cfg(test)]
fn keep_kind<'a>(text: &'a str, tags: &'a [String]) -> MemoryChange<'a> {
    MemoryChange {
        kind: None,
        title: None,
        text,
        tags,
    }
}

pub fn update_approved_if_revision(
    conn: &mut Connection,
    id: &str,
    workspace_uuid: Option<&str>,
    expected_revision: i64,
    change: MemoryChange<'_>,
    audit: MemoryAuditContext<'_>,
) -> Result<MutationResult<MemoryEntry>, String> {
    update_inner(
        conn,
        id,
        workspace_uuid,
        Some(expected_revision),
        change,
        Some(audit),
    )
}

fn update_inner(
    conn: &mut Connection,
    id: &str,
    workspace_uuid: Option<&str>,
    expected_revision: Option<i64>,
    change: MemoryChange<'_>,
    audit: Option<MemoryAuditContext<'_>>,
) -> Result<MutationResult<MemoryEntry>, String> {
    let text = validate_text(change.text)?;
    let tags = normalize_tags(change.tags)?;
    let tx = immediate(conn)?;
    let Some(mut stored) = load_entry(&tx, id, workspace_uuid)? else {
        return Ok(MutationResult::NotFound);
    };
    if stored.deleted_at.is_some() {
        return Ok(MutationResult::NotFound);
    }
    if let Some(expected) = expected_revision {
        if expected != stored.revision {
            return Ok(MutationResult::Conflict {
                actual_revision: stored.revision,
            });
        }
    }
    let previous_kind = stored.entry.kind;
    let kind = change.kind.unwrap_or(previous_kind);
    let kept_title =
        (previous_kind == MemoryKind::Experience).then_some(stored.entry.title.as_str());
    let title = validate_kind_fields(kind, change.title.or(kept_title), &text)?;
    if kind == MemoryKind::Deep {
        ensure_deep_budget(
            &tx,
            stored.entry.scope,
            stored.entry.workspace_uuid.as_deref(),
            Some(id),
            &text,
        )?;
    }
    let action = match (previous_kind, kind) {
        (MemoryKind::Experience, MemoryKind::Deep) => "promote",
        (MemoryKind::Deep, MemoryKind::Experience) => "demote",
        _ => "update",
    };
    let previous = stored.revision;
    stored.revision += 1;
    stored.entry.kind = kind;
    stored.entry.title = title;
    stored.entry.text = text;
    stored.entry.tags = tags;
    stored.entry.updated_at = current_millis();
    let changed = tx
        .execute(
            &format!(
                "UPDATE {TABLE_MEMORY_ENTRY} SET text=?1,tags_json=?2,updated_at=?3,revision=?4,\
                 kind=?5,title=?6 WHERE id=?7 AND revision=?8 AND deleted_at IS NULL"
            ),
            params![
                stored.entry.text,
                serde_json::to_string(&stored.entry.tags).map_err(json_error)?,
                stored.entry.updated_at,
                stored.revision,
                kind_text(kind),
                stored.entry.title,
                stored.entry.id,
                previous
            ],
        )
        .map_err(db_error)?;
    if changed != 1 {
        return Ok(MutationResult::Conflict {
            actual_revision: current_revision(&tx, id)?.unwrap_or(previous),
        });
    }
    replace_index(&tx, &stored.entry)?;
    insert_snapshot(&tx, &stored.entry, stored.revision, None)?;
    insert_audit(
        &tx,
        &stored.entry,
        stored.revision,
        action,
        stored.entry.updated_at,
        audit,
    )?;
    tx.commit().map_err(db_error)?;
    Ok(MutationResult::Applied {
        value: stored.entry,
        revision: stored.revision,
    })
}

#[cfg(test)]
pub fn forget(
    conn: &mut Connection,
    id: &str,
    workspace_uuid: Option<&str>,
) -> Result<bool, String> {
    match forget_inner(conn, id, workspace_uuid, None, None)? {
        MutationResult::Applied { .. } => Ok(true),
        MutationResult::NotFound => Ok(false),
        MutationResult::Conflict { actual_revision } => Err(conflict_error(actual_revision)),
    }
}

#[cfg(test)]
pub fn forget_if_revision(
    conn: &mut Connection,
    id: &str,
    workspace_uuid: Option<&str>,
    expected_revision: i64,
) -> Result<MutationResult<MemoryEntry>, String> {
    forget_inner(conn, id, workspace_uuid, Some(expected_revision), None)
}

pub fn forget_approved_if_revision(
    conn: &mut Connection,
    id: &str,
    workspace_uuid: Option<&str>,
    expected_revision: i64,
    audit: MemoryAuditContext<'_>,
) -> Result<MutationResult<MemoryEntry>, String> {
    forget_inner(
        conn,
        id,
        workspace_uuid,
        Some(expected_revision),
        Some(audit),
    )
}

fn forget_inner(
    conn: &mut Connection,
    id: &str,
    workspace_uuid: Option<&str>,
    expected_revision: Option<i64>,
    audit: Option<MemoryAuditContext<'_>>,
) -> Result<MutationResult<MemoryEntry>, String> {
    let tx = immediate(conn)?;
    let Some(mut stored) = load_entry(&tx, id, workspace_uuid)? else {
        return Ok(MutationResult::NotFound);
    };
    if stored.deleted_at.is_some() {
        return Ok(MutationResult::NotFound);
    }
    if expected_revision.is_some_and(|expected| expected != stored.revision) {
        return Ok(MutationResult::Conflict {
            actual_revision: stored.revision,
        });
    }
    let previous = stored.revision;
    stored.revision += 1;
    let now = current_millis();
    stored.entry.updated_at = now;
    let changed = tx
        .execute(
            &format!(
                "UPDATE {TABLE_MEMORY_ENTRY} SET revision=?1,updated_at=?2,deleted_at=?2 \
                 WHERE id=?3 AND revision=?4 AND deleted_at IS NULL"
            ),
            params![stored.revision, now, id, previous],
        )
        .map_err(db_error)?;
    if changed != 1 {
        return Ok(MutationResult::Conflict {
            actual_revision: current_revision(&tx, id)?.unwrap_or(previous),
        });
    }
    tx.execute(
        &format!("DELETE FROM {TABLE_MEMORY_ENTRY_FTS} WHERE id=?1"),
        [id],
    )
    .map_err(db_error)?;
    insert_snapshot(&tx, &stored.entry, stored.revision, Some(now))?;
    insert_audit(&tx, &stored.entry, stored.revision, "forget", now, audit)?;
    tx.commit().map_err(db_error)?;
    Ok(MutationResult::Applied {
        value: stored.entry,
        revision: stored.revision,
    })
}
