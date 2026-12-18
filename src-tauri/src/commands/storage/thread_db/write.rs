//! thread 消息正文的写入：完整保存、条件保存、增量保存与只改正文的修复写入。

use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde_json::Value;

use super::super::types::{default_cache_epoch, ThreadInfo};
#[cfg(test)]
use super::get_thread;
use super::{update_thread, upsert_thread, ThreadUpdatePatch};
#[path = "save_parsed.rs"]
mod save_parsed;
use crate::recall::conversation::conversation_index::reindex_if_incomplete;
use crate::recall::conversation::SegmentReindex;
use crate::storage::db::busy::{immediate_with_retry, retry_on_busy};
use crate::storage::db::thread_content::{self, PatchRefusal};
use crate::storage::db::thread_content_diff;
#[cfg(feature = "gui")]
pub(in crate::commands::storage) use save_parsed::save_parsed_retrying;

/// `thread.meta_json.cache_epoch` 只增不减：取 max(已存, 新值, 默认值)。
///
/// Host 的 cache boundary 提交是 CAS 保护的，但前端 `thread_update`（压缩回写、其他窗口的
/// 旧 store）走的是这里；直接覆盖会把已发给 DAB 的 epoch 写回旧值，下一轮就撞前缀漂移 409。
pub(super) fn monotonic_cache_epoch(meta: &super::JsonMap, incoming: u64) -> u64 {
    meta.get(super::CACHE_EPOCH_META_KEY)
        .and_then(Value::as_u64)
        .unwrap_or_default()
        .max(incoming)
        .max(default_cache_epoch())
}

/// `update_thread` 是先读后写：放进 IMMEDIATE 事务（避免 WAL 下升级写锁时的
/// `BUSY_SNAPSHOT`），等满 busy_timeout 仍拿不到锁时整体退避重做。不得在已开的事务里调用。
pub(in crate::commands::storage) fn update_thread_retrying(
    conn: &Connection,
    id: &str,
    patch: ThreadUpdatePatch,
) -> rusqlite::Result<()> {
    immediate_with_retry(conn, |tx| update_thread(tx, id, patch.clone()))
}

/// 只改 `meta_json` 里的几个键、其余保留（`meta_json` 不进 IPC，放「对话自己的偏好」）。
///
/// 读改写在同一个事务里：调用方没开事务时自己开 IMMEDIATE（开头就拿写锁，读到的是最新提交），
/// 所以不会把同时提交的 cache boundary（epoch、快照，见 `security/server/routes/cache_boundary.rs`，
/// 那边不拿对话写锁）用读到的旧值写回去。BUSY 时整体重做，`edit` 可能被调用多次。
pub(in crate::commands::storage) fn modify_thread_meta(
    conn: &Connection,
    thread_id: &str,
    edit: impl Fn(&mut super::JsonMap),
) -> rusqlite::Result<()> {
    let apply = |tx: &Connection| -> rusqlite::Result<()> {
        let mut meta = super::thread_meta(tx, thread_id)?;
        edit(&mut meta);
        let encoded = serde_json::to_string(&meta).unwrap_or_else(|_| "{}".to_owned());
        tx.execute(
            "UPDATE thread SET meta_json = ?2 WHERE id = ?1",
            params![thread_id, encoded],
        )?;
        Ok(())
    };
    if conn.is_autocommit() {
        immediate_with_retry(conn, |tx| apply(tx))
    } else {
        apply(conn)
    }
}

/// [`save_messages_if_revision`] + BUSY 退避：失败的一次已整体回滚、版本未动，重做安全。
pub(in crate::commands::storage) fn save_messages_retrying(
    conn: &Connection,
    thread_id: &str,
    data: &str,
    msg_count: i64,
    expected_revision: Option<i64>,
) -> rusqlite::Result<Option<i64>> {
    timed_retrying("thread_messages_save", thread_id, msg_count, || {
        retry_on_busy(|| {
            save_messages_if_revision(conn, thread_id, data, msg_count, expected_revision)
        })
    })
}

pub(in crate::commands::storage) fn save_messages(
    conn: &Connection,
    thread_id: &str,
    data: &str,
    msg_count: i64,
) -> rusqlite::Result<()> {
    save_messages_if_revision(conn, thread_id, data, msg_count, None).map(|_| ())
}

/// 写入成功返回新的正文版本；`expected_revision` 与库内版本不符时不写入并返回 `None`。
///
/// 校验与写入必须在同一个 IMMEDIATE 事务里：延迟事务先读后写，升级写锁时若别的连接
/// 已提交过写入，WAL 会直接返回 SQLITE_BUSY 而不走 busy_timeout 等待。
pub(in crate::commands::storage) fn save_messages_if_revision(
    conn: &Connection,
    thread_id: &str,
    data: &str,
    msg_count: i64,
    expected_revision: Option<i64>,
) -> rusqlite::Result<Option<i64>> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    if let Some(expected) = expected_revision {
        if thread_content::revision(&tx, thread_id)? != expected {
            return Ok(None);
        }
    }
    ensure_thread_row(&tx, thread_id, msg_count)?;
    let revision = match serde_json::from_str::<Vec<Value>>(data) {
        Ok(segments) => write_and_reindex(&tx, thread_id, &segments, msg_count)?,
        Err(_) => {
            let rev = thread_content::write(&tx, thread_id, data)?;
            reindex(&tx, thread_id, data, msg_count)?;
            rev
        }
    };
    tx.commit()?;
    Ok(Some(revision))
}

/// 完整保存的正文与索引：能按段 id 差量就只写变化的段、只重建它们的索引（读回与检索结果与整段重写
/// 一致，见 `thread_content_diff`）；否则整段重写并整份重建索引。
fn write_and_reindex(
    tx: &Connection,
    thread_id: &str,
    data: &[Value],
    msg_count: i64,
) -> rusqlite::Result<i64> {
    let Some(plan) = thread_content_diff::plan_segments(tx, thread_id, data)? else {
        let revision = thread_content::write_segments(tx, thread_id, data)?;
        save_parsed::index(tx, thread_id, data, msg_count)?;
        return Ok(revision);
    };
    let (upserts, removed_ids) = (plan.upserts(), plan.removed_ids());
    tracing::debug!(
        thread_id,
        segments = msg_count,
        upserts = upserts.len(),
        removed = removed_ids.len(),
        "thread save diff write"
    );
    timed("diff_write", thread_id, msg_count, || {
        // 先看改动前的段（改成不可见时仍要删旧索引），没有变化时不碰索引。
        let changed = !upserts.is_empty() || !removed_ids.is_empty();
        let index_plan = changed
            .then(|| SegmentReindex::before_patch(tx, thread_id, upserts, removed_ids))
            .transpose()?;
        let revision = plan.apply(tx, thread_id)?;
        let workspace = workspace_of(tx, thread_id)?;
        let workspace_uuid = workspace.as_deref();
        if let Some(index_plan) = index_plan {
            index_plan.apply(tx, thread_id, workspace_uuid, upserts, removed_ids)?;
        }
        // 原先就不完整的索引（从未建过、留有多余行）按段更新补不齐，这里查出来就整份重建。
        reindex_if_incomplete(tx, thread_id, workspace_uuid, data)?;
        Ok(revision)
    })
}

#[derive(Debug, PartialEq, Eq)]
pub(in crate::commands::storage) enum PatchOutcome {
    Saved(i64),
    Conflict,
    Refused(PatchRefusal),
}

/// 只写变化的段。版本不符返回 `Conflict`；无法精确套用（旧格式、缺 id、重复 id）时整体
/// 回滚并返回 `Refused`，由前端改发完整保存。
pub(in crate::commands::storage) fn patch_messages_if_revision(
    conn: &Connection,
    thread_id: &str,
    upserts: &[Value],
    removed_ids: &[String],
    expected_revision: i64,
) -> rusqlite::Result<PatchOutcome> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    // 一次增量只需这两列。不要为每批 token 解码 ThreadInfo/meta_json、再分别查询版本与项目。
    let head = tx
        .query_row(
            "SELECT content_revision, workspace_uuid FROM thread WHERE id = ?1",
            [thread_id],
            |row| Ok((row.get::<_, i64>(0)?, row.get::<_, Option<String>>(1)?)),
        )
        .optional()?;
    let Some((current_revision, workspace)) = head else {
        return Ok(PatchOutcome::Refused(PatchRefusal::LegacyFormat));
    };
    if current_revision != expected_revision {
        return Ok(PatchOutcome::Conflict);
    }
    // 索引计划要看改动前的段（可见段被改成不可见或被删时仍要删旧索引行），所以在 patch 之前生成。
    let index_plan = SegmentReindex::before_patch(&tx, thread_id, upserts, removed_ids)?;
    let revision = match thread_content::patch(&tx, thread_id, upserts, removed_ids)? {
        Ok(revision) => revision,
        Err(refusal) => return Ok(PatchOutcome::Refused(refusal)),
    };
    tx.execute(
        "UPDATE thread SET msg_count = ?2, updated_at = ?3 WHERE id = ?1",
        params![
            thread_id,
            thread_content::message_count(&tx, thread_id)?,
            chrono::Utc::now().timestamp_millis()
        ],
    )?;
    index_plan.apply(&tx, thread_id, workspace.as_deref(), upserts, removed_ids)?;
    tx.commit()?;
    Ok(PatchOutcome::Saved(revision))
}

#[path = "patch_retry.rs"]
mod patch_retry;
pub(in crate::commands::storage) use patch_retry::{patch_error, patch_messages_retrying};
#[path = "save_timing.rs"]
mod save_timing;
use save_timing::{timed, timed_retrying};

/// 只替换正文与 `msg_count`，不动 `updated_at`：格式修复不应把老对话顶到侧栏最前。
pub(in crate::commands::storage) fn rewrite_messages_in_place(
    conn: &Connection,
    thread_id: &str,
    data: &str,
    msg_count: i64,
) -> rusqlite::Result<()> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    tx.execute(
        "UPDATE thread SET msg_count = ?2 WHERE id = ?1",
        params![thread_id, msg_count],
    )?;
    thread_content::write(&tx, thread_id, data)?;
    reindex(&tx, thread_id, data, msg_count)?;
    tx.commit()
}

fn ensure_thread_row(tx: &Connection, thread_id: &str, msg_count: i64) -> rusqlite::Result<()> {
    let now = chrono::Utc::now().timestamp_millis();
    if tx.execute(
        "UPDATE thread SET msg_count = ?2, updated_at = ?3 WHERE id = ?1",
        params![thread_id, msg_count, now],
    )? != 0
    {
        return Ok(());
    }
    upsert_thread(
        tx,
        &ThreadInfo {
            id: thread_id.to_string(),
            title: String::new(),
            created_at: now,
            updated_at: now,
            is_pinned: false,
            msg_count,
            token_count: 0,
            summary: None,
            workspace_uuid: None,
            cache_epoch: default_cache_epoch(),
            history_trim_fingerprint: String::new(),
            structure_fingerprint: String::new(),
            scope_fingerprint: String::new(),
            model_config_fingerprint: String::new(),
            cache_boundary_pending: None,
            usage_segment_id: None,
            mode_signature: None,
            forked_from: None,
            archived_at: None,
        },
    )
}

fn workspace_of(tx: &Connection, thread_id: &str) -> rusqlite::Result<Option<String>> {
    Ok(tx
        .query_row(
            "SELECT workspace_uuid FROM thread WHERE id = ?1",
            [thread_id],
            |row| row.get::<_, Option<String>>(0),
        )
        .optional()?
        .flatten())
}

fn reindex(tx: &Connection, thread_id: &str, data: &str, msg_count: i64) -> rusqlite::Result<()> {
    timed("reindex", thread_id, msg_count, || {
        let workspace_uuid = workspace_of(tx, thread_id)?;
        crate::recall::conversation::reindex_thread(tx, thread_id, workspace_uuid.as_deref(), data)
    })
}

#[cfg(test)]
#[path = "write_busy_tests.rs"]
mod busy_tests;
#[cfg(test)]
#[path = "write_diff_tests.rs"]
mod diff_tests;
#[cfg(test)]
#[path = "epoch_monotonic_tests.rs"]
mod epoch_monotonic_tests;
