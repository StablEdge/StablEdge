use std::path::PathBuf;
use std::time::Duration;

use rusqlite::params;
use tauri::State;

use crate::commands::error::CommandResult;
use crate::commands::scope_guard::account_write_guard;
use crate::global_worker::{
    installer,
    manifest::{GlobalWorkerManifest, GlobalWorkerServiceRecord},
};
use crate::plugin_worker::types::{
    WorkerAuditRecord, WorkerCaller, WorkerExecutionPolicy, WorkerInvokeRequest,
    WorkerInvokeResult, WorkerRuntimeRecord,
};
use crate::state::{AccountScopeToken, AppState};
use crate::storage::db::user_schema::open_user_db;

mod support;
use support::{
    ensure_permission_grant, read_package, resolve_all_plugins, resolve_publisher_key,
    validate_grant_against_manifest, validate_workspace_caller, worker_error,
};

#[tauri::command]
#[specta::specta]
pub async fn global_worker_install_preview(
    package_path: String,
) -> CommandResult<GlobalWorkerManifest> {
    let bytes = read_package(&package_path)?;
    installer::preview(&bytes).map_err(worker_error)
}

#[tauri::command]
#[specta::specta]
pub async fn global_worker_install(
    state: State<'_, AppState>,
    package_path: String,
    publisher_public_key_base64: Option<String>,
    developer_mode: bool,
    scope_token: AccountScopeToken,
) -> CommandResult<GlobalWorkerManifest> {
    let _scope_guard = account_write_guard(&state, &scope_token, "global_worker_install").await?;
    let bytes = read_package(&package_path)?;
    let preview = installer::preview(&bytes).map_err(worker_error)?;
    let existing_status = open_user_db(&state.user_root()).ok().and_then(|conn| {
        conn.query_row(
            "SELECT status FROM global_worker_service
             WHERE service_id=?1 AND version=?2",
            params![preview.service_id, preview.version],
            |row| row.get::<_, String>(0),
        )
        .ok()
    });
    if existing_status.as_deref() == Some("enabled") {
        state
            .global_worker
            .stop_service(&preview.service_id, &preview.version)
            .await;
    }
    let key = resolve_publisher_key(
        &state,
        &preview.publisher_key_id,
        publisher_public_key_base64.as_deref(),
    )?;
    let root = state.user_root().join("global-workers");
    let installed = installer::install(
        &state.user_root(),
        &root,
        &bytes,
        key.as_ref(),
        developer_mode,
    );
    let manifest = match installed {
        Ok(manifest) => manifest,
        Err(error) => {
            if existing_status.as_deref() == Some("enabled") {
                let _ =
                    state
                        .global_worker
                        .set_enabled(&preview.service_id, &preview.version, true);
            }
            return Err(worker_error(error));
        }
    };
    if let (Some(public_key), Some(_)) = (publisher_public_key_base64.as_deref(), key.as_ref()) {
        let conn = open_user_db(&state.user_root())
            .map_err(|error| worker_error(format!("PLUGIN_WORKER_DB:{error}")))?;
        conn.execute(
            "INSERT OR IGNORE INTO plugin_publisher_key (
                key_id, publisher, public_key_base64, trust_level, added_at
             ) VALUES (?1, ?2, ?3, 'verified', ?4)",
            params![
                manifest.publisher_key_id,
                manifest.publisher,
                public_key,
                chrono::Utc::now().timestamp_millis()
            ],
        )
        .map_err(|error| worker_error(format!("PLUGIN_WORKER_DB:{error}")))?;
    }
    if existing_status.as_deref() == Some("enabled") {
        state
            .global_worker
            .set_enabled(&manifest.service_id, &manifest.version, true)
            .map_err(worker_error)?;
    }
    resolve_all_plugins(&state)?;
    Ok(manifest)
}

#[tauri::command]
#[specta::specta]
pub async fn global_worker_list(
    state: State<'_, AppState>,
) -> CommandResult<Vec<GlobalWorkerServiceRecord>> {
    state.global_worker.list().map_err(worker_error)
}

#[tauri::command]
#[specta::specta]
pub async fn global_worker_set_enabled(
    state: State<'_, AppState>,
    service_id: String,
    version: String,
    enabled: bool,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _scope_guard =
        account_write_guard(&state, &scope_token, "global_worker_set_enabled").await?;
    state
        .global_worker
        .apply_enabled(&service_id, &version, enabled)
        .await
        .map_err(worker_error)?;
    resolve_all_plugins(&state)
}

#[tauri::command]
#[specta::specta]
pub async fn global_worker_uninstall(
    state: State<'_, AppState>,
    service_id: String,
    version: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _scope_guard = account_write_guard(&state, &scope_token, "global_worker_uninstall").await?;
    state
        .global_worker
        .stop_service(&service_id, &version)
        .await;
    let mut conn = open_user_db(&state.user_root())
        .map_err(|error| worker_error(format!("PLUGIN_WORKER_DB:{error}")))?;
    let package_path: String = conn
        .query_row(
            "SELECT package_path FROM global_worker_service
             WHERE service_id=?1 AND version=?2 AND status!='enabled'",
            params![service_id, version],
            |row| row.get(0),
        )
        .map_err(|_| worker_error("GLOBAL_WORKER_DISABLE_BEFORE_UNINSTALL"))?;
    let source = PathBuf::from(&package_path);
    let quarantine = source.with_extension(format!("uninstall-{}", uuid::Uuid::new_v4()));
    if source.exists() {
        std::fs::rename(&source, &quarantine)
            .map_err(|_| worker_error("GLOBAL_WORKER_UNINSTALL_STAGE_FAILED"))?;
    }
    let tx = conn
        .transaction()
        .map_err(|error| worker_error(format!("PLUGIN_WORKER_DB:{error}")))?;
    let removed = tx
        .execute(
            "DELETE FROM global_worker_service WHERE service_id=?1 AND version=?2",
            params![service_id, version],
        )
        .map_err(|error| worker_error(format!("PLUGIN_WORKER_DB:{error}")))?;
    if removed != 1 {
        let _ = std::fs::rename(&quarantine, &source);
        return Err(worker_error("GLOBAL_WORKER_NOT_FOUND"));
    }
    if let Err(error) = tx.commit() {
        let _ = std::fs::rename(&quarantine, &source);
        return Err(worker_error(format!("PLUGIN_WORKER_DB:{error}")));
    }
    let _ = std::fs::remove_dir_all(quarantine);
    resolve_all_plugins(&state)
}

#[tauri::command]
#[specta::specta]
pub async fn plugin_worker_invoke(
    state: State<'_, AppState>,
    mut request: WorkerInvokeRequest,
) -> CommandResult<WorkerInvokeResult> {
    validate_workspace_caller(&state, &request.caller)?;
    request.caller.user_id = Some(state.user_id().to_owned());
    // 前端 / 插件窗口 / 工作区 iframe 一律记为 surface；外部传入的 origin 在反序列化时已丢弃。
    request.caller.origin = crate::plugin_worker::types::WorkerCallerOrigin::Surface;
    state
        .worker_broker
        .invoke(request)
        .await
        .map_err(worker_error)
}

#[tauri::command]
#[specta::specta]
pub async fn plugin_worker_audit_list(
    state: State<'_, AppState>,
    plugin_id: Option<String>,
    limit: Option<u32>,
) -> CommandResult<Vec<WorkerAuditRecord>> {
    state
        .worker_broker
        .list_audit(plugin_id.as_deref(), limit.unwrap_or(100))
        .map_err(worker_error)
}

#[tauri::command]
#[specta::specta]
pub async fn plugin_worker_runtime_list(
    state: State<'_, AppState>,
) -> CommandResult<Vec<WorkerRuntimeRecord>> {
    state.worker_broker.list_runtime().map_err(worker_error)
}

#[tauri::command]
#[specta::specta]
pub async fn plugin_worker_status(
    state: State<'_, AppState>,
    request_id: String,
) -> CommandResult<Option<WorkerAuditRecord>> {
    state
        .worker_broker
        .status(&request_id)
        .map_err(worker_error)
}

#[tauri::command]
#[specta::specta]
pub async fn plugin_worker_cancel(
    state: State<'_, AppState>,
    request_id: String,
) -> CommandResult<bool> {
    Ok(state.worker_broker.cancel(&request_id).await)
}

#[tauri::command]
#[specta::specta]
pub async fn plugin_worker_issue_file_token(
    state: State<'_, AppState>,
    caller: WorkerCaller,
    root_path: String,
    epoch: u64,
    ttl_seconds: Option<u64>,
    byte_budget: Option<u64>,
) -> CommandResult<String> {
    validate_workspace_caller(&state, &caller)?;
    ensure_permission_grant(&state, &caller, "fs.source.read", Some(&root_path))?;
    let root = state
        .fs_guard
        .read()
        .await
        .validate_path(&root_path)
        .map_err(|error| worker_error(error.to_string()))?;
    state
        .worker_broker
        .tokens()
        .issue_file(
            &caller,
            root,
            Duration::from_secs(ttl_seconds.unwrap_or(300)),
            byte_budget.unwrap_or(64 * 1024 * 1024),
            epoch,
        )
        .await
        .map_err(worker_error)
}

#[tauri::command]
#[specta::specta]
pub async fn plugin_worker_grant_policy(
    state: State<'_, AppState>,
    plugin_id: String,
    worker_id: String,
    policy: WorkerExecutionPolicy,
    granted: bool,
) -> CommandResult<()> {
    if granted {
        let record = state
            .plugin_manager
            .registry()
            .get(&plugin_id)
            .map_err(|error| worker_error(format!("PLUGIN_WORKER_DB:{error}")))?
            .ok_or_else(|| worker_error("PLUGIN_WORKER_NOT_DECLARED"))?;
        crate::plugin::worker_policy_grants::ensure_policy_grantable(
            &record.manifest,
            &worker_id,
            policy.as_str(),
        )
        .map_err(worker_error)?;
    }
    let conn = open_user_db(&state.user_root())
        .map_err(|error| worker_error(format!("PLUGIN_WORKER_DB:{error}")))?;
    let now = chrono::Utc::now().timestamp_millis();
    conn.execute(
        "INSERT INTO plugin_worker_grant (
            plugin_id, worker_id, permission, scope_id, policy, granted,
            granted_at, revoked_at
         ) VALUES (?1, ?2, 'execution_policy', '', ?3, ?4, ?5, ?6)
         ON CONFLICT(plugin_id, worker_id, permission, scope_id) DO UPDATE SET
            policy=excluded.policy, granted=excluded.granted,
            granted_at=excluded.granted_at, revoked_at=excluded.revoked_at",
        params![
            plugin_id,
            worker_id,
            policy.as_str(),
            i64::from(granted),
            now,
            (!granted).then_some(now)
        ],
    )
    .map_err(|error| worker_error(format!("PLUGIN_WORKER_DB:{error}")))?;
    // 已在运行的进程是按旧策略拉起的，必须停掉，下次调用按新授权重新启动。
    state
        .worker_broker
        .stop_plugin_workers_after_install(&plugin_id)
        .await;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn plugin_worker_policy_list(
    state: State<'_, AppState>,
    plugin_id: String,
) -> CommandResult<Vec<crate::plugin::worker_policy_grants::PluginWorkerPolicyGrant>> {
    state
        .plugin_manager
        .registry()
        .list_worker_policy_grants(&plugin_id)
        .map_err(|error| worker_error(format!("PLUGIN_WORKER_DB:{error}")))
}

#[tauri::command]
#[specta::specta]
pub async fn plugin_worker_grant_permission(
    state: State<'_, AppState>,
    plugin_id: String,
    worker_id: String,
    permission: String,
    scope_json: String,
    granted: bool,
) -> CommandResult<()> {
    if !crate::plugin::host_permissions::is_worker_grantable_permission(&permission)
        || serde_json::from_str::<serde_json::Value>(&scope_json).is_err()
    {
        return Err(worker_error("PLUGIN_WORKER_GRANT_INVALID"));
    }
    validate_grant_against_manifest(&state, &plugin_id, &worker_id, &permission, &scope_json)?;
    crate::plugin_worker::grant_suspension::write_worker_permission_grant(
        &state.user_root(),
        &plugin_id,
        &worker_id,
        &permission,
        &scope_json,
        granted,
    )
    .map_err(|error| worker_error(format!("PLUGIN_WORKER_DB:{error}")))?;
    state
        .worker_broker
        .tokens()
        .revoke_worker(&plugin_id, &worker_id)
        .await;
    if permission == crate::plugin::host_permissions::PERMISSION_EVENTS_CONNECT {
        // 事件通道按这条授权对账：授予后当场建连，撤销后当场断开。
        state.plugin_events.wake();
    }
    Ok(())
}
