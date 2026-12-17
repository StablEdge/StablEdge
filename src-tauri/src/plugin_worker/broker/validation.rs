use std::sync::OnceLock;

use serde_json::Value;

use crate::global_worker::codes::ERROR_DETAIL_SEPARATOR;
use crate::storage::db::user_schema::open_user_db;

use super::super::codes::{
    PLUGIN_WORKER_HOST_ONLY_METHOD, PLUGIN_WORKER_ISOLATION_POLICY_MISMATCH,
};
use super::super::policy::authorize_policy;
use super::super::types::{WorkerCallerOrigin, WorkerExecutionPolicy, WorkerInvokeRequest};
use super::preview::is_studio_preview;
use super::HostWorkerBroker;

/// manifest `workers[].isolation` 的取值（serde snake_case，见 `PluginWorkerIsolation`）。
pub(super) const ISOLATION_DEV_UNRESTRICTED: &str = "dev_unrestricted";
pub(super) const ISOLATION_SANDBOXED_PLUGIN: &str = "sandboxed_plugin";

/// manifest JSON 里该 Worker 是否把 `method` 声明为宿主专用。
pub(super) fn is_host_only(worker: &Value, method: &str) -> bool {
    worker
        .get("host_only_methods")
        .and_then(Value::as_array)
        .is_some_and(|methods| methods.iter().any(|item| item.as_str() == Some(method)))
}

/// Worker 声明的 isolation 与请求档位是否相容：`dev_unrestricted` 只接受 unrestricted，
/// `sandboxed_plugin` 不接受 unrestricted；未知 isolation 值不在这里拦。
/// 拒绝时返回 `CODE:detail`，detail 写明双方取值，开发者不用猜是哪边不对。
pub(super) fn ensure_isolation_policy(
    isolation: &str,
    policy: WorkerExecutionPolicy,
) -> Result<(), String> {
    let unrestricted = WorkerExecutionPolicy::Unrestricted.as_str();
    let requested = policy.as_str();
    let detail = if isolation == ISOLATION_DEV_UNRESTRICTED
        && policy != WorkerExecutionPolicy::Unrestricted
    {
        format!(
            "worker isolation {isolation:?} requires policy {unrestricted:?}, got {requested:?}"
        )
    } else if isolation == ISOLATION_SANDBOXED_PLUGIN
        && policy == WorkerExecutionPolicy::Unrestricted
    {
        let sandbox = WorkerExecutionPolicy::Sandbox.as_str();
        let trusted = WorkerExecutionPolicy::Trusted.as_str();
        format!(
            "worker isolation {isolation:?} does not accept policy {requested:?}, \
             use {sandbox:?} or {trusted:?}"
        )
    } else {
        return Ok(());
    };
    Err(format!(
        "{PLUGIN_WORKER_ISOLATION_POLICY_MISMATCH}{ERROR_DETAIL_SEPARATOR}{detail}"
    ))
}

pub(super) struct WorkerSpec {
    pub(super) entrypoint: String,
    pub(super) isolation: String,
    pub(super) memory_mb: u32,
    pub(super) cpu_percent: u32,
    /// 交给进程管理器拉起进程的档位。正式插件就是请求档；预览把 trusted 收成 sandbox。
    pub(super) policy: WorkerExecutionPolicy,
}

impl HostWorkerBroker {
    pub(super) fn policy_granted(&self, request: &WorkerInvokeRequest) -> Result<bool, String> {
        if is_studio_preview(request) {
            return self.preview_policy_granted(request);
        }
        if request.policy == WorkerExecutionPolicy::Sandbox {
            return Ok(true);
        }
        let user_root = self.user_root();
        let conn = open_user_db(&user_root).map_err(|error| error.to_string())?;
        let granted = conn
            .query_row(
                "SELECT granted FROM plugin_worker_grant
                 WHERE plugin_id=?1 AND worker_id=?2 AND permission='execution_policy'
                   AND policy=?3 AND revoked_at IS NULL",
                rusqlite::params![
                    request.caller.plugin_id,
                    request.caller.worker_id,
                    request.policy.as_str()
                ],
                |row| row.get::<_, i64>(0),
            )
            .unwrap_or(0)
            == 1;
        Ok(granted)
    }

    /// 不带 `service_id` 的调用：调用方请求的放宽档要有用户授权，再与 Worker 的 isolation 比对。
    /// 带 `service_id` 的调用不走这里，档位由 `service_policy::decide_service_policy` 判定。
    pub(super) fn authorize_plugin_policy(
        &self,
        request: &WorkerInvokeRequest,
        isolation: &str,
    ) -> Result<(), String> {
        let granted = self.policy_granted(request)?;
        authorize_policy(request.policy, granted).map_err(str::to_owned)?;
        ensure_isolation_policy(isolation, request.policy)
    }

    /// `invoke_inner` 不带 `service_id` 的调用走这里：先按 [`Self::authorize_plugin_policy`]
    /// 判定；工作室预览再把实际交给进程管理器的档位（`spec.policy`，trusted 已收成 sandbox）
    /// 写进 `effective`，审计行记实际档位。正式插件不写，审计仍记请求档。
    pub(super) fn authorize_plugin_run(
        &self,
        request: &WorkerInvokeRequest,
        spec: &WorkerSpec,
        effective: &OnceLock<WorkerExecutionPolicy>,
    ) -> Result<(), String> {
        self.authorize_plugin_policy(request, &spec.isolation)?;
        if is_studio_preview(request) {
            let _ = effective.set(spec.policy);
        }
        Ok(())
    }

    pub(super) fn validate_declaration(
        &self,
        request: &WorkerInvokeRequest,
    ) -> Result<WorkerSpec, String> {
        if is_studio_preview(request) {
            return self.validate_preview_declaration(request);
        }
        let user_root = self.user_root();
        let conn = open_user_db(&user_root).map_err(|error| error.to_string())?;
        let raw: String = conn
            .query_row(
                "SELECT manifest_json FROM plugin_registry
                 WHERE plugin_id=?1 AND version=?2 AND status='enabled'",
                rusqlite::params![request.caller.plugin_id, request.caller.plugin_version],
                |row| row.get(0),
            )
            .map_err(|_| "PLUGIN_WORKER_BINDING_INVALID".to_owned())?;
        let manifest: Value =
            serde_json::from_str(&raw).map_err(|_| "PLUGIN_WORKER_BINDING_INVALID".to_owned())?;
        if manifest.get("schema_version").and_then(Value::as_u64) != Some(3) {
            return Err("PLUGIN_WORKER_V3_REQUIRED".to_owned());
        }
        let worker = manifest
            .get("workers")
            .and_then(Value::as_array)
            .and_then(|workers| {
                workers.iter().find(|worker| {
                    worker.get("id").and_then(Value::as_str)
                        == Some(request.caller.worker_id.as_str())
                })
            })
            .ok_or_else(|| "PLUGIN_WORKER_BINDING_INVALID".to_owned())?;
        // broker 唯一入口：宿主专用方法只放行 origin=host；其余来源一律拒绝。
        // 全局服务暂不支持 host_only：manifest 只有 workers[].host_only_methods，
        // services 侧尚无声明位；以后要给全局服务开宿主专用方法，须在 services
        // manifest 加同名声明并走这里的拦截。
        if request.service_id.is_none()
            && request.caller.origin != WorkerCallerOrigin::Host
            && is_host_only(worker, &request.method)
        {
            return Err(PLUGIN_WORKER_HOST_ONLY_METHOD.to_owned());
        }
        let spec = WorkerSpec {
            entrypoint: worker
                .get("entrypoint")
                .and_then(Value::as_str)
                .ok_or_else(|| "PLUGIN_WORKER_BINDING_INVALID".to_owned())?
                .to_owned(),
            isolation: worker
                .get("isolation")
                .and_then(Value::as_str)
                .ok_or_else(|| "PLUGIN_WORKER_BINDING_INVALID".to_owned())?
                .to_owned(),
            memory_mb: worker
                .pointer("/resource_limits/memory_mb")
                .and_then(Value::as_u64)
                .and_then(|value| u32::try_from(value).ok())
                .ok_or_else(|| "PLUGIN_WORKER_BINDING_INVALID".to_owned())?,
            cpu_percent: worker
                .pointer("/resource_limits/cpu_percent")
                .and_then(Value::as_u64)
                .and_then(|value| u32::try_from(value).ok())
                .ok_or_else(|| "PLUGIN_WORKER_BINDING_INVALID".to_owned())?,
            policy: request.policy,
        };
        if let Some(service_id) = request.service_id.as_deref() {
            // 与前端 pluginWorkerBridge 同一条：登记的 `worker` 必须就是发起调用的 Worker。
            let worker_id = Some(request.caller.worker_id.as_str());
            let declared = manifest
                .get("required_services")
                .and_then(Value::as_array)
                .is_some_and(|services| {
                    services.iter().any(|service| {
                        service.get("service_id").and_then(Value::as_str) == Some(service_id)
                            && service.get("worker").and_then(Value::as_str) == worker_id
                    })
                });
            if !declared {
                return Err("PLUGIN_WORKER_SERVICE_NOT_DECLARED".to_owned());
            }
        }
        Ok(spec)
    }

    pub(super) fn resolved_api_major(
        &self,
        request: &WorkerInvokeRequest,
        service_id: &str,
    ) -> Result<u32, String> {
        let user_root = self.user_root();
        let conn = open_user_db(&user_root).map_err(|error| error.to_string())?;
        conn.query_row(
            "SELECT CAST(substr(service_version, 1, instr(service_version, '.') - 1) AS INTEGER)
             FROM plugin_worker_resolution
             WHERE plugin_id=?1 AND plugin_version=?2 AND worker_id=?3
               AND service_id=?4 AND status='resolved'",
            rusqlite::params![
                request.caller.plugin_id,
                request.caller.plugin_version,
                request.caller.worker_id,
                service_id
            ],
            |row| row.get(0),
        )
        .or_else(|_| {
            conn.query_row(
                "SELECT api_major FROM global_worker_service
                 WHERE service_id=?1 AND status='enabled'
                 ORDER BY version DESC LIMIT 1",
                [service_id],
                |row| row.get(0),
            )
        })
        .map_err(|_| "GLOBAL_WORKER_DEPENDENCY_MISSING".to_owned())
    }

    pub(super) fn record_runtime_state(
        &self,
        request: &WorkerInvokeRequest,
        state: &str,
        error_code: Option<&str>,
    ) {
        let user_root = self.user_root();
        let Ok(conn) = open_user_db(&user_root) else {
            return;
        };
        let _ = conn.execute(
            "INSERT INTO plugin_worker_runtime (
                plugin_id, plugin_version, worker_id, instance_id, state,
                crash_count, last_error_code, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6, ?7)
             ON CONFLICT(plugin_id, plugin_version, worker_id) DO UPDATE SET
                instance_id=excluded.instance_id, state=excluded.state,
                crash_count=CASE WHEN excluded.state='failed_transient'
                    THEN plugin_worker_runtime.crash_count + 1
                    ELSE plugin_worker_runtime.crash_count END,
                last_error_code=excluded.last_error_code,
                updated_at=excluded.updated_at",
            rusqlite::params![
                request.caller.plugin_id,
                request.caller.plugin_version,
                request.caller.worker_id,
                request.caller.worker_instance_id,
                state,
                error_code,
                chrono::Utc::now().timestamp_millis(),
            ],
        );
        let caller = &request.caller;
        crate::plugin_worker::lifecycle_notify::notify(
            &caller.plugin_id,
            &caller.plugin_version,
            &caller.worker_id,
            state,
            error_code,
        );
    }
}

#[cfg(test)]
#[path = "validation_tests.rs"]
mod tests;
