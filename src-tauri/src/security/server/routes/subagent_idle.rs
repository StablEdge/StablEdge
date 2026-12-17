//! `/secure/subagent-idle`：sidecar 读写交付后保留的子代理空闲实例（方案 5e「空闲实例持久化」）。
//!
//! 动作：`save`（同一实例覆盖成最新一轮）、`list`（不带 payload）、`get`、`delete`。每次调用先清掉
//! 空闲超过 2 小时的行。表与字段见 [`crate::storage::db::subagent_idle`]。
//!
//! payload 是 sidecar 压缩后的信封 `{codec, report_id, data}`，宿主不解开 `data`。报告全文不进库：`get` 按信封里的
//! `report_id` 读本对话的报告文件，放在 `report_content` 里返回（文件不在或 ID 不合法时为 null）。

use super::super::SecurityState;
use crate::security::error::SecurityError;
use crate::security::subagent_report;
use crate::storage::db::open_user_db;
use crate::storage::db::subagent_idle::{self, IdleRow};
use axum::{extract::State, Json};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// 单个实例压缩后的 payload 上限；超过时 sidecar 只在内存保留（重启后不可续聊）。
pub(crate) const MAX_IDLE_PAYLOAD_BYTES: usize = 8 * 1024 * 1024;
/// 本路由的请求体上限：payload 上限加上身份字段等封套的余量（网关默认只有 2 MB）。
pub(crate) const IDLE_BODY_LIMIT_BYTES: usize = MAX_IDLE_PAYLOAD_BYTES + 64 * 1024;
const REPORT_ID_KEY: &str = "report_id";
const MAX_ID_LEN: usize = 160;
const ACTION_SAVE: &str = "save";
const ACTION_LIST: &str = "list";
const ACTION_GET: &str = "get";
const ACTION_DELETE: &str = "delete";

#[derive(Debug, Deserialize)]
pub(crate) struct SubagentIdleRequest {
    action: String,
    parent_thread_id: String,
    #[serde(default)]
    instance_thread_id: String,
    #[serde(default)]
    worker_ids: Vec<String>,
    #[serde(default)]
    payload: Value,
    #[serde(default)]
    idle_since_ms: i64,
}

#[derive(Debug, Default, Serialize)]
pub(crate) struct SubagentIdleResponse {
    ok: bool,
    action: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    instance: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    instances: Option<Vec<Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    deleted: Option<bool>,
}

fn db_error(what: &str, error: rusqlite::Error) -> SecurityError {
    SecurityError::SandboxExecution(format!("{what}: {error}"))
}

fn validate(request: &SubagentIdleRequest) -> Result<(), SecurityError> {
    if request.parent_thread_id.trim().is_empty() {
        return Err(SecurityError::Validation(
            "parent_thread_id 不能为空".into(),
        ));
    }
    if request.action != ACTION_LIST && request.instance_thread_id.trim().is_empty() {
        return Err(SecurityError::Validation(
            "instance_thread_id 不能为空".into(),
        ));
    }
    let too_long = request.parent_thread_id.len() > MAX_ID_LEN
        || request.instance_thread_id.len() > MAX_ID_LEN
        || request.worker_ids.iter().any(|id| id.len() > MAX_ID_LEN);
    if too_long {
        return Err(SecurityError::Validation("subagent identity 过长".into()));
    }
    Ok(())
}

fn save(conn: &Connection, request: &SubagentIdleRequest, now: i64) -> Result<(), SecurityError> {
    let payload = serde_json::to_string(&request.payload)
        .map_err(|error| SecurityError::Validation(format!("payload 无法序列化: {error}")))?;
    if payload.len() > MAX_IDLE_PAYLOAD_BYTES {
        return Err(SecurityError::Validation(
            "subagent idle payload 过大".into(),
        ));
    }
    let worker_ids = serde_json::to_string(&request.worker_ids)
        .map_err(|error| SecurityError::Validation(format!("worker_ids 无法序列化: {error}")))?;
    let row = IdleRow {
        parent_thread_id: request.parent_thread_id.clone(),
        instance_thread_id: request.instance_thread_id.clone(),
        worker_ids_json: worker_ids,
        payload_json: payload,
        idle_since_ms: if request.idle_since_ms > 0 {
            request.idle_since_ms
        } else {
            now
        },
    };
    subagent_idle::upsert(conn, &row, now).map_err(|error| db_error("save idle subagent", error))
}

fn parse_ids(raw: &str) -> Value {
    serde_json::from_str::<Value>(raw).unwrap_or_else(|_| json!([]))
}

/// 读本对话 `report_id` 的报告全文；没有报告、ID 不合法或读失败时返回 null（续跑当作还没有报告）。
fn report_content(conversations_dir: &std::path::Path, parent: &str, payload: &Value) -> Value {
    let Some(report_id) = payload.get(REPORT_ID_KEY).and_then(Value::as_str) else {
        return Value::Null;
    };
    if report_id.is_empty() {
        return Value::Null;
    }
    match subagent_report::report_path(conversations_dir, parent, report_id) {
        Ok(path) => std::fs::read_to_string(path)
            .map(Value::String)
            .unwrap_or(Value::Null),
        Err(_) => Value::Null,
    }
}

pub(crate) fn execute(
    user_root: &std::path::Path,
    conversations_dir: &std::path::Path,
    request: SubagentIdleRequest,
) -> Result<SubagentIdleResponse, SecurityError> {
    validate(&request)?;
    let conn = open_user_db(user_root)
        .map_err(|error| SecurityError::SandboxExecution(format!("open user.db: {error}")))?;
    let now = chrono::Utc::now().timestamp_millis();
    subagent_idle::prune(&conn, now).map_err(|error| db_error("prune idle subagents", error))?;
    let parent = request.parent_thread_id.as_str();
    let instance = request.instance_thread_id.as_str();
    let mut response = SubagentIdleResponse {
        ok: true,
        action: request.action.clone(),
        ..Default::default()
    };
    match request.action.as_str() {
        ACTION_SAVE => save(&conn, &request, now)?,
        ACTION_LIST => {
            let rows = subagent_idle::list_thread(&conn, parent)
                .map_err(|error| db_error("list idle subagents", error))?;
            let items = rows
                .into_iter()
                .map(|row| {
                    json!({
                        "instance_thread_id": row.instance_thread_id,
                        "worker_ids": parse_ids(&row.worker_ids_json),
                        "idle_since_ms": row.idle_since_ms,
                    })
                })
                .collect();
            response.instances = Some(items);
        }
        ACTION_GET => {
            let row = subagent_idle::get(&conn, parent, instance)
                .map_err(|error| db_error("read idle subagent", error))?;
            response.instance = row.map(|row| {
                let payload =
                    serde_json::from_str::<Value>(&row.payload_json).unwrap_or(Value::Null);
                json!({
                    "instance_thread_id": row.instance_thread_id,
                    "worker_ids": parse_ids(&row.worker_ids_json),
                    "idle_since_ms": row.idle_since_ms,
                    "report_content": report_content(conversations_dir, parent, &payload),
                    "payload": payload,
                })
            });
        }
        ACTION_DELETE => {
            let deleted = subagent_idle::delete(&conn, parent, instance)
                .map_err(|error| db_error("delete idle subagent", error))?;
            response.deleted = Some(deleted);
        }
        _ => {
            return Err(SecurityError::Validation(
                "unknown subagent idle action".into(),
            ))
        }
    }
    Ok(response)
}

pub(crate) async fn subagent_idle(
    State(state): State<SecurityState>,
    Json(request): Json<SubagentIdleRequest>,
) -> Result<Json<SubagentIdleResponse>, SecurityError> {
    let user_root = state.user_root();
    let conversations_dir = state.conversations_dir();
    let response =
        tokio::task::spawn_blocking(move || execute(&user_root, &conversations_dir, request))
            .await
            .map_err(|error| {
                SecurityError::SandboxExecution(format!("subagent idle task: {error}"))
            })??;
    Ok(Json(response))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn request(action: &str) -> SubagentIdleRequest {
        SubagentIdleRequest {
            action: action.into(),
            parent_thread_id: "parent".into(),
            instance_thread_id: "subagent-inst".into(),
            worker_ids: vec!["w1".into(), "w2".into()],
            payload: json!({"name": "researcher", "final_state": {"messages": []}}),
            idle_since_ms: 0,
        }
    }

    fn run(
        dir: &std::path::Path,
        request: SubagentIdleRequest,
    ) -> Result<SubagentIdleResponse, SecurityError> {
        execute(dir, &dir.join("conversations"), request)
    }

    #[test]
    fn get_reads_report_from_file_by_envelope_report_id() {
        let dir = tempdir().unwrap();
        let mut save_req = request(ACTION_SAVE);
        save_req.payload = json!({"codec": "zlib+base64", "report_id": "w1", "data": "eJw="});
        run(dir.path(), save_req).unwrap();
        let got = run(dir.path(), request(ACTION_GET))
            .unwrap()
            .instance
            .unwrap();
        assert_eq!(got["report_content"], Value::Null);

        let path = subagent_report::report_path(&dir.path().join("conversations"), "parent", "w1")
            .unwrap();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, "# 报告\n").unwrap();
        let got = run(dir.path(), request(ACTION_GET))
            .unwrap()
            .instance
            .unwrap();
        assert_eq!(got["report_content"], "# 报告\n");
        assert_eq!(got["payload"]["data"], "eJw=");

        let mut bad = request(ACTION_SAVE);
        bad.payload = json!({"report_id": "../escape"});
        run(dir.path(), bad).unwrap();
        let got = run(dir.path(), request(ACTION_GET))
            .unwrap()
            .instance
            .unwrap();
        assert_eq!(got["report_content"], Value::Null);
    }

    #[test]
    fn save_list_get_delete_roundtrip() {
        let dir = tempdir().unwrap();
        run(dir.path(), request(ACTION_SAVE)).unwrap();

        let listed = run(dir.path(), request(ACTION_LIST))
            .unwrap()
            .instances
            .unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0]["worker_ids"], json!(["w1", "w2"]));
        assert!(listed[0].get("payload").is_none());

        let got = run(dir.path(), request(ACTION_GET))
            .unwrap()
            .instance
            .unwrap();
        assert_eq!(got["payload"]["name"], "researcher");

        assert_eq!(
            run(dir.path(), request(ACTION_DELETE)).unwrap().deleted,
            Some(true)
        );
        assert!(run(dir.path(), request(ACTION_GET))
            .unwrap()
            .instance
            .is_none());
    }

    #[test]
    fn rejects_oversized_payload_and_missing_instance() {
        let dir = tempdir().unwrap();
        let mut big = request(ACTION_SAVE);
        big.payload = json!({"blob": "x".repeat(MAX_IDLE_PAYLOAD_BYTES)});
        assert!(matches!(
            run(dir.path(), big),
            Err(SecurityError::Validation(_))
        ));
        let mut missing = request(ACTION_GET);
        missing.instance_thread_id = String::new();
        assert!(matches!(
            run(dir.path(), missing),
            Err(SecurityError::Validation(_))
        ));
    }
}
