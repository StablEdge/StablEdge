//! 主对话 Cache Boundary 的调用前原子持久化。

use super::super::SecurityState;
use super::scoped_read::{read_in_current_scope, write_in_current_scope};
use crate::security::error::SecurityError;
use crate::storage::db::open_user_db;
use axum::{extract::State, Json};
use rusqlite::{OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

const CACHE_EPOCH_KEY: &str = "cache_epoch";
const STRUCTURE_FINGERPRINT_KEY: &str = "structure_fingerprint";
const SCOPE_FINGERPRINT_KEY: &str = "scope_fingerprint";
const MODEL_CONFIG_FINGERPRINT_KEY: &str = "model_config_fingerprint";
const CACHE_SNAPSHOT_KEY: &str = "cache_snapshot";
const CACHE_BOUNDARY_PENDING_KEY: &str = "cache_boundary_pending";
const READ_TASK: &str = "cache boundary read task";
const COMMIT_TASK: &str = "cache boundary task";

#[derive(Debug, Deserialize)]
pub(crate) struct CacheBoundaryCommitRequest {
    thread_id: String,
    expected_epoch: u64,
    final_epoch: u64,
    snapshot: CacheSnapshotPayload,
    /// Host 落后于已发给 DAB 的 epoch 时补记：按 max(已存, final) 前移，不做严格 CAS。
    #[serde(default)]
    catch_up: bool,
}

#[derive(Debug, Deserialize)]
pub(crate) struct CacheBoundaryReadRequest {
    thread_id: String,
}

#[derive(Debug, Deserialize, Serialize)]
pub(crate) struct CacheSnapshotPayload {
    system_fingerprint: String,
    tools_fingerprint: String,
    history_prefix_fingerprint: String,
    model_fingerprint: String,
    request_options_fingerprint: String,
    scope_fingerprint: String,
    instruction_snapshot_fingerprint: String,
    mode_signature: String,
    structure_fingerprint: String,
    #[serde(default)]
    model_config_fingerprint: String,
    #[serde(default)]
    message_count: u64,
    #[serde(default)]
    tool_round_count: u64,
    #[serde(default)]
    skill_system_chars: u64,
    #[serde(default)]
    skill_tool_message_chars: u64,
    #[serde(default)]
    duplicate_skill_count: u64,
}

#[derive(Debug, Serialize)]
pub(crate) struct CacheBoundaryCommitResponse {
    persisted: bool,
    cache_epoch: u64,
    structure_fingerprint: String,
}

#[derive(Debug, Serialize)]
pub(crate) struct CacheBoundaryReadResponse {
    cache_epoch: u64,
    structure_fingerprint: String,
    scope_fingerprint: String,
    model_config_fingerprint: String,
    mode_signature: String,
    cache_snapshot: Option<Value>,
    cache_boundary_pending: Option<String>,
}

#[path = "cache_boundary_rules.rs"]
mod rules;
pub(crate) use rules::CommitError;
use rules::{cas_outcome, validate_request, CasOutcome, StoredBoundary};

fn commit(
    user_root: &std::path::Path,
    request: CacheBoundaryCommitRequest,
) -> Result<CacheBoundaryCommitResponse, CommitError> {
    validate_request(&request)?;
    let conn = open_user_db(user_root)
        .map_err(|error| SecurityError::SandboxExecution(format!("open user.db: {error}")))?;
    // IMMEDIATE 下只有开事务这一步会撞 BUSY（等满 busy_timeout）；退避重试它即可，后续读写都已持锁。
    let begin = || rusqlite::Transaction::new_unchecked(&conn, TransactionBehavior::Immediate);
    let tx = crate::storage::db::busy::retry_on_busy(begin).map_err(|error| {
        SecurityError::SandboxExecution(format!("begin cache boundary transaction: {error}"))
    })?;
    let raw: Option<String> = tx
        .query_row(
            "SELECT meta_json FROM thread WHERE id = ?1",
            [&request.thread_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| {
            SecurityError::SandboxExecution(format!("read thread cache metadata: {error}"))
        })?;
    let Some(raw) = raw else {
        return Err(SecurityError::PathNotFound("thread".to_string()).into());
    };
    let mut meta = serde_json::from_str::<Map<String, Value>>(&raw).unwrap_or_default();
    let incoming_snapshot = serde_json::to_value(&request.snapshot).map_err(|error| {
        SecurityError::SandboxExecution(format!("encode cache snapshot: {error}"))
    })?;
    let stored_epoch = meta
        .get(CACHE_EPOCH_KEY)
        .and_then(Value::as_u64)
        .unwrap_or(1)
        .max(1);
    let stored_structure = meta
        .get(STRUCTURE_FINGERPRINT_KEY)
        .and_then(Value::as_str)
        .unwrap_or_default();
    let stored = StoredBoundary {
        epoch: stored_epoch,
        structure: stored_structure,
        same_snapshot: meta.get(CACHE_SNAPSHOT_KEY) == Some(&incoming_snapshot),
    };
    match cas_outcome(&request, &stored) {
        CasOutcome::Write => {}
        CasOutcome::AlreadyCommitted => {
            return Ok(CacheBoundaryCommitResponse {
                persisted: true,
                cache_epoch: stored_epoch,
                structure_fingerprint: stored_structure.to_string(),
            });
        }
        CasOutcome::Conflict(message) => {
            return Err(CommitError::Conflict {
                message,
                stored_epoch,
            });
        }
    }

    meta.insert(
        CACHE_EPOCH_KEY.to_string(),
        Value::from(request.final_epoch),
    );
    meta.insert(
        STRUCTURE_FINGERPRINT_KEY.to_string(),
        Value::String(request.snapshot.structure_fingerprint.clone()),
    );
    meta.insert(
        SCOPE_FINGERPRINT_KEY.to_string(),
        Value::String(request.snapshot.scope_fingerprint.clone()),
    );
    meta.insert(
        MODEL_CONFIG_FINGERPRINT_KEY.to_string(),
        Value::String(request.snapshot.model_config_fingerprint.clone()),
    );
    meta.insert(CACHE_SNAPSHOT_KEY.to_string(), incoming_snapshot);
    meta.remove(CACHE_BOUNDARY_PENDING_KEY);
    let encoded = serde_json::to_string(&meta).map_err(|error| {
        SecurityError::SandboxExecution(format!("encode thread metadata: {error}"))
    })?;
    let changed = tx
        .execute(
            "UPDATE thread SET meta_json = ?2, mode_signature = ?3 WHERE id = ?1",
            rusqlite::params![request.thread_id, encoded, request.snapshot.mode_signature,],
        )
        .map_err(|error| {
            SecurityError::SandboxExecution(format!("persist cache boundary: {error}"))
        })?;
    if changed != 1 {
        return Err(CommitError::Conflict {
            message: "thread changed during cache boundary commit".to_string(),
            stored_epoch,
        });
    }
    tx.commit().map_err(|error| {
        SecurityError::SandboxExecution(format!("commit cache boundary transaction: {error}"))
    })?;
    Ok(CacheBoundaryCommitResponse {
        persisted: true,
        cache_epoch: request.final_epoch,
        structure_fingerprint: request.snapshot.structure_fingerprint,
    })
}

fn read(
    user_root: &std::path::Path,
    thread_id: &str,
) -> Result<CacheBoundaryReadResponse, SecurityError> {
    if thread_id.trim().is_empty() {
        return Err(SecurityError::Validation("thread_id 不能为空".to_string()));
    }
    let conn = open_user_db(user_root)
        .map_err(|error| SecurityError::SandboxExecution(format!("open user.db: {error}")))?;
    // mode_signature 是后加的可空列（`ALTER TABLE thread ADD COLUMN mode_signature TEXT`），
    // 没有默认值：任何不经桌面对话路径建的 thread（渠道 runner、会话索引导入）都留 NULL。
    // 按 String 取会 InvalidColumnType，整个 turn 以 500 收场——所以必须收成 Option。
    // NULL 与其余指纹同口径落成空串，Sidecar 拿到空串即"无历史记录"，不会误判
    // mode_signature_changed。
    let row: Option<(String, Option<String>)> = conn
        .query_row(
            "SELECT meta_json, mode_signature FROM thread WHERE id = ?1",
            [thread_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|error| {
            SecurityError::SandboxExecution(format!("read thread cache metadata: {error}"))
        })?;
    let Some((raw, mode_signature)) = row else {
        return Err(SecurityError::PathNotFound("thread".to_string()));
    };
    let meta = serde_json::from_str::<Map<String, Value>>(&raw).unwrap_or_default();
    Ok(CacheBoundaryReadResponse {
        cache_epoch: meta
            .get(CACHE_EPOCH_KEY)
            .and_then(Value::as_u64)
            .unwrap_or(1)
            .max(1),
        structure_fingerprint: meta
            .get(STRUCTURE_FINGERPRINT_KEY)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        scope_fingerprint: meta
            .get(SCOPE_FINGERPRINT_KEY)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        model_config_fingerprint: meta
            .get(MODEL_CONFIG_FINGERPRINT_KEY)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        mode_signature: mode_signature.unwrap_or_default(),
        cache_snapshot: meta.get(CACHE_SNAPSHOT_KEY).cloned(),
        cache_boundary_pending: meta
            .get(CACHE_BOUNDARY_PENDING_KEY)
            .and_then(Value::as_str)
            .map(str::to_string),
    })
}

pub(crate) async fn read_cache_boundary(
    State(state): State<SecurityState>,
    Json(request): Json<CacheBoundaryReadRequest>,
) -> Result<Json<CacheBoundaryReadResponse>, SecurityError> {
    let result = read_in_current_scope(&state.account_scope, READ_TASK, move |root| {
        read(root, &request.thread_id)
    })
    .await?;
    Ok(Json(result))
}

/// 不排全局对话写队 `conversations_index_lock`：那条 FIFO 队里常有几秒的正文保存，排在后面的提交
/// 会超时降级。CAS 由 IMMEDIATE 事务保证；别的 `meta_json` 写者（`upsert_thread` / `update_thread` /
/// `modify_thread_meta`）也都在写事务里先读后写，由 SQLite 写锁与本提交串行。账号作用域由
/// [`write_in_current_scope`] 守住。
pub(crate) async fn commit_cache_boundary(
    State(state): State<SecurityState>,
    Json(request): Json<CacheBoundaryCommitRequest>,
) -> Result<Json<CacheBoundaryCommitResponse>, CommitError> {
    let result = write_in_current_scope(
        &state.account_scope,
        &state.account_scope_write_lock,
        COMMIT_TASK,
        move |user_root| commit(user_root, request),
    )
    .await?;
    tracing::debug!(
        "cache boundary persisted epoch={} structure={}",
        result.cache_epoch,
        result.structure_fingerprint
    );
    Ok(Json(result))
}

/// 存储层的并发用例用：在 `user_root` 上直接跑一次提交（不经作用域与锁），返回落库的 epoch。
#[cfg(test)]
pub(crate) fn commit_json_for_tests(
    user_root: &std::path::Path,
    request: Value,
) -> Result<u64, CommitError> {
    let request = serde_json::from_value(request).expect("valid cache boundary commit request");
    commit(user_root, request).map(|response| response.cache_epoch)
}

#[cfg(test)]
#[path = "cache_boundary_tests.rs"]
mod tests;
