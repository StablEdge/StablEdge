//! Host-owned persistent state for reusable operator subagents.

use super::super::SecurityState;
use crate::security::error::SecurityError;
use crate::storage::db::busy::immediate_with_retry_as;
use crate::storage::db::open_user_db;
use axum::{extract::State, Json};
use rusqlite::{params, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

mod actions;
use actions::apply_action;

const DEFAULT_LEASE_MS: i64 = 2 * 60 * 60 * 1000;
/// sidecar 把进程 epoch 拼在 run_id 前（`<epoch>|<worker_id>`），与 `subagent_store.RUN_OWNER_SEPARATOR` 一致。
const RUN_OWNER_SEPARATOR: &str = "|";
const MAX_STATE_BYTES: usize = 8 * 1024 * 1024;
/// acquire 返回的实例里「这一行是这次新建的」标记（记忆为空）；sidecar 据此提示主 Agent
/// 别以为续上了别的对话里的同名实例。与 `delegate_constants.SUBAGENT_INSTANCE_CREATED_FIELD` 一致。
const INSTANCE_CREATED_FIELD: &str = "created";

#[derive(Debug, Deserialize)]
pub(crate) struct SubagentStateRequest {
    action: String,
    parent_thread_id: String,
    #[serde(default)]
    instance_id: String,
    #[serde(default)]
    agent_name: String,
    #[serde(default)]
    capability: String,
    #[serde(default)]
    child_thread_id: String,
    #[serde(default)]
    run_id: String,
    expected_revision: Option<i64>,
    lease_ms: Option<i64>,
    #[serde(default)]
    state: Value,
    #[serde(default)]
    routing: Value,
    #[serde(default)]
    model_key: String,
    #[serde(default)]
    rules_fingerprint: String,
    cache_epoch: Option<i64>,
    #[serde(default)]
    structure_fingerprint: String,
    /// 发请求的 sidecar 进程 epoch；为空（旧 sidecar）时不清扫。
    #[serde(default)]
    owner_epoch: String,
}

#[derive(Debug, Serialize)]
pub(crate) struct SubagentStateResponse {
    ok: bool,
    action: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    instance: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    instances: Option<Vec<Value>>,
}

fn validate(request: &SubagentStateRequest) -> Result<(), SecurityError> {
    if request.parent_thread_id.trim().is_empty() {
        return Err(SecurityError::Validation(
            "parent_thread_id 不能为空".into(),
        ));
    }
    if request.action != "list" && request.instance_id.trim().is_empty() {
        return Err(SecurityError::Validation("instance_id 不能为空".into()));
    }
    if request.instance_id.len() > 128 || request.run_id.len() > 160 {
        return Err(SecurityError::Validation("subagent identity 过长".into()));
    }
    if request.action == "commit" {
        let encoded = serde_json::to_vec(&request.state)
            .map_err(|error| SecurityError::Validation(format!("state 无法序列化: {error}")))?;
        if encoded.len() > MAX_STATE_BYTES {
            return Err(SecurityError::Validation(
                "subagent checkpoint 超过 8 MiB".into(),
            ));
        }
    }
    Ok(())
}

fn row_value(row: &rusqlite::Row<'_>, state_json: Option<String>) -> rusqlite::Result<Value> {
    let routing_raw: String = row.get(8)?;
    Ok(json!({
        "parent_thread_id": row.get::<_, String>(0)?,
        "instance_id": row.get::<_, String>(1)?,
        "agent_name": row.get::<_, String>(2)?,
        "capability": row.get::<_, String>(3)?,
        "child_thread_id": row.get::<_, String>(4)?,
        "status": row.get::<_, String>(5)?,
        "model_key": row.get::<_, String>(6)?,
        "rules_fingerprint": row.get::<_, String>(7)?,
        "routing": serde_json::from_str::<Value>(&routing_raw).unwrap_or_else(|_| json!({})),
        "cache_epoch": row.get::<_, i64>(9)?,
        "structure_fingerprint": row.get::<_, String>(10)?,
        "revision": row.get::<_, i64>(11)?,
        "active_run_id": row.get::<_, Option<String>>(12)?,
        "lease_until": row.get::<_, Option<i64>>(13)?,
        "updated_at": row.get::<_, i64>(14)?,
        "state": state_json
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
            .unwrap_or(Value::Null),
    }))
}

const INSTANCE_COLUMNS: &str = "parent_thread_id, instance_id, agent_name, capability, \
 child_thread_id, status, model_key, rules_fingerprint, routing_json, cache_epoch, \
 structure_fingerprint, revision, active_run_id, lease_until, updated_at";

fn list(tx: &Transaction<'_>, parent: &str) -> Result<Vec<Value>, SecurityError> {
    let sql = format!(
        "SELECT {INSTANCE_COLUMNS} FROM subagent_instance \
         WHERE parent_thread_id = ?1 ORDER BY instance_id"
    );
    let mut stmt = tx.prepare(&sql).map_err(|error| {
        SecurityError::SandboxExecution(format!("prepare subagent list: {error}"))
    })?;
    let rows = stmt
        .query_map([parent], |row| row_value(row, None))
        .map_err(|error| {
            SecurityError::SandboxExecution(format!("query subagent list: {error}"))
        })?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| SecurityError::SandboxExecution(format!("read subagent list: {error}")))
}

fn load_instance(
    tx: &Transaction<'_>,
    parent: &str,
    instance: &str,
) -> Result<Option<Value>, SecurityError> {
    let sql = format!(
        "SELECT {INSTANCE_COLUMNS} FROM subagent_instance \
         WHERE parent_thread_id = ?1 AND instance_id = ?2"
    );
    let state_json: Option<String> = tx
        .query_row(
            "SELECT state_json FROM subagent_checkpoint \
             WHERE parent_thread_id = ?1 AND instance_id = ?2",
            params![parent, instance],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| SecurityError::SandboxExecution(format!("read checkpoint: {error}")))?;
    tx.query_row(&sql, params![parent, instance], |row| {
        row_value(row, state_json)
    })
    .optional()
    .map_err(|error| SecurityError::SandboxExecution(format!("read subagent instance: {error}")))
}

fn execute(
    user_root: &std::path::Path,
    request: SubagentStateRequest,
) -> Result<SubagentStateResponse, SecurityError> {
    validate(&request)?;
    let conn = open_user_db(user_root)
        .map_err(|error| SecurityError::SandboxExecution(format!("open user.db: {error}")))?;
    let now = chrono::Utc::now().timestamp_millis();
    // 孤儿租约在主事务之前单独短事务清扫（退避重试，用尽只记 warn），锁争用不阻断派发。
    sweep::release_orphaned_leases(&conn, &request, now);
    // IMMEDIATE：校验租约 / revision 与写入同在写锁内，不会因别的连接先提交而撞 BUSY_SNAPSHOT；
    // 等满 busy_timeout 仍拿不到锁时整体重做这次短事务。
    let (instance, instances) = immediate_with_retry_as(
        &conn,
        |tx| apply_action(tx, &request, now),
        |error| SecurityError::SandboxExecution(format!("subagent transaction: {error}")),
    )?;
    Ok(SubagentStateResponse {
        ok: true,
        action: request.action,
        instance,
        instances,
    })
}

pub(crate) async fn subagent_state(
    State(state): State<SecurityState>,
    Json(request): Json<SubagentStateRequest>,
) -> Result<Json<SubagentStateResponse>, SecurityError> {
    let expected_scope = state.account_scope.snapshot();
    let _guard = state.conversations_index_lock.lock().await;
    let current_scope = state.account_scope.snapshot();
    if current_scope.principal_key != expected_scope.principal_key
        || current_scope.storage_tenant_key != expected_scope.storage_tenant_key
        || current_scope.storage_user_key != expected_scope.storage_user_key
    {
        return Err(SecurityError::SandboxExecution("SCOPE_STALE".into()));
    }
    let user_root = state.user_root();
    let response = tokio::task::spawn_blocking(move || execute(&user_root, request))
        .await
        .map_err(|error| {
            SecurityError::SandboxExecution(format!("subagent state task: {error}"))
        })??;
    Ok(Json(response))
}

#[path = "subagent_state_sweep.rs"]
mod sweep;

#[cfg(test)]
#[path = "subagent_state_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "subagent_state_created_tests.rs"]
mod created_tests;
