//! 对话域合并：`thread` / `segment` / FTS / 从属表 + `conversations/<id>/` 附件补缺。

use super::merge::copy_missing_tree;
use super::RecoveryMergeReport;
use crate::state::paths::CONVERSATIONS;
use crate::storage::db::thread_content;
use rusqlite::{params, Connection, OptionalExtension};
use std::path::Path;
struct SourceThread {
    id: String,
    title: String,
    meta_json: String,
    updated_at: i64,
    created_at: i64,
    is_pinned: i64,
    msg_count: i64,
    token_count: i64,
    summary: Option<String>,
    workspace_uuid: Option<String>,
    is_hidden: i64,
    usage_segment_id: Option<String>,
    mode_signature: Option<String>,
}

enum Outcome {
    Imported,
    Updated,
    Skipped,
    Conflicted,
}

pub(super) fn merge_conversations(
    source: &Connection,
    source_root: &Path,
    target: &Connection,
    target_root: &Path,
    report: &mut RecoveryMergeReport,
) {
    let threads = match read_source_threads(source) {
        Ok(threads) => threads,
        Err(error) => {
            report
                .warnings
                .push(format!("read source threads: {error}"));
            return;
        }
    };
    let source_conversations = source_root.join(CONVERSATIONS);
    let target_conversations = target_root.join(CONVERSATIONS);
    for thread in threads {
        match merge_one_thread(source, target, &thread) {
            Ok(Outcome::Skipped) => report.conversations.skipped += 1,
            Ok(Outcome::Conflicted) => {
                report.conversations.conflicted += 1;
                report.warnings.push(format!(
                    "thread {} conflicts with different target content",
                    thread.id
                ));
            }
            Ok(outcome) => {
                if matches!(outcome, Outcome::Imported) {
                    report.conversations.imported += 1;
                } else {
                    report.conversations.updated += 1;
                }
                // 附件 / 产出文件：只补目标缺的文件，绝不覆盖。
                let from = source_conversations.join(&thread.id);
                if from.is_dir() {
                    if let Err(error) =
                        copy_missing_tree(&from, &target_conversations.join(&thread.id))
                    {
                        report
                            .warnings
                            .push(format!("thread {} attachments: {error}", thread.id));
                    }
                }
            }
            Err(error) => {
                report.conversations.failed += 1;
                report
                    .warnings
                    .push(format!("thread {}: {error}", thread.id));
            }
        }
    }
}

fn read_source_threads(source: &Connection) -> rusqlite::Result<Vec<SourceThread>> {
    let mut stmt = source.prepare(
        "SELECT id, title, meta_json, CAST(updated_at AS INTEGER), CAST(created_at AS INTEGER), \
         is_pinned, CAST(msg_count AS INTEGER), CAST(token_count AS INTEGER), summary, \
         workspace_uuid, is_hidden, usage_segment_id, mode_signature \
         FROM thread ORDER BY CAST(created_at AS INTEGER)",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok(SourceThread {
            id: row.get(0)?,
            title: row.get::<_, Option<String>>(1)?.unwrap_or_default(),
            meta_json: row
                .get::<_, Option<String>>(2)?
                .unwrap_or_else(|| "{}".to_owned()),
            updated_at: row.get::<_, Option<i64>>(3)?.unwrap_or(0),
            created_at: row.get::<_, Option<i64>>(4)?.unwrap_or(0),
            is_pinned: row.get::<_, Option<i64>>(5)?.unwrap_or(0),
            msg_count: row.get::<_, Option<i64>>(6)?.unwrap_or(0),
            token_count: row.get::<_, Option<i64>>(7)?.unwrap_or(0),
            summary: row.get(8)?,
            workspace_uuid: row.get(9)?,
            is_hidden: row.get::<_, Option<i64>>(10)?.unwrap_or(0),
            usage_segment_id: row.get(11)?,
            mode_signature: row.get(12)?,
        })
    })?;
    rows.collect()
}

/// 源库可能是任意历史版本，`thread_content::read` 同时认得逐段行与旧格式。
fn segment_content(conn: &Connection, thread_id: &str) -> rusqlite::Result<Option<String>> {
    thread_content::read(conn, thread_id)
}

/// 两边存法不同时（旧格式 vs 逐段行）文本不会逐字节相同，按解析后的段数组比较；
/// 任一边不是合法 JSON 时退回文本比较。
fn same_content(left: &str, right: &str) -> bool {
    if left == right {
        return true;
    }
    match (
        serde_json::from_str::<serde_json::Value>(left),
        serde_json::from_str::<serde_json::Value>(right),
    ) {
        (Ok(left), Ok(right)) => left == right,
        _ => false,
    }
}

fn merge_one_thread(
    source: &Connection,
    target: &Connection,
    thread: &SourceThread,
) -> rusqlite::Result<Outcome> {
    let tx = target.unchecked_transaction()?;
    let existing_updated: Option<i64> = tx
        .query_row(
            "SELECT CAST(updated_at AS INTEGER) FROM thread WHERE id = ?1",
            [&thread.id],
            |row| row.get::<_, Option<i64>>(0),
        )
        .optional()?
        .map(|v| v.unwrap_or(0));
    let content = segment_content(source, &thread.id)?.unwrap_or_else(|| "[]".to_owned());

    let outcome = match existing_updated {
        None => {
            // `thread.workspace_uuid` 是绑定真源。目标尚无对应 workspace 时也必须保留，
            // 由侧栏待恢复分组和 WorkspaceReconciler 显式处理，禁止伪装成全局对话。
            let workspace_uuid = thread.workspace_uuid.clone();
            tx.execute(
                "INSERT INTO thread (
                    id, title, meta_json, updated_at, created_at, is_pinned, msg_count,
                    token_count, summary, workspace_uuid, is_hidden, usage_segment_id, mode_signature
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
                params![
                    thread.id,
                    thread.title,
                    thread.meta_json,
                    thread.updated_at,
                    thread.created_at,
                    thread.is_pinned,
                    thread.msg_count,
                    thread.token_count,
                    thread.summary,
                    workspace_uuid,
                    thread.is_hidden,
                    thread.usage_segment_id,
                    thread.mode_signature,
                ],
            )?;
            if let Some(uuid) = workspace_uuid
                .as_deref()
                .filter(|uuid| workspace_exists(&tx, uuid))
            {
                tx.execute(
                    "INSERT OR IGNORE INTO workspace_thread (workspace_uuid, thread_id) VALUES (?1, ?2)",
                    params![uuid, thread.id],
                )?;
            }
            replace_segment(&tx, &thread.id, &content)?;
            copy_thread_side_tables(source, &tx, &thread.id)?;
            crate::recall::conversation::reindex_thread(
                &tx,
                &thread.id,
                workspace_uuid.as_deref(),
                &content,
            )?;
            Outcome::Imported
        }
        Some(_)
            if !segment_content(&tx, &thread.id)?
                .is_some_and(|existing| same_content(&existing, &content)) =>
        {
            Outcome::Conflicted
        }
        Some(existing) if thread.updated_at > existing => {
            tx.execute(
                "UPDATE thread SET title = ?2, meta_json = ?3, updated_at = ?4, \
                 is_pinned = MAX(is_pinned, ?5), msg_count = ?6, token_count = ?7, summary = ?8, \
                 usage_segment_id = ?9, mode_signature = ?10 WHERE id = ?1",
                params![
                    thread.id,
                    thread.title,
                    thread.meta_json,
                    thread.updated_at,
                    thread.is_pinned,
                    thread.msg_count,
                    thread.token_count,
                    thread.summary,
                    thread.usage_segment_id,
                    thread.mode_signature,
                ],
            )?;
            let workspace_uuid: Option<String> = tx
                .query_row(
                    "SELECT workspace_uuid FROM thread WHERE id = ?1",
                    [&thread.id],
                    |row| row.get(0),
                )
                .optional()?
                .flatten();
            crate::recall::conversation::reindex_thread(
                &tx,
                &thread.id,
                workspace_uuid.as_deref(),
                &content,
            )?;
            Outcome::Updated
        }
        Some(_) => Outcome::Skipped,
    };
    tx.commit()?;
    Ok(outcome)
}

fn workspace_exists(conn: &Connection, uuid: &str) -> bool {
    conn.query_row(
        "SELECT 1 FROM workspace WHERE uuid = ?1",
        [uuid],
        |_| Ok(()),
    )
    .optional()
    .ok()
    .flatten()
    .is_some()
}

fn replace_segment(conn: &Connection, thread_id: &str, content: &str) -> rusqlite::Result<()> {
    thread_content::write(conn, thread_id, content).map(|_| ())
}

/// 子代理实例 / 检查点 / 任务绑定：都是"从属于一条 thread"的行，`INSERT OR IGNORE`
/// 逐表带过去。任务绑定只在目标确实有该任务时保留（任务域先合并）。
fn copy_thread_side_tables(
    source: &Connection,
    target: &Connection,
    thread_id: &str,
) -> rusqlite::Result<()> {
    if let Some(backup) = source
        .query_row(
            "SELECT content_json, updated_at FROM thread_backup WHERE thread_id = ?1",
            [thread_id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        )
        .optional()?
    {
        target.execute(
            "INSERT OR IGNORE INTO thread_backup (thread_id, content_json, updated_at) VALUES (?1, ?2, ?3)",
            params![thread_id, backup.0, backup.1],
        )?;
    }

    let mut instances = source.prepare(
        "SELECT parent_thread_id, instance_id, agent_name, capability, child_thread_id, status, \
         model_key, rules_fingerprint, cache_epoch, structure_fingerprint, routing_json, revision, \
         active_run_id, lease_until, created_at, updated_at \
         FROM subagent_instance WHERE parent_thread_id = ?1",
    )?;
    let rows = instances.query_map([thread_id], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, String>(3)?,
            row.get::<_, String>(4)?,
            row.get::<_, String>(5)?,
            row.get::<_, String>(6)?,
            row.get::<_, String>(7)?,
            row.get::<_, i64>(8)?,
            row.get::<_, String>(9)?,
            row.get::<_, String>(10)?,
            row.get::<_, i64>(11)?,
            row.get::<_, Option<String>>(12)?,
            row.get::<_, Option<i64>>(13)?,
            row.get::<_, i64>(14)?,
            row.get::<_, i64>(15)?,
        ))
    })?;
    for row in rows {
        let r = row?;
        target.execute(
            "INSERT OR IGNORE INTO subagent_instance (
                parent_thread_id, instance_id, agent_name, capability, child_thread_id, status,
                model_key, rules_fingerprint, cache_epoch, structure_fingerprint, routing_json,
                revision, active_run_id, lease_until, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
            params![
                r.0, r.1, r.2, r.3, r.4, r.5, r.6, r.7, r.8, r.9, r.10, r.11, r.12, r.13, r.14,
                r.15
            ],
        )?;
    }

    let mut checkpoints = source.prepare(
        "SELECT parent_thread_id, instance_id, revision, state_json, updated_at \
         FROM subagent_checkpoint WHERE parent_thread_id = ?1",
    )?;
    let rows = checkpoints.query_map([thread_id], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, i64>(2)?,
            row.get::<_, String>(3)?,
            row.get::<_, i64>(4)?,
        ))
    })?;
    for row in rows {
        let r = row?;
        target.execute(
            "INSERT OR IGNORE INTO subagent_checkpoint \
             (parent_thread_id, instance_id, revision, state_json, updated_at) \
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![r.0, r.1, r.2, r.3, r.4],
        )?;
    }

    if let Some(binding) = source
        .query_row(
            "SELECT task_id, mode, context_policy, schema_version, updated_at \
             FROM thread_task_binding WHERE thread_id = ?1",
            [thread_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, i64>(3)?,
                    row.get::<_, i64>(4)?,
                ))
            },
        )
        .optional()?
    {
        target.execute(
            "INSERT OR IGNORE INTO thread_task_binding \
             (thread_id, task_id, mode, context_policy, schema_version, updated_at) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![thread_id, binding.0, binding.1, binding.2, binding.3, binding.4],
        )?;
    }
    Ok(())
}
