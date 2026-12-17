use rusqlite::params;
use serde_json::Value;
use tokio::time::Duration;

use crate::global_worker::codes::{
    CRASH_BACKOFF_BASE_MS, CRASH_BUDGET, CRASH_WINDOW_SECS, PLUGIN_WORKER_QUARANTINED,
};
use crate::plugin_worker::broker::service_policy::{decide_service_policy, deny_studio_preview};
use crate::plugin_worker::types::{WorkerCaller, WorkerExecutionPolicy};
use crate::storage::db::user_schema::open_user_db;

use super::rpc::with_detail;
use super::service_tier::UNRESTRICTED_KEY_SUFFIX;
use super::GlobalWorkerManager;

impl GlobalWorkerManager {
    /// Worker 内 `host.service.invoke`。工作室预览在查解析表、授权表之前就拒绝。
    pub(super) async fn invoke_declared_service(
        &self,
        caller: &WorkerCaller,
        service_id: &str,
        method: &str,
        input: Value,
    ) -> Result<Value, String> {
        deny_studio_preview(caller)?;
        let user_root = self.user_root();
        let conn = open_user_db(&user_root).map_err(|error| error.to_string())?;
        let api_major: u32 = conn
            .query_row(
                "SELECT CAST(substr(service_version, 1, instr(service_version, '.') - 1) AS INTEGER)
                 FROM plugin_worker_resolution
                 WHERE plugin_id=?1 AND plugin_version=?2 AND worker_id=?3
                   AND service_id=?4 AND status='resolved'",
                params![
                    caller.plugin_id,
                    caller.plugin_version,
                    caller.worker_id,
                    service_id
                ],
                |row| row.get(0),
            )
            .map_err(|_| "GLOBAL_WORKER_DEPENDENCY_MISSING".to_owned())?;
        let granted: bool = conn
            .query_row(
                "SELECT EXISTS(
                    SELECT 1 FROM plugin_worker_grant
                    WHERE plugin_id=?1 AND worker_id=?2
                      AND permission='service.invoke' AND granted=1 AND revoked_at IS NULL
                 )",
                params![caller.plugin_id, caller.worker_id],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        if !granted {
            return Err("PLUGIN_WORKER_PERMISSION_DENIED".to_owned());
        }
        // 与 broker 同一套档位判定：Worker 内部调用不带档位，按 sandbox 请求。
        let (manifest, _) = self.resolve(service_id, api_major)?;
        let decision = decide_service_policy(
            &user_root,
            caller,
            &manifest,
            WorkerExecutionPolicy::Sandbox,
        )?;
        let caller_json =
            serde_json::to_value(caller).map_err(|_| "PLUGIN_WORKER_INVALID_CALLER".to_owned())?;
        Box::pin(self.invoke(
            service_id,
            api_major,
            method,
            input,
            caller_json,
            None,
            decision.effective,
        ))
        .await
    }

    pub async fn stop_all(&self) {
        let mut processes = self.processes.write().await;
        for slot in processes.values() {
            slot.lock().await.terminate().await;
        }
        processes.clear();
        self.service_owners.clear();
        self.crashes.lock().await.clear();
        crate::plugin_worker::lifecycle_notify::forget_delivered();
    }

    pub async fn stop_service(&self, service_id: &str, version: &str) {
        let key = format!("{service_id}@{version}");
        self.stop_key(&format!("{key}{UNRESTRICTED_KEY_SUFFIX}"))
            .await;
        self.stop_key(&key).await;
    }

    pub async fn stop_service_id(&self, service_id: &str) {
        let prefix = format!("{service_id}@");
        let keys = self
            .processes
            .read()
            .await
            .keys()
            .filter(|key| key.starts_with(&prefix))
            .cloned()
            .collect::<Vec<_>>();
        for key in keys {
            self.stop_key(&key).await;
        }
    }

    /// 终止并移除一个 Worker 进程。`worker.cancel` 也走这里，所以**不**动崩溃预算：
    /// 否则插件 UI 反复 cancel 就能把隔离清零，预算形同虚设。
    pub async fn stop_key(&self, key: &str) {
        self.service_owners.forget(key);
        if let Some(slot) = self.processes.write().await.remove(key) {
            slot.lock().await.terminate().await;
        }
    }

    /// 插件生命周期（停用 / 卸载 / 重装）驱动的停止：终止进程并清零崩溃预算。
    ///
    /// 预算是为"自发反复崩"设的；作者修完代码重装或重新启用属于人为重置，
    /// 不该再背前一版留下的账——否则修好后的首次调用仍会拿到
    /// `PLUGIN_WORKER_QUARANTINED`，直到 5 分钟窗口滚过。
    pub async fn stop_key_and_reset_budget(&self, key: &str) {
        self.stop_key(key).await;
        self.crashes.lock().await.remove(key);
    }

    /// `global_worker_set_enabled` 的全部处理。设为启用：先停进程、清预算，再写库——隔离 /
    /// 停用状态下 `resolve` 不放行调用，清理期间没有调用能碰到这个槽位。设为停用：写库后
    /// 停进程（不清预算），与改动前一致。
    pub async fn apply_enabled(
        &self,
        service_id: &str,
        version: &str,
        enabled: bool,
    ) -> Result<(), String> {
        if enabled {
            self.stop_service_and_reset_budget(service_id, version)
                .await;
        }
        self.set_enabled(service_id, version, enabled)?;
        if !enabled {
            self.stop_service(service_id, version).await;
        }
        Ok(())
    }

    /// 全局服务设为启用（含隔离后重新启用）：两档进程都停掉并清零预算，与插件重装那条路
    /// 一样走 [`Self::stop_key_and_reset_budget`]。不清的话槽位里还是隔离前的死进程、
    /// 预算还是满的，启用后的首次调用又记一次崩溃、立刻重新隔离并写库。
    pub(super) async fn stop_service_and_reset_budget(&self, service_id: &str, version: &str) {
        let key = format!("{service_id}@{version}");
        self.stop_key_and_reset_budget(&format!("{key}{UNRESTRICTED_KEY_SUFFIX}"))
            .await;
        self.stop_key_and_reset_budget(&key).await;
    }

    /// 停掉所有以 `prefix` 开头的 key（进程 + 预算）。安装/覆盖安装用它把旧版本
    /// 的 Worker 一起带走：版本号变了 key 也变，只按新版本 key 停会漏掉旧进程。
    pub async fn stop_prefix_and_reset_budget(&self, prefix: &str) {
        let keys = self
            .processes
            .read()
            .await
            .keys()
            .filter(|key| key.starts_with(prefix))
            .cloned()
            .collect::<Vec<_>>();
        for key in keys {
            self.stop_key(&key).await;
        }
        self.crashes
            .lock()
            .await
            .retain(|key, _| !key.starts_with(prefix));
    }

    /// 记一次 Worker 退出。未超预算：退避后返回 `Ok`，调用方重拉；
    /// 超预算：返回 `PLUGIN_WORKER_QUARANTINED:<stderr 尾部>`，调用方不再重拉。
    pub(super) async fn record_crash(
        &self,
        key: &str,
        global_service: Option<(&str, &str)>,
        stderr_tail: &str,
    ) -> Result<(), String> {
        let now = std::time::Instant::now();
        let crash_count = {
            let mut crashes = self.crashes.lock().await;
            let entries = crashes.entry(key.to_owned()).or_default();
            entries.retain(|timestamp| {
                now.duration_since(*timestamp) < Duration::from_secs(CRASH_WINDOW_SECS)
            });
            entries.push(now);
            entries.len()
        };
        let quarantined = crash_count >= CRASH_BUDGET;
        tracing::warn!(
            key,
            crash_count,
            budget = CRASH_BUDGET,
            quarantined,
            stderr_tail = %crate::security::redaction::redact_sensitive(stderr_tail),
            "worker process exited; counting against crash budget"
        );
        if !quarantined {
            tokio::time::sleep(Duration::from_millis(
                CRASH_BACKOFF_BASE_MS * (1 << (crash_count - 1)),
            ))
            .await;
            return Ok(());
        }
        if let Some((service_id, version)) = global_service {
            let user_root = self.user_root();
            let conn = open_user_db(&user_root).map_err(|error| error.to_string())?;
            conn.execute(
                "UPDATE global_worker_service SET status='quarantined', updated_at=?3
                 WHERE service_id=?1 AND version=?2",
                params![service_id, version, chrono::Utc::now().timestamp_millis()],
            )
            .map_err(|error| error.to_string())?;
        }
        Err(with_detail(PLUGIN_WORKER_QUARANTINED, stderr_tail))
    }
}
