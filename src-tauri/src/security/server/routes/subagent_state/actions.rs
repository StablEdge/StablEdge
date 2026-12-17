//! 子代理状态的写事务：校验父对话，以及 acquire / commit / release / reset。
//!
//! 这些函数都在调用方开好的 IMMEDIATE 事务里执行（见 `super::execute`）：先读后写的
//! 租约 / revision 校验与写入同在写锁内，不会因别的连接先提交而撞 `BUSY_SNAPSHOT`。
//! 孤儿租约清扫不在这里：它在主事务之前单独跑短事务（见 `super::sweep`）。

use super::{list, load_instance, SubagentStateRequest, DEFAULT_LEASE_MS, INSTANCE_CREATED_FIELD};
use crate::security::error::SecurityError;
use rusqlite::{params, OptionalExtension, Transaction};
use serde_json::Value;

/// 单个实例（acquire / commit / release / reset）或实例列表（list）。
pub(super) type ActionOutcome = (Option<Value>, Option<Vec<Value>>);

/// 一次请求在写事务里的全部读写；出错时由调用方回滚整个事务。
pub(super) fn apply_action(
    tx: &Transaction<'_>,
    request: &SubagentStateRequest,
    now: i64,
) -> Result<ActionOutcome, SecurityError> {
    ensure_parent(tx, &request.parent_thread_id)?;
    Ok(match request.action.as_str() {
        "list" => (None, Some(list(tx, &request.parent_thread_id)?)),
        "acquire" => (Some(acquire(tx, request, now)?), None),
        "commit" => (Some(commit(tx, request, now)?), None),
        "release" => (Some(release(tx, request, now)?), None),
        "reset" => (Some(reset(tx, request, now)?), None),
        _ => {
            return Err(SecurityError::Validation(
                "unknown subagent state action".into(),
            ))
        }
    })
}

fn ensure_parent(tx: &Transaction<'_>, parent: &str) -> Result<(), SecurityError> {
    let exists: bool = tx
        .query_row(
            "SELECT COUNT(*) > 0 FROM thread WHERE id = ?1",
            [parent],
            |row| row.get(0),
        )
        .map_err(|error| {
            SecurityError::SandboxExecution(format!("check parent thread: {error}"))
        })?;
    if !exists {
        return Err(SecurityError::PathNotFound("parent thread".into()));
    }
    Ok(())
}

fn acquire(
    tx: &Transaction<'_>,
    request: &SubagentStateRequest,
    now: i64,
) -> Result<Value, SecurityError> {
    if request.run_id.trim().is_empty() {
        return Err(SecurityError::Validation("run_id 不能为空".into()));
    }
    let lease_until = now
        + request
            .lease_ms
            .unwrap_or(DEFAULT_LEASE_MS)
            .clamp(10_000, DEFAULT_LEASE_MS);
    // 插入生效（之前本对话没有这个 instance_id）即「新建的空实例」，随结果带回给 sidecar。
    let inserted = tx
        .execute(
            "INSERT OR IGNORE INTO subagent_instance (
            parent_thread_id, instance_id, agent_name, capability, child_thread_id,
            status, model_key, rules_fingerprint, cache_epoch, structure_fingerprint,
            routing_json, revision, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, 'idle', ?6, ?7, 1, '', '{}', 0, ?8, ?8)",
            params![
                request.parent_thread_id,
                request.instance_id,
                request.agent_name,
                request.capability,
                request.child_thread_id,
                request.model_key,
                request.rules_fingerprint,
                now,
            ],
        )
        .map_err(|error| {
            SecurityError::SandboxExecution(format!("create subagent instance: {error}"))
        })?;
    // 同一 run_id 再次 acquire 视为成功：sidecar 在 5xx 后用同一 run_id 重试，
    // 上一次可能已提交、只是响应丢了，不能撞上自己留下的租约。
    let changed = tx
        .execute(
            "UPDATE subagent_instance
             SET status = 'running', active_run_id = ?3, lease_until = ?4, updated_at = ?5
             WHERE parent_thread_id = ?1 AND instance_id = ?2
               AND (active_run_id IS NULL OR lease_until IS NULL OR lease_until < ?5
                    OR active_run_id = ?3)",
            params![
                request.parent_thread_id,
                request.instance_id,
                request.run_id,
                lease_until,
                now,
            ],
        )
        .map_err(|error| {
            SecurityError::SandboxExecution(format!("acquire subagent lease: {error}"))
        })?;
    if changed != 1 {
        return Err(SecurityError::Conflict(
            "subagent instance is already running".into(),
        ));
    }
    let mut instance = load_instance(tx, &request.parent_thread_id, &request.instance_id)?
        .ok_or_else(|| SecurityError::Conflict("subagent instance disappeared".into()))?;
    instance[INSTANCE_CREATED_FIELD] = Value::Bool(inserted == 1);
    Ok(instance)
}

fn commit(
    tx: &Transaction<'_>,
    request: &SubagentStateRequest,
    now: i64,
) -> Result<Value, SecurityError> {
    let expected = request
        .expected_revision
        .ok_or_else(|| SecurityError::Validation("expected_revision 不能为空".into()))?;
    if request.run_id.trim().is_empty() {
        return Err(SecurityError::Validation("run_id 不能为空".into()));
    }
    let next = expected + 1;
    let routing = serde_json::to_string(&request.routing)
        .map_err(|error| SecurityError::Validation(format!("routing 无法序列化: {error}")))?;
    let changed = tx
        .execute(
            "UPDATE subagent_instance
             SET status = 'idle', model_key = ?5, rules_fingerprint = ?6,
                 cache_epoch = ?7, structure_fingerprint = ?8, routing_json = ?9,
                 revision = ?10, active_run_id = NULL, lease_until = NULL, updated_at = ?11
             WHERE parent_thread_id = ?1 AND instance_id = ?2
               AND revision = ?3 AND active_run_id = ?4",
            params![
                request.parent_thread_id,
                request.instance_id,
                expected,
                request.run_id,
                request.model_key,
                request.rules_fingerprint,
                request.cache_epoch.unwrap_or(1).max(1),
                request.structure_fingerprint,
                routing,
                next,
                now,
            ],
        )
        .map_err(|error| {
            SecurityError::SandboxExecution(format!("commit subagent instance: {error}"))
        })?;
    if changed != 1 {
        return Err(SecurityError::Conflict(
            "subagent checkpoint CAS failed or lease is stale".into(),
        ));
    }
    let state = serde_json::to_string(&request.state)
        .map_err(|error| SecurityError::Validation(format!("state 无法序列化: {error}")))?;
    tx.execute(
        "INSERT INTO subagent_checkpoint (
            parent_thread_id, instance_id, revision, state_json, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(parent_thread_id, instance_id) DO UPDATE SET
            revision = excluded.revision,
            state_json = excluded.state_json,
            updated_at = excluded.updated_at",
        params![
            request.parent_thread_id,
            request.instance_id,
            next,
            state,
            now,
        ],
    )
    .map_err(|error| {
        SecurityError::SandboxExecution(format!("write subagent checkpoint: {error}"))
    })?;
    load_instance(tx, &request.parent_thread_id, &request.instance_id)?
        .ok_or_else(|| SecurityError::Conflict("subagent instance disappeared".into()))
}

fn release(
    tx: &Transaction<'_>,
    request: &SubagentStateRequest,
    now: i64,
) -> Result<Value, SecurityError> {
    let changed = tx
        .execute(
            "UPDATE subagent_instance
             SET status = 'failed', active_run_id = NULL, lease_until = NULL, updated_at = ?4
             WHERE parent_thread_id = ?1 AND instance_id = ?2 AND active_run_id = ?3",
            params![
                request.parent_thread_id,
                request.instance_id,
                request.run_id,
                now,
            ],
        )
        .map_err(|error| {
            SecurityError::SandboxExecution(format!("release subagent lease: {error}"))
        })?;
    if changed != 1 {
        return Err(SecurityError::Conflict("subagent lease is stale".into()));
    }
    load_instance(tx, &request.parent_thread_id, &request.instance_id)?
        .ok_or_else(|| SecurityError::Conflict("subagent instance disappeared".into()))
}

fn reset(
    tx: &Transaction<'_>,
    request: &SubagentStateRequest,
    now: i64,
) -> Result<Value, SecurityError> {
    let running: Option<String> = tx
        .query_row(
            "SELECT active_run_id FROM subagent_instance
             WHERE parent_thread_id = ?1 AND instance_id = ?2",
            params![request.parent_thread_id, request.instance_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| {
            SecurityError::SandboxExecution(format!("read subagent reset state: {error}"))
        })?
        .flatten();
    if running.is_some() {
        return Err(SecurityError::Conflict(
            "cannot reset a running subagent".into(),
        ));
    }
    tx.execute(
        "DELETE FROM subagent_checkpoint WHERE parent_thread_id = ?1 AND instance_id = ?2",
        params![request.parent_thread_id, request.instance_id],
    )
    .map_err(|error| SecurityError::SandboxExecution(format!("delete checkpoint: {error}")))?;
    let changed = tx
        .execute(
            "UPDATE subagent_instance SET status='idle', cache_epoch=cache_epoch+1,
             structure_fingerprint='', routing_json='{}', revision=revision+1, updated_at=?3
             WHERE parent_thread_id=?1 AND instance_id=?2",
            params![request.parent_thread_id, request.instance_id, now],
        )
        .map_err(|error| SecurityError::SandboxExecution(format!("reset subagent: {error}")))?;
    if changed != 1 {
        return Err(SecurityError::PathNotFound("subagent instance".into()));
    }
    load_instance(tx, &request.parent_thread_id, &request.instance_id)?
        .ok_or_else(|| SecurityError::Conflict("subagent instance disappeared".into()))
}
