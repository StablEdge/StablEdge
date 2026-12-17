//! `plugin_schedule` 的读与写事务：reconcile 物化声明、睡眠唤醒补偿、租约到期任务。
//!
//! 写事务一律 IMMEDIATE + 锁争用退避重试（`immediate_with_retry`）：reconcile 先查已有触发器
//! 再 upsert，延迟事务在别的连接先提交时会立即撞 `BUSY_SNAPSHOT`；租约与唤醒补偿虽然
//! 首条就是写，等满 busy_timeout 仍拿不到锁时也要重做一次，而不是丢掉这一轮调度。
//! 重试整体重做：各条 UPDATE 都带守卫条件，重做幂等。

use rusqlite::{params, Connection};

use super::manifest_sync::reconcile_manifest;
use super::{prepare_schedules_for_resume, DueSchedule, LEASE_SECONDS, MAX_DUE_PER_TICK};
use crate::plugin::manifest::PluginManifest;
use crate::storage::db::busy::immediate_with_retry;

/// 已启用插件的 manifest 原文，按 plugin_id 排序。
pub(super) fn enabled_manifests(conn: &Connection) -> rusqlite::Result<Vec<String>> {
    let mut statement = conn.prepare(
        "SELECT manifest_json FROM plugin_registry
         WHERE status='enabled' ORDER BY plugin_id",
    )?;
    let rows = statement
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// 在一个写事务里把多份 manifest 的触发器声明物化到 `plugin_schedule`。
pub(super) fn reconcile_manifests(
    conn: &Connection,
    manifests: &[PluginManifest],
    now: i64,
    app_startup: bool,
) -> rusqlite::Result<()> {
    immediate_with_retry(conn, |tx| {
        for manifest in manifests {
            reconcile_manifest(tx, manifest, now, app_startup)?;
        }
        Ok(())
    })
}

/// 睡眠唤醒后的补偿（`skip` 跳过错过的周期、`resume` 触发器排到现在）。
pub(super) fn prepare_resume(conn: &Connection, now: i64) -> rusqlite::Result<usize> {
    immediate_with_retry(conn, |tx| prepare_schedules_for_resume(tx, now))
}

/// 到期、未暂停、未被租走的任务，最多 `MAX_DUE_PER_TICK` 条。只读，不加写锁。
pub(super) fn due_candidates(
    conn: &Connection,
    scope_user_hash: &str,
    scheduler_generation: u64,
    now: i64,
) -> rusqlite::Result<Vec<DueSchedule>> {
    let mut statement = conn.prepare(
        "SELECT schedule.plugin_id, schedule.plugin_version, schedule.worker_id,
                schedule.trigger_id, schedule.kind, schedule.operation,
                schedule.interval_seconds, schedule.catch_up, schedule.input_json,
                schedule.cursor_json, schedule.next_run_at, schedule.failure_count
         FROM plugin_schedule schedule
         JOIN plugin_registry plugin ON plugin.plugin_id=schedule.plugin_id
         WHERE plugin.status='enabled'
           AND schedule.enabled=1 AND schedule.paused=0
           AND schedule.next_run_at IS NOT NULL AND schedule.next_run_at<=?1
           AND (schedule.backoff_until IS NULL OR schedule.backoff_until<=?1)
           AND (schedule.lease_expires_at IS NULL OR schedule.lease_expires_at<=?1)
         ORDER BY schedule.next_run_at ASC
         LIMIT ?2",
    )?;
    let rows = statement
        .query_map(params![now, MAX_DUE_PER_TICK], |row| {
            Ok(DueSchedule {
                scope_user_hash: scope_user_hash.to_owned(),
                plugin_id: row.get(0)?,
                plugin_version: row.get(1)?,
                worker_id: row.get(2)?,
                trigger_id: row.get(3)?,
                kind: row.get(4)?,
                operation: row.get(5)?,
                interval_seconds: row.get(6)?,
                catch_up: row.get(7)?,
                input_json: row.get(8)?,
                cursor_json: row.get(9)?,
                scheduled_at: row.get(10)?,
                failure_count: row.get::<_, u32>(11)?,
                scheduler_generation,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// 逐条尝试租下候选任务；只返回本次真正租到的（守卫条件挡掉被别处租走或已暂停的）。
pub(super) fn lease_candidates(
    conn: &Connection,
    candidates: &[DueSchedule],
    lease_owner: &str,
    now: i64,
) -> rusqlite::Result<Vec<DueSchedule>> {
    immediate_with_retry(conn, |tx| {
        let mut leased = Vec::new();
        for candidate in candidates {
            let changed = tx.execute(
                "UPDATE plugin_schedule
                 SET lease_owner=?3, lease_expires_at=?4, updated_at=?2
                 WHERE plugin_id=?1 AND trigger_id=?5
                   AND enabled=1 AND paused=0
                   AND (lease_expires_at IS NULL OR lease_expires_at<=?2)",
                params![
                    candidate.plugin_id,
                    now,
                    lease_owner,
                    now + LEASE_SECONDS,
                    candidate.trigger_id,
                ],
            )?;
            if changed == 1 {
                leased.push(candidate.clone());
            }
        }
        Ok(leased)
    })
}
