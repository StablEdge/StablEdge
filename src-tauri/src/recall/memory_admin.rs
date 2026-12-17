//! 设置页的记忆管理：分页列表与标签汇总。
//!
//! 与 `memory::search` 不同，这里不要求关键词、不限 20 条，关键词用子串匹配正文与标签。

use rusqlite::types::Value;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use specta::Type;
use std::collections::{BTreeMap, BTreeSet};

use super::generated_memory_contract::{MemoryEntry, MemoryKind, MemoryScope, MemorySource};
use super::memory::{
    append_approved, db_error, entry_row, forget_approved_if_revision, scope_text,
    update_approved_if_revision, MemoryAuditContext, MemoryChange, MemoryDraft, MutationResult,
    ENTRY_COLUMNS, ENTRY_COLUMN_COUNT,
};
use super::memory_kind::{char_count, derive_title, MEMORY_KIND_DEEP};
use crate::storage::db::constants::TABLE_MEMORY_ENTRY;

pub const MAX_PAGE_SIZE: u32 = 200;
const MAX_KEYWORD_BYTES: usize = 500;
/// 审计表 `decision_source`：用户在设置页直接操作，不经过 agent 审批卡片。
pub const SETTINGS_DECISION_SOURCE: &str = "settings_ui";

#[derive(Debug, Clone, Default, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MemoryListFilter {
    /// `None` 表示账号级与全部项目。
    #[serde(default)]
    pub scope: Option<MemoryScope>,
    /// 只在 `scope = project` 时生效；`None` 表示全部项目。
    #[serde(default)]
    pub workspace_uuid: Option<String>,
    #[serde(default)]
    pub keyword: Option<String>,
    #[serde(default)]
    pub tag: Option<String>,
    #[serde(default)]
    pub offset: u32,
    #[serde(default)]
    pub limit: u32,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MemoryAdminEntry {
    pub entry: MemoryEntry,
    pub revision: i64,
}

/// 一个范围（账号级或某个项目）已用的深刻记忆额度，不受筛选与分页影响。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MemoryDeepUsage {
    pub scope: MemoryScope,
    pub workspace_uuid: Option<String>,
    pub entries: u32,
    pub chars: u32,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MemoryListPage {
    pub items: Vec<MemoryAdminEntry>,
    /// 满足筛选条件的总条数（不受分页影响）。
    pub total: u32,
    /// 全部未删除条目用到的标签，按字母序。
    pub tags: Vec<String>,
    /// 有深刻记忆的范围各自的用量；没有出现的范围用量为零。
    pub deep_usage: Vec<MemoryDeepUsage>,
}

fn escape_like(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}

fn where_clause(filter: &MemoryListFilter) -> Result<(String, Vec<Value>), String> {
    let mut sql = String::from("deleted_at IS NULL");
    let mut values = Vec::new();
    match filter.scope {
        Some(MemoryScope::User) => sql.push_str(" AND scope='user' AND workspace_uuid IS NULL"),
        Some(MemoryScope::Project) => {
            sql.push_str(" AND scope='project'");
            if let Some(workspace) = filter
                .workspace_uuid
                .as_deref()
                .filter(|value| !value.trim().is_empty())
            {
                sql.push_str(" AND workspace_uuid=?");
                values.push(Value::Text(workspace.to_string()));
            }
        }
        None => {}
    }
    if let Some(keyword) = filter
        .keyword
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        if keyword.len() > MAX_KEYWORD_BYTES {
            return Err(format!(
                "MEMORY_QUERY_INVALID: keyword must contain at most {MAX_KEYWORD_BYTES} bytes"
            ));
        }
        let pattern = format!("%{}%", escape_like(&keyword.to_lowercase()));
        sql.push_str(
            " AND (lower(text) LIKE ? ESCAPE '\\' OR lower(tags_json) LIKE ? ESCAPE '\\' \
             OR lower(title) LIKE ? ESCAPE '\\')",
        );
        values.push(Value::Text(pattern.clone()));
        values.push(Value::Text(pattern.clone()));
        values.push(Value::Text(pattern));
    }
    if let Some(tag) = filter
        .tag
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        sql.push_str(" AND EXISTS (SELECT 1 FROM json_each(tags_json) WHERE json_each.value=?)");
        values.push(Value::Text(tag.to_lowercase()));
    }
    Ok((sql, values))
}

/// 分页列出未删除的记忆，附带当前修订号。深刻记忆在前（每个范围有额度，不会被经验挤出首页），
/// 同种类内按更新时间倒序。
pub fn list(conn: &Connection, filter: &MemoryListFilter) -> Result<MemoryListPage, String> {
    let (clause, values) = where_clause(filter)?;
    let limit = if filter.limit == 0 {
        50
    } else {
        filter.limit.min(MAX_PAGE_SIZE)
    };
    let total: i64 = conn
        .query_row(
            &format!("SELECT COUNT(*) FROM {TABLE_MEMORY_ENTRY} WHERE {clause}"),
            rusqlite::params_from_iter(values.iter()),
            |row| row.get(0),
        )
        .map_err(db_error)?;
    let mut page_values = values;
    page_values.push(Value::Integer(i64::from(limit)));
    page_values.push(Value::Integer(i64::from(filter.offset)));
    let mut statement = conn
        .prepare(&format!(
            "SELECT {ENTRY_COLUMNS},revision FROM {TABLE_MEMORY_ENTRY} WHERE {clause} \
             ORDER BY kind='{MEMORY_KIND_DEEP}' DESC, updated_at DESC, id LIMIT ? OFFSET ?"
        ))
        .map_err(db_error)?;
    let items = statement
        .query_map(rusqlite::params_from_iter(page_values), |row| {
            Ok(MemoryAdminEntry {
                entry: entry_row(row)?,
                revision: row.get(ENTRY_COLUMN_COUNT)?,
            })
        })
        .map_err(db_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_error)?;
    Ok(MemoryListPage {
        items,
        total: u32::try_from(total).unwrap_or(u32::MAX),
        tags: all_tags(conn)?,
        deep_usage: deep_usage(conn)?,
    })
}

fn deep_usage(conn: &Connection) -> Result<Vec<MemoryDeepUsage>, String> {
    let mut statement = conn
        .prepare(&format!(
            "SELECT scope, workspace_uuid, text FROM {TABLE_MEMORY_ENTRY} \
             WHERE kind='{MEMORY_KIND_DEEP}' AND deleted_at IS NULL"
        ))
        .map_err(db_error)?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(db_error)?;
    let mut usage: BTreeMap<(String, Option<String>), (u32, u32)> = BTreeMap::new();
    for row in rows {
        let (scope, workspace_uuid, text) = row.map_err(db_error)?;
        let slot = usage.entry((scope, workspace_uuid)).or_default();
        slot.0 += 1;
        slot.1 += u32::try_from(char_count(&text)).unwrap_or(u32::MAX);
    }
    Ok(usage
        .into_iter()
        .map(
            |((scope, workspace_uuid), (entries, chars))| MemoryDeepUsage {
                scope: if scope == scope_text(MemoryScope::User) {
                    MemoryScope::User
                } else {
                    MemoryScope::Project
                },
                workspace_uuid,
                entries,
                chars,
            },
        )
        .collect())
}

fn all_tags(conn: &Connection) -> Result<Vec<String>, String> {
    let mut statement = conn
        .prepare(&format!(
            "SELECT tags_json FROM {TABLE_MEMORY_ENTRY} WHERE deleted_at IS NULL"
        ))
        .map_err(db_error)?;
    let rows = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(db_error)?;
    let mut tags = BTreeSet::new();
    for row in rows {
        let tags_json = row.map_err(db_error)?;
        tags.extend(serde_json::from_str::<Vec<String>>(&tags_json).unwrap_or_default());
    }
    Ok(tags.into_iter().collect())
}

/// 审计回执号在表内唯一，设置页每次操作各发一个。
fn with_settings_audit<T>(run: impl FnOnce(MemoryAuditContext<'_>) -> T) -> T {
    let receipt = format!("settings-{}", uuid::Uuid::new_v4());
    run(MemoryAuditContext {
        approval_receipt_id: &receipt,
        decision_source: SETTINGS_DECISION_SOURCE,
        parent_thread_id: "",
        tool_call_id: "",
    })
}

/// 经验记忆不填标题时按正文自动生成；深刻记忆忽略标题。
pub fn create(
    conn: &mut Connection,
    scope: MemoryScope,
    workspace_uuid: Option<&str>,
    kind: MemoryKind,
    title: Option<&str>,
    text: &str,
    tags: &[String],
) -> Result<MemoryAdminEntry, String> {
    let title = match kind {
        MemoryKind::Deep => None,
        MemoryKind::Experience => Some(
            title
                .map(str::trim)
                .filter(|title| !title.is_empty())
                .map_or_else(|| derive_title(text), str::to_string),
        ),
    };
    let draft = MemoryDraft {
        kind,
        title: title.as_deref(),
        text,
        tags,
    };
    let entry = with_settings_audit(|audit| {
        append_approved(
            conn,
            scope,
            workspace_uuid,
            draft,
            MemorySource::User,
            None,
            audit,
        )
    })?;
    Ok(MemoryAdminEntry { entry, revision: 1 })
}

pub fn update(
    conn: &mut Connection,
    id: &str,
    workspace_uuid: Option<&str>,
    expected_revision: i64,
    change: MemoryChange<'_>,
) -> Result<MutationResult<MemoryEntry>, String> {
    with_settings_audit(|audit| {
        update_approved_if_revision(conn, id, workspace_uuid, expected_revision, change, audit)
    })
}

pub fn delete(
    conn: &mut Connection,
    id: &str,
    workspace_uuid: Option<&str>,
    expected_revision: i64,
) -> Result<MutationResult<MemoryEntry>, String> {
    with_settings_audit(|audit| {
        forget_approved_if_revision(conn, id, workspace_uuid, expected_revision, audit)
    })
}
