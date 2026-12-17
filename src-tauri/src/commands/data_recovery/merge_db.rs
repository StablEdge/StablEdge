//! Conservative row merger for recovery domains stored in `user.db`.
//!
//! Rows are inserted only when their complete primary key is absent. Equal rows are skipped and
//! different rows are reported as conflicts; recovery never silently overwrites live account data.

use super::merge::SourceSnapshot;
use super::session::RecoveryDomainCounter;
use super::{codes, RecoveryDomain};
use crate::commands::error::SerializableError;
use crate::storage::db::open_user_db;
use rusqlite::{Connection, OptionalExtension};
use std::path::Path;

mod table;
use table::{merge_table, BINDING_INDEX_TABLE};

pub(super) fn discover_output_inputs(
    source_root: &Path,
) -> Result<Vec<std::path::PathBuf>, String> {
    let Some(conn) =
        super::scan::open_read_only(&source_root.join(crate::storage::db::USER_DB_FILE))
    else {
        return Ok(Vec::new());
    };
    if !table_exists(&conn, "output").map_err(|error| format!("inspect output table: {error}"))? {
        return Ok(Vec::new());
    }
    let columns = table_shape(&conn, "output")
        .map_err(|error| format!("inspect output columns: {error}"))?
        .0;
    let Some(path_column) = ["stored_path", "rel_path"]
        .into_iter()
        .find(|candidate| columns.iter().any(|column| column == candidate))
    else {
        return Ok(Vec::new());
    };
    let mut statement = conn
        .prepare(&format!(
            "SELECT {} FROM output",
            quote_identifier(path_column)
        ))
        .map_err(|error| format!("inspect output paths: {error}"))?;
    let rows = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|error| format!("inspect output paths: {error}"))?;
    let mut result = Vec::new();
    for row in rows {
        let raw = row.map_err(|error| format!("read output path: {error}"))?;
        let path = Path::new(&raw);
        let relative = if path.is_absolute() {
            match path.strip_prefix(source_root) {
                Ok(relative) => relative.to_path_buf(),
                Err(_) => continue,
            }
        } else {
            if path
                .components()
                .any(|part| matches!(part, std::path::Component::ParentDir))
            {
                continue;
            }
            path.to_path_buf()
        };
        if source_root.join(&relative).is_file() {
            result.push(relative);
        }
    }
    result.sort();
    result.dedup();
    Ok(result)
}

#[derive(Debug)]
pub(super) struct DomainMergeResult {
    pub counter: RecoveryDomainCounter,
    pub warnings: Vec<String>,
}

pub(super) fn merge_independent_database(
    source_path: &Path,
    target: &mut Connection,
    maximum_schema_version: u32,
    tables: &[&str],
) -> Result<DomainMergeResult, SerializableError> {
    let source = Connection::open_with_flags(
        source_path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY
            | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX
            | rusqlite::OpenFlags::SQLITE_OPEN_URI,
    )
    .map_err(|error| {
        SerializableError::new(
            codes::SOURCE_DB_UNREADABLE,
            format!("open independent recovery database: {error}"),
        )
    })?;
    let version = independent_schema_version(&source).map_err(|error| {
        SerializableError::new(
            codes::SOURCE_DB_UNREADABLE,
            format!("read independent database schema version: {error}"),
        )
    })?;
    if version > maximum_schema_version {
        return Err(SerializableError::new(
            codes::SOURCE_DB_UNREADABLE,
            format!(
                "independent database schema {version} is newer than supported {maximum_schema_version}"
            ),
        ));
    }
    let transaction = target.transaction().map_err(db_error)?;
    let mut result = DomainMergeResult {
        counter: RecoveryDomainCounter::default(),
        warnings: Vec::new(),
    };
    for table in tables {
        merge_table(
            &source,
            &transaction,
            table,
            Path::new(""),
            Path::new(""),
            &mut result,
        )?;
    }
    transaction.commit().map_err(db_error)?;
    Ok(result)
}

pub(super) fn validate_independent_database(
    source_path: &Path,
    maximum_schema_version: u32,
) -> Result<(), SerializableError> {
    let source = Connection::open_with_flags(
        source_path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY
            | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX
            | rusqlite::OpenFlags::SQLITE_OPEN_URI,
    )
    .map_err(|error| {
        SerializableError::new(
            codes::SOURCE_DB_UNREADABLE,
            format!("open independent recovery database: {error}"),
        )
    })?;
    let version = independent_schema_version(&source).map_err(|error| {
        SerializableError::new(
            codes::SOURCE_DB_UNREADABLE,
            format!("read independent database schema version: {error}"),
        )
    })?;
    if version > maximum_schema_version {
        return Err(SerializableError::new(
            codes::SOURCE_DB_UNREADABLE,
            format!(
                "independent database schema {version} is newer than supported {maximum_schema_version}"
            ),
        ));
    }
    Ok(())
}

pub(super) fn credential_key_ids(source_path: &Path) -> Result<Vec<String>, SerializableError> {
    let source = Connection::open_with_flags(
        source_path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY
            | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX
            | rusqlite::OpenFlags::SQLITE_OPEN_URI,
    )
    .map_err(|error| {
        SerializableError::new(
            codes::SOURCE_DB_UNREADABLE,
            format!("open credential recovery database: {error}"),
        )
    })?;
    let has_key_id: bool = source
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('browser_credentials') WHERE name='key_id')",
            [],
            |row| row.get(0),
        )
        .map_err(|error| {
            SerializableError::new(
                codes::SOURCE_DB_UNREADABLE,
                format!("inspect credential key ids: {error}"),
            )
        })?;
    if !has_key_id {
        return Ok(vec!["legacy_global".to_owned()]);
    }
    let mut statement = source
        .prepare("SELECT DISTINCT key_id FROM browser_credentials")
        .map_err(|error| {
            SerializableError::new(
                codes::SOURCE_DB_UNREADABLE,
                format!("prepare credential key query: {error}"),
            )
        })?;
    let rows = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|error| {
            SerializableError::new(
                codes::SOURCE_DB_UNREADABLE,
                format!("query credential key ids: {error}"),
            )
        })?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|error| {
        SerializableError::new(
            codes::SOURCE_DB_UNREADABLE,
            format!("read credential key ids: {error}"),
        )
    })
}

fn independent_schema_version(conn: &Connection) -> rusqlite::Result<u32> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='app_meta')",
        [],
        |row| row.get(0),
    )?;
    if !exists {
        return Ok(0);
    }
    let value = conn
        .query_row(
            "SELECT value FROM app_meta WHERE key='schema_version'",
            [],
            |row| row.get::<_, String>(0),
        )
        .optional()?;
    Ok(value.and_then(|raw| raw.parse().ok()).unwrap_or(0))
}

pub(super) fn merge_database_domain(
    source_root: &Path,
    target_root: &Path,
    domain: RecoveryDomain,
) -> Result<DomainMergeResult, SerializableError> {
    let Some(snapshot) = SourceSnapshot::create(source_root, target_root)
        .map_err(|error| SerializableError::new(codes::SOURCE_DB_UNREADABLE, error))?
    else {
        return Ok(DomainMergeResult {
            counter: RecoveryDomainCounter::default(),
            warnings: vec!["source directory has no user.db".to_owned()],
        });
    };
    let mut target = open_user_db(target_root).map_err(|error| {
        SerializableError::new(
            codes::TARGET_DB_FAILED,
            format!("open target user.db: {error}"),
        )
    })?;
    let tables: &[&str] = match domain {
        RecoveryDomain::Workspace => &["workspace", "workspace_member"],
        RecoveryDomain::Bindings => &[BINDING_INDEX_TABLE, "thread_task_binding"],
        RecoveryDomain::Memory => &[
            "memory_entry",
            "memory_entry_revision",
            "memory_entry_audit",
        ],
        RecoveryDomain::Output => &["output"],
        RecoveryDomain::Configuration => &["ssh_profile", "ssh_known_host"],
        _ => &[],
    };
    let transaction = target.transaction().map_err(db_error)?;
    let mut result = DomainMergeResult {
        counter: RecoveryDomainCounter::default(),
        warnings: Vec::new(),
    };
    for table in tables {
        merge_table(
            snapshot.conn(),
            &transaction,
            table,
            source_root,
            target_root,
            &mut result,
        )?;
    }
    if domain == RecoveryDomain::Configuration {
        merge_safe_user_config(snapshot.conn(), &transaction, target_root, &mut result)?;
    }
    if domain == RecoveryDomain::Memory {
        transaction
            .execute_batch(
                "DELETE FROM memory_entry_fts;
                 INSERT INTO memory_entry_fts (id, text, tags, title)
                 SELECT id, text, trim(replace(replace(tags_json, '[', ''), ']', '')), title
                 FROM memory_entry WHERE deleted_at IS NULL;",
            )
            .map_err(db_error)?;
    }
    transaction.commit().map_err(db_error)?;
    Ok(result)
}

fn merge_safe_user_config(
    source: &Connection,
    target: &Connection,
    target_root: &Path,
    result: &mut DomainMergeResult,
) -> Result<(), SerializableError> {
    let source_json = source
        .query_row(
            "SELECT config_json FROM user_config WHERE id=1",
            [],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(db_error)?;
    let Some(source_json) = source_json else {
        return Ok(());
    };
    let source_config: crate::security::UserConfig =
        serde_json::from_str(&source_json).map_err(|error| {
            SerializableError::new(
                codes::SOURCE_DB_UNREADABLE,
                format!("parse source safe user config: {error}"),
            )
        })?;
    source_config.channel_config.validate().map_err(|error| {
        SerializableError::new(
            codes::SOURCE_DB_UNREADABLE,
            format!("validate source channel config: {error}"),
        )
    })?;
    let target_json = target
        .query_row(
            "SELECT config_json FROM user_config WHERE id=1",
            [],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(db_error)?;
    let defaults = crate::security::UserConfig::default_config(target_root);
    let mut target_config = match target_json.as_deref() {
        Some(raw) => serde_json::from_str(raw).map_err(|error| {
            SerializableError::new(
                codes::TARGET_DB_FAILED,
                format!("parse target user config: {error}"),
            )
        })?,
        None => crate::security::UserConfig::default_config(target_root),
    };
    let mut changed = target_json.is_none();
    let mut conflicted = false;

    macro_rules! merge_safe_field {
        ($field:ident) => {
            if target_config.$field == defaults.$field {
                if target_config.$field != source_config.$field {
                    target_config.$field = source_config.$field.clone();
                    changed = true;
                }
            } else if target_config.$field != source_config.$field {
                conflicted = true;
            }
        };
    }
    merge_safe_field!(output_retention_days);
    merge_safe_field!(ai_runtime_budget_bytes);
    merge_safe_field!(plugin_blob_item_limit_bytes);
    merge_safe_field!(plugin_blob_total_limit_bytes);
    merge_safe_field!(channel_config);

    if changed {
        let encoded = serde_json::to_string_pretty(&target_config).map_err(|error| {
            SerializableError::new(
                codes::TARGET_DB_FAILED,
                format!("serialize safe user config: {error}"),
            )
        })?;
        target
            .execute(
                "INSERT INTO user_config (id, config_json, updated_at)
                 VALUES (1, ?1, ?2)
                 ON CONFLICT(id) DO UPDATE SET config_json=excluded.config_json,
                     updated_at=excluded.updated_at",
                rusqlite::params![encoded, chrono::Utc::now().to_rfc3339()],
            )
            .map_err(db_error)?;
        if target_json.is_none() {
            result.counter.imported += 1;
        } else {
            result.counter.updated += 1;
        }
    } else if !conflicted {
        result.counter.skipped += 1;
    }
    if conflicted {
        result.counter.conflicted += 1;
        result
            .warnings
            .push("user_config: target safe fields were preserved".to_owned());
    }
    Ok(())
}

fn table_exists(conn: &Connection, table: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
        [table],
        |row| row.get(0),
    )
}

fn table_shape(conn: &Connection, table: &str) -> rusqlite::Result<(Vec<String>, Vec<usize>)> {
    let mut statement = conn.prepare(&format!("PRAGMA table_info({})", quote_identifier(table)))?;
    let rows = statement.query_map([], |row| {
        Ok((row.get::<_, String>(1)?, row.get::<_, usize>(5)?))
    })?;
    let mut columns = Vec::new();
    let mut keyed = Vec::new();
    for row in rows {
        let (name, order) = row?;
        let index = columns.len();
        columns.push(name);
        if order > 0 {
            keyed.push((order, index));
        }
    }
    keyed.sort_by_key(|(order, _)| *order);
    Ok((columns, keyed.into_iter().map(|(_, index)| index).collect()))
}

fn quote_identifier(value: &str) -> String {
    format!("\"{}\"", value.replace('"', "\"\""))
}

fn db_error(error: rusqlite::Error) -> SerializableError {
    SerializableError::new(
        codes::TARGET_DB_FAILED,
        format!("merge recovery domain: {error}"),
    )
}

fn db_io_error(operation: &str, error: std::io::Error) -> SerializableError {
    SerializableError::new(
        codes::TARGET_DB_FAILED,
        format!("merge recovery domain: {operation}: {error}"),
    )
}

#[cfg(test)]
#[path = "merge_db_tests.rs"]
mod tests;
