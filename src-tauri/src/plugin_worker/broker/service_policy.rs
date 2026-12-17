//! 全局服务的执行档位（Q-60）：档位只看服务自己 manifest 的 `execution_policy`，调用方传的
//! policy 只能等于或低于它。
//!
//! - 声明缺省按 sandbox；`trusted` 运行时与 sandbox 相同（同一 spawn 分支、同一进程池），
//!   不需要逐调用方授权；
//! - 声明 `unrestricted`（本电脑模式）时，每个调用方插件 Worker 都要用户单独授权：
//!   `plugin_worker_grant` 里 `permission='service_policy'`、`scope_id=<service_id>`、
//!   `policy='unrestricted'`。不复用 `execution_policy` 行：那一行按 Worker 计、不看 scope_id。
//!
//! broker（`invoke_service`）与 Worker 内 `host.service.invoke`（`manager/lifecycle.rs`）
//! 都走 [`decide_service_policy`]；按池键分档、spawn 前断言见 `global_worker/manager/service_tier.rs`。

use std::path::Path;
use std::sync::OnceLock;

use rusqlite::params;
use serde_json::Value;

use crate::global_worker::codes::ERROR_DETAIL_SEPARATOR;
use crate::global_worker::manifest::GlobalWorkerManifest;
use crate::plugin::layout::STUDIO_PREVIEW_PLUGIN_ID;
use crate::plugin::manifest::PluginManifest;
use crate::storage::db::user_schema::open_user_db;

use super::super::codes::{
    PLUGIN_SERVICE_POLICY_EXCEEDS_DECLARED, PLUGIN_SERVICE_POLICY_NOT_GRANTED,
    PLUGIN_WORKER_PERMISSION_DENIED, STUDIO_PREVIEW_UNAVAILABLE,
};
use super::super::types::{WorkerCaller, WorkerExecutionPolicy, WorkerInvokeRequest};
use super::HostWorkerBroker;

/// `plugin_worker_grant.permission`：调用方插件 Worker 对某个 unrestricted 全局服务的授权。
pub(crate) const SERVICE_POLICY_PERMISSION: &str = "service_policy";

/// 一次服务调用的档位判定结果。`effective` 是进程实际运行的档位（只有 sandbox / unrestricted）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct ServicePolicyDecision {
    pub(crate) declared: WorkerExecutionPolicy,
    pub(crate) requested: WorkerExecutionPolicy,
    pub(crate) effective: WorkerExecutionPolicy,
}

/// 预览里不提供的能力统一返回 `PLUGIN_WORKER_PERMISSION_DENIED:unavailable in studio preview`。
pub(crate) fn studio_preview_denied() -> String {
    format!("{PLUGIN_WORKER_PERMISSION_DENIED}{ERROR_DETAIL_SEPARATOR}{STUDIO_PREVIEW_UNAVAILABLE}")
}

/// 工作室预览（保留 id）的调用方不能用全局服务。各入口在查解析表、授权表之前调用，
/// 预览请求拿到的是这个拒绝，而不是先在别的表上失败得到的其他错误码。
pub(crate) fn deny_studio_preview(caller: &WorkerCaller) -> Result<(), String> {
    if caller.plugin_id == STUDIO_PREVIEW_PLUGIN_ID {
        return Err(studio_preview_denied());
    }
    Ok(())
}

/// 服务 manifest 声明的档位；未声明按 sandbox。
pub(crate) fn declared_service_policy(manifest: &GlobalWorkerManifest) -> WorkerExecutionPolicy {
    manifest
        .execution_policy
        .unwrap_or(WorkerExecutionPolicy::Sandbox)
}

/// 声明档对应的运行档：trusted 运行时与 sandbox 相同，按 sandbox 拉起、共用 sandbox 进程池。
pub(crate) fn runtime_service_policy(declared: WorkerExecutionPolicy) -> WorkerExecutionPolicy {
    match declared {
        WorkerExecutionPolicy::Unrestricted => WorkerExecutionPolicy::Unrestricted,
        WorkerExecutionPolicy::Sandbox | WorkerExecutionPolicy::Trusted => {
            WorkerExecutionPolicy::Sandbox
        }
    }
}

/// 档位高低：sandbox < trusted < unrestricted。
fn rank(policy: WorkerExecutionPolicy) -> u8 {
    match policy {
        WorkerExecutionPolicy::Sandbox => 0,
        WorkerExecutionPolicy::Trusted => 1,
        WorkerExecutionPolicy::Unrestricted => 2,
    }
}

/// 判定一次带 `service_id` 的调用按哪一档运行；在拉起或复用服务进程之前调用。
///
/// - `requested` 高于声明 → `PLUGIN_SERVICE_POLICY_EXCEEDS_DECLARED:<detail>`；
/// - 等于或低于声明 → 按声明对应的运行档（[`runtime_service_policy`]）；
/// - 声明 unrestricted 而该调用方插件 Worker 没有未撤销的授权 →
///   `PLUGIN_SERVICE_POLICY_NOT_GRANTED:<detail>`。A 的授权不覆盖 B。
pub(crate) fn decide_service_policy(
    user_root: &Path,
    caller: &WorkerCaller,
    manifest: &GlobalWorkerManifest,
    requested: WorkerExecutionPolicy,
) -> Result<ServicePolicyDecision, String> {
    deny_studio_preview(caller)?;
    let declared = declared_service_policy(manifest);
    let service_id = manifest.service_id.as_str();
    if rank(requested) > rank(declared) {
        return Err(format!(
            "{PLUGIN_SERVICE_POLICY_EXCEEDS_DECLARED}{ERROR_DETAIL_SEPARATOR}service {service_id:?} \
             declares policy {:?}, got {:?}",
            declared.as_str(),
            requested.as_str()
        ));
    }
    let effective = runtime_service_policy(declared);
    if effective == WorkerExecutionPolicy::Unrestricted
        && !service_policy_granted(user_root, caller, service_id)?
    {
        return Err(format!(
            "{PLUGIN_SERVICE_POLICY_NOT_GRANTED}{ERROR_DETAIL_SEPARATOR}service {service_id:?} \
             declares policy \"unrestricted\"; plugin {:?} worker {:?} is not granted",
            caller.plugin_id, caller.worker_id
        ));
    }
    let decision = ServicePolicyDecision {
        declared,
        requested,
        effective,
    };
    decision.trace(service_id, caller);
    Ok(decision)
}

impl ServicePolicyDecision {
    /// 审计表只有一列 `policy`（写生效档），声明档与请求档记在这条日志里。
    fn trace(&self, service_id: &str, caller: &WorkerCaller) {
        tracing::info!(
            service_id,
            plugin_id = %caller.plugin_id,
            worker_id = %caller.worker_id,
            declared = self.declared.as_str(),
            requested = self.requested.as_str(),
            effective = self.effective.as_str(),
            "global service policy decided"
        );
    }
}

/// 该调用方插件 Worker 对 `service_id` 是否有生效中的 unrestricted 授权（撤销即 `revoked_at` 非空）。
pub(crate) fn service_policy_granted(
    user_root: &Path,
    caller: &WorkerCaller,
    service_id: &str,
) -> Result<bool, String> {
    let conn = open_user_db(user_root).map_err(|error| error.to_string())?;
    conn.query_row(
        "SELECT EXISTS(
            SELECT 1 FROM plugin_worker_grant
            WHERE plugin_id=?1 AND worker_id=?2 AND permission=?3 AND scope_id=?4
              AND policy='unrestricted' AND granted=1 AND revoked_at IS NULL
         )",
        params![
            caller.plugin_id,
            caller.worker_id,
            SERVICE_POLICY_PERMISSION,
            service_id
        ],
        |row| row.get(0),
    )
    .map_err(|error| error.to_string())
}

/// 授予前校验：该 Worker 必须在 `required_services[]` 里声明了这个服务（`worker` 字段相同），
/// 且服务确实声明了 unrestricted；trusted / sandbox 服务不需要也不接受逐调用方授权。
pub(crate) fn ensure_service_policy_grantable(
    manifest: &PluginManifest,
    worker_id: &str,
    service_id: &str,
    declares_unrestricted: bool,
) -> Result<(), &'static str> {
    let declared = manifest
        .required_services
        .iter()
        .any(|service| service.service_id == service_id && service.worker == worker_id);
    if !declared {
        return Err("PLUGIN_WORKER_SERVICE_NOT_DECLARED");
    }
    if !declares_unrestricted {
        return Err("PLUGIN_WORKER_POLICY_NOT_REQUESTED");
    }
    Ok(())
}

/// 已安装的任一版本服务是否声明了 unrestricted。manifest 解析失败的行按未声明处理（只会收紧）。
pub(crate) fn service_declares_unrestricted(
    user_root: &Path,
    service_id: &str,
) -> Result<bool, String> {
    let conn = open_user_db(user_root).map_err(|error| error.to_string())?;
    let mut statement = conn
        .prepare("SELECT manifest_json FROM global_worker_service WHERE service_id=?1")
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([service_id], |row| row.get::<_, String>(0))
        .map_err(|error| error.to_string())?;
    for raw in rows {
        let raw = raw.map_err(|error| error.to_string())?;
        let declared = serde_json::from_str::<GlobalWorkerManifest>(&raw)
            .ok()
            .map(|manifest| declared_service_policy(&manifest));
        if declared == Some(WorkerExecutionPolicy::Unrestricted) {
            return Ok(true);
        }
    }
    Ok(false)
}

/// 写入或撤销授权（与 `plugin_worker_grant_policy` 同一 upsert：撤销是 granted=0 + revoked_at）。
pub(crate) fn write_service_policy_grant(
    user_root: &Path,
    plugin_id: &str,
    worker_id: &str,
    service_id: &str,
    granted: bool,
) -> rusqlite::Result<()> {
    let conn = open_user_db(user_root)?;
    let now = chrono::Utc::now().timestamp_millis();
    conn.execute(
        "INSERT INTO plugin_worker_grant (
            plugin_id, worker_id, permission, scope_id, policy, granted,
            granted_at, revoked_at
         ) VALUES (?1, ?2, ?3, ?4, 'unrestricted', ?5, ?6, ?7)
         ON CONFLICT(plugin_id, worker_id, permission, scope_id) DO UPDATE SET
            policy=excluded.policy, granted=excluded.granted,
            granted_at=excluded.granted_at, revoked_at=excluded.revoked_at",
        params![
            plugin_id,
            worker_id,
            SERVICE_POLICY_PERMISSION,
            service_id,
            i64::from(granted),
            now,
            (!granted).then_some(now)
        ],
    )?;
    Ok(())
}

impl HostWorkerBroker {
    /// broker 的服务调用入口（`invoke_inner` 带 `service_id` 的分支）：解析服务版本、判定档位，
    /// 把生效档写进 `effective` 供审计使用，再按生效档调 `GlobalWorkerManager::invoke`。
    /// 调用方传的 `request.policy` 只参与「是否超过声明」的比较，不决定运行档。
    pub(super) async fn invoke_service(
        &self,
        request: &WorkerInvokeRequest,
        service_id: &str,
        params: Value,
        caller: Value,
        effective: &OnceLock<WorkerExecutionPolicy>,
    ) -> Result<Value, String> {
        deny_studio_preview(&request.caller)?;
        let api_major = self.resolved_api_major(request, service_id)?;
        let (manifest, _) = self.global.resolve(service_id, api_major)?;
        let decision = decide_service_policy(
            &self.user_root(),
            &request.caller,
            &manifest,
            request.policy,
        )?;
        let _ = effective.set(decision.effective);
        self.global
            .invoke(
                service_id,
                api_major,
                &request.method,
                params,
                caller,
                request.timeout_ms,
                decision.effective,
            )
            .await
    }
}

#[path = "service_policy_grants.rs"]
pub(crate) mod grants;
#[cfg(test)]
#[path = "service_policy_invoke_tests.rs"]
mod invoke_tests;
#[cfg(test)]
#[path = "service_policy_preview_tests.rs"]
mod preview_tests;
#[cfg(test)]
#[path = "service_policy_tests.rs"]
pub(crate) mod tests;
