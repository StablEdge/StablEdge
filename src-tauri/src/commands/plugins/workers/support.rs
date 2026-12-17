use std::path::PathBuf;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use ed25519_dalek::VerifyingKey;
use rusqlite::params;
use sha2::{Digest, Sha256};

use crate::commands::error::{CommandResult, SerializableError};
use crate::plugin_worker::types::WorkerCaller;
use crate::state::AppState;
use crate::storage::db::user_schema::open_user_db;

// 服务解析放在同目录 `resolve.rs`；从这里转出，`workers.rs` 的引用不用改。
#[path = "resolve.rs"]
mod resolve;
pub(super) use resolve::resolve_all_plugins;

pub(super) fn read_package(path: &str) -> CommandResult<Vec<u8>> {
    let path = PathBuf::from(path);
    let metadata = path
        .metadata()
        .map_err(|_| worker_error("GLOBAL_WORKER_PACKAGE_NOT_FOUND"))?;
    if !metadata.is_file() || metadata.len() > 512 * 1024 * 1024 {
        return Err(worker_error("GLOBAL_WORKER_PACKAGE_INVALID"));
    }
    std::fs::read(path).map_err(|_| worker_error("GLOBAL_WORKER_PACKAGE_READ_FAILED"))
}

pub(crate) fn parse_key(value: &str) -> CommandResult<VerifyingKey> {
    let raw = STANDARD
        .decode(value.as_bytes())
        .map_err(|_| worker_error("GLOBAL_WORKER_PUBLISHER_KEY_INVALID"))?;
    let bytes: [u8; 32] = raw
        .try_into()
        .map_err(|_| worker_error("GLOBAL_WORKER_PUBLISHER_KEY_INVALID"))?;
    VerifyingKey::from_bytes(&bytes)
        .map_err(|_| worker_error("GLOBAL_WORKER_PUBLISHER_KEY_INVALID"))
}

pub(super) fn resolve_publisher_key(
    state: &AppState,
    key_id: &str,
    provided: Option<&str>,
) -> CommandResult<Option<VerifyingKey>> {
    if let Some(value) = provided {
        return parse_key(value).map(Some);
    }
    let official = crate::plugin::installer::official_publisher_key();
    let official_id = format!("{:x}", Sha256::digest(official.to_bytes()));
    if key_id == official_id {
        return Ok(Some(official));
    }
    let stored = open_user_db(&state.user_root()).ok().and_then(|conn| {
        conn.query_row(
            "SELECT public_key_base64 FROM plugin_publisher_key WHERE key_id=?1",
            [key_id],
            |row| row.get::<_, String>(0),
        )
        .ok()
    });
    stored.as_deref().map(parse_key).transpose()
}

/// 兜底码：只在上抛文本不是 `CODE[:detail]` 形状（OS 错误原文等）时使用。
pub(super) const PLUGIN_WORKER_FAILED: &str = "PLUGIN_WORKER_FAILED";

/// 把 broker / manager 上抛的 `CODE[:detail]` 文本转成命令层错误：`code` 取首个
/// 冒号前的稳定码，`message` 保留全文（detail 不丢）。
///
/// 旧实现把一切都包成 `code = PLUGIN_WORKER_FAILED`、真实码塞进 message，与 SDK
/// 契约"按 `error.code` 分支"直接矛盾——插件 UI 判 `PLUGIN_WORKER_CANCELLED`
/// 时永远只看到 FAILED（能力探测 `worker.cancelable` 误判"未取消"的根因）。
pub(super) fn worker_error(message: impl Into<String>) -> SerializableError {
    let message = message.into();
    let head = message
        .split(crate::global_worker::codes::ERROR_DETAIL_SEPARATOR)
        .next()
        .unwrap_or_default();
    let code = if is_stable_code(head) {
        head.to_owned()
    } else {
        PLUGIN_WORKER_FAILED.to_owned()
    };
    SerializableError::new(code, message)
}

/// 稳定错误码的形状：非空、全大写字母 / 数字 / 下划线。
fn is_stable_code(value: &str) -> bool {
    !value.is_empty()
        && value
            .bytes()
            .all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit() || byte == b'_')
}

pub(super) fn validate_workspace_caller(
    state: &AppState,
    caller: &WorkerCaller,
) -> CommandResult<()> {
    let binding = (
        caller.workspace_id.as_deref(),
        caller.workspace_instance_id.as_deref(),
    );
    let (workspace_id, instance_id) = match binding {
        (Some(workspace_id), Some(instance_id)) => (workspace_id, instance_id),
        (None, None) => return validate_activation_caller(state, caller),
        _ => return Err(worker_error("PLUGIN_WORKER_BINDING_INVALID")),
    };
    if let (Some(snapshot_version), Some(skill_name)) =
        (caller.snapshot_version, caller.skill_name.as_deref())
    {
        state
            .plugin_workspace
            .validate_agent_binding(
                instance_id,
                &caller.plugin_id,
                workspace_id,
                snapshot_version,
                skill_name,
            )
            .map_err(|error| worker_error(error.to_string()))
    } else {
        state
            .plugin_workspace
            .validate_topbar_session(
                instance_id,
                &caller.plugin_id,
                workspace_id,
                &caller.worker_id,
            )
            .or_else(|_| {
                state.plugin_workspace.validate_workspace_session(
                    instance_id,
                    &caller.plugin_id,
                    workspace_id,
                )
            })
            .map_err(|error| worker_error(error.to_string()))
    }
}

fn validate_activation_caller(state: &AppState, caller: &WorkerCaller) -> CommandResult<()> {
    let expected_instance = format!("activation:{}", caller.plugin_id);
    let expected_skill = format!("plugin.{}", caller.plugin_id);
    if caller.worker_instance_id != expected_instance
        || caller.snapshot_version.is_some()
        || caller.skill_name.as_deref() != Some(expected_skill.as_str())
    {
        return Err(worker_error("PLUGIN_WORKER_BINDING_INVALID"));
    }
    let record = state
        .plugin_manager
        .registry()
        .get(&caller.plugin_id)
        .map_err(|error| worker_error(format!("PLUGIN_WORKER_DB:{error}")))?
        .filter(|record| {
            record.status == "enabled"
                && record.version == caller.plugin_version
                && record
                    .manifest
                    .workers
                    .iter()
                    .any(|worker| worker.id == caller.worker_id)
                && crate::plugin::skill::skill_entrypoint(&record.manifest).is_some()
        })
        .ok_or_else(|| worker_error("PLUGIN_WORKER_BINDING_INVALID"))?;
    if !crate::plugin::skill::is_enabled(&state.skills_dir(), &record.plugin_id) {
        return Err(worker_error("PLUGIN_WORKER_BINDING_INVALID"));
    }
    Ok(())
}

pub(super) fn ensure_permission_grant(
    state: &AppState,
    caller: &WorkerCaller,
    permission: &str,
    requested_scope: Option<&str>,
) -> CommandResult<String> {
    let conn = open_user_db(&state.user_root())
        .map_err(|error| worker_error(format!("PLUGIN_WORKER_DB:{error}")))?;
    let mut stmt = conn
        .prepare(
            "SELECT scope_id FROM plugin_worker_grant
             WHERE plugin_id=?1 AND worker_id=?2 AND permission=?3
               AND granted=1 AND revoked_at IS NULL",
        )
        .map_err(|error| worker_error(format!("PLUGIN_WORKER_DB:{error}")))?;
    let scopes = stmt
        .query_map(
            params![caller.plugin_id, caller.worker_id, permission],
            |row| row.get::<_, String>(0),
        )
        .map_err(|error| worker_error(format!("PLUGIN_WORKER_DB:{error}")))?;
    for scope in scopes.flatten() {
        let includes_requested = requested_scope.is_none_or(|requested| {
            requested == scope
                || serde_json::from_str::<serde_json::Value>(&scope)
                    .ok()
                    .and_then(|value| value.get("paths").cloned())
                    .and_then(|paths| paths.as_array().cloned())
                    .is_some_and(|paths| {
                        paths
                            .iter()
                            .filter_map(serde_json::Value::as_str)
                            .any(|path| path == requested)
                    })
        });
        if includes_requested {
            return Ok(scope);
        }
    }
    Err(worker_error("PLUGIN_WORKER_PERMISSION_DENIED"))
}

pub(super) fn validate_grant_against_manifest(
    state: &AppState,
    plugin_id: &str,
    worker_id: &str,
    permission: &str,
    scope_json: &str,
) -> CommandResult<()> {
    let record = state
        .plugin_manager
        .registry()
        .get(plugin_id)
        .map_err(|error| worker_error(format!("PLUGIN_WORKER_DB:{error}")))?
        .ok_or_else(|| worker_error("PLUGIN_NOT_FOUND"))?;
    let declared = record
        .manifest
        .requested_permissions
        .iter()
        .find(|item| item.worker == worker_id && item.permission == permission)
        .ok_or_else(|| worker_error("PLUGIN_WORKER_PERMISSION_NOT_DECLARED"))?;
    let requested: serde_json::Value = serde_json::from_str(scope_json)
        .map_err(|_| worker_error("PLUGIN_WORKER_SCOPE_INVALID"))?;
    let declared = serde_json::to_value(&declared.scope)
        .map_err(|_| worker_error("PLUGIN_WORKER_SCOPE_INVALID"))?;
    for key in ["domains", "methods", "paths"] {
        let requested_items = requested
            .get(key)
            .and_then(serde_json::Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(serde_json::Value::as_str);
        let declared_items = declared
            .get(key)
            .and_then(serde_json::Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(serde_json::Value::as_str)
            .collect::<std::collections::HashSet<_>>();
        if requested_items
            .into_iter()
            .any(|item| !declared_items.contains(item))
        {
            return Err(worker_error("PLUGIN_WORKER_SCOPE_EXCEEDS_DECLARATION"));
        }
    }
    Ok(())
}

#[cfg(test)]
mod worker_error_tests {
    use super::*;

    /// 稳定码必须落在 `code` 上，插件 UI 才能按契约分支；detail 留在 message。
    #[test]
    fn stable_code_is_surfaced_as_code() {
        let cancelled = worker_error("PLUGIN_WORKER_CANCELLED");
        assert_eq!(cancelled.code, "PLUGIN_WORKER_CANCELLED");
        assert_eq!(cancelled.message, "PLUGIN_WORKER_CANCELLED");

        let with_detail = worker_error("PLUGIN_WORKER_QUARANTINED:Error: boom | at main.mjs:1");
        assert_eq!(with_detail.code, "PLUGIN_WORKER_QUARANTINED");
        assert_eq!(
            with_detail.message,
            "PLUGIN_WORKER_QUARANTINED:Error: boom | at main.mjs:1"
        );
    }

    /// OS 原文、空串这类非稳定码文本才退回兜底码。
    #[test]
    fn free_text_falls_back_to_generic_code() {
        let os_text = worker_error("管道正在被关闭。 (os error 232)");
        assert_eq!(os_text.code, PLUGIN_WORKER_FAILED);
        assert_eq!(os_text.message, "管道正在被关闭。 (os error 232)");
        assert_eq!(worker_error("").code, PLUGIN_WORKER_FAILED);
        assert_eq!(worker_error("lower:case").code, PLUGIN_WORKER_FAILED);
    }
}
