//! 全局服务进程按档位分池，并记录 unrestricted 进程服务哪些已授权的调用方（Q-60）。
//!
//! 池键：sandbox 档（含声明 trusted 的服务）沿用 `service_id@version`；unrestricted 档是
//! `service_id@version#unrestricted`。两档绝不共用进程；`stop_service_id` 的 `service_id@`
//! 前缀匹配同时覆盖两档。档位由 `plugin_worker::broker::service_policy` 判定后传进来，
//! 这里只做 spawn / 复用前的断言（与服务声明对应的运行档不一致就拒绝并记 error）。

use std::collections::{BTreeSet, HashMap};
use std::path::Path;
use std::sync::Mutex;

use serde_json::Value;

use crate::global_worker::codes::ERROR_DETAIL_SEPARATOR;
use crate::global_worker::manifest::GlobalWorkerManifest;
use crate::plugin_worker::broker::service_policy::{
    declared_service_policy, runtime_service_policy,
};
use crate::plugin_worker::codes::PLUGIN_SERVICE_POLICY_SPAWN_MISMATCH;
use crate::plugin_worker::types::WorkerExecutionPolicy;

use super::process::WorkerProcess;
use super::spawn::spawn_off_runtime;
use super::GlobalWorkerManager;

/// unrestricted 档服务进程池键的后缀。
pub(super) const UNRESTRICTED_KEY_SUFFIX: &str = "#unrestricted";

/// 服务进程池键：档位是键的一部分，sandbox 进程不会被 unrestricted 调用复用，反之亦然。
pub(super) fn service_pool_key(
    manifest: &GlobalWorkerManifest,
    policy: WorkerExecutionPolicy,
) -> String {
    let base = format!("{}@{}", manifest.service_id, manifest.version);
    if policy == WorkerExecutionPolicy::Unrestricted {
        format!("{base}{UNRESTRICTED_KEY_SUFFIX}")
    } else {
        base
    }
}

/// 防御 ①：即将使用的档位必须等于服务声明对应的运行档。判定之后服务被换成另一版本、
/// 或调用方绕过判定直接传档位时会走到这里。
pub(super) fn ensure_service_policy(
    manifest: &GlobalWorkerManifest,
    policy: WorkerExecutionPolicy,
) -> Result<(), String> {
    let expected = runtime_service_policy(declared_service_policy(manifest));
    if policy == expected {
        return Ok(());
    }
    tracing::error!(
        service_id = %manifest.service_id,
        version = %manifest.version,
        expected = expected.as_str(),
        actual = policy.as_str(),
        "global service policy does not match its declaration; refusing to spawn"
    );
    Err(format!(
        "{PLUGIN_SERVICE_POLICY_SPAWN_MISMATCH}{ERROR_DETAIL_SEPARATOR}service {:?} \
         expects {:?}, got {:?}",
        manifest.service_id,
        expected.as_str(),
        policy.as_str()
    ))
}

/// 拉起服务进程用的参数；与 `spawn_off_runtime` 的入参一一对应（`data_dir` 恒为 `None`）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct ServiceSpawnSpec {
    pub(super) runtime: String,
    pub(super) entrypoint: String,
    pub(super) policy: WorkerExecutionPolicy,
    pub(super) sandbox_id: String,
    pub(super) memory_mb: u32,
    pub(super) cpu_percent: u32,
}

/// 断言档位后给出 spawn 参数。声明 trusted 与声明 sandbox 得到完全相同的参数。
pub(super) fn service_spawn_spec(
    manifest: &GlobalWorkerManifest,
    policy: WorkerExecutionPolicy,
) -> Result<ServiceSpawnSpec, String> {
    ensure_service_policy(manifest, policy)?;
    Ok(ServiceSpawnSpec {
        runtime: manifest.runtime.clone(),
        entrypoint: manifest.entrypoint.clone(),
        policy,
        sandbox_id: format!("service.{}", manifest.service_id),
        memory_mb: manifest.resource_limits.memory_mb,
        cpu_percent: manifest.resource_limits.cpu_percent,
    })
}

/// 调用方：`(plugin_id, worker_id)`。
type ServiceCaller = (String, String);

/// unrestricted 进程池键 → 用过该进程的已授权调用方。只在内存里，随进程停止或账号切换清空。
#[derive(Default)]
pub(super) struct ServiceOwners {
    owners: Mutex<HashMap<String, BTreeSet<ServiceCaller>>>,
}

impl ServiceOwners {
    pub(super) fn record(&self, key: &str, plugin_id: &str, worker_id: &str) {
        self.lock()
            .entry(key.to_owned())
            .or_default()
            .insert((plugin_id.to_owned(), worker_id.to_owned()));
    }

    /// 去掉匹配的调用方（`service_id` / `worker_id` 为 `None` 表示不限）。返回因此再无
    /// 调用方的池键，由调用方停掉这些进程；还有别的已授权调用方的进程保留。
    pub(super) fn release(
        &self,
        service_id: Option<&str>,
        plugin_id: &str,
        worker_id: Option<&str>,
    ) -> Vec<String> {
        let prefix = service_id.map(|service_id| format!("{service_id}@"));
        let mut owners = self.lock();
        let mut emptied = Vec::new();
        for (key, callers) in owners.iter_mut() {
            if prefix
                .as_deref()
                .is_some_and(|prefix| !key.starts_with(prefix))
            {
                continue;
            }
            let before = callers.len();
            callers.retain(|(plugin, worker)| {
                plugin != plugin_id || worker_id.is_some_and(|worker_id| worker != worker_id)
            });
            if callers.len() < before && callers.is_empty() {
                emptied.push(key.clone());
            }
        }
        for key in &emptied {
            owners.remove(key);
        }
        emptied
    }

    pub(super) fn forget(&self, key: &str) {
        self.lock().remove(key);
    }

    pub(super) fn clear(&self) {
        self.lock().clear();
    }

    #[cfg(test)]
    pub(super) fn callers(&self, key: &str) -> Vec<ServiceCaller> {
        self.lock()
            .get(key)
            .map(|callers| callers.iter().cloned().collect())
            .unwrap_or_default()
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, BTreeSet<ServiceCaller>>> {
        self.owners
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

impl GlobalWorkerManager {
    /// `invoke` 用的池键：先断言档位，unrestricted 档再记下本次调用方。
    pub(super) fn service_slot_key(
        &self,
        manifest: &GlobalWorkerManifest,
        policy: WorkerExecutionPolicy,
        caller: &Value,
    ) -> Result<String, String> {
        ensure_service_policy(manifest, policy)?;
        let key = service_pool_key(manifest, policy);
        if policy == WorkerExecutionPolicy::Unrestricted {
            let plugin_id = caller.get("plugin_id").and_then(Value::as_str);
            let worker_id = caller.get("worker_id").and_then(Value::as_str);
            self.service_owners.record(
                &key,
                plugin_id.unwrap_or_default(),
                worker_id.unwrap_or_default(),
            );
        }
        Ok(key)
    }

    /// 拉起服务进程（首次与崩溃后重拉同一入口）：spawn 前再断言一次档位。
    pub(super) async fn spawn_service(
        &self,
        manifest: &GlobalWorkerManifest,
        root: &Path,
        policy: WorkerExecutionPolicy,
    ) -> Result<WorkerProcess, String> {
        let spec = service_spawn_spec(manifest, policy)?;
        spawn_off_runtime(
            &self.resource_dir,
            root,
            None,
            &spec.runtime,
            &spec.entrypoint,
            spec.policy,
            &spec.sandbox_id,
            spec.memory_mb,
            spec.cpu_percent,
        )
        .await
    }

    /// 防御 ②：撤销调用方授权（或插件停用 / 重装）后，停掉已无已授权调用方的 unrestricted
    /// 服务进程；还服务着别的已授权调用方的进程保留，撤销方再调用由档位判定拒绝。
    pub async fn release_service_caller(
        &self,
        service_id: Option<&str>,
        plugin_id: &str,
        worker_id: Option<&str>,
    ) {
        for key in self
            .service_owners
            .release(service_id, plugin_id, worker_id)
        {
            self.stop_key(&key).await;
        }
    }
}
