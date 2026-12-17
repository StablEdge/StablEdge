use std::path::PathBuf;
use std::sync::Arc;
use std::time::Instant;

use futures_util::future::{AbortHandle, Abortable};
use serde_json::Value;
use tokio::sync::{Mutex, RwLock};
use uuid::Uuid;

use crate::global_worker::GlobalWorkerManager;
use crate::plugin::manifest::{PluginManifest, PluginWorkerActivation};
use crate::state::AccountScope;
use crate::storage::db::user_schema::open_user_db;

use super::audit;
use super::lifecycle_notify::{runtime_state_after, runtime_state_for, PLUGIN_WORKER_CANCELLED};
use super::policy::{authorize_policy, worker_execution_policy};
use super::progress;
use super::token::WorkerTokenBroker;
use super::types::{
    WorkerAuditRecord, WorkerExecutionPolicy, WorkerInvokeRequest, WorkerInvokeResult,
    WorkerLifecycleState, WorkerRuntimeRecord,
};

mod entry;
mod preview;
mod preview_stop;
pub(crate) mod service_policy;
mod validation;

pub struct HostWorkerBroker {
    account_scope: Arc<AccountScope>,
    global: Arc<GlobalWorkerManager>,
    tokens: Arc<WorkerTokenBroker>,
    inflight: Mutex<std::collections::HashMap<String, InflightRequest>>,
    teardown: Mutex<()>,
    session_gate: RwLock<()>,
    /// 宿主控制面（轮次参与表 + 「继续」卡片表），AppState 与 SecurityState 经 broker 共享。
    control: super::control::PluginControlState,
}

struct InflightRequest {
    abort: AbortHandle,
    target: InflightTarget,
}

enum InflightTarget {
    Plugin(String),
    Service(String),
}

impl HostWorkerBroker {
    pub fn new_scoped(
        account_scope: Arc<AccountScope>,
        global: Arc<GlobalWorkerManager>,
        tokens: Arc<WorkerTokenBroker>,
    ) -> Self {
        Self {
            account_scope,
            global,
            tokens,
            inflight: Mutex::new(std::collections::HashMap::new()),
            teardown: Mutex::new(()),
            session_gate: RwLock::new(()),
            control: Default::default(),
        }
    }

    pub fn control(&self) -> &super::control::PluginControlState {
        &self.control
    }

    pub fn tokens(&self) -> &Arc<WorkerTokenBroker> {
        &self.tokens
    }

    /// 入口见 `broker/entry.rs`（`invoke` / `invoke_if_running`）。
    async fn invoke_inner(
        &self,
        request: WorkerInvokeRequest,
        only_if_running: bool,
    ) -> Result<WorkerInvokeResult, String> {
        let _session = self.session_gate.read().await;
        let user_root = self.user_root();
        let started = Instant::now();
        let request_id = request
            .client_request_id
            .as_deref()
            .filter(|value| !value.is_empty() && value.len() <= 128)
            .map(str::to_owned)
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        let (abort_handle, abort_registration) = AbortHandle::new_pair();
        let effective_policy = std::sync::OnceLock::new();
        let audit_id = Uuid::new_v4().to_string();
        let started_audit = WorkerAuditRecord {
            audit_id: audit_id.clone(),
            request_id: request_id.clone(),
            plugin_id: request.caller.plugin_id.clone(),
            plugin_version: Some(request.caller.plugin_version.clone()),
            worker_id: Some(request.caller.worker_id.clone()),
            worker_instance_id: Some(request.caller.worker_instance_id.clone()),
            service_id: request.service_id.clone(),
            layer: audit_layer(&request),
            method: request.method.clone(),
            policy: request.policy,
            status: "started".to_owned(),
            error_code: None,
            duration_ms: 0,
            created_at: chrono::Utc::now().timestamp_millis(),
        };
        audit::record(&user_root, &started_audit).map_err(|error| error.to_string())?;
        self.inflight.lock().await.insert(
            request_id.clone(),
            InflightRequest {
                abort: abort_handle,
                target: request.service_id.as_ref().map_or_else(
                    || {
                        InflightTarget::Plugin(plugin_worker_key(
                            &request.caller.plugin_id,
                            &request.caller.plugin_version,
                            &request.caller.worker_id,
                        ))
                    },
                    |service_id| InflightTarget::Service(service_id.clone()),
                ),
            },
        );
        let result = Abortable::new(
            async {
                let worker = self.validate_declaration(&request)?;
                let params: Value = serde_json::from_str(&request.params_json)
                    .map_err(|_| "PLUGIN_WORKER_INVALID_PARAMS".to_owned())?;
                let caller = serde_json::to_value(&request.caller)
                    .map_err(|_| "PLUGIN_WORKER_INVALID_CALLER".to_owned())?;
                if let Some(service_id) = request.service_id.as_deref() {
                    self.invoke_service(&request, service_id, params, caller, &effective_policy)
                        .await
                } else {
                    self.authorize_plugin_run(&request, &worker, &effective_policy)?;
                    let plugin_root = self.worker_package_root(&request, &user_root)?;
                    if !only_if_running {
                        self.record_runtime_state(&request, "starting", None);
                    }
                    // 本次调用的进度上下文（broker request_id + 目标界面实例）经 task-local
                    // 带到读帧处；非界面调用为 None，照样建空 scope。
                    let target = progress::for_caller(&request_id, &request.caller);
                    let response = progress::scoped(
                        target,
                        self.global.invoke_plugin(
                            format!(
                                "plugin:{}@{}:{}",
                                request.caller.plugin_id,
                                request.caller.plugin_version,
                                request.caller.worker_id
                            ),
                            plugin_root,
                            worker.entrypoint,
                            &request.caller.plugin_id,
                            &request.caller.plugin_version,
                            &request.caller.worker_id,
                            &request.method,
                            params,
                            caller,
                            request.timeout_ms,
                            worker.policy,
                            worker.memory_mb,
                            worker.cpu_percent,
                            only_if_running,
                        ),
                    )
                    .await;
                    if only_if_running {
                        return response;
                    }
                    self.record_runtime_state(
                        &request,
                        runtime_state_after(&response),
                        response.as_ref().err().map(String::as_str),
                    );
                    response
                }
            },
            abort_registration,
        )
        .await
        .unwrap_or_else(|_| Err(PLUGIN_WORKER_CANCELLED.to_owned()));
        self.inflight.lock().await.remove(&request_id);
        // 取消时上面的异步块被丢弃、没写状态，`cancel` 又停了进程：补记一笔，界面才不会停在 starting。
        let cancelled = result
            .as_ref()
            .is_err_and(|error| error == PLUGIN_WORKER_CANCELLED);
        if cancelled && !only_if_running && request.service_id.is_none() {
            self.record_runtime_state(&request, "failed_transient", Some(PLUGIN_WORKER_CANCELLED));
        }
        let duration_ms = started.elapsed().as_millis() as u64;
        let audit_item = WorkerAuditRecord {
            audit_id,
            request_id: request_id.clone(),
            plugin_id: request.caller.plugin_id.clone(),
            plugin_version: Some(request.caller.plugin_version.clone()),
            worker_id: Some(request.caller.worker_id.clone()),
            worker_instance_id: Some(request.caller.worker_instance_id.clone()),
            service_id: request.service_id.clone(),
            layer: audit_layer(&request),
            method: request.method.clone(),
            policy: effective_policy.get().copied().unwrap_or(request.policy),
            status: if result.is_ok() {
                "succeeded".to_owned()
            } else if result
                .as_ref()
                .is_err_and(|error| error == PLUGIN_WORKER_CANCELLED)
            {
                "cancelled".to_owned()
            } else {
                "failed".to_owned()
            },
            error_code: result.as_ref().err().cloned(),
            duration_ms,
            created_at: chrono::Utc::now().timestamp_millis(),
        };
        if let Err(error) = audit::record(&user_root, &audit_item) {
            tracing::error!(message = %error, "failed to persist worker audit");
        }
        result.map(|value| WorkerInvokeResult {
            request_id,
            result_json: value.to_string(),
            duration_ms,
            service_id: request.service_id,
        })
    }

    pub fn list_audit(
        &self,
        plugin_id: Option<&str>,
        limit: u32,
    ) -> Result<Vec<WorkerAuditRecord>, String> {
        let user_root = self.user_root();
        let conn = open_user_db(&user_root).map_err(|error| error.to_string())?;
        let sql = if plugin_id.is_some() {
            "SELECT audit_id, request_id, plugin_id, plugin_version, worker_id,
                    worker_instance_id, service_id, layer, method, policy, status,
                    error_code, duration_ms, created_at
             FROM plugin_worker_audit WHERE plugin_id=?1
             ORDER BY created_at DESC LIMIT ?2"
        } else {
            "SELECT audit_id, request_id, plugin_id, plugin_version, worker_id,
                    worker_instance_id, service_id, layer, method, policy, status,
                    error_code, duration_ms, created_at
             FROM plugin_worker_audit
             ORDER BY created_at DESC LIMIT ?1"
        };
        let mut stmt = conn.prepare(sql).map_err(|error| error.to_string())?;
        if let Some(plugin_id) = plugin_id {
            let rows = stmt
                .query_map(rusqlite::params![plugin_id, limit.min(500)], map_audit_row)
                .map_err(|error| error.to_string())?;
            rows.map(|row| row.map_err(|error| error.to_string()))
                .collect()
        } else {
            let rows = stmt
                .query_map([limit.min(500)], map_audit_row)
                .map_err(|error| error.to_string())?;
            rows.map(|row| row.map_err(|error| error.to_string()))
                .collect()
        }
    }

    pub async fn cancel(&self, request_id: &str) -> bool {
        let Some(inflight) = self.inflight.lock().await.remove(request_id) else {
            return false;
        };
        inflight.abort.abort();
        match inflight.target {
            InflightTarget::Plugin(key) => self.global.stop_key(&key).await,
            InflightTarget::Service(service_id) => {
                self.global.stop_service_id(&service_id).await;
            }
        }
        true
    }

    pub fn status(&self, request_id: &str) -> Result<Option<WorkerAuditRecord>, String> {
        let user_root = self.user_root();
        let conn = open_user_db(&user_root).map_err(|error| error.to_string())?;
        let result = conn.query_row(
            "SELECT audit_id, request_id, plugin_id, plugin_version, worker_id,
                    worker_instance_id, service_id, layer, method, policy, status,
                    error_code, duration_ms, created_at
             FROM plugin_worker_audit WHERE request_id=?1
             ORDER BY created_at DESC LIMIT 1",
            [request_id],
            map_audit_row,
        );
        match result {
            Ok(record) => Ok(Some(record)),
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            Err(error) => Err(error.to_string()),
        }
    }

    pub fn list_runtime(&self) -> Result<Vec<WorkerRuntimeRecord>, String> {
        let user_root = self.user_root();
        let conn = open_user_db(&user_root).map_err(|error| error.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT plugin_id, plugin_version, worker_id, instance_id, state,
                        crash_count, last_error_code, updated_at
                 FROM plugin_worker_runtime ORDER BY updated_at DESC",
            )
            .map_err(|error| error.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok(WorkerRuntimeRecord {
                    plugin_id: row.get(0)?,
                    plugin_version: row.get(1)?,
                    worker_id: row.get(2)?,
                    instance_id: row.get(3)?,
                    state: WorkerLifecycleState::from_storage(&row.get::<_, String>(4)?),
                    crash_count: row.get(5)?,
                    last_error_code: row.get(6)?,
                    updated_at: row.get(7)?,
                })
            })
            .map_err(|error| error.to_string())?;
        rows.map(|row| row.map_err(|error| error.to_string()))
            .collect()
    }

    pub async fn start_on_startup(
        &self,
        plugin_id: &str,
        plugin_version: &str,
    ) -> Result<(), String> {
        let _session = self.session_gate.read().await;
        let user_root = self.user_root();
        let conn = open_user_db(&user_root).map_err(|error| error.to_string())?;
        let raw: String = conn
            .query_row(
                "SELECT manifest_json FROM plugin_registry
                 WHERE plugin_id=?1 AND version=?2",
                rusqlite::params![plugin_id, plugin_version],
                |row| row.get(0),
            )
            .map_err(|_| "PLUGIN_WORKER_BINDING_INVALID".to_owned())?;
        let manifest: PluginManifest =
            serde_json::from_str(&raw).map_err(|_| "PLUGIN_WORKER_INVALID_MANIFEST".to_owned())?;
        let root = crate::plugin::layout::package_version_dir(
            &user_root.join(crate::state::paths::PLUGIN),
            plugin_id,
            plugin_version,
        )
        .map_err(str::to_owned)?;
        for worker in manifest
            .workers
            .iter()
            .filter(|worker| worker.activation == PluginWorkerActivation::OnStartup)
        {
            if worker_execution_policy(worker) == WorkerExecutionPolicy::Unrestricted {
                let mut policy_request = runtime_request(plugin_id, plugin_version, &worker.id);
                policy_request.policy = WorkerExecutionPolicy::Unrestricted;
                let granted = self.policy_granted(&policy_request)?;
                authorize_policy(WorkerExecutionPolicy::Unrestricted, granted)
                    .map_err(str::to_owned)?;
            }
            let request = runtime_request(plugin_id, plugin_version, &worker.id);
            self.record_runtime_state(&request, "starting", None);
            let result = self
                .global
                .start_plugin(
                    plugin_worker_key(plugin_id, plugin_version, &worker.id),
                    root.clone(),
                    worker.entrypoint.clone(),
                    plugin_id,
                    plugin_version,
                    &worker.id,
                    worker.resource_limits.memory_mb,
                    worker.resource_limits.cpu_percent,
                )
                .await;
            let error = result.as_ref().err().map(String::as_str);
            self.record_runtime_state(&request, runtime_state_for(error), error);
            result?;
        }
        Ok(())
    }

    /// 安装 / 覆盖安装后调用：无论旧版本号是什么，把该插件仍在跑的 Worker 进程
    /// 全部终止并清零崩溃预算。否则同版本覆盖安装后旧代码的进程仍在 map 里，
    /// 新包要么根本没被执行，要么背着旧版累计的崩溃次数直接被隔离。
    pub async fn stop_plugin_workers_after_install(&self, plugin_id: &str) {
        self.tokens.revoke_plugin(plugin_id).await;
        self.global
            .release_service_caller(None, plugin_id, None)
            .await;
        self.global
            .stop_prefix_and_reset_budget(&plugin_worker_key_prefix(plugin_id))
            .await;
    }

    pub async fn stop_plugin(&self, plugin_id: &str, plugin_version: &str) -> Result<(), String> {
        let _session = self.session_gate.read().await;
        self.tokens.revoke_plugin(plugin_id).await;
        self.global
            .release_service_caller(None, plugin_id, None)
            .await;
        let user_root = self.user_root();
        let conn = open_user_db(&user_root).map_err(|error| error.to_string())?;
        let raw: String = conn
            .query_row(
                "SELECT manifest_json FROM plugin_registry
                 WHERE plugin_id=?1 AND version=?2",
                rusqlite::params![plugin_id, plugin_version],
                |row| row.get(0),
            )
            .map_err(|_| "PLUGIN_WORKER_BINDING_INVALID".to_owned())?;
        let manifest: PluginManifest =
            serde_json::from_str(&raw).map_err(|_| "PLUGIN_WORKER_INVALID_MANIFEST".to_owned())?;
        for worker in &manifest.workers {
            let request = runtime_request(plugin_id, plugin_version, &worker.id);
            self.record_runtime_state(&request, "stopping", None);
            self.global
                .stop_key_and_reset_budget(&plugin_worker_key(
                    plugin_id,
                    plugin_version,
                    &worker.id,
                ))
                .await;
            self.record_runtime_state(&request, "installed_disabled", None);
        }
        Ok(())
    }

    /// Quiesce all account-bound worker state before replacing `AccountScope`.
    ///
    /// The account switch coordinator must await this method before calling
    /// `AccountScope::replace`. It aborts broker requests, terminates every plugin/global worker,
    /// clears process crash history, and revokes all file/network grants (including
    /// workspace/preview grants).
    pub async fn clear_sessions(&self) {
        let _teardown = self.teardown.lock().await;
        self.abort_inflight().await;
        let _session = self.session_gate.write().await;
        self.global.stop_all().await;
        self.tokens.clear_all().await;
        self.control.clear();
    }

    async fn abort_inflight(&self) {
        let inflight = {
            let mut inflight = self.inflight.lock().await;
            std::mem::take(&mut *inflight)
        };
        for request in inflight.into_values() {
            request.abort.abort();
        }
    }

    pub(crate) fn user_root(&self) -> PathBuf {
        self.account_scope.snapshot().user_root
    }
}

mod support;
use support::{
    audit_layer, map_audit_row, plugin_worker_key, plugin_worker_key_prefix, runtime_request,
};

#[cfg(test)]
#[path = "broker/host_only_tests.rs"]
mod host_only_tests;
#[cfg(test)]
#[path = "broker/tests.rs"]
pub(crate) mod tests;
