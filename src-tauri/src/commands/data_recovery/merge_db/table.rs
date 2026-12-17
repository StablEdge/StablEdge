//! 单表逐行合并：主键缺失才插入，相同行跳过，不同行记冲突；`output` 表连带拷贝引用文件；
//! `workspace_thread` 只接受和目标库 `thread.workspace_uuid` 真源一致的行。

use crate::commands::error::SerializableError;
use rusqlite::types::Value;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension};
use std::path::Path;

use super::{
    db_error, db_io_error, quote_identifier, table_exists, table_shape, DomainMergeResult,
};

/// 项目↔对话的派生索引表；归属真源是 `thread.workspace_uuid`。
pub(super) const BINDING_INDEX_TABLE: &str = "workspace_thread";
const BINDING_WORKSPACE_COLUMN: &str = "workspace_uuid";
const BINDING_THREAD_COLUMN: &str = "thread_id";
/// 拒收的索引行只报一条汇总告警，避免旧备份里成批的陈旧行刷屏。
const BINDING_MISMATCH_WARNING: &str =
    "rows skipped because they disagree with thread.workspace_uuid in the target";

struct OutputCopy {
    source: std::path::PathBuf,
    destination: std::path::PathBuf,
}

pub(super) fn merge_table(
    source: &Connection,
    target: &Connection,
    table: &str,
    source_root: &Path,
    target_root: &Path,
    result: &mut DomainMergeResult,
) -> Result<(), SerializableError> {
    if !table_exists(source, table).map_err(db_error)?
        || !table_exists(target, table).map_err(db_error)?
    {
        result.warnings.push(format!("{table}: table unavailable"));
        return Ok(());
    }
    let (columns, primary_key) = table_shape(source, table).map_err(db_error)?;
    if primary_key.is_empty() {
        result.warnings.push(format!("{table}: no primary key"));
        return Ok(());
    }
    let column_sql = columns
        .iter()
        .map(|column| quote_identifier(column))
        .collect::<Vec<_>>()
        .join(", ");
    let mut statement = source
        .prepare(&format!(
            "SELECT {column_sql} FROM {}",
            quote_identifier(table)
        ))
        .map_err(db_error)?;
    let rows = statement
        .query_map([], |row| {
            (0..columns.len())
                .map(|index| row.get::<_, Value>(index))
                .collect::<rusqlite::Result<Vec<_>>>()
        })
        .map_err(db_error)?;
    let mut rejected_bindings = 0_u64;
    for row in rows {
        let mut values = match row {
            Ok(values) => values,
            Err(error) => {
                result.counter.failed += 1;
                result.warnings.push(format!("{table}: read row: {error}"));
                continue;
            }
        };
        let output_copy = if table == "output" {
            match prepare_output_path(&columns, &mut values, source_root, target_root) {
                Ok(copy) => copy,
                Err(error) => {
                    result.counter.failed += 1;
                    result.warnings.push(format!("output: {error}"));
                    continue;
                }
            }
        } else {
            None
        };
        // 对话开聊后能换项目：旧备份里的「(旧项目, 对话)」若按主键插回，之后删旧项目就会
        // 按索引误删已换走的对话。只接受与目标真源一致的行。
        if table == BINDING_INDEX_TABLE
            && !binding_matches_thread(target, &columns, &values).map_err(db_error)?
        {
            rejected_bindings += 1;
            result.counter.skipped += 1;
            continue;
        }
        let key_values = primary_key
            .iter()
            .map(|key| values[*key].clone())
            .collect::<Vec<_>>();
        let predicate = primary_key
            .iter()
            .enumerate()
            .map(|(index, column)| {
                format!("{} = ?{}", quote_identifier(&columns[*column]), index + 1)
            })
            .collect::<Vec<_>>()
            .join(" AND ");
        let existing = target
            .query_row(
                &format!(
                    "SELECT {column_sql} FROM {} WHERE {predicate}",
                    quote_identifier(table)
                ),
                params_from_iter(key_values.iter()),
                |row| {
                    (0..columns.len())
                        .map(|index| row.get::<_, Value>(index))
                        .collect::<rusqlite::Result<Vec<_>>>()
                },
            )
            .optional()
            .map_err(db_error)?;
        if let Some(existing) = existing {
            if existing == values {
                result.counter.skipped += 1;
            } else {
                result.counter.conflicted += 1;
                result
                    .warnings
                    .push(format!("{table}: primary-key conflict"));
            }
            continue;
        }
        let mut copied_destination = None;
        if let Some(copy) = output_copy {
            if copy.destination.exists() {
                let source_bytes = std::fs::read(&copy.source)
                    .map_err(|error| db_io_error("read source output", error))?;
                let target_bytes = std::fs::read(&copy.destination)
                    .map_err(|error| db_io_error("read target output", error))?;
                if source_bytes != target_bytes {
                    result.counter.conflicted += 1;
                    result
                        .warnings
                        .push("output: destination file content conflicts".to_owned());
                    continue;
                }
            } else {
                if let Some(parent) = copy.destination.parent() {
                    std::fs::create_dir_all(parent)
                        .map_err(|error| db_io_error("create output directory", error))?;
                }
                std::fs::copy(&copy.source, &copy.destination)
                    .map_err(|error| db_io_error("copy output file", error))?;
                std::fs::OpenOptions::new()
                    .write(true)
                    .open(&copy.destination)
                    .and_then(|file| file.sync_all())
                    .map_err(|error| db_io_error("flush output file", error))?;
                copied_destination = Some(copy.destination);
            }
        }
        let placeholders = (1..=columns.len())
            .map(|index| format!("?{index}"))
            .collect::<Vec<_>>()
            .join(", ");
        match target.execute(
            &format!(
                "INSERT INTO {} ({column_sql}) VALUES ({placeholders})",
                quote_identifier(table)
            ),
            params_from_iter(values.iter()),
        ) {
            Ok(_) => result.counter.imported += 1,
            Err(error) => {
                if let Some(path) = copied_destination {
                    let _ = std::fs::remove_file(path);
                }
                result.counter.failed += 1;
                result
                    .warnings
                    .push(format!("{table}: insert row: {error}"));
            }
        }
    }
    if rejected_bindings > 0 {
        result.warnings.push(format!(
            "{table}: {rejected_bindings} {BINDING_MISMATCH_WARNING}"
        ));
    }
    Ok(())
}

/// 索引行是否与目标库的归属真源一致；目标库没有这个对话、或对话属于别的项目（含全局）时为
/// `false`。对话先于绑定域合并，新导入对话的索引已由对话合并按真源写好。
fn binding_matches_thread(
    target: &Connection,
    columns: &[String],
    values: &[Value],
) -> rusqlite::Result<bool> {
    let column_value = |name: &str| {
        columns
            .iter()
            .position(|column| column == name)
            .map(|index| &values[index])
    };
    let (Some(workspace_uuid), Some(thread_id)) = (
        column_value(BINDING_WORKSPACE_COLUMN),
        column_value(BINDING_THREAD_COLUMN),
    ) else {
        return Ok(false);
    };
    target.query_row(
        "SELECT EXISTS(SELECT 1 FROM thread WHERE id = ?1 AND workspace_uuid = ?2)",
        params![thread_id, workspace_uuid],
        |row| row.get(0),
    )
}

fn prepare_output_path(
    columns: &[String],
    values: &mut [Value],
    source_root: &Path,
    target_root: &Path,
) -> Result<Option<OutputCopy>, String> {
    let Some(index) = columns.iter().position(|column| column == "stored_path") else {
        return Err("stored_path column is missing".to_owned());
    };
    let Value::Text(stored_path) = &values[index] else {
        return Err("stored_path is not text".to_owned());
    };
    let path = Path::new(stored_path);
    let (source, destination) = if path.is_absolute() {
        if let Ok(relative) = path.strip_prefix(source_root) {
            (path.to_path_buf(), Some(target_root.join(relative)))
        } else {
            (path.to_path_buf(), None)
        }
    } else {
        if path
            .components()
            .any(|part| matches!(part, std::path::Component::ParentDir))
        {
            return Err("relative stored_path escapes the source scope".to_owned());
        }
        (source_root.join(path), Some(target_root.join(path)))
    };
    if !source.is_file() {
        return Err("referenced file is missing".to_owned());
    }
    if let Some(destination) = destination {
        values[index] = Value::Text(destination.to_string_lossy().to_string());
        return Ok(Some(OutputCopy {
            source,
            destination,
        }));
    }
    Ok(None)
}

#[cfg(test)]
#[path = "table_tests.rs"]
mod tests;
